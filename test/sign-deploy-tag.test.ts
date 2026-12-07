/**
 * The deploy-tag signer, run for real (ADR 0166, which amends ADR 0154).
 *
 * `scripts/ci/sign-deploy-tag.sh` runs in bash against a local bare repository standing in for
 * origin, with real `git`, real `ssh-keygen` keys made for this run and real SSH signatures.
 * Nothing about signing, verifying or pushing is stood in for. The environment is built from
 * nothing: only the script's declared variables, PATH and HOME.
 *
 * Two cases put a `git` first on PATH that passes everything to the real git but signs with
 * another key, or on another commit: with an honest git the script's last checks before the push
 * cannot fail, and that is the only way to show they would. The setup check
 * (`scripts/ci/check-deploy-signing-environment.sh`) runs against a stand-in `gh` that answers
 * from captured API bodies.
 *
 * The second half reads `.github/workflows/sign-deploy-tag.yml` as parsed YAML and pins what
 * keeps the key where it belongs: the environment, the one step that is handed the secret, the
 * trigger, the permissions and the cleanup.
 *
 * CI TIER: process. It spawns bash, git, jq and ssh-keygen, and reaches no network.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";

// Each case builds a repository and runs the script once or twice; the 5 s default is too short
// on a loaded machine.
setDefaultTimeout(30_000);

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
  opts: { tag?: boolean | "lightweight"; later?: boolean } = {},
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
  if (opts.tag === "lightweight") sh(["git", "tag", `v${version}`, strip], seed);
  else if (opts.tag !== false)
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
  firstOnPath?: string,
): { code: number; out: string } {
  const base = baseEnv();
  const PATH = firstOnPath ? `${firstOnPath}:${base.PATH}` : (base.PATH as string);
  const r = Bun.spawnSync(["bash", SCRIPT], { cwd: rel.work, env: { ...base, ...env, PATH } });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

/** A tag on origin made outside the script: signed by `key`, or lightweight when there is none. */
function originTag(rel: Release, name: string, rev: string, key?: string): void {
  if (!key) {
    sh(["git", "tag", name, rev], rel.origin);
    return;
  }
  sh(
    [
      "git",
      "-c",
      "gpg.format=ssh",
      "-c",
      `user.signingkey=${key}`,
      "tag",
      "-s",
      name,
      rev,
      "-m",
      `processing host deploy ${name}`,
    ],
    rel.origin,
  );
}

const refs = (rel: Release): string =>
  sh(["git", "for-each-ref", "--format=%(refname) %(objectname)"], rel.origin);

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
    expect(again.out).toContain(
      `::notice::deploy/v1.2.3 is already on origin, on v1.2.3's commit ${rel.strip}, signed by the CI key; nothing to sign.`,
    );
    expect(refs(rel)).toBe(after);
  });

  test("an owner-signed tag already on origin is not replaced by the CI key's", () => {
    const rel = release("owner-first", "1.2.3");
    originTag(rel, "deploy/v1.2.3", "v1.2.3^{commit}", other.file);
    const before = refs(rel);
    const r = run(rel, {
      HEAD_SHA: rel.merge,
      SIGNING_KEY_FILE: ci.file,
      DEPLOY_SIGNING_PUBKEY: ci.pub,
    });
    expect(r.code).toBe(0);
    // CI cannot see the host's anchor, so it says only that the key is not its own.
    expect(r.out).toContain(
      `::notice::deploy/v1.2.3 is already on origin, on v1.2.3's commit ${rel.strip}, signed by another key (the owner's, if the host's anchor lists it); nothing to sign.`,
    );
    expect(r.out).not.toContain("signed by the CI key");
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
    firstOnPath?: string,
  ): void {
    const before = refs(rel);
    const r = run(rel, env, firstOnPath);
    expect(r.out).toContain(message);
    expect(r.out).toContain("::error::");
    expect(r.code).toBe(1);
    // Origin is exactly as it was: nothing pushed, and nothing that was there replaced.
    expect(refs(rel)).toBe(before);
    // No signed tag is left in the checkout either, where a later push could carry it, and no
    // scratch ref.
    expect(sh(["git", "tag", "-l", "deploy/*"], rel.work)).toBe("");
    expect(sh(["git", "for-each-ref", "refs/sign-deploy-tag"], rel.work)).toBe("");
    expect(name).toBeTruthy();
  }

  const full = (rel: Release) => ({
    HEAD_SHA: rel.merge,
    SIGNING_KEY_FILE: ci.file,
    DEPLOY_SIGNING_PUBKEY: ci.pub,
  });

  const HOST_REFUSES = "is not an SSH-signed tag object naming that commit and that tag";

  describe("a deploy tag of that name that the host would not take this release from", () => {
    test("a signed tag on another commit names both commits", () => {
      const rel = release("exists-other-commit", "1.2.3");
      originTag(rel, "deploy/v1.2.3", rel.merge, other.file);
      refused(
        "exists-other-commit",
        rel,
        full(rel),
        `deploy/v1.2.3 is already on origin but names ${rel.merge}, not v1.2.3's commit ${rel.strip}`,
      );
    });

    test("a lightweight tag on another commit", () => {
      const rel = release("exists-light-other", "1.2.3");
      originTag(rel, "deploy/v1.2.3", rel.merge);
      refused(
        "exists-light-other",
        rel,
        full(rel),
        `already on origin but names ${rel.merge}, not v1.2.3's commit ${rel.strip}`,
      );
    });

    test("a lightweight tag on the release's own commit", () => {
      const rel = release("exists-light-same", "1.2.3");
      originTag(rel, "deploy/v1.2.3", rel.strip);
      refused("exists-light-same", rel, full(rel), HOST_REFUSES);
    });

    test("an annotated tag without a signature on the release's commit", () => {
      const rel = release("exists-unsigned", "1.2.3");
      sh(["git", "tag", "-a", "deploy/v1.2.3", rel.strip, "-m", "by hand, unsigned"], rel.origin);
      expect(sh(["git", "cat-file", "-t", "refs/tags/deploy/v1.2.3"], rel.origin)).toBe("tag");
      refused("exists-unsigned", rel, full(rel), HOST_REFUSES);
    });

    test("a signed tag of the release tag object, not of its commit", () => {
      const rel = release("exists-nested", "1.2.3");
      originTag(rel, "deploy/v1.2.3", "refs/tags/v1.2.3", ci.file);
      // Signed by the CI key itself, and it peels to the release's commit: only the header's
      // `type` says the host will refuse it.
      expect(sh(["git", "rev-parse", "deploy/v1.2.3^{commit}"], rel.origin)).toBe(rel.strip);
      expect(sh(["git", "cat-file", "tag", "refs/tags/deploy/v1.2.3"], rel.origin)).toContain(
        "\ntype tag\n",
      );
      refused("exists-nested", rel, full(rel), HOST_REFUSES);
    });

    test("a signed tag object made under another name", () => {
      const rel = release("exists-renamed", "1.2.3");
      originTag(rel, "deploy/v1.2.2", rel.strip, ci.file);
      const obj = sh(["git", "rev-parse", "refs/tags/deploy/v1.2.2"], rel.origin);
      sh(["git", "update-ref", "refs/tags/deploy/v1.2.3", obj], rel.origin);
      sh(["git", "tag", "-d", "deploy/v1.2.2"], rel.origin);
      refused("exists-renamed", rel, full(rel), HOST_REFUSES);
    });
  });

  describe("a version that is not above every deploy tag on origin", () => {
    test("1.9.0 is below 1.10.0, compared as numbers", () => {
      const rel = release("below-existing", "1.9.0");
      originTag(rel, "deploy/v1.10.0", rel.merge, other.file);
      refused(
        "below-existing",
        rel,
        full(rel),
        "deploy/v1.10.0 is already on origin and deploy/v1.9.0 is not above it",
      );
    });

    test("1.10.0 is above 1.9.0 and 1.9.10, and is signed", () => {
      const rel = release("above-existing", "1.10.0");
      originTag(rel, "deploy/v1.9.0", rel.merge, other.file);
      originTag(rel, "deploy/v1.9.10", rel.merge, other.file);
      // Nine digits is the widest field, and it compares as a number.
      originTag(rel, "deploy/v0.999999999.999999999", rel.merge);
      // Not deploy versions, to the host or here, so they are not compared.
      originTag(rel, "deploy/v9.9.9-rc1", rel.merge, other.file);
      originTag(rel, "deploy/v9.9", rel.merge);
      originTag(rel, "deploy/v9.9.9/x", rel.merge);
      const r = run(rel, full(rel));
      expect(r.out).toContain("::notice::Signed and pushed deploy/v1.10.0");
      expect(r.code).toBe(0);
      expect(sh(["git", "rev-parse", "deploy/v1.10.0^{commit}"], rel.origin)).toBe(rel.strip);
    });
  });

  describe("names on origin that stop every run until the owner clears them", () => {
    test("a higher deploy name pushed by anyone, even lightweight and unsigned", () => {
      const rel = release("higher-lightweight", "1.2.3");
      originTag(rel, "deploy/v2.0.0", rel.merge);
      refused(
        "higher-lightweight",
        rel,
        full(rel),
        "deploy/v2.0.0 is already on origin and deploy/v1.2.3 is not above it",
      );
    });

    test("the same version under a name with a leading zero, as the host reads it", () => {
      const rel = release("leading-zero-alias", "1.2.3");
      originTag(rel, "deploy/v01.2.3", rel.merge);
      refused(
        "leading-zero-alias",
        rel,
        full(rel),
        "deploy/v01.2.3 is already on origin and deploy/v1.2.3 is not above it",
      );
    });

    test.each([
      ["a field that wraps shell arithmetic", "deploy/v18446744073709551617.0.0"],
      ["a ten-digit field", "deploy/v0.1234567890.0"],
      ["ten digits that are only zeros and a one", "deploy/v0.0.0000000001"],
    ])("%s is refused by name, not compared", (name, tag) => {
      const rel = release(`oversize-${name.replaceAll(/[^a-z]/g, "-")}`, "1.2.3");
      originTag(rel, tag, rel.merge);
      refused(
        name,
        rel,
        full(rel),
        `${tag} is on origin and has a version field of more than nine digits`,
      );
    });

    test("a release version with a ten-digit field", () => {
      const rel = release("oversize-release", "1234567890.0.0");
      refused(
        "oversize-release",
        rel,
        full(rel),
        "Version 1234567890.0.0 has a field of more than nine digits or with a leading zero",
      );
    });
  });

  describe("the checks between signing and pushing", () => {
    /**
     * A `git` that is the real one except when it signs a tag: `wrong-key` signs with the other
     * key, `wrong-commit` signs main's head. A stand-in for a signer that misbehaves only.
     */
    function crookedGit(name: string, mode: "wrong-key" | "wrong-commit"): string {
      const bin = join(dir, name, "bin");
      mkdirSync(bin, { recursive: true });
      const real = Bun.which("git");
      if (!real) throw new Error("git is not on PATH");
      const swap =
        mode === "wrong-key"
          ? `[[ "\${args[i]}" == user.signingkey=* ]] && args[i]="user.signingkey=${other.file}"`
          : `[[ "\${args[i]}" == *'^{commit}' ]] && args[i]="refs/remotes/origin/main"`;
      writeFileSync(
        join(bin, "git"),
        `#!/usr/bin/env bash
args=("$@")
signing=0
for a in "$@"; do [[ "$a" == "-s" ]] && signing=1; done
if (( signing )); then
  for i in "\${!args[@]}"; do
    ${swap} || true
  done
fi
exec "${real}" "\${args[@]}"
`,
      );
      chmodSync(join(bin, "git"), 0o755);
      return bin;
    }

    test("a tag signed by another key is not pushed", () => {
      const rel = release("crooked-key", "1.2.3", { later: true });
      refused(
        "crooked-key",
        rel,
        full(rel),
        "deploy/v1.2.3 does not verify against DEPLOY_SIGNING_PUBKEY",
        crookedGit("crooked-key", "wrong-key"),
      );
    });

    test("a tag signed on another commit is not pushed", () => {
      const rel = release("crooked-commit", "1.2.3", { later: true });
      refused(
        "crooked-commit",
        rel,
        full(rel),
        `The signed tag does not point at v1.2.3's commit ${rel.strip}`,
        crookedGit("crooked-commit", "wrong-commit"),
      );
    });
  });

  describe("a key file ssh-keygen will not read", () => {
    const UNREADABLE = "ssh-keygen cannot read the signing key: it must be an unencrypted";

    test("a passphrase-protected key", () => {
      const rel = release("passphrase-key", "1.2.3");
      const file = join(keys, "locked");
      sh(["ssh-keygen", "-q", "-t", "ed25519", "-N", "a passphrase", "-C", "locked", "-f", file]);
      refused(
        "passphrase-key",
        rel,
        {
          ...full(rel),
          SIGNING_KEY_FILE: file,
          DEPLOY_SIGNING_PUBKEY: readFileSync(`${file}.pub`, "utf8").trim(),
        },
        UNREADABLE,
      );
    });

    test("a key with CRLF line endings is named as that", () => {
      const rel = release("crlf-key", "1.2.3");
      const file = join(keys, "crlf");
      writeFileSync(file, readFileSync(ci.file, "utf8").replaceAll("\n", "\r\n"), { mode: 0o600 });
      refused(
        "crlf-key",
        rel,
        { ...full(rel), SIGNING_KEY_FILE: file },
        "The signing key has carriage returns (CRLF line endings",
      );
    });

    test("a key file others can read (mode 0644)", () => {
      const rel = release("open-key", "1.2.3");
      const file = join(keys, "open");
      writeFileSync(file, readFileSync(ci.file));
      chmodSync(file, 0o644);
      refused("open-key", rel, { ...full(rel), SIGNING_KEY_FILE: file }, "(mode 0600)");
    });
  });

  test("an RSA secret beside an ed25519 variable", () => {
    const rel = release("rsa-secret", "1.2.3");
    const file = join(keys, "rsa");
    sh(["ssh-keygen", "-q", "-t", "rsa", "-b", "2048", "-N", "", "-C", "rsa", "-f", file]);
    refused(
      "rsa-secret",
      rel,
      { ...full(rel), SIGNING_KEY_FILE: file },
      "is not the public half of the DEPLOY_SIGNING_KEY secret",
    );
  });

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
      "ssh-keygen cannot read the signing key",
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

describe("inputs that are fine as they are", () => {
  test.each([
    ["a trailing newline", "\n"],
    ["a trailing carriage return and newline", "\r\n"],
    ["trailing spaces", "  "],
  ])("a public key variable with %s", (name, tail) => {
    const rel = release(`pubkey-tail-${name.replaceAll(" ", "-")}`, "1.2.3");
    const r = run(rel, {
      HEAD_SHA: rel.merge,
      SIGNING_KEY_FILE: ci.file,
      DEPLOY_SIGNING_PUBKEY: ci.pub + tail,
    });
    expect(r.out).toContain("::notice::Signed and pushed deploy/v1.2.3");
    expect(r.code).toBe(0);
    expect(verifies(rel, "deploy/v1.2.3", ci.pub)).toBe(true);
  });

  test("a lightweight release tag: the deploy tag is still a signed tag on its commit", () => {
    const rel = release("lightweight-release", "1.2.3", { tag: "lightweight" });
    expect(sh(["git", "cat-file", "-t", "refs/tags/v1.2.3"], rel.origin)).toBe("commit");
    const r = run(rel, {
      HEAD_SHA: rel.merge,
      SIGNING_KEY_FILE: ci.file,
      DEPLOY_SIGNING_PUBKEY: ci.pub,
    });
    expect(r.code).toBe(0);
    expect(sh(["git", "cat-file", "-t", "refs/tags/deploy/v1.2.3"], rel.origin)).toBe("tag");
    expect(sh(["git", "rev-parse", "deploy/v1.2.3^{commit}"], rel.origin)).toBe(rel.strip);
    expect(verifies(rel, "deploy/v1.2.3", ci.pub)).toBe(true);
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

  test("every action is pinned by a full commit sha, with its version beside it", () => {
    const used = job.steps.filter((s) => s.uses !== undefined);
    expect(used.length).toBe(1);
    for (const step of used) expect(step.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(text).toMatch(/uses: actions\/checkout@[0-9a-f]{40} # v\d+\.\d+\.\d+\n/);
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

describe("the owner's setup check refuses an environment that is not limited to main", () => {
  const CHECK = join(ROOT, "scripts/ci/check-deploy-signing-environment.sh");
  // Bodies as GitHub's REST API returns them (the fields the check reads, and a few it does not).
  const RESTRICTED = {
    name: "deploy-signing",
    protection_rules: [{ id: 1, type: "branch_policy" }],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  };
  const UNRESTRICTED = {
    name: "deploy-signing",
    protection_rules: [],
    deployment_branch_policy: null,
  };
  const PROTECTED_ONLY = {
    name: "deploy-signing",
    protection_rules: [{ id: 1, type: "branch_policy" }],
    deployment_branch_policy: { protected_branches: true, custom_branch_policies: false },
  };
  const policy = (name: string, type = "branch") => ({ id: 1, node_id: "x", name, type });
  const policies = (...list: object[]) => ({ total_count: list.length, branch_policies: list });

  /** Runs the check with a stand-in `gh` that answers the two reads from files. */
  function check(
    name: string,
    environment: object | null,
    branchPolicies: object | null,
  ): { code: number; out: string; calls: string[] } {
    const caseDir = join(dir, `check-${name}`);
    const bin = join(caseDir, "bin");
    mkdirSync(bin, { recursive: true });
    if (environment) writeFileSync(join(caseDir, "env.json"), JSON.stringify(environment));
    if (branchPolicies) writeFileSync(join(caseDir, "pol.json"), JSON.stringify(branchPolicies));
    const log = join(caseDir, "gh.log");
    writeFileSync(log, "");
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
case "$*" in
  "api repos/nemarOrg/nemar-cli/environments/deploy-signing") f="${join(caseDir, "env.json")}";;
  "api repos/nemarOrg/nemar-cli/environments/deploy-signing/deployment-branch-policies") f="${join(caseDir, "pol.json")}";;
  *) echo "stand-in gh: unexpected call: $*" >&2; exit 97;;
esac
[[ -f "$f" ]] || { echo '{"message":"Not Found","status":"404"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
cat "$f"
`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    const base = baseEnv();
    const r = Bun.spawnSync(["bash", CHECK], {
      cwd: dir,
      env: { ...base, PATH: `${bin}:${base.PATH}` },
    });
    return {
      code: r.exitCode,
      out: r.stdout.toString() + r.stderr.toString(),
      calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
    };
  }

  test("limited to the one branch main: OK, and it only reads", () => {
    const r = check("ok", RESTRICTED, policies(policy("main")));
    expect(r.out).toContain("OK: the deploy-signing environment");
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([
      "api repos/nemarOrg/nemar-cli/environments/deploy-signing",
      "api repos/nemarOrg/nemar-cli/environments/deploy-signing/deployment-branch-policies",
    ]);
  });

  test.each([
    ["no environment yet", null, null, "Could not read the deploy-signing environment"],
    ["as a release run creates it: no restriction", UNRESTRICTED, null, "not limited to selected"],
    ["protected branches, not selected ones", PROTECTED_ONLY, null, "not limited to selected"],
    [
      "a policy object that selects nothing, with main listed",
      {
        ...RESTRICTED,
        deployment_branch_policy: { protected_branches: false, custom_branch_policies: false },
      },
      policies(policy("main")),
      "not limited to selected",
    ],
    ["selected branches, none listed", RESTRICTED, policies(), "not exactly one policy"],
    ["main and another branch", RESTRICTED, policies(policy("main"), policy("dev")), "not exactly"],
    ["a pattern that also matches main", RESTRICTED, policies(policy("ma*")), "not exactly one"],
    ["a tag named main", RESTRICTED, policies(policy("main", "tag")), "not exactly one policy"],
    ["policies unreadable", RESTRICTED, null, "Could not read the branch policies"],
  ] as const)("%s: STOP", (name, environment, branchPolicies, message) => {
    const r = check(name.replaceAll(/[^a-z]/g, "-"), environment, branchPolicies);
    expect(r.out).toContain("STOP: ");
    expect(r.out).toContain(message);
    expect(r.out).toContain("Do not store DEPLOY_SIGNING_KEY");
    expect(r.out).not.toContain("OK:");
    expect(r.code).toBe(1);
  });
});

describe("the owner's setup blocks in .rules/release-and-repull.md", () => {
  const rules = readFileSync(join(ROOT, ".rules/release-and-repull.md"), "utf8");
  const start = rules.indexOf("**The owner's one-time setup for CI signing.**");
  const end = rules.indexOf("**Revoking or replacing the CI signer.**");
  const blocks = [...rules.slice(start, end).matchAll(/```bash\n([\s\S]*?)```/g)].map(
    (m) => m[1] as string,
  );

  test("the section and its three blocks are found", () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(blocks.length).toBe(3);
  });

  test.each(["bash", "zsh"])("every block parses in %s and holds no comment", (shell) => {
    for (const block of blocks) expect(block).not.toMatch(/(^|\s)#/m);
    const bin = Bun.which(shell);
    // zsh is not on every runner; bash always is, and the no-comment rule above is what zsh needs.
    if (!bin) {
      expect(shell).toBe("zsh");
      return;
    }
    for (const block of blocks) {
      const r = Bun.spawnSync([bin, "-n"], { stdin: Buffer.from(block), env: baseEnv() });
      expect(r.stderr.toString()).toBe("");
      expect(r.exitCode).toBe(0);
    }
  });

  test("the secret is stored only inside the check's success branch", () => {
    const [restrict, key, host] = blocks as [string, string, string];
    expect(restrict).not.toContain("secret set");
    expect(host).not.toContain("secret set");
    expect(key.startsWith("if scripts/ci/check-deploy-signing-environment.sh; then\n")).toBe(true);
    const [thenBranch, elseBranch] = key.split("\nelse\n") as [string, string];
    expect(thenBranch).toContain("gh secret set DEPLOY_SIGNING_KEY");
    expect(thenBranch).toContain("--env deploy-signing");
    expect(elseBranch).not.toContain("gh ");
    expect(elseBranch).not.toContain("ssh-keygen");
    // Nothing between generating the key and storing it can run after a failure, and the
    // directory goes whatever happened.
    expect(thenBranch).toMatch(
      /ssh-keygen [^\n]* &&\n\s+gh secret set [^\n]* &&\n\s+gh variable set/,
    );
    expect(thenBranch).toContain('\n  rm -rf "$KEYDIR"');
    expect(rules.match(/gh secret set DEPLOY_SIGNING_KEY/g)?.length).toBe(1);
  });
});
