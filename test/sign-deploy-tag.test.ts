/**
 * The deploy-tag signer, run for real (ADR 0166, which amends ADR 0154).
 *
 * `scripts/ci/sign-deploy-tag.sh` runs in bash against a local bare repository standing in for
 * origin, with real `git`, real `ssh-keygen` keys made for this run and real SSH signatures.
 * Nothing about signing, verifying or pushing is stood in for. The environment is built from
 * nothing: only the script's declared variables, PATH and HOME.
 *
 * The second half reads `.github/workflows/sign-deploy-tag.yml` as parsed YAML and pins what
 * keeps the key where it belongs: the environment, the one step that is handed the secret, the
 * trigger, the permissions and the cleanup.
 *
 * CI TIER: process. It spawns bash, git, jq and ssh-keygen, and reaches no network.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";

const ROOT = new URL("..", import.meta.url).pathname;
const SCRIPT = join(ROOT, "scripts/ci/sign-deploy-tag.sh");

let dir: string;
let keys: string;

function baseEnv(): Record<string, string> {
  const toolDirs = ["git", "jq", "bash", "ssh-keygen"].map((t) => {
    const p = Bun.which(t);
    if (!p) throw new Error(`${t} is not on PATH`);
    return dirname(p);
  });
  return {
    PATH: [...new Set([...toolDirs, "/usr/bin", "/bin"])].join(":"),
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.test",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.test",
  };
}

function sh(args: string[], cwd?: string): string {
  const r = Bun.spawnSync(args, { cwd, env: baseEnv() });
  if (r.exitCode !== 0) throw new Error(`${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

function makeKey(name: string): { file: string; pub: string } {
  const file = join(keys, name);
  sh(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name, "-f", file]);
  return { file, pub: readFileSync(`${file}.pub`, "utf8").trim() };
}

interface Release {
  origin: string;
  work: string;
  /** The release merge on main: package.json still says X.Y.Z-devN. */
  merge: string;
  /** The bot's strip commit, which the release tag names. */
  strip: string;
}

/**
 * An origin shaped like a release: a merge commit at `<version>-dev4`, the strip commit at
 * `<version>`, and auto-tag's annotated, unsigned `v<version>` on the strip commit. Returns a
 * fresh clone of it, the checkout the workflow would hold.
 */
function release(
  name: string,
  version: string,
  opts: { tag?: boolean; later?: boolean } = {},
): Release {
  const origin = join(dir, name, "origin.git");
  const seed = join(dir, name, "seed");
  const work = join(dir, name, "work");
  mkdirSync(seed, { recursive: true });
  sh(["git", "init", "-q", "--bare", "-b", "main", origin]);
  sh(["git", "init", "-q", "-b", "main", seed]);
  const commit = (v: string, msg: string): string => {
    writeFileSync(
      join(seed, "package.json"),
      `${JSON.stringify({ name: "nemar-cli", version: v })}\n`,
    );
    sh(["git", "add", "-A"], seed);
    sh(["git", "commit", "-q", "-m", msg], seed);
    return sh(["git", "rev-parse", "HEAD"], seed);
  };
  commit("0.0.1", "an earlier release");
  const merge = commit(`${version}-dev4`, "release merge");
  const strip = commit(version, `chore: bump version to ${version}`);
  if (opts.tag !== false)
    sh(["git", "tag", "-a", `v${version}`, strip, "-m", `Release v${version}`], seed);
  if (opts.later) {
    // main moved on after the release (a hotfix merged, the version not yet changed).
    writeFileSync(join(seed, "later.txt"), "merged after the release\n");
    sh(["git", "add", "-A"], seed);
    sh(["git", "commit", "-q", "-m", "merged after the release"], seed);
  }
  sh(["git", "push", "-q", origin, "main", "--tags"], seed);
  sh(["git", "clone", "-q", origin, work]);
  return { origin, work, merge, strip };
}

function run(
  rel: Release,
  env: { HEAD_SHA?: string; SIGNING_KEY_FILE?: string; DEPLOY_SIGNING_PUBKEY?: string },
): { code: number; out: string } {
  const r = Bun.spawnSync(["bash", SCRIPT], { cwd: rel.work, env: { ...baseEnv(), ...env } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

const refs = (rel: Release): string =>
  sh(["git", "for-each-ref", "--format=%(refname) %(objectname)"], rel.origin);
const deployTags = (rel: Release): string[] =>
  sh(["git", "for-each-ref", "--format=%(refname)", "refs/tags/deploy"], rel.origin)
    .split("\n")
    .filter(Boolean);

/** Verify origin's tag the way the host does: against an anchor that lists `pub`. */
function verifies(rel: Release, tag: string, pub: string): boolean {
  const anchor = join(dirname(rel.origin), "anchor");
  writeFileSync(anchor, `someone ${pub}\n`);
  const r = Bun.spawnSync(
    [
      "git",
      "-C",
      rel.origin,
      "-c",
      "gpg.format=ssh",
      "-c",
      `gpg.ssh.allowedSignersFile=${anchor}`,
      "verify-tag",
      tag,
    ],
    { env: baseEnv() },
  );
  return r.exitCode === 0;
}

let ci: { file: string; pub: string };
let other: { file: string; pub: string };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sign-deploy-tag-"));
  keys = join(dir, "keys");
  mkdirSync(keys);
  ci = makeKey("ci");
  other = makeKey("other");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("no key configured: green, and nothing changes", () => {
  test.each([
    ["no key file path", () => ({})],
    ["a key file that does not exist", () => ({ SIGNING_KEY_FILE: join(dir, "absent-key") })],
    [
      "an empty key file",
      () => {
        const empty = join(dir, "empty-key");
        writeFileSync(empty, "");
        return { SIGNING_KEY_FILE: empty };
      },
    ],
  ])("%s", (_name, env) => {
    const rel = release(`unconfigured-${_name.replaceAll(" ", "-")}`, "1.2.3");
    const before = refs(rel);
    // Even with nothing else usable: the unconfigured case is decided first.
    const r = run(rel, { ...env(), HEAD_SHA: "not-a-sha" });
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "::notice::No signing key configured; the owner signs the deploy tag by hand",
    );
    expect(refs(rel)).toBe(before);
  });
});

describe("a configured key signs the release's deploy tag", () => {
  test("the tag is on the release tag's commit, verifies, and is the only ref pushed", () => {
    // main has moved past the release: the tag must sit on the release, not on main's head.
    const rel = release("happy", "1.2.3", { later: true });
    expect(sh(["git", "rev-parse", "main"], rel.origin)).not.toBe(rel.strip);
    const before = refs(rel);
    const r = run(rel, {
      HEAD_SHA: rel.merge,
      SIGNING_KEY_FILE: ci.file,
      DEPLOY_SIGNING_PUBKEY: ci.pub,
    });
    expect(r.out).toContain("::notice::Signed and pushed deploy/v1.2.3");
    expect(r.code).toBe(0);

    expect(sh(["git", "rev-parse", "deploy/v1.2.3^{commit}"], rel.origin)).toBe(rel.strip);
    expect(sh(["git", "cat-file", "-t", "refs/tags/deploy/v1.2.3"], rel.origin)).toBe("tag");
    const body = sh(["git", "cat-file", "tag", "refs/tags/deploy/v1.2.3"], rel.origin);
    expect(body).toContain("\ntag deploy/v1.2.3\n");
    expect(body).toContain("\ntype commit\n");
    expect(body).toContain("\n\nprocessing host deploy v1.2.3\n");
    expect(body).toContain("-----BEGIN SSH SIGNATURE-----");
    expect(verifies(rel, "deploy/v1.2.3", ci.pub)).toBe(true);
    // The control: the same tag does not verify against an anchor that lists another key.
    expect(verifies(rel, "deploy/v1.2.3", other.pub)).toBe(false);

    const added = refs(rel)
      .split("\n")
      .filter((l) => !before.split("\n").includes(l));
    expect(added.map((l) => l.split(" ")[0])).toEqual(["refs/tags/deploy/v1.2.3"]);
    // Every ref that was there is unchanged.
    for (const line of before.split("\n")) expect(refs(rel)).toContain(line);
  });

  test("the strip commit's own run finds the same release", () => {
    const rel = release("from-strip", "1.2.3");
    const r = run(rel, {
      HEAD_SHA: rel.strip,
      SIGNING_KEY_FILE: ci.file,
      DEPLOY_SIGNING_PUBKEY: ci.pub,
    });
    expect(r.code).toBe(0);
    expect(sh(["git", "rev-parse", "deploy/v1.2.3^{commit}"], rel.origin)).toBe(rel.strip);
  });

  test("the output never carries the private key", () => {
    const rel = release("no-leak", "1.2.3");
    const r = run(rel, {
      HEAD_SHA: rel.merge,
      SIGNING_KEY_FILE: ci.file,
      DEPLOY_SIGNING_PUBKEY: ci.pub,
    });
    expect(r.code).toBe(0);
    const secretLines = readFileSync(ci.file, "utf8")
      .split("\n")
      .filter((l) => l && !l.startsWith("-----"));
    expect(secretLines.length).toBeGreaterThan(0);
    for (const line of secretLines) expect(r.out).not.toContain(line);
    expect(r.out).not.toContain("PRIVATE KEY");
  });

  test("a tag already on origin is left exactly as it is", () => {
    const rel = release("rerun", "1.2.3");
    const env = { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: ci.pub };
    expect(run(rel, env).code).toBe(0);
    const after = refs(rel);
    const again = run(rel, env);
    expect(again.code).toBe(0);
    expect(again.out).toContain("::notice::deploy/v1.2.3 is already on origin; nothing to sign.");
    expect(refs(rel)).toBe(after);
  });

  test("an owner-signed tag already on origin is not replaced by the CI key's", () => {
    const rel = release("owner-first", "1.2.3");
    sh(
      [
        "git",
        "-c",
        "gpg.format=ssh",
        "-c",
        `user.signingkey=${other.file}`,
        "tag",
        "-s",
        "deploy/v1.2.3",
        "v1.2.3^{commit}",
        "-m",
        "processing host deploy v1.2.3",
      ],
      rel.origin,
    );
    const before = refs(rel);
    const r = run(rel, {
      HEAD_SHA: rel.merge,
      SIGNING_KEY_FILE: ci.file,
      DEPLOY_SIGNING_PUBKEY: ci.pub,
    });
    expect(r.code).toBe(0);
    expect(refs(rel)).toBe(before);
    expect(verifies(rel, "deploy/v1.2.3", other.pub)).toBe(true);
  });
});

describe("anything short of a verified tag pushes nothing", () => {
  function refused(
    name: string,
    rel: Release,
    env: Parameters<typeof run>[1],
    message: string,
  ): void {
    const before = refs(rel);
    const r = run(rel, env);
    expect(r.out).toContain(message);
    expect(r.out).toContain("::error::");
    expect(r.code).toBe(1);
    expect(refs(rel)).toBe(before);
    expect(deployTags(rel)).toEqual([]);
    // No signed tag is left in the checkout either, where a later push could carry it.
    expect(sh(["git", "tag", "-l", "deploy/*"], rel.work)).toBe("");
    expect(name).toBeTruthy();
  }

  test("the secret without the public key variable", () => {
    const rel = release("no-pubkey", "1.2.3");
    refused(
      "no-pubkey",
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file },
      "DEPLOY_SIGNING_PUBKEY variable is not",
    );
  });

  test("a public key that is not the secret's other half", () => {
    const rel = release("wrong-pubkey", "1.2.3");
    refused(
      "wrong-pubkey",
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: other.pub },
      "is not the public half of the DEPLOY_SIGNING_KEY secret",
    );
  });

  test.each([
    ["two lines", () => `${ci.pub}\nintruder ${other.pub}`],
    ["an allowed-signers line, not a key", () => `intruder ${other.pub}`],
    ["an option smuggled into the comment", () => `${ci.pub} cert-authority="yes"`],
    ["another key type", () => "ssh-rsa AAAAB3NzaC1yc2E="],
  ])("a public key variable that is %s", (name, value) => {
    const rel = release(`bad-pubkey-${name.replaceAll(/[^a-z]/g, "-")}`, "1.2.3");
    refused(
      name,
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: value() },
      "DEPLOY_SIGNING_PUBKEY is not one 'ssh-ed25519 <key>' line",
    );
  });

  test("a key file that is not a private key", () => {
    const rel = release("garbage-key", "1.2.3");
    const garbage = join(dir, "garbage-key-file");
    writeFileSync(garbage, "not a key\n", { mode: 0o600 });
    refused(
      "garbage-key",
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: garbage, DEPLOY_SIGNING_PUBKEY: ci.pub },
      "cannot be read as an unencrypted private key",
    );
  });

  test("a head sha that is not a sha", () => {
    const rel = release("bad-sha", "1.2.3");
    refused(
      "bad-sha",
      rel,
      { HEAD_SHA: "v1.2.3; echo pwned", SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: ci.pub },
      "HEAD_SHA is not a full commit sha",
    );
  });

  test("a head commit that is not on main", () => {
    const rel = release("off-main-head", "1.2.3");
    const seed = join(dirname(rel.origin), "seed");
    sh(["git", "checkout", "-q", "-b", "side"], seed);
    writeFileSync(join(seed, "package.json"), `${JSON.stringify({ version: "9.9.9" })}\n`);
    sh(["git", "commit", "-q", "-am", "a branch nobody merged"], seed);
    const side = sh(["git", "rev-parse", "HEAD"], seed);
    sh(["git", "tag", "-a", "v9.9.9", side, "-m", "Release v9.9.9"], seed);
    sh(["git", "push", "-q", rel.origin, "side", "v9.9.9"], seed);
    sh(["git", "fetch", "-q", "origin", "side"], rel.work);
    refused(
      "off-main-head",
      rel,
      { HEAD_SHA: side, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: ci.pub },
      "The push auto-tag ran for",
    );
  });

  test("a release tag that was pushed onto a commit outside main", () => {
    const rel = release("off-main-tag", "1.2.3", { tag: false });
    const seed = join(dirname(rel.origin), "seed");
    sh(["git", "checkout", "-q", "-b", "side"], seed);
    writeFileSync(join(seed, "extra.txt"), "an unreviewed change\n");
    sh(["git", "add", "-A"], seed);
    sh(["git", "commit", "-q", "-m", "a branch nobody merged"], seed);
    const side = sh(["git", "rev-parse", "HEAD"], seed);
    // Same version in package.json, so only the ancestry check stands in the way.
    sh(["git", "tag", "-a", "v1.2.3", side, "-m", "Release v1.2.3"], seed);
    sh(["git", "push", "-q", rel.origin, "v1.2.3"], seed);
    refused(
      "off-main-tag",
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: ci.pub },
      "is not a commit of origin's main",
    );
  });

  test("a release tag on a commit of main that carries another version", () => {
    const rel = release("wrong-version-tag", "1.2.3", { tag: false });
    const seed = join(dirname(rel.origin), "seed");
    sh(["git", "tag", "-a", "v1.2.3", rel.merge, "-m", "Release v1.2.3"], seed);
    sh(["git", "push", "-q", rel.origin, "v1.2.3"], seed);
    refused(
      "wrong-version-tag",
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: ci.pub },
      "names a commit whose package.json says 1.2.3-dev4",
    );
  });

  test("no release tag on origin", () => {
    const rel = release("no-release-tag", "1.2.3", { tag: false });
    refused(
      "no-release-tag",
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: ci.pub },
      "Release tag v1.2.3 is not on origin",
    );
  });

  test("a release tag only this checkout holds proves nothing", () => {
    const rel = release("local-only-tag", "1.2.3", { tag: false });
    sh(["git", "tag", "-a", "v1.2.3", rel.strip, "-m", "Release v1.2.3"], rel.work);
    refused(
      "local-only-tag",
      rel,
      { HEAD_SHA: rel.merge, SIGNING_KEY_FILE: ci.file, DEPLOY_SIGNING_PUBKEY: ci.pub },
      "Release tag v1.2.3 is not on origin",
    );
  });
});

test("a prerelease gets no deploy tag, and that is not a failure", () => {
  const rel = release("prerelease", "1.2.3-rc1");
  const before = refs(rel);
  const r = run(rel, {
    HEAD_SHA: rel.strip,
    SIGNING_KEY_FILE: ci.file,
    DEPLOY_SIGNING_PUBKEY: ci.pub,
  });
  expect(r.code).toBe(0);
  expect(r.out).toContain("::notice::Version 1.2.3-rc1 is not a stable X.Y.Z release");
  expect(refs(rel)).toBe(before);
});

describe("sign-deploy-tag.yml keeps the key where it belongs", () => {
  type Step = {
    name?: string;
    if?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
  };
  type Job = {
    if?: string;
    environment?: string;
    env?: unknown;
    permissions?: Record<string, string>;
    "timeout-minutes"?: number;
    steps: Step[];
  };
  const text = readFileSync(join(ROOT, ".github/workflows/sign-deploy-tag.yml"), "utf8");
  const wf = parse(text) as {
    on: Record<string, { workflows?: string[]; types?: string[]; branches?: string[] }>;
    env?: unknown;
    permissions?: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const job = wf.jobs.sign as Job;

  test("it starts only from auto-tag's completion on main, and takes no input", () => {
    expect(Object.keys(wf.on)).toEqual(["workflow_run"]);
    const autoTag = parse(readFileSync(join(ROOT, ".github/workflows/auto-tag.yml"), "utf8")) as {
      name: string;
    };
    expect(wf.on.workflow_run?.workflows).toEqual([autoTag.name]);
    expect(wf.on.workflow_run?.types).toEqual(["completed"]);
    expect(wf.on.workflow_run?.branches).toEqual(["main"]);
    for (const clause of [
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.event == 'push'",
      "github.event.workflow_run.head_branch == 'main'",
      "github.event.workflow_run.head_repository.full_name == github.repository",
    ]) {
      expect(job.if).toContain(clause);
    }
    expect(job.if).not.toContain("||");
  });

  test("one job, in the deploy-signing environment, with a timeout and one permission", () => {
    expect(Object.keys(wf.jobs)).toEqual(["sign"]);
    expect(job.environment).toBe("deploy-signing");
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(10);
    expect(wf.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: "write" });
  });

  test("the secret reaches exactly one step, and no workflow or job environment", () => {
    expect(wf.env).toBeUndefined();
    expect(job.env).toBeUndefined();
    const holders = job.steps.filter((s) => JSON.stringify(s).includes("secrets."));
    expect(holders.length).toBe(1);
    const holder = holders[0] as Step;
    expect(holder.env).toEqual({ DEPLOY_SIGNING_KEY: "${{ secrets.DEPLOY_SIGNING_KEY }}" });
    // Only as an environment variable of that step: never expanded into a script's text, an
    // action's input or an output.
    expect(holder.uses).toBeUndefined();
    expect(text.match(/secrets\./g)?.length).toBe(1);
    expect(holder.run).toContain("umask 077");
    expect(holder.run).toContain('chmod 600 "$key"');
    expect(holder.run).not.toContain("GITHUB_OUTPUT");
    expect(holder.run).not.toContain("GITHUB_ENV");
  });

  test("no script text is built from an expression", () => {
    for (const step of job.steps) expect(step.run ?? "").not.toContain("${{");
  });

  test("the key file is removed whatever happened, as the last step", () => {
    const last = job.steps.at(-1) as Step;
    expect(last.if).toBe("always()");
    expect(last.run).toBe('rm -f "$RUNNER_TEMP/deploy-signing-key"');
    const signer = job.steps.find((s) => s.run?.includes("scripts/ci/sign-deploy-tag.sh")) as Step;
    expect(signer.run).toContain('SIGNING_KEY_FILE="$RUNNER_TEMP/deploy-signing-key"');
    expect(Object.keys(signer.env ?? {}).sort()).toEqual(["DEPLOY_SIGNING_PUBKEY", "HEAD_SHA"]);
    expect(signer.env?.DEPLOY_SIGNING_PUBKEY).toBe("${{ vars.DEPLOY_SIGNING_PUBKEY }}");
    expect(signer.env?.HEAD_SHA).toBe("${{ github.event.workflow_run.head_sha }}");
  });

  test("the script never forces a push and pushes one ref", () => {
    const script = readFileSync(SCRIPT, "utf8");
    const pushes = script.split("\n").filter((l) => /^\s*git push/.test(l));
    expect(pushes).toEqual(['git push --quiet origin "refs/tags/$deploy:refs/tags/$deploy" ||']);
    expect(script).not.toMatch(/--force|push[^\n]*\s-f\b|\s\+refs\/tags\/\$deploy/);
    expect(existsSync(SCRIPT)).toBe(true);
  });
});
