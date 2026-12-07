/**
 * The shared-config guard in test/helpers/config-dir-preload.ts (#2822): a test that leaves an
 * API key in the process-wide temporary NEMAR_CONFIG_DIR fails, and the key is gone before the
 * next file runs.
 *
 * The guard is a preload hook, so it is only observable from outside a test process: this file
 * writes three small test files and a bunfig.toml that preloads the real guard into a temporary
 * directory and runs `bun test` there, in an environment built from nothing. The middle file
 * stores a key the way test/contract-live.test.ts used to, through the CLI's own `setConfig`.
 *
 * CI TIER: unit-pure. Offline: the child `bun test` makes no request.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHARED_CONFIG_KEY_MESSAGE } from "./helpers/config-dir-preload";

// One child `bun test` run; a slow runner needs more than the default 5 seconds.
setDefaultTimeout(60_000);

const PRELOAD = join(import.meta.dir, "helpers", "config-dir-preload.ts");
const CONFIG_MODULE = join(import.meta.dir, "..", "src", "lib", "config.ts");

let dir: string;
let home: string;
let output = "";
let exitCode = -1;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "nemar-guard-fixture-"));
  home = mkdtempSync(join(tmpdir(), "nemar-guard-home-"));
  writeFileSync(join(dir, "bunfig.toml"), `[test]\npreload = [${JSON.stringify(PRELOAD)}]\n`);
  writeFileSync(
    join(dir, "a-before.test.ts"),
    ['import { test } from "bun:test";', 'test("a file before it is untouched", () => {});'].join(
      "\n",
    ),
  );
  writeFileSync(
    join(dir, "b-stores-key.test.ts"),
    [
      'import { describe, test } from "bun:test";',
      `import { setConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
      'describe("a live suite", () => {',
      '  test("stores a key in the shared directory", () => {',
      '    setConfig("apiKey", "nmr_fixture_guard_key");',
      "  });",
      '  test("a later test in the same file passes", () => {});',
      "});",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "c-after.test.ts"),
    [
      'import { expect, test } from "bun:test";',
      `import { getConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
      'test("a later file runs signed out", () => {',
      "  expect(getConfig().apiKey).toBeUndefined();",
      "});",
    ].join("\n"),
  );
  const proc = Bun.spawn(
    ["bun", "test", "./a-before.test.ts", "./b-stores-key.test.ts", "./c-after.test.ts"],
    {
      cwd: dir,
      // Built from nothing: no NEMAR_CONFIG_DIR, so the preload makes the shared directory.
      env: { PATH: process.env.PATH ?? "", HOME: home, TMPDIR: tmpdir(), NO_COLOR: "1" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  output = `${stdout}\n${stderr}`;
  exitCode = await proc.exited;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("a key left in the shared test config directory", () => {
  test("fails the run with the guard's message", () => {
    expect(exitCode).not.toBe(0);
    expect(output).toContain(SHARED_CONFIG_KEY_MESSAGE);
  });

  test("fails exactly the test that stored it, and no other", () => {
    expect(output).toMatch(/\(fail\) a live suite > stores a key in the shared directory/);
    expect(output).toMatch(/\b3 pass\b/);
    expect(output).toMatch(/\b1 fail\b/);
  });

  test("is removed, so a later file runs signed out", () => {
    expect(output).toMatch(/\(pass\) a later file runs signed out/);
  });
});
