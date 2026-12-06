/**
 * No command says that nobody is signed in and then returns with exit 0 (#2669).
 *
 * The sentence is said in one place, `requireSignedIn` in `src/lib/admin-command.ts`, which sets
 * exit code 1. Hand-written copies under `src/commands/` printed it and returned, so a script
 * could not tell "nobody is signed in" from success. This file reads every `.ts` file under
 * `src/commands/` and checks two things by text.
 *
 * 1. A string literal that says so ("not authenticated", "not signed in", "not logged in", in
 *    any case) has an exit beside it: `process.exit(1)`, `process.exitCode = 1`,
 *    `exit: EXIT_ERROR` handed to a `fail` helper, or a `throw`, on that line or within the five
 *    lines after it and before the block closes (the first line that starts with `}`). A
 *    `process.exit(1)` that belongs to the next check is therefore not counted.
 * 2. A guard on `isAuthenticated()` (`if (!isAuthenticated()) {` or a condition ending in it)
 *    has `requireSignedIn`, one of those exits, or a `throw` inside its own block, whatever it
 *    prints. This catches a copy that words the sentence differently.
 *
 * Both have one allow-list, by file and top-level function, each entry with its reason. The scan
 * is by text, not by syntax tree: a correct guard written in an unusual shape fails here, which
 * is the cheap direction to be wrong in (use the helper).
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

/** A quote, then the sentence before that literal can have closed. */
const LITERAL = /(["'`])(?:(?!\1).)*not (?:authenticated|signed in|logged in)/i;
const SETS_EXIT_1 = /process\.exit\(1\)|process\.exitCode = 1\b|\bexit: EXIT_ERROR\b|\bthrow\b/;
const GUARD_OK = new RegExp(`${SETS_EXIT_1.source}|\\brequireSignedIn\\(`);
/** A guard that opens a block: `if (!isAuthenticated()) {`, `if (a && !isAuthenticated()) {`. */
const GUARD = /^(\s*)if \(.*!isAuthenticated\(\)\) \{\s*$/;
/** How far below the literal an exit code still counts as "beside it". */
const WINDOW = 5;

/**
 * Functions that may find nobody signed in and exit 0, by file and top-level function name.
 * A query's answer can be "nobody is signed in": it has answered, so it exits 0.
 */
const ALLOWED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "src/commands/auth.ts": {
    statusAction:
      "`nemar auth status` (and `whoami`) answers the question of who is signed in; nobody is an answer, exit 0.",
    profileAction:
      "`nemar auth profile` answers the question of whose profile is active; nobody is an answer, exit 0.",
    logoutAction:
      "`nemar auth logout` with nobody signed in has nothing to remove: the state it was asked for already holds, exit 0.",
    switchGitHubAuth:
      "The line is about the GitHub CLI's own account (`gh auth login`), printed as a dim note during sign-in, not about the NEMAR account.",
  },
  "src/commands/sandbox.ts": {
    sandboxAction:
      "NOT a query: the line is about the GitHub CLI's account (`gh auth login`), and `nemar sandbox` then stops at exit 0 without having done its work. Listed so the gap is visible; remove this entry when that stop exits 1.",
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

/** `visit` for every code line, with the top-level function it sits in. */
function eachCodeLine(
  source: string,
  visit: (lines: string[], i: number, fn: string | null) => void,
): void {
  const lines = source.split("\n");
  let fn: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const declared = line.match(/^(?:export )?(?:async )?function (\w+)/);
    if (declared) fn = declared[1];
    // A closing brace in the first column ends the top-level function, so a later inline
    // `.action` callback is not labeled with the name of the function above it.
    else if (line.startsWith("}")) fn = null;
    if (!isComment(line)) visit(lines, i, fn);
  }
}

/** Every literal holding the sentence that has no exit beside it, inside its own block. */
function unguardedLiterals(file: string, source: string): Finding[] {
  const found: Finding[] = [];
  eachCodeLine(source, (lines, i, fn) => {
    if (!LITERAL.test(lines[i])) return;
    const beside = [lines[i]];
    for (let j = i + 1; j <= i + WINDOW && j < lines.length; j++) {
      if (/^\s*\}/.test(lines[j])) break;
      beside.push(lines[j]);
    }
    if (SETS_EXIT_1.test(beside.join("\n"))) return;
    found.push({ file, line: i + 1, fn, text: lines[i].trim() });
  });
  return found;
}

/** Every `!isAuthenticated()` guard whose own block neither exits 1, throws, nor calls the helper. */
function silentGuards(file: string, source: string): Finding[] {
  const found: Finding[] = [];
  eachCodeLine(source, (lines, i, fn) => {
    const opened = lines[i].match(GUARD);
    if (!opened) return;
    const close = `${opened[1]}}`;
    const block: string[] = [];
    for (let j = i + 1; j < lines.length && !lines[j].startsWith(close); j++) block.push(lines[j]);
    if (GUARD_OK.test(block.join("\n"))) return;
    found.push({ file, line: i + 1, fn, text: lines[i].trim() });
  });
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
const LITERALS = FILES.flatMap(({ file, source }) => unguardedLiterals(file, source));
const GUARDS = FILES.flatMap(({ file, source }) => silentGuards(file, source));
const isAllowed = (f: Finding): boolean => f.fn !== null && ALLOWED[f.file]?.[f.fn] !== undefined;
const named = (f: Finding): string =>
  `${f.file}:${f.line}${f.fn ? ` (in ${f.fn})` : ""}: ${f.text}\n    call requireSignedIn() from src/lib/admin-command.ts, which sets exit code 1`;

describe("a not-signed-in stop under src/commands/ sets exit code 1", () => {
  test("no literal says the sentence without an exit beside it, outside the allow-list", () => {
    expect(LITERALS.filter((f) => !isAllowed(f)).map(named)).toEqual([]);
  });

  test("no guard on isAuthenticated() leaves its block without an exit, outside the allow-list", () => {
    expect(GUARDS.filter((f) => !isAllowed(f)).map(named)).toEqual([]);
  });

  test("every allow-list entry still names a function that stops at exit 0", () => {
    // A stale entry would let a new copy in under an old name.
    const stale: string[] = [];
    for (const [file, fns] of Object.entries(ALLOWED)) {
      for (const fn of Object.keys(fns)) {
        if (![...LITERALS, ...GUARDS].some((f) => f.file === file && f.fn === fn)) {
          stale.push(`${file}: ${fn}`);
        }
      }
    }
    expect(stale).toEqual([]);
  });

  test("the files that held the three copies neither say the sentence nor ask who is signed in", () => {
    for (const name of ["src/commands/admin-pr-reviews.ts", "src/commands/sandbox.ts"]) {
      const entry = FILES.find((f) => f.file === name);
      expect(entry, name).toBeDefined();
      const lines = (entry?.source ?? "")
        .split("\n")
        // A line about the GitHub CLI's own account is another matter (see the allow-list).
        .filter((line) => !isComment(line) && !line.includes("GitHub CLI"))
        .filter((line) => LITERAL.test(line) || /isAuthenticated/.test(line));
      expect(lines, name).toEqual([]);
    }
  });

  test("src/commands/admin.ts holds no finding of either kind", () => {
    const inAdmin = (f: Finding) => f.file === "src/commands/admin.ts";
    expect([...LITERALS, ...GUARDS].filter(inAdmin)).toEqual([]);
  });

  test("the scan read the tree it claims to", () => {
    expect(FILES.length).toBeGreaterThan(20);
    expect(FILES.some((f) => f.file === "src/commands/admin.ts")).toBe(true);
    // Both shapes do occur, guarded, so "no finding" is not "nothing matched".
    const code = FILES.flatMap((f) => f.source.split("\n").filter((line) => !isComment(line)));
    expect(code.filter((line) => LITERAL.test(line)).length).toBeGreaterThan(LITERALS.length);
    expect(code.filter((line) => GUARD.test(line)).length).toBeGreaterThan(GUARDS.length);
  });
});

describe("the literal scan", () => {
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

  test("an exit code of 1 within five lines clears it; six lines away does not", () => {
    const near = ['console.log("Not authenticated");', "a", "b", "c", "d", "process.exitCode = 1;"];
    const far = ['console.log("Not authenticated");', "a", "b", "c", "d", "e", "process.exit(1);"];
    expect(scan(near.join("\n"))).toEqual([]);
    expect(scan(far.join("\n"))).toEqual([1]);
  });

  test("an exit that belongs to the next check does not clear a print and bare return", () => {
    // The shape `admin fleet drift` would have had with a bare return: the unrelated
    // `process.exit(1)` three lines on sits in another block.
    const source = [
      "  .action(async (options) => {",
      "    if (!isAuthenticated()) {",
      '      console.log(chalk.red("Error: Not authenticated"));',
      "      return;",
      "    }",
      '    if (options.visibility && !["public", "private"].includes(options.visibility)) {',
      '      console.log(chalk.red("Error: --visibility must be public or private"));',
      "      process.exit(1);",
      "    }",
    ].join("\n");
    expect(scan(source)).toEqual([3]);
    expect(silentGuards("sample.ts", source).map((f) => f.line)).toEqual([2]);
  });

  test("another exit code, or exit 0, does not clear it", () => {
    expect(scan('console.log("Not authenticated");\nprocess.exit(0);')).toEqual([1]);
    expect(scan('console.log("Not authenticated");\nprocess.exitCode = 10;')).toEqual([1]);
  });

  test("other quotes, other cases and other wordings are the sentence too; a comment is not", () => {
    expect(scan("out('Not authenticated');")).toEqual([1]);
    expect(scan("out(`Error: Not authenticated`);")).toEqual([1]);
    expect(scan('out("You are not signed in.");')).toEqual([1]);
    expect(scan('out("NOT LOGGED IN");')).toEqual([1]);
    expect(scan('// wrote "Error: Not authenticated" into the page')).toEqual([]);
    expect(scan(' * prints "Not authenticated"')).toEqual([]);
  });
});

describe("the guard scan", () => {
  const scan = (source: string) => silentGuards("sample.ts", source).map((f) => f.line);
  const guard = (...body: string[]) =>
    ["  if (!isAuthenticated()) {", ...body, "  }", "  process.exit(1);"].join("\n");

  test("a block that only prints and returns is found, whatever it prints", () => {
    expect(scan(guard('    console.log("Please sign in");', "    return;"))).toEqual([1]);
  });

  test("the helper, an exit code of 1 or a throw inside the block clears it", () => {
    expect(scan(guard("    requireSignedIn();", "    return;"))).toEqual([]);
    expect(scan(guard("    process.exitCode = 1;", "    return;"))).toEqual([]);
    expect(scan(guard('    throw new Error("x");'))).toEqual([]);
  });

  test("a nested block does not end the guard's own block early", () => {
    const body = ["    if (verbose) {", '      console.log("x");', "    }", "    process.exit(1);"];
    expect(scan(guard(...body))).toEqual([]);
  });

  test("a guard joined to another condition is a guard", () => {
    const source = ["  if (options.mine && !isAuthenticated()) {", "    return;", "  }"].join("\n");
    expect(scan(source)).toEqual([1]);
  });
});
