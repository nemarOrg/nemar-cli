/**
 * Every caller of `pushToGitHub` reads its warning (#2600).
 *
 * `pushToGitHub` answers `{ success: true, warning }` when the current branch reached the remote
 * and the git-annex branch did not. For a deposit that is not a success: the objects are in S3
 * and the pointers are on `main`, but nothing on GitHub says where the objects are, so no clone
 * can get the data. The upload's push step once took `success` at face value, stamped itself
 * done, and no re-run ever pushed the branch.
 *
 * The return shape was not changed to make that impossible, because the function has a dozen
 * callers on the import, fleet, sandbox, normalize and exemplar paths that already read
 * `{ success, warning }` correctly, and a new shape would rewrite every one of them for the sake
 * of the one that did not. This scan holds the rule instead: it reads every `.ts` file under
 * `src/` and fails, naming file and line, on a call whose result is not read in one of the ways
 * {@link readsTheWarning} accepts within the 25 lines that follow. Nothing is exempt: the
 * allow-list is empty, and a caller that needs an exemption needs a fix.
 *
 * CI TIER: unit-pure. Offline: it reads source files from disk and runs nothing.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const WINDOW = 25;
/** Files exempt from the rule. Empty, and meant to stay empty. */
const ALLOWED: string[] = [];

const CALL = /\bpushToGitHub\(/;
const DECLARATION = /\bfunction pushToGitHub\(/;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;
const ASSIGNED = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+pushToGitHub\(/;

/**
 * Whether the call on `lines[at]` has its outcome for the git-annex branch read. Three readings
 * count:
 *  - the result is passed to `annexBranchPushFailure`, the helper that turns the warning into a
 *    failure (on the call's own line, the line before it, or by name within the window);
 *  - the result's `.warning` is read within the window;
 *  - `pushAnnexBranchToGitHub` is called within the window, which pushes the git-annex branch
 *    again and reports its own failure, a stricter answer than the warning it replaces.
 */
function readsTheWarning(lines: string[], at: number): boolean {
  const window = lines.slice(at, at + WINDOW + 1).join("\n");
  const name = ASSIGNED.exec(lines[at])?.[1];
  if (name === undefined) {
    return /\bannexBranchPushFailure\(/.test(`${lines[at - 1] ?? ""}\n${lines[at]}`);
  }
  const escaped = name.replace(/\$/g, "\\$");
  return (
    new RegExp(`\\b${escaped}\\.warning\\b`).test(window) ||
    new RegExp(`\\bannexBranchPushFailure\\(\\s*${escaped}\\b`).test(window) ||
    /\bpushAnnexBranchToGitHub\(/.test(window)
  );
}

interface Call {
  file: string;
  line: number;
  read: boolean;
}

/** Every call of `pushToGitHub` in `text`, comments and the declaration left out. */
function callsIn(file: string, text: string): Call[] {
  const lines = text.split("\n");
  const calls: Call[] = [];
  lines.forEach((line, i) => {
    if (!CALL.test(line) || COMMENT_LINE.test(line) || DECLARATION.test(line)) return;
    calls.push({ file, line: i + 1, read: readsTheWarning(lines, i) });
  });
  return calls;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const calls = sourceFiles(join(ROOT, "src")).flatMap((full) =>
  callsIn(relative(ROOT, full), readFileSync(full, "utf8")),
);

describe("every caller of pushToGitHub reads its warning", () => {
  test("the scan sees the callers, the upload's push step among them", () => {
    const files = new Set(calls.map((c) => c.file));
    expect(files.has("src/lib/upload/finalize.ts")).toBe(true);
    expect(files.has("src/commands/dataset.ts")).toBe(true);
    expect(files.has("src/lib/import-openneuro.ts")).toBe(true);
    // The declaration is not a call of itself.
    expect(files.has("src/lib/git-annex/clone-push.ts")).toBe(false);
    expect(calls.length).toBeGreaterThanOrEqual(10);
  });

  test("no caller under src/ ignores the warning, and nothing is exempt", () => {
    expect(ALLOWED).toEqual([]);
    const ignoring = calls
      .filter((c) => !c.read && !ALLOWED.includes(c.file))
      .map((c) => `${c.file}:${c.line}`);
    expect(
      ignoring,
      `pushToGitHub's result is used without reading .warning (main pushed, git-annex branch not): ${ignoring.join(", ")}`,
    ).toEqual([]);
  });

  test("the rule fails a caller that reads success alone, and passes each accepted reading", () => {
    const ignoring = [
      "  const pushed = await pushToGitHub(path, 'origin');",
      "  if (!pushed.success) return FAIL;",
      "  markStepCompleted(progress, 'github_push');",
    ].join("\n");
    expect(callsIn("a.ts", ignoring)).toEqual([{ file: "a.ts", line: 1, read: false }]);

    // Reading another value's warning is not reading this one's.
    const otherName = `${ignoring}\n  if (saved.warning) console.log(saved.warning);`;
    expect(callsIn("a.ts", otherName)[0]?.read).toBe(false);

    // A reading past the window is not a reading.
    const tooLate = [
      "  const pushed = await pushToGitHub(path, 'origin');",
      ...Array.from({ length: WINDOW }, () => "  step();"),
      "  if (pushed.warning) return FAIL;",
    ].join("\n");
    expect(callsIn("a.ts", tooLate)[0]?.read).toBe(false);

    const discarded = "  await pushToGitHub(path, 'origin');";
    expect(callsIn("a.ts", discarded)[0]?.read).toBe(false);

    const readings = [
      "  const pushed = await pushToGitHub(path, 'origin');\n  if (pushed.warning) return FAIL;",
      "  const pushed = await pushToGitHub(path, 'origin');\n  const why = annexBranchPushFailure(pushed);",
      "  const why = annexBranchPushFailure(await pushToGitHub(path, 'origin'));",
      "  const why = annexBranchPushFailure(\n    await pushToGitHub(path, 'origin'),\n  );",
      "  const pushed = await pushToGitHub(path, 'origin', branch);\n  assertOk(pushed);\n  const annex = await pushAnnexBranchToGitHub(path, 'origin');",
    ];
    for (const source of readings) {
      const found = callsIn("a.ts", source);
      expect(found.length, source).toBe(1);
      expect(found[0]?.read, source).toBe(true);
    }

    // A comment that names the function is not a call.
    expect(callsIn("a.ts", "  // pushToGitHub(path) returns a warning\n")).toEqual([]);
  });
});
