/**
 * The install-git-annex composite action restores .deb packages from the Actions cache and
 * installs them as root, in jobs that later hold credentials (#2632). These tests run the
 * action's own install shell in real bash, against a scratch HOME holding the "restored"
 * packages, with stub `sudo`, `dpkg`, `apt-cache`, `apt-get`, `timeout` and `git` first on a
 * PATH built from nothing. The stub `apt-cache` answers from a reference index the test writes,
 * standing in for apt's signed package lists; `sha256sum` is the real one.
 *
 * CI TIER: unit-pure. It reads the action from disk and runs bash on scratch files.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const ACTION = join(import.meta.dir, "..", ".github/actions/install-git-annex/action.yml");

type Step = { name?: string; run?: string; uses?: string };
const steps = (parse(readFileSync(ACTION, "utf8")) as { runs: { steps: Step[] } }).runs.steps;
const install = steps.find((s) => s.name === "Install git-annex")?.run;
if (!install) throw new Error("the action has no 'Install git-annex' run step");
const INSTALL_SCRIPT: string = install;

const GIT_ANNEX = "git-annex_10.20240129-1build1_amd64.deb";
const GCRYPT = "git-remote-gcrypt_1.4-2_all.deb";
// An epoch is written as %3a in the file name apt downloads.
const NOCACHE = "nocache_1%3a1.2-1_amd64.deb";

/** Package name and version as apt knows them, from a downloaded file name. */
function nameVersion(file: string): string {
  const [name, version] = file.replace(/\.deb$/, "").split("_");
  return `${name}=${(version ?? "").replace(/%3a/g, ":")}`;
}

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

const STUBS: Record<string, string> = {
  sudo: `#!/bin/bash\nexec "$@"\n`,
  timeout: `#!/bin/bash\nshift\nexec "$@"\n`,
  git: "#!/bin/bash\nexit 0\n",
  // One argument per line, so the test sees exactly which files reached dpkg.
  dpkg: `#!/bin/bash\nfor a in "$@"; do printf '%s\\n' "$a"; done >> "$STUB_LOG/dpkg.log"\n`,
  "apt-get": `#!/bin/bash\nprintf '%s\\n' "$*" >> "$STUB_LOG/apt-get.log"\n`,
  // Prints one record per index line "name=version sha256", as apt-cache show does, and fails
  // with apt's exit code when the version is unknown.
  "apt-cache": `#!/bin/bash
[ "$1" = show ] || exit 2
found=0
while read -r key sha; do
  if [ "$key" = "$2" ]; then
    printf 'Package: %s\\nVersion: %s\\nSHA256: %s\\n\\n' "\${key%%=*}" "\${key#*=}" "$sha"
    found=1
  fi
done < "$STUB_LOG/apt-index"
[ "$found" = 1 ] || { echo "E: Version not found for $2" >&2; exit 100; }
`,
};

type Run = { exitCode: number; output: string; dpkg: string[]; aptGet: string[] };

/**
 * Restore `files` into a fresh HOME/annex-debs, give apt-cache the `index` entries, and run the
 * install shell as GitHub runs a bash step (`bash --noprofile --norc -eo pipefail`).
 */
function runInstall(files: Record<string, string>, index: Record<string, string[]>): Run {
  const dir = mkdtempSync(join(tmpdir(), "install-git-annex-"));
  created.push(dir);
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  for (const d of [join(home, "annex-debs"), bin, log]) mkdirSync(d, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(home, "annex-debs", file), content);
  }
  const lines = Object.entries(index).flatMap(([key, shas]) => shas.map((s) => `${key} ${s}`));
  writeFileSync(join(log, "apt-index"), lines.map((l) => `${l}\n`).join(""));
  writeFileSync(join(log, "dpkg.log"), "");
  writeFileSync(join(log, "apt-get.log"), "");
  const script = join(dir, "install.sh");
  writeFileSync(script, INSTALL_SCRIPT);
  const proc = Bun.spawnSync(["bash", "--noprofile", "--norc", "-eo", "pipefail", script], {
    cwd: dir,
    env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, STUB_LOG: log },
  });
  const logLines = (f: string) =>
    readFileSync(join(log, f), "utf8")
      .split("\n")
      .filter((l) => l !== "");
  return {
    exitCode: proc.exitCode ?? -1,
    output: proc.stdout.toString() + proc.stderr.toString(),
    dpkg: logLines("dpkg.log"),
    aptGet: logLines("apt-get.log"),
  };
}

function sha256(content: string): string {
  return new Bun.CryptoHasher("sha256").update(content).digest("hex");
}

const GENUINE: Record<string, string> = {
  [GIT_ANNEX]: "git-annex package bytes\n",
  [GCRYPT]: "git-remote-gcrypt package bytes\n",
  [NOCACHE]: "nocache package bytes\n",
};

/** apt's reference for every genuine package; git-annex also has a second record (another arch). */
function genuineIndex(): Record<string, string[]> {
  const index: Record<string, string[]> = {};
  for (const [file, content] of Object.entries(GENUINE))
    index[nameVersion(file)] = [sha256(content)];
  index[nameVersion(GIT_ANNEX)]?.unshift(sha256("the arm64 build"));
  return index;
}

/** One byte changed. */
function tamper(content: string): string {
  return `X${content.slice(1)}`;
}

describe("install-git-annex verifies cached packages before dpkg -i", () => {
  test("packages matching apt's SHA256 are installed from the cache, without the mirror", () => {
    const r = runInstall(GENUINE, genuineIndex());
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain("installed git-annex from the cached packages");
    expect(r.dpkg[0]).toBe("-i");
    expect(
      r.dpkg
        .slice(1)
        .map((p) => p.split("/").pop())
        .sort(),
    ).toEqual([GCRYPT, GIT_ANNEX, NOCACHE].sort());
    expect(r.aptGet).toEqual([]);
  });

  test("a tampered package fails the step, names the package, and never reaches dpkg", () => {
    const r = runInstall(
      { ...GENUINE, [GIT_ANNEX]: tamper(GENUINE[GIT_ANNEX] ?? "") },
      genuineIndex(),
    );
    expect(r.exitCode).not.toBe(0);
    expect(r.output).toContain(GIT_ANNEX);
    expect(r.dpkg).toEqual([]);
    expect(r.aptGet).toEqual([]);
  });

  test("a tampered dependency fails the step too, not only git-annex itself", () => {
    const r = runInstall({ ...GENUINE, [NOCACHE]: tamper(GENUINE[NOCACHE] ?? "") }, genuineIndex());
    expect(r.exitCode).not.toBe(0);
    expect(r.output).toContain(NOCACHE);
    expect(r.dpkg).toEqual([]);
  });

  test("a package with no reference checksum is never installed; apt installs from the mirror", () => {
    const index = genuineIndex();
    delete index[nameVersion(GCRYPT)];
    const r = runInstall(GENUINE, index);
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain(GCRYPT);
    expect(r.dpkg).toEqual([]);
    expect(r.aptGet.some((l) => l.endsWith("install -y git-annex"))).toBe(true);
  });

  test("a package the action does not install fails the step, even with a valid checksum", () => {
    const extra = "openssh-server_1%3a9.6p1-3ubuntu13_amd64.deb";
    const files = { ...GENUINE, [extra]: "a genuine but unexpected package\n" };
    const index = { ...genuineIndex(), [nameVersion(extra)]: [sha256(files[extra])] };
    const r = runInstall(files, index);
    expect(r.exitCode).not.toBe(0);
    expect(r.output).toContain(extra);
    expect(r.dpkg).toEqual([]);
  });

  test("an empty cache takes the mirror path", () => {
    const r = runInstall({}, {});
    expect(r.exitCode).toBe(0);
    expect(r.dpkg).toEqual([]);
    expect(r.aptGet.some((l) => l.endsWith("install -y git-annex"))).toBe(true);
  });
});
