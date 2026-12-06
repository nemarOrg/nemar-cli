/**
 * CLI update check
 *
 * Checks the npm registry for a newer version of nemar-cli and displays
 * a banner after command output.
 *
 * Strategy:
 * - If cache exists and is fresh (<24h): use cached result (no network call)
 * - If cache exists but is stale: use cached result, refresh in background
 * - If no cache exists (cold start): do a blocking fetch (up to 5s) so the
 *   user sees the update notice on their very first run
 *
 * Disable with NEMAR_NO_UPDATE_CHECK=1.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import chalk from "chalk";
import semver from "semver";
import {
  CLI_PACKAGE_NAME,
  type CliInstallMethod,
  cliUpdateCommand,
} from "../../shared/cli-update.js";
import { version as currentVersion } from "./version.js";

// Resolve the config dir lazily on each call so tests that set
// NEMAR_CONFIG_DIR in beforeAll aren't defeated by Bun's module cache
// pinning the value at first import (same hazard as src/lib/config.ts
// before #489 — see that file's getConfigDir for context).
function getConfigDir(): string {
  return process.env.NEMAR_CONFIG_DIR || join(homedir(), ".config", "nemar");
}
function getCacheFile(): string {
  return join(getConfigDir(), "update-check.json");
}
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const NPM_URL = "https://registry.npmjs.org/nemar-cli/latest";
const FETCH_TIMEOUT_MS = 5000;

interface UpdateCache {
  checkedAt: number;
  latestVersion: string;
}

/**
 * Is `latest` actually newer than the running version?
 *
 * Compares with semver.gt() against the full current version, prerelease
 * suffix included. The comparator this replaced stripped the ENTIRE
 * prerelease suffix off the current version before comparing, so a stable
 * "0.9.15" release compared as merely EQUAL to a running "0.9.15-dev4" and
 * the update banner never fired for anyone on a -devN build -- a real
 * release is newer than a prerelease of the same X.Y.Z under semver
 * ordering, so that comparison should have come out true (#1163).
 * semver.gt() gets prerelease precedence right without any stripping.
 *
 * `latest` is guarded with semver.valid() because it can come from a cached
 * file on disk (readCache() only checks it's a string, not that it parses);
 * an invalid cached value degrades to "no update available" here rather than
 * throwing out of initUpdateCheck().
 *
 * Exported for direct unit testing as a supplement to the initUpdateCheck()
 * entry-point tests below (test/update-check.test.ts).
 */
export function isNewerVersion(latest: string): boolean {
  if (!semver.valid(latest)) return false;
  return semver.gt(latest, currentVersion);
}

function readCache(): UpdateCache | null {
  try {
    const cacheFile = getCacheFile();
    if (!existsSync(cacheFile)) return null;
    const raw = readFileSync(cacheFile, "utf-8");
    const data = JSON.parse(raw) as UpdateCache;
    if (typeof data.checkedAt !== "number" || typeof data.latestVersion !== "string") return null;
    return data;
  } catch (err) {
    if (process.env.VERBOSE) {
      process.stderr.write(
        `[update-check] Cache read failed: ${err instanceof Error ? err.message : err}\n`,
      );
    }
    return null;
  }
}

function writeCache(latestVersion: string): void {
  try {
    mkdirSync(getConfigDir(), { recursive: true });
    const cache: UpdateCache = { checkedAt: Date.now(), latestVersion };
    writeFileSync(getCacheFile(), JSON.stringify(cache));
  } catch (err) {
    if (process.env.VERBOSE) {
      process.stderr.write(
        `[update-check] Cache write failed: ${err instanceof Error ? err.message : err}\n`,
      );
    }
  }
}

async function fetchLatestVersion(): Promise<string | null> {
  try {
    const response = await fetch(NPM_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) {
      if (process.env.VERBOSE) {
        process.stderr.write(`[update-check] npm registry returned HTTP ${response.status}\n`);
      }
      return null;
    }
    const data = (await response.json()) as { version?: string };
    return data.version ?? null;
  } catch (err) {
    if (process.env.VERBOSE) {
      process.stderr.write(
        `[update-check] Fetch failed: ${err instanceof Error ? err.message : err}\n`,
      );
    }
    return null;
  }
}

function refreshCacheInBackground(): void {
  fetchLatestVersion()
    .then((version) => {
      if (version) writeCache(version);
    })
    .catch((err) => {
      if (process.env.VERBOSE) {
        process.stderr.write(
          `[update-check] Background refresh failed: ${err instanceof Error ? err.message : err}\n`,
        );
      }
    });
}

/** The real path of the running script, or the path as given when it cannot be resolved. */
function runningScriptPath(): string {
  const argv1 = process.argv[1] || "";
  if (!argv1) return "";
  try {
    return realpathSync(argv1);
  } catch {
    // A script path that does not resolve (deleted while running, a virtual path) still names
    // its directories, which is all the detection reads.
    return argv1;
  }
}

/** Is `path` inside the directory `dir`? Both are compared as given, with a separator between. */
function isInside(path: string, dir: string): boolean {
  if (!dir) return false;
  return path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
}

/**
 * How this CLI was installed, read from the running script's path.
 *
 * - bunx: the path names bunx or Bun's cache.
 * - npm: the real path lies under a `node_modules/nemar-cli/` directory that is not inside Bun's
 *   install directory (`BUN_INSTALL`, or `.bun` in the home directory), which is where a global
 *   Bun install lives.
 * - bun: a global Bun install, and anything not recognized (a source checkout, a compiled
 *   binary), because the Bun command works wherever Bun is, and the CLI runs on Bun.
 */
function detectInstallMethod(): CliInstallMethod {
  const argv1 = process.argv[1] || "";
  if (argv1.includes("bunx") || argv1.includes(".cache/bun")) return "bunx";

  const script = runningScriptPath();
  if (!script.includes(`${sep}node_modules${sep}${CLI_PACKAGE_NAME}${sep}`)) return "bun";
  const bunDirs = [process.env.BUN_INSTALL || "", join(homedir(), ".bun")];
  for (const dir of bunDirs) {
    if (!dir) continue;
    let real = dir;
    try {
      real = realpathSync(dir);
    } catch {
      // Bun's directory does not exist here, so the script cannot be inside it.
    }
    if (isInside(script, real) || isInside(script, dir)) return "bun";
  }
  return "npm";
}

/**
 * Initialize the update check. Returns the latest version if an update is
 * available, or null. On cold start (no cache), does a blocking fetch
 * (up to 5s) so the user sees the notice on their first run.
 */
export async function initUpdateCheck(): Promise<string | null> {
  if (process.env.NEMAR_NO_UPDATE_CHECK === "1") return null;

  const cache = readCache();

  if (cache) {
    const isFresh = Date.now() - cache.checkedAt < CACHE_TTL_MS;
    if (!isFresh) {
      refreshCacheInBackground();
    }
    return isNewerVersion(cache.latestVersion) ? cache.latestVersion : null;
  }

  // Cold start: no cache exists. Do a blocking fetch so the user sees
  // the update notice on their very first run.
  if (process.env.VERBOSE) {
    process.stderr.write("[update-check] First run, checking for updates...\n");
  }
  const latestVersion = await fetchLatestVersion();
  if (latestVersion) {
    writeCache(latestVersion);
    return isNewerVersion(latestVersion) ? latestVersion : null;
  }

  return null;
}

let bannerPrinted = false;

/**
 * Print update available banner to stderr (keeps stdout clean for piping).
 * Idempotent; only prints once per process.
 */
export function printUpdateBanner(latestVersion: string): void {
  if (bannerPrinted) return;
  bannerPrinted = true;

  const cmd = cliUpdateCommand(detectInstallMethod());
  const border = chalk.yellow("\u2500".repeat(50));
  const lines = [
    "",
    border,
    `${chalk.yellow("  Update available: ")}${chalk.dim(currentVersion)} -> ${chalk.green(latestVersion)}`,
    `${chalk.yellow("  Run: ")}${chalk.cyan(cmd)}`,
    border,
    "",
  ].join("\n");
  process.stderr.write(lines);
}
