/**
 * No command prints "Not authenticated" and then returns with exit 0 (#2669).
 *
 * The sentence is said in one place, `requireSignedIn` in `src/lib/admin-command.ts`, which sets
 * exit code 1. Three hand-written copies under `src/commands/` printed it and returned, so a
 * script could not tell "nobody is signed in" from success. This file reads every `.ts` file
 * under `src/commands/` and fails, naming file and line, on a string literal holding the sentence
 * unless one of two things is true:
 *
 *  - an exit code of 1 is set on that line or within the five lines after it
 *    (`process.exit(1)`, `process.exitCode = 1`, or `exit: EXIT_ERROR` handed to a `fail` helper);
 *  - the enclosing function is on the allow-list below, each entry with its reason.
 *
 * The scan is by text, not by syntax tree: a literal further than five lines from its exit code
 * fails here even if it is correct, which is the cheap direction to be wrong in (use the helper).
 * `test/not-signed-in-exit.test.ts` is the behavior test; this one is the guard for the next copy.
 *
 * Mutation checks: restore the old body of `requireAuth` in `src/commands/admin.ts`, or add
 * `console.log("Not authenticated"); return;` to any action: the first test fails naming the line.
 *
 * CI TIER: unit-pure. Offline: it reads source files from disk and runs nothing.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const COMMANDS_DIR = join(ROOT, "src", "commands");

const SENTENCE = "Not authenticated";
/** A quote, then the sentence before that literal can have closed. */
const LITERAL = new RegExp(`(["'\`])(?:(?!\\1).)*${SENTENCE}`);
const SETS_EXIT_1 = /process\.exit\(1\)|process\.exitCode = 1\b|\bexit: EXIT_ERROR\b/;
/** How far below the literal an exit code still counts as "beside it". */
const WINDOW = 5;

/**
 * Functions that may say the sentence and exit 0, by file and function name.
 * A query's answer can be "nobody is signed in": it has answered, so it exits 0.
 */
const ALLOWED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "src/commands/auth.ts": {
    statusAction:
      "`nemar auth status` (and `whoami`) answers the question of who is signed in; nobody is an answer, exit 0.",
    profileAction:
      "`nemar auth profile` answers the question of whose profile is active; nobody is an answer, exit 0.",
  },
};

interface Finding {
  file: string;
  line: number;
  /** The top-level function the line sits in; null inside an inline callback or at top level. */
  fn: string | null;
  text: string;
}

const isComment = (line: string): boolean => /^\s*(\/\/|\*|\/\*)/.test(line);

/** Every literal holding the sentence that has no exit code of 1 beside it. */
function unguardedLiterals(file: string, source: string): Finding[] {
  const lines = source.split("\n");
  const found: Finding[] = [];
  let fn: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const declared = line.match(/^(?:export )?(?:async )?function (\w+)/);
    if (declared) fn = declared[1];
    // A closing brace in the first column ends the top-level function, so a later inline
    // `.action` callback is not labeled with the name of the function above it.
    else if (line.startsWith("}")) fn = null;
    if (isComment(line) || !LITERAL.test(line)) continue;
    const beside = lines.slice(i, i + WINDOW + 1).join("\n");
    if (SETS_EXIT_1.test(beside)) continue;
    found.push({ file, line: i + 1, fn, text: line.trim() });
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

const FILES = sourceFiles(COMMANDS_DIR).map((path) => ({
  file: relative(ROOT, path),
  source: readFileSync(path, "utf8"),
}));
const FINDINGS = FILES.flatMap(({ file, source }) => unguardedLiterals(file, source));
const isAllowed = (f: Finding): boolean => f.fn !== null && ALLOWED[f.file]?.[f.fn] !== undefined;

describe("a not-signed-in stop under src/commands/ sets exit code 1", () => {
  test("no literal says the sentence without an exit code beside it, outside the allow-list", () => {
    const offenders = FINDINGS.filter((f) => !isAllowed(f)).map(
      (f) =>
        `${f.file}:${f.line}${f.fn ? ` (in ${f.fn})` : ""}: ${f.text}\n    call requireSignedIn() from src/lib/admin-command.ts, which sets exit code 1`,
    );
    expect(offenders).toEqual([]);
  });

  test("every allow-list entry still names a function that says the sentence and exits 0", () => {
    // A stale entry would let a new copy in under an old name.
    const stale: string[] = [];
    for (const [file, fns] of Object.entries(ALLOWED)) {
      for (const fn of Object.keys(fns)) {
        if (!FINDINGS.some((f) => f.file === file && f.fn === fn)) stale.push(`${file}: ${fn}`);
      }
    }
    expect(stale).toEqual([]);
  });

  test("the files that held the three copies hold no literal of the sentence at all", () => {
    for (const name of ["src/commands/admin-pr-reviews.ts", "src/commands/sandbox.ts"]) {
      const entry = FILES.find((f) => f.file === name);
      expect(entry, name).toBeDefined();
      const literals = (entry?.source ?? "")
        .split("\n")
        .filter((line) => !isComment(line) && LITERAL.test(line));
      expect(literals, name).toEqual([]);
    }
  });

  test("src/commands/admin.ts holds only literals with an exit code of 1 beside them", () => {
    expect(FINDINGS.filter((f) => f.file === "src/commands/admin.ts")).toEqual([]);
  });

  test("the scan read the tree it claims to", () => {
    expect(FILES.length).toBeGreaterThan(20);
    expect(FILES.some((f) => f.file === "src/commands/admin.ts")).toBe(true);
    // The sentence does occur, guarded, so "no finding" is not "nothing matched".
    const literalLines = FILES.flatMap((f) =>
      f.source.split("\n").filter((line) => !isComment(line) && LITERAL.test(line)),
    );
    expect(literalLines.length).toBeGreaterThan(FINDINGS.length);
  });
});

describe("the scan itself", () => {
  const scan = (source: string) => unguardedLiterals("sample.ts", source).map((f) => f.line);

  test("a print and a bare return is found, with its function", () => {
    const source = [
      "async function leaky() {",
      "  if (!isAuthenticated()) {",
      '    console.log(chalk.red("Error: Not authenticated"));',
      "    return;",
      "  }",
      "}",
    ].join("\n");
    expect(unguardedLiterals("sample.ts", source)).toEqual([
      {
        file: "sample.ts",
        line: 3,
        fn: "leaky",
        text: 'console.log(chalk.red("Error: Not authenticated"));',
      },
    ]);
  });

  test("an exit code of 1 within five lines clears it; six lines away does not", () => {
    const near = ['console.log("Not authenticated");', "a", "b", "c", "d", "process.exitCode = 1;"];
    const far = ['console.log("Not authenticated");', "a", "b", "c", "d", "e", "process.exit(1);"];
    expect(scan(near.join("\n"))).toEqual([]);
    expect(scan(far.join("\n"))).toEqual([1]);
  });

  test("an inline callback after a function is not labeled with that function", () => {
    const source = [
      "function helper() {",
      "  return 1;",
      "}",
      "command.action(async () => {",
      '  console.log("Not authenticated");',
      "  return;",
      "});",
    ].join("\n");
    expect(unguardedLiterals("sample.ts", source).map((f) => [f.line, f.fn])).toEqual([[5, null]]);
  });

  test("another exit code, or exit 0, does not clear it", () => {
    expect(scan('console.log("Not authenticated");\nprocess.exit(0);')).toEqual([1]);
    expect(scan('console.log("Not authenticated");\nprocess.exitCode = 10;')).toEqual([1]);
  });

  test("single quotes and template literals are literals too; a comment is not", () => {
    expect(scan("out('Not authenticated');")).toEqual([1]);
    expect(scan("out(`Error: Not authenticated`);")).toEqual([1]);
    expect(scan('// wrote "Error: Not authenticated" into the page')).toEqual([]);
    expect(scan(' * prints "Not authenticated"')).toEqual([]);
  });
});
