/**
 * Update check unit tests (epic #1225 phase 6, site 4 of the semver
 * migration brief).
 *
 * This file replaces one that could never have caught the #1163 bug it
 * exists to guard: it hand-copied normalizeVersion()'s body into the test
 * file and then asserted against its own copy (`compareVersions()` called
 * directly, never `isNewerVersion()` or `initUpdateCheck()`), which is
 * exactly the smell .rules/testing.md names -- "re-implements production
 * logic locally and then asserts on its own arithmetic." Its "dev version
 * detects update to next patch" case even asserted the bug as CORRECT
 * behavior, with a comment explaining that "0.7.17 is not newer than
 * 0.7.17-dev." That the old file's own expectations encoded the bug is the
 * clearest possible evidence it could not have caught it.
 *
 * This file drives the real entry points instead:
 * - `initUpdateCheck()` (wired into src/index.ts) via a real cache file
 *   under NEMAR_CONFIG_DIR, which is the primary coverage -- the entry
 *   point, not a supplement.
 * - `isNewerVersion()` directly, as a supplement, since it is exported
 *   specifically for this.
 *
 * All five precedence rows are computed relative to the REAL running
 * currentVersion (src/lib/version.ts) rather than hardcoded, so this file
 * does not silently stop testing what it claims to once package.json's
 * -devN suffix advances.
 *
 * The last block prints the real banner from a child process whose script sits at each kind of
 * install path (#2212): the banner reads `process.argv[1]` and prints once per process, so a
 * path can only be tried by a process that really runs from it.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import semver from "semver";
import { initUpdateCheck, installMethodForPath, isNewerVersion } from "../src/lib/update-check";
import { version as currentVersion } from "../src/lib/version";

const currentParsed = semver.parse(currentVersion);
if (!currentParsed) {
  throw new Error(`test setup: package.json version "${currentVersion}" is not valid semver`);
}
// Release pipeline page (https://docs.nemar.org/develop/release-pipeline/): `dev` always
// carries an X.Y.Z-devN suffix, so on dev this is
// always true and the #1163 rows below exercise the real bug. It is NOT true
// on main: auto-tag.yml strips the suffix and pushes that commit back without
// [skip ci], so test.yml runs against a stable X.Y.Z there. Skipping those
// rows is the only correct response -- an earlier version of this file threw
// at module scope instead, which turned the whole required unit-pure tier red
// on every release strip commit (#1225 review).
const HAS_PRERELEASE = currentParsed.prerelease.length > 0;

/** The stable release currentVersion is a prerelease of, e.g. "0.9.15-dev4" -> "0.9.15". */
const CURRENT_STABLE = `${currentParsed.major}.${currentParsed.minor}.${currentParsed.patch}`;
const NEXT_PATCH = semver.inc(CURRENT_STABLE, "patch");
if (!NEXT_PATCH) {
  throw new Error(`test setup: could not compute next patch of "${CURRENT_STABLE}"`);
}
const RC_OF_CURRENT_STABLE = `${CURRENT_STABLE}-rc1`;
// Any definitely-older stable release. Not meant to model "the previous
// patch" precisely -- the row only needs a version that is unambiguously
// older than currentVersion, and every real nemar-cli version is >= 0.x.
const DEFINITELY_OLDER = "0.0.1";

function freshConfigDir(): string {
  return mkdtempSync(join(tmpdir(), "nemar-update-check-"));
}

function cacheFile(dir: string): string {
  return join(dir, "update-check.json");
}

function writeFreshCache(dir: string, latestVersion: string): void {
  // checkedAt: Date.now() keeps the cache "fresh" (within the 24h TTL), so
  // initUpdateCheck() takes the read-cache branch and never attempts a
  // network fetch -- deterministic and offline-safe.
  writeFileSync(cacheFile(dir), JSON.stringify({ checkedAt: Date.now(), latestVersion }));
}

describe("initUpdateCheck (entry point): precedence via a real cache file", () => {
  const originalConfigDir = process.env.NEMAR_CONFIG_DIR;
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
    if (originalConfigDir === undefined) {
      // biome-ignore lint/performance/noDelete: env var cleanup, matches test/completion-cache-degradation.unit.test.ts's convention
      delete process.env.NEMAR_CONFIG_DIR;
    } else {
      process.env.NEMAR_CONFIG_DIR = originalConfigDir;
    }
  });

  // Depends on the running version carrying a prerelease suffix (see
  // HAS_PRERELEASE above): on main, after auto-tag strips it, there is no
  // -devN build for a stable release to be newer than.
  test.skipIf(!HAS_PRERELEASE)(
    `#1163 regression: a released ${CURRENT_STABLE} IS an update over a running ${currentVersion}`,
    async () => {
      // This is the bug this phase fixes, exercised end-to-end. The deleted
      // normalizeVersion() stripped the ENTIRE prerelease suffix off
      // currentVersion before comparing, so a cached latestVersion equal to
      // the stable release the running -devN build is a prerelease OF
      // compared as merely EQUAL -- no banner ever fired for a dev build user,
      // even once the real release shipped.
      dir = freshConfigDir();
      process.env.NEMAR_CONFIG_DIR = dir;
      writeFreshCache(dir, CURRENT_STABLE);
      await expect(initUpdateCheck()).resolves.toBe(CURRENT_STABLE);
    },
  );

  test("no update: cached latestVersion equals the running version", async () => {
    dir = freshConfigDir();
    process.env.NEMAR_CONFIG_DIR = dir;
    writeFreshCache(dir, currentVersion);
    await expect(initUpdateCheck()).resolves.toBeNull();
  });

  test(`update available: a genuinely newer patch (${NEXT_PATCH})`, async () => {
    dir = freshConfigDir();
    process.env.NEMAR_CONFIG_DIR = dir;
    writeFreshCache(dir, NEXT_PATCH);
    await expect(initUpdateCheck()).resolves.toBe(NEXT_PATCH);
  });

  // Depends on the running version carrying a prerelease suffix (see
  // HAS_PRERELEASE above): on main, after auto-tag strips it, there is no
  // -devN build for a stable release to be newer than.
  test.skipIf(!HAS_PRERELEASE)(
    `update available: a prerelease of the same stable release (${RC_OF_CURRENT_STABLE})`,
    async () => {
      // "rc1" sorts after "dev4" (or whatever the running -devN suffix is)
      // under semver's prerelease identifier comparison, so this is still an
      // update, not merely a lateral move.
      dir = freshConfigDir();
      process.env.NEMAR_CONFIG_DIR = dir;
      writeFreshCache(dir, RC_OF_CURRENT_STABLE);
      await expect(initUpdateCheck()).resolves.toBe(RC_OF_CURRENT_STABLE);
    },
  );

  test(`no update: cached latestVersion (${DEFINITELY_OLDER}) is older than the running version`, async () => {
    dir = freshConfigDir();
    process.env.NEMAR_CONFIG_DIR = dir;
    writeFreshCache(dir, DEFINITELY_OLDER);
    await expect(initUpdateCheck()).resolves.toBeNull();
  });

  test("a corrupt cached latestVersion produces no banner and no throw", async () => {
    // readCache() only checks that latestVersion is typeof "string"; a
    // string that isn't a valid version passes that check and used to reach
    // compareVersions(), which threw "Invalid version(s): ..." out of
    // initUpdateCheck(). The semver.valid() guard in isNewerVersion() now
    // degrades this to "no update available" -- src/index.ts only calls
    // printUpdateBanner() when initUpdateCheck() resolves truthy, so a null
    // return here is precisely "no banner."
    dir = freshConfigDir();
    process.env.NEMAR_CONFIG_DIR = dir;
    writeFreshCache(dir, "not-a-version");
    await expect(initUpdateCheck()).resolves.toBeNull();
  });
});

describe("isNewerVersion (direct: supplement to the initUpdateCheck entry-point tests above)", () => {
  // Depends on the running version carrying a prerelease suffix (see
  // HAS_PRERELEASE above): on main, after auto-tag strips it, there is no
  // -devN build for a stable release to be newer than.
  test.skipIf(!HAS_PRERELEASE)(
    `the #1163 regression, at the comparator level: ${CURRENT_STABLE} is newer than ${currentVersion}`,
    () => {
      expect(isNewerVersion(CURRENT_STABLE)).toBe(true);
    },
  );

  test("the running version is not newer than itself", () => {
    expect(isNewerVersion(currentVersion)).toBe(false);
  });

  test("an unparseable version string reads as no update, not a throw", () => {
    expect(isNewerVersion("not-a-version")).toBe(false);
    expect(isNewerVersion("")).toBe(false);
  });
});

describe("printUpdateBanner names the command for the way the CLI was installed (#2212)", () => {
  const UPDATE_CHECK = join(import.meta.dir, "..", "src", "lib", "update-check.ts");
  let root: string | undefined;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /**
   * Print the banner twice from a script at `scriptPath` (relative to a fresh directory) and
   * return what reached each stream. The child gets an environment built from nothing: its home
   * and, when `bunInstall` is given, Bun's install directory are inside the fresh directory.
   */
  async function bannerFrom(
    scriptPath: string,
    opts: { bunInstall?: string; bunGlobalDir?: string } = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    // realpath: the temporary directory is a symlink on macOS, and the child resolves its own path.
    root = realpathSync(mkdtempSync(join(tmpdir(), "nemar-update-banner-")));
    const script = join(root, scriptPath);
    mkdirSync(dirname(script), { recursive: true });
    mkdirSync(join(root, "home"), { recursive: true });
    writeFileSync(
      script,
      [
        `const { printUpdateBanner } = await import(${JSON.stringify(UPDATE_CHECK)});`,
        'printUpdateBanner("99.0.0");',
        'printUpdateBanner("99.0.0");',
        "",
      ].join("\n"),
    );
    const env: Record<string, string> = {
      PATH: "/usr/bin:/bin",
      HOME: join(root, "home"),
      NEMAR_CONFIG_DIR: join(root, "home", "config"),
      NO_COLOR: "1",
    };
    if (opts.bunInstall) env.BUN_INSTALL = join(root, opts.bunInstall);
    if (opts.bunGlobalDir) env.BUN_INSTALL_GLOBAL_DIR = join(root, opts.bunGlobalDir);
    const child = Bun.spawn([process.execPath, script], {
      cwd: root,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, exitCode };
  }

  /** The banner's command line, and a check that it was printed once, on standard error only. */
  function commandLine(result: { stdout: string; stderr: string; exitCode: number }): string {
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Update available: ${currentVersion} -> 99.0.0`);
    const runs = result.stderr.split("\n").filter((line) => line.includes("Run: "));
    expect(runs.length).toBe(1);
    return runs[0].trim();
  }

  const BUN = "Run: bun install -g nemar-cli@latest";

  test("a bunx path: bunx at the latest tag", async () => {
    const r = await bannerFrom("bunx-501-nemar-cli@latest/node_modules/nemar-cli/dist/index.js");
    expect(commandLine(r)).toBe("Run: bunx nemar-cli@latest");
  });

  test("a global Bun install in the home directory: the Bun install command", async () => {
    const r = await bannerFrom("home/.bun/install/global/node_modules/nemar-cli/dist/index.js");
    expect(commandLine(r)).toBe(BUN);
  });

  test("a global Bun install under BUN_INSTALL: the Bun install command", async () => {
    const r = await bannerFrom("opt/bun/install/global/node_modules/nemar-cli/dist/index.js", {
      bunInstall: "opt/bun",
    });
    expect(commandLine(r)).toBe(BUN);
  });

  test("a global npm install: the npm install command", async () => {
    const r = await bannerFrom("usr/local/lib/node_modules/nemar-cli/dist/index.js");
    expect(commandLine(r)).toBe("Run: npm install -g nemar-cli@latest");
  });

  test("a global npm install beside a Bun directory with a similar name is still npm", async () => {
    // `opt/bun-tools` starts with the text of `opt/bun` and is not inside it.
    const r = await bannerFrom("opt/bun-tools/lib/node_modules/nemar-cli/dist/index.js", {
      bunInstall: "opt/bun",
    });
    expect(commandLine(r)).toBe("Run: npm install -g nemar-cli@latest");
  });

  test("a moved Bun global directory (BUN_INSTALL_GLOBAL_DIR): the Bun install command", async () => {
    // The directory is named `lib`, so without the variable this path would read as npm's.
    const r = await bannerFrom("srv/lib/node_modules/nemar-cli/dist/index.js", {
      bunGlobalDir: "srv/lib",
    });
    expect(commandLine(r)).toBe(BUN);
  });

  test("an npx cache path is not a global npm install: the Bun install command", async () => {
    const r = await bannerFrom("home/.npm/_npx/0a1b2c3d/node_modules/nemar-cli/dist/index.js");
    expect(commandLine(r)).toBe(BUN);
  });

  test("a project's own dependency is not a global npm install: the Bun install command", async () => {
    const r = await bannerFrom("git/some-project/node_modules/nemar-cli/dist/index.js");
    expect(commandLine(r)).toBe(BUN);
  });

  test("a source checkout (bun run src/index.ts): the Bun install command", async () => {
    const r = await bannerFrom("git/nemar-cli/src/index.ts");
    expect(commandLine(r)).toBe(BUN);
  });

  test("a path with spaces: each method is still told apart", async () => {
    const bun = await bannerFrom(
      "My Tools/bun home/install/global/node_modules/nemar-cli/dist/index.js",
      { bunInstall: "My Tools/bun home" },
    );
    expect(commandLine(bun)).toBe(BUN);
    rmSync(root as string, { recursive: true, force: true });
    const npm = await bannerFrom("My Tools/node prefix/lib/node_modules/nemar-cli/dist/index.js");
    expect(commandLine(npm)).toBe("Run: npm install -g nemar-cli@latest");
  });
});

describe("installMethodForPath (direct: path rules of a platform this suite does not run on)", () => {
  test("Windows: npm's global directory is npm, whatever the case of the drive letter", () => {
    const script = "C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\nemar-cli\\dist\\index.js";
    expect(installMethodForPath(script, ["C:\\Users\\a\\.bun"], win32)).toBe("npm");
    expect(installMethodForPath(script, ["c:\\users\\a\\.bun"], win32)).toBe("npm");
  });

  test("Windows: a script inside Bun's directory is Bun's even when the drive letter's case differs", () => {
    // The directory is named `npm`, so only the inside check can answer "bun" here.
    const script = "c:\\Tools\\npm\\node_modules\\nemar-cli\\dist\\index.js";
    expect(installMethodForPath(script, ["C:\\Tools\\npm"], win32)).toBe("bun");
    expect(installMethodForPath(script, ["C:\\TOOLS\\NPM"], win32)).toBe("bun");
    expect(installMethodForPath(script, ["D:\\Tools\\npm"], win32)).toBe("npm");
  });

  test("POSIX: case is significant, and a sibling directory is outside", () => {
    const script = "/opt/Bun/lib/node_modules/nemar-cli/dist/index.js";
    expect(installMethodForPath(script, ["/opt/Bun"], posix)).toBe("bun");
    expect(installMethodForPath(script, ["/opt/bun"], posix)).toBe("npm");
    expect(installMethodForPath(script, ["/opt/Bu"], posix)).toBe("npm");
  });

  test("a nested copy inside another global package reads from the innermost node_modules", () => {
    const nested = "/usr/lib/node_modules/other/node_modules/nemar-cli/dist/index.js";
    expect(installMethodForPath(nested, [], posix)).toBe("bun");
    expect(installMethodForPath("/usr/lib/node_modules/nemar-cli-extra/x.js", [], posix)).toBe(
      "bun",
    );
  });
});
