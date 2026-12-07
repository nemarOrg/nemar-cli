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
 * `{ success, warning }`, and a new shape would rewrite every one of them for the sake of the
 * one that did not. This scan holds the rule instead: it reads every `.ts` file under `src/` and
 * fails, naming file and line, on a use of `pushToGitHub` that {@link usesIn} does not accept.
 * Nothing is exempt: the allow-list is empty, and a caller that needs an exemption needs a fix.
 *
 * The scan proves that the warning is read, not that it is treated as a failure: a caller that
 * reads it, prints it and carries on passes. Every caller in `src/` today fails on it, the sandbox
 * since #2919 (its step is tested in `test/sandbox-save-push.unit.test.ts`); a new caller that
 * only warns has to be caught in review.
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

const NAME = /\bpushToGitHub\b/g;
const DECLARATION = /\bfunction pushToGitHub\(/;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`/g;
const IMPORT = /\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s*from\b/g;
const ASSIGNED = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+pushToGitHub\(/;
/** The end of a top-level declaration: nothing after it belongs to the function that called. */
const TOP_LEVEL_END = /^\}/;

/**
 * The source as the scan reads it, line for line: comment lines and trailing comments emptied,
 * the contents of string literals emptied (a message may name the function), and the names
 * inside an import or re-export list removed, so that what is left of the name is code.
 */
function codeOnly(text: string): { lines: string[]; aliased: number[] } {
  const aliased: number[] = [];
  const withoutImports = text.replace(IMPORT, (list, offset: number) => {
    if (/\bpushToGitHub\s+as\b/.test(list)) aliased.push(text.slice(0, offset).split("\n").length);
    return list.replace(NAME, "");
  });
  const lines = withoutImports
    .split("\n")
    .map((line) =>
      COMMENT_LINE.test(line) ? "" : line.replace(STRING, '""').replace(/\/\/.*$/, ""),
    );
  return { lines, aliased };
}

/**
 * Whether the call on `lines[at]` has its outcome for the git-annex branch read. Two readings
 * count, and both must sit in the calling function, within {@link WINDOW} lines of the call:
 *  - the result is passed to `annexBranchPushFailure`, the helper that turns the warning into a
 *    failure (wrapped around the call, or given the result by name);
 *  - `.warning` is read on the variable the result was assigned to (`pushed.warning`, never
 *    `other.pushed.warning`).
 */
function readsTheWarning(lines: string[], at: number): boolean {
  const name = ASSIGNED.exec(lines[at])?.[1];
  if (name === undefined) {
    return /\bannexBranchPushFailure\(\s*await\s+pushToGitHub\(/.test(
      `${lines[at - 1] ?? ""}\n${lines[at]}`,
    );
  }
  const rest = lines.slice(at + 1, at + WINDOW + 1);
  const end = rest.findIndex((line) => TOP_LEVEL_END.test(line));
  const window = (end === -1 ? rest : rest.slice(0, end)).join("\n");
  const escaped = name.replace(/\$/g, "\\$");
  return (
    new RegExp(`(?<![\\w$.])${escaped}\\.warning\\b`).test(window) ||
    new RegExp(`\\bannexBranchPushFailure\\(\\s*${escaped}\\s*\\)`).test(window)
  );
}

interface Use {
  file: string;
  line: number;
  /** `call` is a direct call; `reference` is the name used any other way (aliased, passed on). */
  kind: "call" | "reference";
  read: boolean;
}

/** Every use of `pushToGitHub` in `text`: comments, strings, imports and the declaration left out. */
function usesIn(file: string, text: string): Use[] {
  const { lines, aliased } = codeOnly(text);
  const uses: Use[] = aliased.map((line) => ({ file, line, kind: "reference", read: false }));
  lines.forEach((line, i) => {
    if (DECLARATION.test(line)) return;
    for (const match of line.matchAll(NAME)) {
      const isCall = line[(match.index ?? 0) + match[0].length] === "(";
      uses.push(
        isCall
          ? { file, line: i + 1, kind: "call", read: readsTheWarning(lines, i) }
          : { file, line: i + 1, kind: "reference", read: false },
      );
    }
  });
  return uses.sort((a, b) => a.line - b.line);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

const uses = sourceFiles(join(ROOT, "src")).flatMap((full) =>
  usesIn(relative(ROOT, full), readFileSync(full, "utf8")),
);

/** The verdict on a one-use fixture. */
function verdict(source: string): Pick<Use, "kind" | "read"> {
  const found = usesIn("a.ts", source);
  expect(found.length, source).toBe(1);
  const [{ kind, read }] = found as [Use];
  return { kind, read };
}

const CALL_LINE = "  const pushed = await pushToGitHub(path, 'origin');";

describe("every caller of pushToGitHub reads its warning", () => {
  test("the scan sees the callers, the upload's push step among them", () => {
    const files = new Set(uses.map((u) => u.file));
    expect(files.has("src/lib/upload/finalize.ts")).toBe(true);
    expect(files.has("src/commands/dataset.ts")).toBe(true);
    expect(files.has("src/lib/import-openneuro.ts")).toBe(true);
    expect(files.has("src/lib/e2e-test.ts")).toBe(true);
    // The declaration is not a use of itself.
    expect(files.has("src/lib/git-annex/clone-push.ts")).toBe(false);
    expect(uses.length).toBeGreaterThanOrEqual(10);
  });

  test("no use under src/ ignores the warning, and nothing is exempt", () => {
    expect(ALLOWED).toEqual([]);
    const ignoring = uses
      .filter((u) => !u.read && !ALLOWED.includes(u.file))
      .map((u) => `${u.file}:${u.line} (${u.kind})`);
    expect(
      ignoring,
      `pushToGitHub is used without its .warning being read (main pushed, git-annex branch not): ${ignoring.join(", ")}`,
    ).toEqual([]);
  });

  test("each accepted reading passes", () => {
    const readings = [
      `${CALL_LINE}\n  if (pushed.warning) return FAIL;`,
      `${CALL_LINE}\n  const why = annexBranchPushFailure(pushed);`,
      "  const why = annexBranchPushFailure(await pushToGitHub(path, 'origin'));",
      "  const why = annexBranchPushFailure(\n    await pushToGitHub(path, 'origin'),\n  );",
      // The read may be the last line of the window.
      [CALL_LINE, ...Array(WINDOW - 1).fill("  step();"), "  if (pushed.warning) fail();"].join(
        "\n",
      ),
    ];
    for (const source of readings)
      expect(verdict(source), source).toEqual({ kind: "call", read: true });
  });

  test("a caller that does not read the warning fails, however near a reading looks", () => {
    const successOnly = `${CALL_LINE}\n  if (!pushed.success) return FAIL;\n  markStepCompleted(progress, 'github_push');`;
    const failing: Record<string, string> = {
      "success read alone": successOnly,
      "another value's warning": `${successOnly}\n  if (saved.warning) console.log(saved.warning);`,
      "a property that holds a value of the same name": `${successOnly}\n  if (other.pushed.warning) return FAIL;`,
      "a reading past the window": [
        CALL_LINE,
        ...Array(WINDOW).fill("  step();"),
        "  if (pushed.warning) return FAIL;",
      ].join("\n"),
      "a reading in a comment line": `${successOnly}\n  // if (pushed.warning) return FAIL;`,
      "a reading in a block comment": `${successOnly}\n  /*\n   * pushed.warning is not read here\n   */`,
      "a reading in a trailing comment": `${successOnly} // pushed.warning`,
      "a reading in a string": `${successOnly}\n  log("pushed.warning was not read");`,
      "a reading in the next top-level function": `async function a() {\n${successOnly}\n}\n\nasync function b(pushed: R) {\n  if (pushed.warning) return FAIL;\n}`,
      "a follow-up push of the git-annex branch": `${CALL_LINE}\n  const annex = await pushAnnexBranchToGitHub(path, 'origin');`,
      "the helper given another value": `${CALL_LINE}\n  const why = annexBranchPushFailure(saved);`,
      "the result discarded": "  await pushToGitHub(path, 'origin');",
      "the result destructured":
        "  const { success } = await pushToGitHub(path, 'origin');\n  if (warning.warning) x();",
      "the result returned": "  return pushToGitHub(path, 'origin');",
    };
    for (const [why, source] of Object.entries(failing)) {
      expect(verdict(source), why).toEqual({ kind: "call", read: false });
    }
  });

  test("the function used other than by a direct call fails", () => {
    const references: Record<string, string> = {
      "an aliased import": 'import { cloneDataset, pushToGitHub as push } from "./clone-push.js";',
      "an aliased import over several lines":
        'import {\n  cloneDataset,\n  pushToGitHub as push,\n} from "./clone-push.js";',
      "passed by reference":
        "  const pushed = await withRetry(pushToGitHub, path);\n  if (pushed.warning) x();",
      "assigned to another name": "  const push = pushToGitHub;",
      "taken from a dynamic import":
        '  const { pushToGitHub: push } = await import("./clone-push.js");',
    };
    for (const [why, source] of Object.entries(references)) {
      expect(verdict(source), why).toEqual({ kind: "reference", read: false });
    }
  });

  test("a name in an import list, a comment or a message is not a use", () => {
    expect(usesIn("a.ts", 'import { cloneDataset, pushToGitHub } from "./clone-push.js";')).toEqual(
      [],
    );
    expect(
      usesIn("a.ts", 'import {\n  pushToGitHub,\n  saveDataset,\n} from "./clone-push.js";'),
    ).toEqual([]);
    expect(usesIn("a.ts", "  // pushToGitHub(path) returns a warning\n")).toEqual([]);
    expect(usesIn("a.ts", " * `pushToGitHub` reports a warning\n")).toEqual([]);
    expect(usesIn("a.ts", '  assertOk(result, "pushToGitHub (update branch)");')).toEqual([]);
    expect(usesIn("a.ts", "  throw new Error(`pushToGitHub: ${why}`);")).toEqual([]);
    // Line numbers survive the stripping: the call below is on line 4.
    const numbered = `// one\nimport {\n  pushToGitHub,\n} from "./x.js"; ${CALL_LINE}\n  pushed.warning;`;
    expect(usesIn("a.ts", numbered).map((u) => u.line)).toEqual([4]);
  });
});
