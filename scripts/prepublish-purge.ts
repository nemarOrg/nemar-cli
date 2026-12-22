#!/usr/bin/env bun
/**
 * End the grace period of ONE promoted dataset early (ADR 0194, #3323): remove every version and every delete
 * marker under `prepublish/<id>/`, for good. A scrub needs it, because a staged copy, or a version of one
 * under a delete marker, still holds the bytes the scrub replaces. In any other case leave it to the daily
 * job (`backend/src/services/staged-cleanup.ts`), which waits 14 days and keeps the versions 30 days more.
 *
 * THE OWNER RUNS IT, with the role `nemar-ops-cleanup`: the Worker may not delete a version. No agent does.
 * `.context/sts-policy-canary-runbook.md`, section 14, has the steps.
 *
 * It asks what the daily job asks, by the same code (`backend/src/services/staged-copy.ts`), but for the 14
 * days: the row is `public`, the promotion finished, the look for late files is done and kept nothing,
 * origin's git-annex branch names the public root, and every staged file has a public one that answers for
 * it. ONE THAT HAS NONE REFUSES THE WHOLE RUN; nothing is deleted then.
 *
 * What is deleted is the list of versions made BEFORE the files were checked, by version id. So a file that
 * arrives meanwhile is not in it, and stays. Nothing here is ever locked, and no lock is bypassed. It is done
 * only when a listing of versions shows none.
 *
 * Without --execute it reads and deletes nothing.
 */

import { join } from "node:path";
import { parseArgs } from "node:util";
import { recordPublicPlace } from "../backend/src/services/annex-repoint.js";
import type { S3Io } from "../backend/src/services/s3-object-copy.js";
import {
  type PromotedRoots,
  type Standing,
  finishedAtMs,
  promotedDataset,
  recordedPlace,
  stagedPage,
  standingSql,
  whyKept,
  whyNotDeletable,
} from "../backend/src/services/staged-copy.js";
import { assertUnderStagedRoot, promotionRoots } from "../shared/storage-location.js";
import { parseWranglerJson } from "./lib/wrangler-json.js";
import {
  type CredentialSource,
  DATASET_ID,
  DEFAULT_TIMEOUT_MS,
  EXIT,
  type S3Ctx,
  TempArea,
  cliCredentialSource,
  countWords,
  createAwsRunner,
  deleteVersions,
  formatWordCounts,
  hasAnyVersion,
  installSignalCleanup,
  listPrefixVersions,
  requireAwsCliVersion,
  runPool,
} from "./scrub/s3/s3-lib.js";
import { bucketBaseUrl, testEndpointProblem } from "./sts-policy-canary.js";

const BACKEND = join(import.meta.dir, "..", "backend");
const REGION = "us-east-2";
/** Requests to S3 under way at once while files are checked. */
const IN_FLIGHT = 8;
/** Kept files named on the terminal. */
const NAMED = 50;

/** A bucket and the database that says what is in it. Chosen together, so one is never read for the other. */
const PLACES = {
  production: { bucket: "nemar", database: ["nemar-db"] },
  dev: { bucket: "nemar-dev", database: ["nemar-db-dev", "--env", "dev"] },
} as const;

/** The run stops here on purpose, and nothing was deleted. */
class Refused extends Error {}

const HELP = `Usage: bun run scripts/prepublish-purge.ts <dataset id> [--dev] [--execute]

Ends the grace period of one published dataset early: removes every version and delete marker under
prepublish/<id>/, once every file there has a public one that answers for it. Without --execute it
only reads, and says what it would delete. --dev works on the dev bucket and the dev database.
Credentials: the role nemar-ops-cleanup, as the aws command finds it. Also needed: cfman (to read the
database) and gh, signed in. Runbook: .context/sts-policy-canary-runbook.md, section 14.`;

interface Options {
  id: string;
  place: (typeof PLACES)[keyof typeof PLACES];
  execute: boolean;
  testEndpoint: string | undefined;
}

async function outputOf(what: string, cmd: string[], cwd?: string): Promise<string> {
  let proc: Bun.Subprocess<"ignore", "pipe", "inherit">;
  try {
    proc = Bun.spawn({ cmd, cwd, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  } catch {
    throw new Error(`${what}: ${cmd[0]} could not be started`);
  }
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`${what}: ${cmd[0]} ended with ${code}`);
  return out;
}

/** The dataset's row and its promotion's, read now. No row is null; an answer that is not one throws. */
async function readStanding({ id, place }: Options): Promise<Standing | null> {
  const what = "reading the dataset's row";
  const out = await outputOf(
    what,
    // biome-ignore format: one command
    ["bunx", "cfman", "wrangler", "--account", "sccn", "d1", "execute", ...place.database, "--remote",
      "--json", "--command", standingSql(`'${id}'`), "-c", "wrangler-sccn.toml"],
    BACKEND,
  );
  const results = parseWranglerJson(out)?.[0]?.results;
  if (!Array.isArray(results) || results.length > 1) throw new Error(`${what}: no usable answer`);
  return (results[0] as Standing | undefined) ?? null;
}

const describeError = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function purge(options: Options, ctx: S3Ctx, credentials: CredentialSource): Promise<number> {
  const { id, place, execute, testEndpoint } = options;
  const roots: PromotedRoots = promotionRoots(id);
  /** Made anew for each page: the credentials of a role end after an hour or so. */
  const s3 = async (): Promise<S3Io> => {
    const env = await credentials.env();
    return {
      options: {
        bucket: place.bucket,
        region: REGION,
        accessKeyId: env.AWS_ACCESS_KEY_ID as string,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY as string,
        ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
        ...(testEndpoint ? { endpointUrl: bucketBaseUrl(place.bucket, REGION, testEndpoint) } : {}),
      },
      onRequest: () => {},
    };
  };
  const token = (await outputOf("asking gh for its token", ["gh", "auth", "token"])).trim();

  /** The dataset's own conditions, as they are now. */
  const assertDeletable = async (): Promise<Standing> => {
    const standing = await readStanding(options);
    const why = whyNotDeletable(standing, true);
    if (why !== null || standing === null) throw new Refused(`${id}: ${why}`);
    const repo = standing.github_repo?.split("/")[1];
    if (!repo) throw new Error("the dataset's row names no repository");
    const dataset = await promotedDataset(await s3(), roots, id);
    if ((await recordedPlace(repo, token, dataset)) === "staged") {
      if (!execute) {
        throw new Refused(
          `${id}: origin's git-annex branch names the staged place again. With --execute the public one is recorded there, and nothing is deleted in that run`,
        );
      }
      await recordPublicPlace(repo, token, dataset);
      throw new Refused(
        `${id}: origin's git-annex branch named the staged place again. The public one is recorded there now; start this again`,
      );
    }
    return standing;
  };

  const finishedAt = finishedAtMs(await assertDeletable());
  console.log(
    `${id}: published, its promotion finished, and its clones are sent to ${roots.destination}`,
  );

  // First of all, so that whatever comes later is not in it.
  const versions = await listPrefixVersions(ctx, roots.source);
  if (versions.length === 0) {
    console.log(`Nothing is left under ${roots.source}: no version and no delete marker.`);
    return 0;
  }

  const seen = new Set<string>();
  const kept: Array<{ key: string; because: string }> = [];
  for (let after: string | null = null; ; ) {
    const io = await s3();
    const page = await stagedPage(io, roots, after);
    const verdicts = await runPool(page.objects, IN_FLIGHT, (file) =>
      whyKept(io, roots, finishedAt, file, page.counterparts.get(file.key)),
    );
    page.objects.forEach((file, i) => {
      seen.add(file.key);
      const because = verdicts[i];
      if (because !== null) kept.push({ key: file.key, because: because ?? "not checked" });
    });
    after = page.objects.at(-1)?.key ?? null;
    if (!page.more) break;
  }
  // A version that was current in the first listing and not in the second was deleted or hidden between.
  for (const { key, kind, isLatest } of versions) {
    if (kind === "version" && isLatest && !seen.has(key))
      kept.push({ key, because: "not checked" });
  }
  if (kept.length > 0) {
    for (const { key, because } of kept.slice(0, NAMED)) console.log(`  ${because}: ${key}`);
    if (kept.length > NAMED) console.log(`  and ${kept.length - NAMED} more`);
    throw new Refused(
      `${kept.length} staged file(s) have no public one that answers for them (section 13 of the runbook says how each is settled)`,
    );
  }

  const markers = versions.filter((v) => v.kind === "marker").length;
  const bytes = versions.reduce((sum, v) => sum + (v.size ?? 0), 0);
  console.log(
    `${seen.size} staged file(s), each with a public one that answers for it. Under ${roots.source}: ${versions.length - markers} version(s), ${bytes} bytes, and ${markers} delete marker(s).`,
  );
  if (!execute) {
    console.log("Dry run: nothing was deleted. With --execute all of these are removed for good.");
    return 0;
  }

  // Once more: checking many files takes a while.
  await assertDeletable();
  const refs = versions.map(({ key, versionId }) => {
    assertUnderStagedRoot(roots.source, key);
    return { key, versionId };
  });
  const failed = await deleteVersions(ctx, refs, false, 4, ({ done, total }) =>
    console.log(`  ${done} of ${total}`),
  );
  if (failed.length > 0) {
    console.error(`Not deleted: ${formatWordCounts(countWords(failed))}`);
  }
  if (await hasAnyVersion(ctx, roots.source)) {
    console.error(
      `NOT DONE: a version or a delete marker is still under ${roots.source}. Start this again; it checks everything anew.`,
    );
    return EXIT.remainder;
  }
  console.log(`Done: nothing is left under ${roots.source}, no version and no delete marker.`);
  return 0;
}

/** The environment of the `aws` children: none of the operator's own endpoints, so that what is deleted is in the bucket that was checked. */
function awsEnvironment(testEndpoint: string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !name.startsWith("AWS_ENDPOINT_URL")) env[name] = value;
  }
  if (testEndpoint === undefined) env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = "true";
  return env;
}

/** The keys in the environment, or what `aws configure export-credentials` says, which has to be short-lived. */
function credentialSource(): CredentialSource {
  const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN } = process.env;
  if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) return cliCredentialSource();
  const env = {
    AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY,
    ...(AWS_SESSION_TOKEN ? { AWS_SESSION_TOKEN } : {}),
  };
  return { env: async () => env };
}

/** The seams of the tests: both or none, and both on loopback, so a test's run cannot reach the real ones. */
function testSeams(): { s3: string | undefined; problem: string | null } {
  const s3 = process.env.NEMAR_TEST_S3_ENDPOINT;
  const github = process.env.NEMAR_TEST_GITHUB_API;
  if (!s3 && !github) return { s3: undefined, problem: null };
  if (!s3 || !github || testEndpointProblem(s3) || testEndpointProblem(github)) {
    return {
      s3: undefined,
      problem:
        "NEMAR_TEST_S3_ENDPOINT and NEMAR_TEST_GITHUB_API are for the tests: both have to be http://127.0.0.1:<port>, or neither set",
    };
  }
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = github;
  return { s3, problem: null };
}

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse();
  } catch (err) {
    console.error(describeError(err));
    return EXIT.usage;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  const [id, ...rest] = positionals;
  if (id === undefined || rest.length > 0 || !DATASET_ID.test(id)) {
    console.error(`One dataset id is needed.\n\n${HELP}`);
    return EXIT.usage;
  }
  const seams = testSeams();
  if (seams.problem) {
    console.error(seams.problem);
    return EXIT.usage;
  }
  const place = values.dev ? PLACES.dev : PLACES.production;
  console.log(
    `Staged copy of ${id} in ${seams.s3 ? "a test's stand-in for " : ""}${place.bucket}${values.execute ? "" : " (dry run)"}`,
  );
  installSignalCleanup("prepublish-purge");
  const tmp = await TempArea.create();
  try {
    await requireAwsCliVersion();
    const credentials = credentialSource();
    const aws = createAwsRunner({
      region: REGION,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      credentials,
      env: awsEnvironment(seams.s3),
      ...(seams.s3 ? { endpointUrl: seams.s3 } : {}),
    });
    const options = { id, place, execute: values.execute, testEndpoint: seams.s3 };
    return await purge(options, { aws, bucket: place.bucket, tmp }, credentials);
  } catch (err) {
    if (err instanceof Refused) {
      console.error(`Refused, and nothing was deleted. ${err.message}.`);
      return EXIT.refused;
    }
    console.error(`Stopped: ${describeError(err)}.`);
    return EXIT.failed;
  } finally {
    await tmp.dispose();
  }
}

const parse = () =>
  parseArgs({
    allowPositionals: true,
    options: {
      dev: { type: "boolean", default: false },
      execute: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

if (import.meta.main) process.exit(await main());
