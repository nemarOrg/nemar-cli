/**
 * CI TIER: process (it spawns scripts/ci/test-import-check.ts as a child process).
 *
 * The dangling-import check's command line (#1444): the exit codes CI reads and the default
 * directories. Each case writes a fixture tree to a fresh temp directory and runs the real script
 * on it with an environment built from nothing. The check's rules are in
 * test/test-import-check.unit.test.ts.
 *
 * Asserted: exit 0 on a clean tree, 1 on a dangling import (with its line on stderr), 2 on a
 * missing test directory, an empty one and an unknown option; and that with no directories given
 * it scans both test/ and backend/test/.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "scripts", "ci", "test-import-check.ts");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "test-import-check-cli-"));
  roots.push(root);
  const all = { "src/mod.ts": "export const present = 1;", ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = Bun.spawn([process.execPath, SCRIPT, ...args], {
    env: {},
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

describe("test-import-check.ts command line", () => {
  test("exits 0 on a tree whose imports all resolve", async () => {
    const root = tree({ "test/a.test.ts": 'import { present } from "../src/mod";' });
    const result = await run(["--cwd", root, "test"]);
    expect(result.stdout).toContain("test imports: every relative import resolves");
    expect(result.code).toBe(0);
  });

  test("exits 1 on a dangling import and prints its file and line", async () => {
    const root = tree({ "test/a.test.ts": '\nimport { gone } from "../src/mod";' });
    const result = await run(["--cwd", root, "test"]);
    expect(result.stderr).toContain("test/a.test.ts:2: '../src/mod' has no export 'gone'");
    expect(result.stderr).toContain("1 dangling import(s) in the test trees");
    expect(result.code).toBe(1);
  });

  test("with no directories given, a dangling import under backend/test exits 1", async () => {
    const root = tree({
      "test/a.test.ts": 'import { present } from "../src/mod";',
      "backend/src/svc.ts": "export const svc = 1;",
      "backend/test/b.test.ts": 'import { gone } from "../src/svc";',
    });
    const result = await run(["--cwd", root]);
    expect(result.stderr).toContain("backend/test/b.test.ts:1: '../src/svc' has no export 'gone'");
    expect(result.code).toBe(1);
  });

  test("exits 2 when a test directory is missing", async () => {
    const root = tree({ "test/a.test.ts": 'import { present } from "../src/mod";' });
    const result = await run(["--cwd", root]);
    expect(result.stderr).toContain("test directory not found: backend/test");
    expect(result.code).toBe(2);
  });

  test("exits 2 when a test directory holds no .ts file", async () => {
    const root = tree({ "test/notes.md": "nothing" });
    const result = await run(["--cwd", root, "test"]);
    expect(result.stderr).toContain("no .ts files under test directory: test");
    expect(result.code).toBe(2);
  });

  test("exits 2 on an unknown option", async () => {
    const result = await run(["--bogus"]);
    expect(result.stderr).toContain("unknown option: --bogus");
    expect(result.code).toBe(2);
  });
});
