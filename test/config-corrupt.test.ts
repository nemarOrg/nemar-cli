/**
 * A config.json that is not valid JSON (#2143). Real subprocesses against the real CLI entry
 * point, an isolated NEMAR_CONFIG_DIR, and an environment built from nothing: no real config is
 * read and no request is made (these commands fail before reaching the network).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const BROKEN = '{"activeAccount": "x", "accounts": {';

let dir: string;
let home: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nemar-corrupt-"));
  home = mkdtempSync(join(tmpdir(), "nemar-corrupt-home-"));
  writeFileSync(join(dir, "config.json"), BROKEN);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "run", ENTRY, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      NEMAR_CONFIG_DIR: dir,
      NEMAR_NO_UPDATE_CHECK: "1",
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
  for (const args of [
    ["auth", "status"],
    ["auth", "whoami"],
    ["dataset", "list"],
  ]) {
    test(`nemar ${args.join(" ")} names the file, says it is not valid JSON, and how to recover`, async () => {
      const { code, stdout, stderr } = await run(args);
      const out = stdout + stderr;
      const path = join(dir, "config.json");
      expect(code).not.toBe(0);
      expect(out).toContain(path);
      expect(out).toContain("not valid JSON");
      expect(out).toContain("Move it aside");
      expect(out).toContain("nemar auth login");
      // The bare parser message and the bug-report nudge are what the issue complained about.
      expect(out).not.toContain("JSON Parse error");
      expect(out).not.toContain("Run again with --debug");
      expect(out).not.toContain("issues/new");
    }, 30_000);
  }

  test("the file is left byte for byte as it was, and nothing is created beside it", async () => {
    await run(["auth", "status"]);
    await run(["auth", "logout"]);
    expect(readFileSync(join(dir, "config.json"), "utf8")).toBe(BROKEN);
    expect(readdirSync(dir)).toEqual(["config.json"]);
  }, 60_000);

  test("commands that do not read the config still work", async () => {
    const { code, stdout } = await run(["--version"]);
    expect(code).toBe(0);
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 30_000);
});

describe("ConfigCorruptError, in process", () => {
  test("getConfig throws it with the path, and a valid file afterward is read again", async () => {
    const prior = process.env.NEMAR_CONFIG_DIR;
    process.env.NEMAR_CONFIG_DIR = dir;
    try {
      const { ConfigCorruptError, getConfig, __resetStoreCacheForTesting } = await import(
        "../src/lib/config.js"
      );
      __resetStoreCacheForTesting();
      let caught: unknown;
      try {
        getConfig();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ConfigCorruptError);
      expect((caught as InstanceType<typeof ConfigCorruptError>).path).toBe(
        join(dir, "config.json"),
      );
      // The failed build is not cached: once the user repairs the file, the next call works.
      writeFileSync(join(dir, "config.json"), "{}");
      expect(getConfig().apiKey).toBeUndefined();
    } finally {
      if (prior === undefined) Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
      else process.env.NEMAR_CONFIG_DIR = prior;
    }
  });
});
