/**
 * No test code signals the Bun process it runs in (#2823).
 *
 * `bun test` runs many files in ONE process (one per shard in the nightly), so a signal a test emits on
 * `process`, or sends to its own pid, reaches every SIGINT listener any earlier file left behind. One of
 * those that exits ended the nightly with 130 and no failing test. A test that needs to drive a listener
 * calls the listener it added (see `interrupt` in `compute-wait.unit.test.ts`).
 *
 * This fence reads every `.ts` file under `test/` and `backend/test/` (test files, preloads and the helper
 * modules a test imports all run in the shared process) and fails, naming file and line, on an emit of a
 * `SIG...` event on `process`, or a `process.kill` aimed at `process.pid` or at 0 (the process group, the
 * runner included). Signals sent to a child pid are fine. A script that runs as its own child process may
 * signal itself; each one is listed in `OWN_PROCESS` with its reason.
 *
 * It reads lines of text, so some forms stay out of its reach: a computed or variable signal name
 * (`process.emit(name)`), an alias of `process` (`const p = process; p.emit(...)`), and a call split across
 * lines. Review catches those.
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

/** Scripts that run as their own child process, so signaling themselves reaches no shared runner. */
const OWN_PROCESS: Record<string, string> = {
  "test/helpers/prime-runner.ts":
    "started by upload-index-prime.unit.test.ts with Bun.spawn, it interrupts its own run",
};

/** Every `.ts` file under `dir`, as paths relative to the repository root. */
function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => relative(ROOT, join(e.parentPath, e.name)))
    .filter((f) => !f.split("/").includes("node_modules"))
    .sort();
}

const scanned = () => SCANNED.flatMap(sourceFiles).filter((f) => !(f in OWN_PROCESS));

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

  test("the scan covers both test trees and the helpers, and every own-process entry exists", () => {
    const all = SCANNED.flatMap(sourceFiles);
    const files = scanned();
    expect(files).toContain("test/compute-wait.unit.test.ts");
    expect(files).toContain("test/helpers/isolated-cli.ts");
    expect(files.some((f) => f.startsWith("backend/test/"))).toBe(true);
    for (const own of Object.keys(OWN_PROCESS)) {
      expect(all).toContain(own);
      expect(files).not.toContain(own);
    }
  });

  test("no file in the shared process emits a signal on process or kills its own pid or group", () => {
    const found = scanned().flatMap((f) => offenses(f, readFileSync(join(ROOT, f), "utf8")));
    expect(found).toEqual([]);
  });
});
