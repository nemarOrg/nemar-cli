/**
 * Where an operator-run import gets its AWS credentials from, and how they stay valid (#3069).
 *
 * In CI the credentials are GitHub secrets exported as `AWS_ACCESS_KEY_ID` and
 * `AWS_SECRET_ACCESS_KEY`: static for the run, read once. On an operator's machine whose AWS
 * access comes from `aws login`, those variables are absent, and the only credentials that can be
 * exported are a session that expires after about fifteen minutes, while a prepare whose identifier
 * scrub downloads for an hour uploads at the end. The `aws` CLI itself, run without those
 * variables, refreshes its login session on its own, and `aws configure export-credentials
 * --format process` prints the current session. So with no credentials in the environment, the
 * import asks the CLI, caches the answer, and asks again when the cached session is within
 * {@link AWS_CLI_REFRESH_MARGIN_MS} of its expiry.
 *
 * Callers take an {@link S3CredentialSource} and resolve it at the moment a subprocess that talks
 * to S3 starts (`resolveS3CredentialSource`), never once at the start of a long step.
 */

import { credentialValues, redactCredentials, runCommand } from "./git-annex/run-command.js";
import type { S3Credentials } from "./git-annex/s3-remote.js";

/**
 * Credentials, or a function that returns the credentials valid now. A function is called each
 * time an S3-touching subprocess is about to start, so a refreshing provider can hand out a newer
 * session than the one the step began with.
 */
export type S3CredentialSource = S3Credentials | (() => Promise<S3Credentials>);

/** The credentials `source` gives at this moment; undefined when there is no source. */
export async function resolveS3CredentialSource(
  source: S3CredentialSource | undefined,
): Promise<S3Credentials | undefined> {
  if (source === undefined) return undefined;
  return typeof source === "function" ? await source() : source;
}

/** True when `source` refreshes, so a caller should keep each subprocess short. */
export function isRefreshingCredentialSource(
  source: S3CredentialSource | undefined,
): source is () => Promise<S3Credentials> {
  return typeof source === "function";
}

/** The command that prints the aws CLI's current credentials, refreshed when it can. */
export const AWS_CLI_CREDENTIALS_COMMAND = [
  "aws",
  "configure",
  "export-credentials",
  "--format",
  "process",
] as const;

/** Re-run the command once the cached session expires within this many milliseconds. */
export const AWS_CLI_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** The environment variables that, when set, make the aws CLI export them instead of its login. */
const AWS_ENV_CREDENTIAL_NAMES = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
] as const;

/** Longest piece of the CLI's stderr an error quotes. */
const STDERR_QUOTE_MAX = 500;

/** Credentials parsed from the process format, with when they expire (null: long-lived). */
export interface ExpiringS3Credentials {
  credentials: S3Credentials;
  expiresAt: number | null;
}

function commandText(): string {
  return AWS_CLI_CREDENTIALS_COMMAND.join(" ");
}

function loginHint(): string {
  return "Run `aws login` (or export AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY) and re-run.";
}

/**
 * Parse the JSON the credential-process format prints (`Version`, `AccessKeyId`,
 * `SecretAccessKey`, optional `SessionToken` and `Expiration`). Throws, naming the command and what
 * was wrong, without quoting the output: it holds the secret. Pure, exported for its unit test.
 */
export function parseProcessCredentials(stdout: string): ExpiringS3Credentials {
  const fail = (why: string): never => {
    throw new Error(
      `\`${commandText()}\` did not print usable credentials (${why}). ${loginHint()}`,
    );
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return fail("its output is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null) return fail("its output is not an object");
  const record = parsed as Record<string, unknown>;
  if (record.Version !== undefined && record.Version !== 1) {
    return fail(`Version is ${JSON.stringify(record.Version)}, not 1`);
  }
  const { AccessKeyId, SecretAccessKey, SessionToken, Expiration } = record;
  if (typeof AccessKeyId !== "string" || AccessKeyId === "") return fail("no AccessKeyId");
  if (typeof SecretAccessKey !== "string" || SecretAccessKey === "") {
    return fail("no SecretAccessKey");
  }
  if (SessionToken !== undefined && typeof SessionToken !== "string") {
    return fail("SessionToken is not a string");
  }
  let expiresAt: number | null = null;
  if (Expiration !== undefined && Expiration !== null) {
    expiresAt = typeof Expiration === "string" ? Date.parse(Expiration) : Number.NaN;
    if (Number.isNaN(expiresAt)) return fail("Expiration is not a date");
  }
  return {
    credentials: {
      accessKeyId: AccessKeyId,
      secretAccessKey: SecretAccessKey,
      ...(SessionToken ? { sessionToken: SessionToken } : {}),
    },
    expiresAt,
  };
}

/**
 * Whether credentials that expire at `expiresAt` must be fetched again at `now`: when they expire
 * within {@link AWS_CLI_REFRESH_MARGIN_MS}, or already have. Null (no Expiration) never does. Pure.
 */
export function credentialsNeedRefresh(expiresAt: number | null, now: number): boolean {
  if (expiresAt === null) return false;
  return expiresAt - now <= AWS_CLI_REFRESH_MARGIN_MS;
}

/**
 * A refreshing source backed by the aws CLI: the first call runs {@link AWS_CLI_CREDENTIALS_COMMAND},
 * and later calls return the cached result until it is within the refresh margin of its
 * Expiration, then run the command again. Concurrent calls share one run. The command runs with
 * `env` laid over this process's environment and without any `AWS_*` credential variable, so the
 * CLI answers from its own login session (and refreshes it) rather than echoing the environment.
 * A failing or unparsable run throws an error naming the command and `aws login`; no secret is
 * printed.
 */
export function awsCliCredentialProvider(
  options: { env?: Record<string, string | undefined> } = {},
): () => Promise<S3Credentials> {
  let cached: ExpiringS3Credentials | null = null;
  let inFlight: Promise<S3Credentials> | null = null;
  const env = Object.fromEntries(
    Object.entries(options.env ?? {}).filter((e): e is [string, string] => e[1] !== undefined),
  );

  async function fetchFresh(): Promise<S3Credentials> {
    const run = await runCommand([...AWS_CLI_CREDENTIALS_COMMAND], {
      env,
      unsetEnv: [...AWS_ENV_CREDENTIAL_NAMES],
      sensitiveOutput: true,
    }).catch((err: unknown) => {
      throw new Error(
        `Could not run \`${commandText()}\` (${err instanceof Error ? err.message : String(err)}); the aws CLI is needed when AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are not set. ${loginHint()}`,
      );
    });
    if (run.exitCode !== 0) {
      // stderr is the CLI's explanation (an expired login, no profile); stdout is never quoted.
      const said = redactCredentials(run.stderr.trim(), credentialValues(env)).slice(
        0,
        STDERR_QUOTE_MAX,
      );
      throw new Error(
        `\`${commandText()}\` failed (exit ${run.exitCode}${said ? `: ${said}` : ""}). ${loginHint()}`,
      );
    }
    cached = parseProcessCredentials(run.stdout);
    return cached.credentials;
  }

  return async () => {
    if (cached && !credentialsNeedRefresh(cached.expiresAt, Date.now())) {
      return cached.credentials;
    }
    if (!inFlight) {
      inFlight = fetchFresh().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };
}

/**
 * The credential source an operator-run import uses, from `env` (default this process's):
 * both `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` set means those, with `AWS_SESSION_TOKEN`
 * when present, exactly as before (CI); both absent means {@link awsCliCredentialProvider}; one
 * without the other is a misconfiguration and throws.
 */
export function importS3CredentialSource(
  env: Record<string, string | undefined> = process.env,
): S3CredentialSource {
  const accessKeyId = env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY;
  if (accessKeyId && secretAccessKey) {
    return { accessKeyId, secretAccessKey, sessionToken: env.AWS_SESSION_TOKEN };
  }
  if (accessKeyId || secretAccessKey) {
    throw new Error(
      "Only one of AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY is set in the environment; set both, or neither to use the aws CLI's login session (`aws login`).",
    );
  }
  return awsCliCredentialProvider({ env });
}
