/**
 * A config.json that is not valid JSON (#2143, #2607). Real subprocesses against the real CLI
 * entry point, an isolated NEMAR_CONFIG_DIR, and an environment built from nothing: no real
 * config is read, and the stand-in below records every request so a test can say none was made.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigCorruptError,
  __resetStoreCacheForTesting,
  assertConfigFileUsable,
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

/**
 * Run the CLI. `path` replaces PATH; `env` is laid over the base environment, and a key given as
 * undefined is left out of it (NEMAR_CONFIG_DIR, to let HOME decide where the config lives).
 */
async function run(
  args: string[],
  opts: { path?: string; env?: Record<string, string | undefined> } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: Record<string, string> = {};
  const merged: Record<string, string | undefined> = {
    PATH: opts.path ?? process.env.PATH ?? "",
    HOME: home,
    NEMAR_CONFIG_DIR: dir,
    NEMAR_NO_UPDATE_CHECK: "1",
    TEST_API_URL: `http://127.0.0.1:${standIn.port}`,
    NO_COLOR: "1",
    ...opts.env,
  };
  for (const [key, value] of Object.entries(merged)) if (value !== undefined) env[key] = value;
  const proc = Bun.spawn([process.execPath, "run", ENTRY, ...args], {
    env,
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

  for (const shell of ["bash", "zsh", "fish"]) {
    test(`completion ${shell} still prints its script: a shell startup file runs it`, async () => {
      const { code, stdout, stderr } = await run(["completion", shell]);
      expect(code).toBe(0);
      expect(stdout).toContain("nemar");
      expect(stdout.length).toBeGreaterThan(200);
      expect(stderr).toBe("");
      expect(requests).toEqual([]);
    }, 30_000);
  }

  test("doctor runs, exits 0 and reports the file as a finding", async () => {
    const { code, stdout, stderr } = await run(["doctor"]);
    expect(code).toBe(0);
    expect(stdout).toContain("NEMAR environment check");
    expect(stdout).toContain("Account config");
    expect(stdout).toContain(
      `The NEMAR config file is not valid JSON: ${join(dir, "config.json")}`,
    );
    expect(stdout).toContain("Move it aside");
    expect(stdout).toContain("nemar auth login");
    expect(stderr).not.toContain("Run again with --debug");
    expect(requests).toEqual([]);
  }, 60_000);

  test("doctor --report and --debug doctor run, name the file and the reason, and send nothing", async () => {
    for (const args of [
      ["doctor", "--report"],
      ["--debug", "doctor", "--report"],
    ]) {
      const { code, stdout } = await run(args);
      expect(code).toBe(0);
      expect(stdout).toContain("CLI version:");
      expect(stdout).toContain(join(dir, "config.json"));
      expect(stdout).toContain("not valid JSON");
    }
    expect(requests).toEqual([]);
  }, 90_000);

  test("doctor with a sound config reports no config finding", async () => {
    writeFileSync(join(dir, "config.json"), "{}");
    const { code, stdout } = await run(["doctor"]);
    expect(code).toBe(0);
    expect(stdout).not.toContain("Account config");
  }, 60_000);

  test("the update check does not run: no banner from a cache that names a newer version", async () => {
    // The cache is fresh, so a run that reached the update check would read it, send nothing,
    // and print the banner on exit. The stopped run prints its two lines and leaves the cache.
    const cache = JSON.stringify({ checkedAt: Date.now(), latestVersion: "99.0.0" });
    writeFileSync(join(dir, "update-check.json"), cache);
    const { code, stdout, stderr } = await run(["dataset", "list"], {
      env: { NEMAR_NO_UPDATE_CHECK: undefined },
    });
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("not valid JSON");
    expect(stderr).not.toContain("99.0.0");
    expect(stderr.trim().split("\n")).toHaveLength(2);
    expect(readFileSync(join(dir, "update-check.json"), "utf8")).toBe(cache);
    expect(requests).toEqual([]);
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
      {
        path: home,
      },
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

describe("a config.json the store cannot use, whatever is wrong with it", () => {
  const NOT_JSON = "The NEMAR config file is not valid JSON: ";
  const NOT_OBJECT = "The NEMAR config file does not hold a JSON object: ";
  const cases: [name: string, content: string, sentence: string][] = [
    ["an empty file", "", NOT_JSON],
    ["whitespace only", " \n\t ", NOT_JSON],
    ["a byte-order mark before the object", "\uFEFF{}", NOT_JSON],
    ["text after the object", "{} x", NOT_JSON],
    ["an array", "[]", NOT_OBJECT],
    ["null", "null", NOT_OBJECT],
    ["a string", '"x"', NOT_OBJECT],
    ["a number", "5", NOT_OBJECT],
    [
      "a field of the wrong type",
      '{"apiKey": 5}',
      "The NEMAR config file holds a field of the wrong type (apiKey must be string): ",
    ],
    [
      "accounts as an array",
      '{"accounts": []}',
      "The NEMAR config file holds a field of the wrong type (accounts must be object): ",
    ],
  ];

  /** Exit 1, nothing on stdout, the sentence with the path, the recovery, no relabel, no request. */
  function expectRefused(
    result: { code: number; stdout: string; stderr: string },
    sentence: string,
    path: string,
  ): void {
    expect(result.stderr).toContain(sentence + path);
    expect(result.stderr).toContain(`mv "${path}" "${path}.bak"`);
    expect(result.stderr).toContain("nemar auth login");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim().split("\n")).toHaveLength(2);
    expect(result.stderr).not.toContain("Could not reach the backend");
    expect(result.stderr).not.toContain("Run again with --debug");
    expect(requests).toEqual([]);
  }

  for (const [name, content, sentence] of cases) {
    test(`${name}: dataset status is refused with the fitting sentence`, async () => {
      const path = join(dir, "config.json");
      writeFileSync(path, content);
      expectRefused(await run(["dataset", "status", "nm099900"]), sentence, path);
      expect(readFileSync(path, "utf8")).toBe(content);
      expect(readdirSync(dir)).toEqual(["config.json"]);
    }, 30_000);
  }

  // A mode means nothing on Windows, and root reads a mode-000 file.
  const modeApplies = process.platform !== "win32" && process.getuid?.() !== 0;
  test.skipIf(!modeApplies)(
    "a file with mode 000: refused as unreadable",
    async () => {
      const path = join(dir, "config.json");
      writeFileSync(path, "{}");
      chmodSync(path, 0o000);
      try {
        const result = await run(["dataset", "status", "nm099900"]);
        expectRefused(result, "The NEMAR config file cannot be read (EACCES): ", path);
        expect(result.stderr).toContain("Make it a file your user can read");
        expect(statSync(path).mode & 0o777).toBe(0o000);
      } finally {
        chmodSync(path, 0o600);
      }
    },
    30_000,
  );

  test("a directory at the path: refused as unreadable", async () => {
    const path = join(dir, "config.json");
    rmSync(path);
    mkdirSync(path);
    const result = await run(["dataset", "status", "nm099900"]);
    expectRefused(result, "The NEMAR config file cannot be read (EISDIR): ", path);
    expect(statSync(path).isDirectory()).toBe(true);
  }, 30_000);

  test("an old-location file that is not JSON is reported under its own path and not copied", async () => {
    // No NEMAR_CONFIG_DIR: the config lives under the isolated HOME, where the store would first
    // copy a file from the old location. ~/.config/nemar-nodejs is an old location everywhere.
    const oldDir = join(home, ".config", "nemar-nodejs");
    const oldPath = join(oldDir, "config.json");
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(oldPath, BROKEN);
    const env = { NEMAR_CONFIG_DIR: undefined };
    for (const args of [
      ["dataset", "status", "nm099900"],
      ["auth", "status"],
    ]) {
      expectRefused(await run(args, { env }), NOT_JSON, oldPath);
    }
    expect(existsSync(join(home, ".config", "nemar"))).toBe(false);
    // `doctor --report` is not stopped by the check; the store itself refuses the copy.
    const report = await run(["doctor", "--report"], { env });
    expect(report.code).toBe(0);
    expect(report.stdout).toContain(NOT_JSON + oldPath);
    expect(readFileSync(oldPath, "utf8")).toBe(BROKEN);
    expect(readdirSync(oldDir)).toEqual(["config.json"]);
    expect(existsSync(join(home, ".config", "nemar", "config.json"))).toBe(false);
  }, 90_000);

  for (const [name, content, sentence] of [
    ["an array", "[]", NOT_OBJECT],
    [
      "a field of the wrong type",
      '{"apiKey": 5}',
      "The NEMAR config file holds a field of the wrong type (apiKey must be string): ",
    ],
  ]) {
    test(`an old-location file that is JSON and unusable (${name}) is refused, not copied, and the printed recovery ends it`, async () => {
      const oldDir = join(home, ".config", "nemar-nodejs");
      const oldPath = join(oldDir, "config.json");
      mkdirSync(oldDir, { recursive: true });
      writeFileSync(oldPath, content);
      const env = { NEMAR_CONFIG_DIR: undefined };
      for (const args of [
        ["dataset", "status", "nm099900"],
        ["auth", "status"],
      ]) {
        expectRefused(await run(args, { env }), sentence, oldPath);
      }
      expect(readFileSync(oldPath, "utf8")).toBe(content);
      expect(readdirSync(oldDir)).toEqual(["config.json"]);
      expect(existsSync(join(home, ".config", "nemar"))).toBe(false);
      // The recovery the message prints: mv "<path>" "<path>.bak". Nothing is copied back.
      renameSync(oldPath, `${oldPath}.bak`);
      const after = await run(["auth", "status"], { env });
      expect(after.code).toBe(0);
      expect(after.stdout + after.stderr).not.toContain("The NEMAR config file");
      expect(readFileSync(`${oldPath}.bak`, "utf8")).toBe(content);
    }, 90_000);
  }

  test("an old-location file that parses is still copied to the new location", async () => {
    const oldDir = join(home, ".config", "nemar-nodejs");
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, "config.json"), "{}");
    const { code, stderr } = await run(["auth", "status"], {
      env: { NEMAR_CONFIG_DIR: undefined },
    });
    expect(stderr).toContain("Config migrated from");
    expect(stderr).not.toContain("not valid JSON");
    expect(code).toBe(0);
    expect(readFileSync(join(home, ".config", "nemar", "config.json"), "utf8")).toBe("{}");
  }, 30_000);
});

describe("the check before every command leaves a sound config directory alone", () => {
  // `dataset screen` is local-only: it reads no config and sends nothing, so anything that
  // changed in the config directory during the run was changed by the check in the root hook.
  test("no config directory: the command runs, and the directory is not created", async () => {
    const absent = join(dir, "absent");
    const { code, stdout } = await run(["dataset", "screen", home], {
      env: { NEMAR_CONFIG_DIR: absent },
    });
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
      expect(() => assertConfigFileUsable()).toThrow(ConfigCorruptError);
      expect((caught as InstanceType<typeof ConfigCorruptError>).path).toBe(
        join(dir, "config.json"),
      );
      // The failed build is not cached: once the user repairs the file, the next call works.
      writeFileSync(join(dir, "config.json"), "{}");
      expect(() => assertConfigFileUsable()).not.toThrow();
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
