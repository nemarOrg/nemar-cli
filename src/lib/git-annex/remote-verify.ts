/**
 * Vouching for special remotes git-annex has not verified (#2675).
 *
 * git-annex 10.20261113 and later marks a special remote that another repository set up as
 * unverified when this repository enables it: `remote.<name>.annex-verified` is `manual` after
 * `git annex enableremote` and `automatic` after autoenable during `git annex init`. While any
 * remote is unverified, the pre-push hook refuses every `git push` ("Push prevented due to an
 * unverified special remote") and git-annex refuses transfers to or from that remote, until
 * `git annex verifyremote` vouches for it. A remote this repository initialized is recorded as
 * `verified`; one enabled before the gate existed has no value and is not gated. Older git-annex
 * (the CI runners' 10.20251029) sets no value at all, so everything here is a no-op there.
 *
 * NEMAR vouches for a remote only when it is the one NEMAR expects under that name (the rule
 * #2674 set for a resumed exemplar's dev remote): exactly one uuid is named for it in every
 * git-annex branch this clone holds (its own and each remote-tracking one, so the configuration a
 * remote repository recorded before this clone's `enableremote` rewrote it is checked too), that
 * uuid is the enabled one, its recorded fields are exactly the expected ones (git-annex's
 * location-neutral S3 defaults accepted only at their default values), and, for an S3 remote,
 * the bucket prefix's annex-uuid marker names that uuid. Anything else is refused, naming the
 * remote and the mismatch, and nothing is verified.
 */

import { runCommand } from "./run-command.js";
import {
  type S3RemoteConfig,
  buildS3RemoteArgs,
  readBucketAnnexUuid,
  uuidsNamedInRemoteLog,
} from "./s3-remote.js";

/**
 * The configuration fields the git-annex branch's `remote.log` currently records for `uuid` (its
 * line with the latest timestamp), or null when it records none. Pure, for the test.
 */
export function remoteLogFields(remoteLog: string, uuid: string): Map<string, string> | null {
  let latest: { at: number; fields: Map<string, string> } | null = null;
  for (const line of remoteLog.split("\n")) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens[0] !== uuid || tokens.length < 2) continue;
    const fields = new Map<string, string>();
    for (const token of tokens.slice(1)) {
      const eq = token.indexOf("=");
      if (eq > 0) fields.set(token.slice(0, eq), token.slice(eq + 1));
    }
    const at = Number.parseFloat((fields.get("timestamp") ?? "").replace(/s$/, ""));
    const stamp = Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
    if (!latest || stamp >= latest.at) latest = { at: stamp, fields };
  }
  return latest?.fields ?? null;
}

/**
 * The configuration fields `configureS3Remote` passes for `config`, as `remote.log` records them:
 * what an S3 remote NEMAR configured must carry, exactly. Pure.
 */
export function s3RemoteFields(config: S3RemoteConfig): Record<string, string> {
  return Object.fromEntries(
    buildS3RemoteArgs(config).map((arg) => {
      const eq = arg.indexOf("=");
      return [arg.slice(0, eq), arg.slice(eq + 1)];
    }),
  );
}

/** Fields git-annex keeps on every `remote.log` line that are bookkeeping, not configuration. */
const REMOTE_LOG_BOOKKEEPING = new Set(["name", "timestamp"]);

/**
 * Fields git-annex may record on an S3 remote's line that configure never passes, each accepted only
 * at a value that names no other location or storage. `initremote type=S3` with exactly
 * `buildS3RemoteArgs`' parameters recorded `storageclass=STANDARD` beside them (measured with
 * git-annex 10.20261113 against the local S3 stand-in; test/exemplar-prepare-retry.test.ts keeps
 * it measured). `host` and `port` are git-annex's endpoint defaults, accepted absent or at AWS's own
 * values, because a recorded line may carry them: any other host or port is another location, the
 * evil-host case. Nothing else is accepted. A default git-annex 10.20251029 (the CI runners) writes
 * and this list lacks makes a check refuse, naming the field, which fails safe: add it here,
 * pinned to its default, once measured.
 */
const S3_LOCATION_NEUTRAL_DEFAULTS: Readonly<Record<string, readonly string[]>> = {
  storageclass: ["STANDARD"],
  host: ["s3.amazonaws.com"],
  port: ["80", "443"],
};

/**
 * What a git-annex branch's `remote.log` records for the remote `name`, against `expect`: `uuid`
 * null when it records no remote of that name, the one uuid it records when that uuid's current
 * configuration is `expect` (every field of `expect` with the same value and no other
 * configuration field, a `chunk=` or a different `host` making it another remote, save git-annex's
 * own S3 defaults at their default values, {@link S3_LOCATION_NEUTRAL_DEFAULTS}), and otherwise a
 * `problem` naming the difference, two uuids of the name included. The problem reads after "the
 * git-annex branch". Pure.
 */
export function checkRecordedRemote(
  remoteLog: string,
  name: string,
  expect: Record<string, string>,
): { uuid: string | null } | { problem: string } {
  const uuids = uuidsNamedInRemoteLog(remoteLog, name);
  if (uuids.length === 0) return { uuid: null };
  if (uuids.length > 1)
    return { problem: `names ${uuids.length} remotes ${name} (${uuids.join(", ")})` };
  const uuid = uuids[0] as string;
  const fields = remoteLogFields(remoteLog, uuid);
  if (!fields) return { problem: `records no configuration for ${name} (${uuid})` };
  const differences: string[] = [];
  for (const [key, value] of Object.entries(expect)) {
    if (fields.get(key) !== value) {
      differences.push(`${key} is ${fields.get(key) ?? "unset"}, expected ${value}`);
    }
  }
  for (const [key, value] of fields) {
    if (key in expect || REMOTE_LOG_BOOKKEEPING.has(key)) continue;
    const neutral = expect.type === "S3" ? S3_LOCATION_NEUTRAL_DEFAULTS[key] : undefined;
    if (!neutral?.includes(value)) differences.push(`${key}=${value} is not expected`);
  }
  if (differences.length > 0) {
    return { problem: `records ${name} (${uuid}) as another remote: ${differences.join("; ")}` };
  }
  return { uuid };
}

/** What NEMAR expects of one special remote it may vouch for. */
export interface ExpectedRemote {
  /** Every configuration field the remote's `remote.log` line must record, exactly. */
  fields: Record<string, string>;
  /** The uuid the remote must be, when the caller checked one before enabling it. */
  uuid?: string;
  /**
   * For an S3 remote: where its annex-uuid marker is, which must name the enabled uuid. `env` is
   * added to the aws CLI's environment (the credentials; a test's stand-in endpoint).
   */
  bucket?: { bucket: string; prefix: string; region: string; env?: Record<string, string> };
}

/** The remotes NEMAR expects, by name. A remote absent from it is never vouched for. */
export type ExpectedRemotes = Readonly<Record<string, ExpectedRemote>>;

/** What NEMAR expects of the S3 remote `configureS3Remote` sets up for `config`. */
export function expectedS3Remote(
  config: S3RemoteConfig,
  env?: Record<string, string>,
): ExpectedRemote {
  return {
    fields: s3RemoteFields(config),
    bucket: {
      bucket: config.bucket,
      prefix: config.prefix,
      region: config.region,
      ...(env ? { env } : {}),
    },
  };
}

/**
 * The special remotes enabled here that git-annex has not verified, with the state it records
 * (`manual`, `automatic`, ...). Empty on a git-annex without the gate.
 */
export async function unverifiedSpecialRemotes(
  path: string,
): Promise<Array<{ name: string; state: string }>> {
  const listed = await runCommand(
    ["git", "config", "--get-regexp", "^remote\\..+\\.annex-verified$"],
    { cwd: path },
  );
  // 1: no such key, the ordinary answer.
  if (listed.exitCode === 1 && listed.stdout.trim() === "") return [];
  if (listed.exitCode !== 0) {
    throw new Error(
      `Could not read which special remotes git-annex verified: ${listed.stderr.trim()}`,
    );
  }
  const found: Array<{ name: string; state: string }> = [];
  for (const line of listed.stdout.split("\n")) {
    const match = /^remote\.(.+)\.annex-verified\s+(.*)$/.exec(line.trim());
    if (!match) continue;
    const state = (match[2] as string).trim();
    if (state !== "verified") found.push({ name: match[1] as string, state });
  }
  return found;
}

/** The git-annex branches this clone holds: its own, then each remote-tracking one. */
async function annexBranchRefs(path: string): Promise<string[]> {
  const listed = await runCommand(
    [
      "git",
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads/git-annex",
      "refs/remotes/*/git-annex",
    ],
    { cwd: path },
  );
  if (listed.exitCode !== 0) {
    throw new Error(`Could not list the git-annex branches: ${listed.stderr.trim()}`);
  }
  return listed.stdout
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean);
}

/** `remote.log` on `ref`, empty when the branch has none. */
async function remoteLogAt(path: string, ref: string): Promise<string> {
  const listed = await runCommand(["git", "ls-tree", "--name-only", ref, "--", "remote.log"], {
    cwd: path,
  });
  if (listed.exitCode !== 0) {
    throw new Error(`Could not read ${ref}: ${listed.stderr.trim()}`);
  }
  if (listed.stdout.trim() === "") return "";
  const shown = await runCommand(["git", "cat-file", "blob", `${ref}:remote.log`], { cwd: path });
  if (shown.exitCode !== 0) {
    throw new Error(`Could not read ${ref}:remote.log: ${shown.stderr.trim()}`);
  }
  return shown.stdout;
}

/** How a ref is named in a message. */
function refLabel(ref: string): string {
  if (ref === "refs/heads/git-annex") return "this clone's git-annex branch";
  const remote = /^refs\/remotes\/(.+)\/git-annex$/.exec(ref)?.[1];
  return remote ? `${remote}'s git-annex branch` : ref;
}

/**
 * Why `name` (state `state`, enabled as `enabled`) is not the remote `expect` describes, or null
 * when it is.
 */
async function mismatch(
  path: string,
  name: string,
  expect: ExpectedRemote | undefined,
): Promise<string | null> {
  if (!expect) return "NEMAR expects no special remote of that name here";
  const enabled = (
    await runCommand(["git", "config", "--get", `remote.${name}.annex-uuid`], { cwd: path })
  ).stdout.trim();
  if (!enabled) return "it has no uuid in this clone's git config";
  if (expect.uuid !== undefined && enabled !== expect.uuid) {
    return `it is enabled as ${enabled}, not ${expect.uuid}, the remote checked before it was enabled`;
  }
  let recordedHere = false;
  for (const ref of await annexBranchRefs(path)) {
    const checked = checkRecordedRemote(await remoteLogAt(path, ref), name, expect.fields);
    if ("problem" in checked) return `${refLabel(ref)} ${checked.problem}`;
    if (checked.uuid === null) continue;
    if (checked.uuid !== enabled) {
      return `${refLabel(ref)} names ${name} ${checked.uuid}, but ${enabled} is enabled`;
    }
    if (ref === "refs/heads/git-annex") recordedHere = true;
  }
  if (!recordedHere) return "this clone's git-annex branch records no remote of that name";
  if (expect.bucket) {
    const { bucket, prefix, region, env } = expect.bucket;
    const marker = `s3://${bucket}/${prefix.replace(/\/$/, "")}/annex-uuid`;
    const read = await readBucketAnnexUuid({ bucket, prefix, region, env });
    if ("error" in read) return `${marker} could not be read (${read.error})`;
    if (read.uuid !== enabled) return `${marker} names ${read.uuid ?? "no remote"}, not ${enabled}`;
  }
  return null;
}

/**
 * Run `git annex verifyremote <name>` and confirm it with the nonce it prints, so git-annex lets
 * pushes and transfers through again. Only for a remote {@link verifyExpectedRemotes} matched.
 */
async function vouchFor(path: string, name: string): Promise<void> {
  const asked = await runCommand(["git", "annex", "verifyremote", name], { cwd: path });
  const nonce = /--safe (\d+)/.exec(`${asked.stdout}\n${asked.stderr}`)?.[1];
  if (!nonce) {
    throw new Error(
      `git annex verifyremote ${name} did not offer a confirmation (${asked.stderr.trim() || asked.stdout.trim()})`,
    );
  }
  const safe = await runCommand(["git", "annex", "verifyremote", name, "--safe", nonce], {
    cwd: path,
  });
  if (safe.exitCode !== 0) {
    throw new Error(`git annex verifyremote ${name} --safe failed: ${safe.stderr.trim()}`);
  }
}

/**
 * Before a push or a transfer: vouch for each special remote git-annex has not verified when it is
 * the remote `expected` names (the rule in this module's comment), and otherwise refuse, naming the
 * remote and the mismatch, with nothing verified. A no-op when no remote is unverified, which is
 * always the case on a git-annex without the gate. Every remote is checked before any is vouched
 * for, so a refusal verifies none.
 */
export async function verifyExpectedRemotes(
  path: string,
  expected: ExpectedRemotes = {},
): Promise<{ ok: true; verified: string[] } | { ok: false; error: string }> {
  try {
    const unverified = await unverifiedSpecialRemotes(path);
    for (const { name, state } of unverified) {
      const problem = await mismatch(path, name, expected[name]);
      if (problem) {
        return {
          ok: false,
          error: `git-annex has not verified the special remote ${name} (${state}), and NEMAR did not vouch for it: ${problem}. It was not verified; nothing was pushed.`,
        };
      }
    }
    for (const { name } of unverified) await vouchFor(path, name);
    return { ok: true, verified: unverified.map((r) => r.name) };
  } catch (err) {
    return {
      ok: false,
      error: `Could not check the special remotes git-annex has not verified (${err instanceof Error ? err.message : String(err)}); nothing was pushed.`,
    };
  }
}

/**
 * Disable a special remote in this clone (its git config only; the git-annex branch keeps its
 * record), for one a caller enabled to read from and no longer needs. git-annex's own advice for
 * an unverified remote one will not vouch for: while it is enabled, every push is refused.
 */
export async function disableSpecialRemote(path: string, name: string): Promise<void> {
  const configured = await runCommand(["git", "config", "--get", `remote.${name}.annex-uuid`], {
    cwd: path,
  });
  if (configured.exitCode !== 0 || configured.stdout.trim() === "") return;
  const removed = await runCommand(["git", "remote", "remove", name], { cwd: path });
  if (removed.exitCode !== 0) {
    throw new Error(`Could not disable the special remote ${name}: ${removed.stderr.trim()}`);
  }
}
