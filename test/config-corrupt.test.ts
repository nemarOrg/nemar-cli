/**
 * A config.json that is not valid JSON (#2143, #2607). Real subprocesses against the real CLI
 * entry point, an isolated NEMAR_CONFIG_DIR, and an environment built from nothing: no real
 * config is read, and the stand-in below records every request so a test can say none was made.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigCorruptError,
  __resetStoreCacheForTesting,
  assertConfigFileParses,
  getConfig,
} from "../src/lib/config.js";
import { resetReportedExit, wasReportedExit } from "../src/lib/debug-log.js";

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const BROKEN = '{"activeAccount": "x", "accounts": {';

let dir: string;
let home: string;
/** Every request the stand-in received in the current test, as "METHOD /path". */
let requests: string[] = [];

// Every spawned CLI is pointed here through TEST_API_URL, so no request leaves the machine.
// /notices is the startup request; anything else answers the way the real API answers a malformed id.
const standIn = Bun.serve({
  port: 0,
  fetch(req) {
    requests.push(`${req.method} ${new URL(req.url).pathname}`);
    if (new URL(req.url).pathname === "/notices") return Response.json({ notices: [] });
    return Response.json({ error: "Invalid dataset ID format" }, { status: 400 });
  },
});

afterAll(() => {
  standIn.stop(true);
});

beforeEach(() => {
  requests = [];
  dir = mkdtempSync(join(tmpdir(), "nemar-corrupt-"));
  home = mkdtempSync(join(tmpdir(), "nemar-corrupt-home-"));
  writeFileSync(join(dir, "config.json"), BROKEN);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

async function run(
  args: string[],
  path = process.env.PATH ?? "",
  configDir = dir,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, "run", ENTRY, ...args], {
    env: {
      PATH: path,
      HOME: home,
      NEMAR_CONFIG_DIR: configDir,
      NEMAR_NO_UPDATE_CHECK: "1",
      TEST_API_URL: `http://127.0.0.1:${standIn.port}`,
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

describe("a corrupted config.json", () => {
  // Every command is stopped before its action, so none can relabel the failure (#2607):
  // `dataset download` and `dataset status` used to answer "Could not reach the backend", and
  // `dataset list` and `dataset search` printed the bug-report hint under their own headline.
  // `dataset screen` is a local-only command and `auth git-credential` is the credential helper
  // git runs. (`dataset validate`, which reads no config at all, is the --debug case below.)
  for (const args of [
    ["auth", "status"],
    ["auth", "whoami"],
    ["dataset", "list"],
    ["dataset", "download", "nm099900"],
    ["dataset", "status", "nm099900"],
    ["dataset", "search", "word"],
    ["admin", "users"],
    ["dataset", "screen", "."],
    ["doctor"],
    ["completion", "refresh"],
    ["auth", "git-credential", "get"],
  ]) {
    test(`nemar ${args.join(" ")} names the file and the recovery, and sends nothing`, async () => {
      const { code, stdout, stderr } = await run(args);
      const out = stdout + stderr;
      const path = join(dir, "config.json");
      expect(out).toContain(path);
      expect(out).toContain("not valid JSON");
      expect(out).toContain("Move it aside");
      expect(out).toContain("nemar auth login");
      expect(code).toBe(1);
      // The bare parser message is what #2143 complained about.
      expect(out).not.toContain("JSON Parse error");
      // Not a network failure, and not a defect to file.
      expect(out).not.toContain("Could not reach the backend");
      expect(out).not.toContain("Run again with --debug");
      expect(out).not.toContain("issues/new");
      // The report is the whole output: no command got as far as its own first line.
      expect(stdout).toBe("");
      expect(stderr.trim().split("\n")).toHaveLength(2);
      expect(requests).toEqual([]);
    }, 30_000);
  }

  test("a moved admin command prints its moved message and nothing else", async () => {
    const { code, stdout, stderr } = await run(["admin", "publish", "nm099900"]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr.trim()).toBe(
      "'nemar admin publish' moved to 'nemar admin dataset publish'. Nothing was run.",
    );
    expect(requests).toEqual([]);
  }, 30_000);

  test("--help exits 0, for the root and for a command", async () => {
    for (const args of [["--help"], ["dataset", "list", "--help"]]) {
      const { code, stdout, stderr } = await run(args);
      expect(code).toBe(0);
      expect(stdout).toContain("Usage: nemar");
      expect(stdout + stderr).not.toContain("not valid JSON");
    }
    expect(requests).toEqual([]);
  }, 60_000);

  test("a completion script is still printed: a shell startup file runs it", async () => {
    const { code, stdout, stderr } = await run(["completion", "zsh"]);
    expect(code).toBe(0);
    expect(stdout).toContain("#compdef nemar");
    expect(stderr).not.toContain("not valid JSON");
  }, 30_000);

  test("the file is left byte for byte as it was, and nothing is created beside it", async () => {
    await run(["auth", "status"]);
    await run(["auth", "logout"]);
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe(BROKEN);
    expect(readdirSync(dir)).toEqual(["config.json"]);
  }, 60_000);

  test("--debug: the corrupt-config failure prints no bug-report hint and no debug-log line", async () => {
    const { code, stdout, stderr } = await run(["--debug", "auth", "status"]);
    const out = stdout + stderr;
    expect(code).toBe(1);
    expect(out).toContain("not valid JSON");
    expect(out).not.toContain("Run again with --debug");
    expect(out).not.toContain("Debug log:");
  }, 30_000);

  test("--debug: a command that reads no config is refused the same way, with no debug-log line", async () => {
    // `dataset validate` reads no config. Before the check in the root hook it ran on (and, with an
    // empty PATH, failed on the missing Deno runtime); now the broken file is reported first.
    const { code, stdout, stderr } = await run(
      ["--debug", "dataset", "validate", "/nonexistent-qw"],
      home,
    );
    const out = stdout + stderr;
    expect(code).toBe(1);
    expect(out).toContain("not valid JSON");
    expect(out).not.toContain("Deno");
    expect(out).not.toContain("Run again with --debug");
    expect(out).not.toContain("Debug log:");
  }, 30_000);

  test("--version still works", async () => {
    const { code, stdout } = await run(["--version"]);
    expect(code).toBe(0);
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 30_000);
});

describe("the check before every command leaves a sound config directory alone", () => {
  // `dataset screen` is local-only: it reads no config and sends nothing, so anything that
  // changed in the config directory during the run was changed by the check in the root hook.
  test("no config directory: the command runs, and the directory is not created", async () => {
    const absent = join(dir, "absent");
    const { code, stdout } = await run(["dataset", "screen", home], undefined, absent);
    expect(code).toBe(0);
    expect(stdout).toContain("Identifier screen:");
    expect(existsSync(absent)).toBe(false);
    expect(requests).toEqual([]);
  }, 30_000);

  test("an empty config directory: the command runs, and nothing is created in it", async () => {
    rmSync(join(dir, "config.json"));
    const { code } = await run(["dataset", "screen", home]);
    expect(code).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  }, 30_000);

  test("a valid file from before accounts: the command runs; no migration, no mode change", async () => {
    // Building the store would move these flat fields under `accounts` and tighten the mode.
    const legacy = '{"apiKey": "dummy-key", "username": "someone"}';
    const path = join(dir, "config.json");
    writeFileSync(path, legacy);
    chmodSync(path, 0o644);
    const { code } = await run(["dataset", "screen", home]);
    expect(code).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(legacy);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o644);
    expect(readdirSync(dir)).toEqual(["config.json"]);
  }, 30_000);
});

describe("ConfigCorruptError, in process", () => {
  test("getConfig throws it with the path, and a valid file afterward is read again", async () => {
    const prior = process.env.NEMAR_CONFIG_DIR;
    process.env.NEMAR_CONFIG_DIR = dir;
    try {
      resetReportedExit();
      __resetStoreCacheForTesting();
      let caught: unknown;
      try {
        getConfig();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ConfigCorruptError);
      // The check the CLI makes before every command gives the same verdict as the store.
      expect(() => assertConfigFileParses()).toThrow(ConfigCorruptError);
      expect((caught as InstanceType<typeof ConfigCorruptError>).path).toBe(
        join(dir, "config.json"),
      );
      // The failed build is not cached: once the user repairs the file, the next call works.
      writeFileSync(join(dir, "config.json"), "{}");
      expect(() => assertConfigFileParses()).not.toThrow();
      expect(getConfig().apiKey).toBeUndefined();
      // The library throws; it does not decide how the process exits.
      expect(wasReportedExit()).toBe(false);
    } finally {
      resetReportedExit();
      __resetStoreCacheForTesting();
      if (prior === undefined) Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
      else process.env.NEMAR_CONFIG_DIR = prior;
    }
  });
});
