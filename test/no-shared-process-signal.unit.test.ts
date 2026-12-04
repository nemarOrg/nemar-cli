/**
 * No test file signals the Bun process it runs in (#2823).
 *
 * `bun test` runs many files in ONE process (one per shard in the nightly), so a signal a test emits on
 * `process`, or sends to its own pid, reaches every SIGINT listener any earlier file left behind. One of
 * those that exits ended the nightly with 130 and no failing test. A test that needs to drive a listener
 * calls the listener it added (see `interrupt` in `compute-wait.unit.test.ts`).
 *
 * This fence reads every `*.test.ts` under `test/` and `backend/test/` and fails, naming file and line, on
 * an emit of a `SIG...` event on `process` or a `process.kill` aimed at `process.pid` or at 0 (the process group). A helper that runs as
 * its own child process (the scripts under `test/helpers/` started with `Bun.spawn`, such as
 * `prime-runner.ts`) may signal itself: it is not a `*.test.ts`, so it is out of this fence's reach by
 * construction.
 *
 * Real filesystem, no mocks.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCANNED = ["test", join("backend", "test")];

const SELF_SIGNAL = [
  /process\.emit\(\s*["'`]SIG/,
  /process\.kill\(\s*process\.pid\b/,
  // pid 0 is the whole process group, the test runner included
  /process\.kill\(\s*0\s*[,)]/,
];

/** Every `*.test.ts` under `dir`, as paths relative to the repository root. */
function testFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".test.ts"))
    .map((e) => relative(ROOT, join(e.parentPath, e.name)))
    .filter((f) => !f.split("/").includes("node_modules"))
    .sort();
}

/** `file:line: text` for each line of `source` that signals its own process. */
function offenses(file: string, source: string): string[] {
  return source
    .split("\n")
    .flatMap((line, i) =>
      SELF_SIGNAL.some((re) => re.test(line)) ? [`${file}:${i + 1}: ${line.trim()}`] : [],
    );
}

describe("no test file signals the shared process", () => {
  test("the detector sees each form it is meant to catch, and not a signal to a child", () => {
    // each sample is split, so that this file's own source does not match
    const sample = [
      `process.emit(${'"'}SIGINT");`,
      `process.emit(${"'"}SIGTERM');`,
      `process.kill(${"process.pid"}, "SIGINT");`,
      `process.emit(${"`"}SIGINT\`);`,
      `process.kill(${"0"}, "SIGTERM");`,
      "process.kill(child.pid, 'SIGKILL');",
      "process.kill(pid, 0);",
    ].join("\n");
    expect(offenses("sample.test.ts", sample).map((o) => o.split(":")[1])).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
  });

  test("the scan covers both test trees", () => {
    const files = SCANNED.flatMap(testFiles);
    expect(files).toContain("test/compute-wait.unit.test.ts");
    expect(files.some((f) => f.startsWith("backend/test/"))).toBe(true);
  });

  test("no *.test.ts emits a signal on process or kills its own pid", () => {
    const found = SCANNED.flatMap(testFiles).flatMap((f) =>
      offenses(f, readFileSync(join(ROOT, f), "utf8")),
    );
    expect(found).toEqual([]);
  });
});
