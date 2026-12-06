/**
 * The command that updates the CLI is declared once, in `shared/cli-update.ts` (#2212).
 *
 * Five hand-kept copies told people how to update: the banner printed `bun update -g nemar-cli`,
 * which cannot cross a 0.x minor version; three Worker messages ended with
 * `bun install -g nemar@latest`, which names another package; one repeated the banner's; one
 * said `bun add -g @nemarOrg/nemar-cli@latest`, a third name. This file reads every source file
 * of the CLI, the Worker and the shared modules and fails, naming file and line, on any global
 * install or bunx-at-a-tag of this package and on any global update, outside the declaration,
 * also when the command is built from joined string literals or split across two adjacent lines.
 *
 * Only shipped source is read. The README's first-install line is outside the three trees, and
 * the welcome mail's `bunx nemar-cli` (a first run, with no tag) is not a command the rules name.
 *
 * CI TIER: unit-pure. Offline: it reads source files from disk and runs nothing.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cliUpdateCommand } from "../shared/cli-update";

const ROOT = join(import.meta.dir, "..");
const SCANNED = ["src", "backend/src", "shared"];
const DECLARATION = "shared/cli-update.ts";

interface Rule {
  pattern: RegExp;
  why: string;
}

/** An optional npm scope before the package's name, such as `@someone/`. */
const SCOPE = String.raw`(?:@[\w-]+\/)?`;
/** A global flag standing alone: `-g` or `--global`, not the start of a longer flag. */
const GLOBAL = String.raw`(?<![\w-])(?:-g|--global)(?![\w-])`;

/**
 * The rules name the commands themselves, not the spellings that once existed:
 * - a global install of this package under any of its plausible names (`nemar`, `nemar-cli`,
 *   either under a scope), by `install`, `add` or `i`, with or without a version;
 * - bunx at a tag or version of this package (bunx with no tag is how a person first runs the
 *   CLI, which is not an update and is spelled in the welcome mail);
 * - any `update` with a global flag on the same line, whatever the package.
 */
const RULES: Rule[] = [
  {
    pattern: new RegExp(String.raw`\b(?:install|add|i)\s+${GLOBAL}\s+${SCOPE}nemar(?:-cli)?\b`),
    why: "a global install of the CLI spelled outside the declaration",
  },
  {
    pattern: new RegExp(String.raw`\bbunx\s+${SCOPE}nemar-cli@`),
    why: "a bunx update of the CLI spelled outside the declaration",
  },
  {
    pattern: new RegExp(String.raw`\bupdate\b.*${GLOBAL}|${GLOBAL}.*\bupdate\b`),
    why: "a global update keeps the recorded caret range and cannot cross a 0.x minor version",
  },
];

/**
 * Lines that may spell such a command outside the declaration: exact entries (one file, one
 * text) with a reason. It is empty, and the last test keeps every entry honest: an entry whose
 * line is gone fails.
 */
const ALLOWED: { file: string; text: string; reason: string }[] = [];

interface Finding {
  file: string;
  line: number;
  text: string;
  why: string;
}

/**
 * Source text as the command would read once the program ran: string literals joined by `+`
 * become one string (`"bun install " + "-g nemar"`), also when the `+` or the next literal is on
 * the following line, and a line break with its indentation becomes one space.
 */
function joined(text: string): string {
  return text.replace(/["'`]\s*\+\s*["'`]/g, "").replace(/\s*\n\s*/g, " ");
}

/**
 * Every finding in `text`, which is the content of `file`. Each line is read alone and then
 * together with the line after it, so a command split across two adjacent lines is found; a pair
 * is reported, at its first line, only when neither of its lines was.
 */
function scan(file: string, text: string): Finding[] {
  const lines = text.split("\n");
  const ruleFor = (candidate: string) => RULES.find((rule) => rule.pattern.test(candidate));
  const alone = lines.map((line) => ruleFor(joined(line)));
  const found: Finding[] = [];
  lines.forEach((line, index) => {
    const own = alone[index];
    if (own) {
      found.push({ file, line: index + 1, text: line.trim(), why: own.why });
      return;
    }
    const next = lines[index + 1];
    if (next === undefined || alone[index + 1]) return;
    const pair = ruleFor(joined(`${line}\n${next}`));
    if (pair) {
      found.push({
        file,
        line: index + 1,
        text: `${line.trim()} ${next.trim()}`,
        why: `${pair.why} (across two lines)`,
      });
    }
  });
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.(ts|tsx|js|mjs|json|toml|sql|md|html)$/.test(entry.name) ? [path] : [];
  });
}

const files = SCANNED.flatMap(sourceFiles);
const findings = files
  .filter((file) => file !== DECLARATION)
  .flatMap((file) => scan(file, readFileSync(join(ROOT, file), "utf8")));
const isAllowed = (f: Finding) =>
  ALLOWED.some((entry) => entry.file === f.file && f.text.includes(entry.text));

describe("the update command has one declaration (#2212)", () => {
  test("the scan reads the three trees, the declaration included", () => {
    // A scan that found no files would pass for ever.
    for (const dir of SCANNED) {
      expect(
        files.some((f) => f.startsWith(`${dir}/`)),
        dir,
      ).toBe(true);
    }
    expect(files).toContain(DECLARATION);
    expect(files).toContain("src/lib/update-check.ts");
    expect(files).toContain("backend/src/middleware/cliVersion.ts");
    expect(files).toContain("backend/src/routes/admin/datasets-lifecycle.ts");
    expect(files).toContain("backend/src/services/publication-orchestrator.ts");
  });

  test("no source file outside the declaration spells an install or update command", () => {
    const report = findings
      .filter((f) => !isAllowed(f))
      .map((f) => `${f.file}:${f.line}: ${f.text} (${f.why})`);
    expect(report).toEqual([]);
  });

  const caught = (text: string) => scan("x.ts", text).length;

  test("each copy that existed is caught", () => {
    expect(caught('const cmd = "bun update -g nemar-cli";')).toBe(1);
    expect(caught("message: `Run: bun install -g nemar@latest`,")).toBe(1);
    expect(caught("update the CLI (bun update -g nemar-cli) and rerun")).toBe(1);
    expect(
      caught(
        '"This server uses S3 ListObjectsV2 continuation tokens for s3_lock. Upgrade with `bun add -g @nemarOrg/nemar-cli@latest` and re-run.",',
      ),
    ).toBe(1);
  });

  test("every verb, flag, name and scope of a global install is caught", () => {
    for (const verb of ["install", "add", "i"]) {
      for (const flag of ["-g", "--global"]) {
        for (const name of ["nemar", "nemar-cli", "@nemarOrg/nemar-cli", "@x-y/nemar"]) {
          for (const version of ["", "@latest", "@0.10.0"]) {
            const line = `npm ${verb} ${flag} ${name}${version}`;
            expect(caught(line), line).toBe(1);
          }
        }
      }
    }
  });

  test("bunx at a tag or a version is caught, with or without a scope", () => {
    expect(caught("bunx nemar-cli@latest")).toBe(1);
    expect(caught("bunx nemar-cli@0.10.0 dataset list")).toBe(1);
    expect(caught("bunx @nemarOrg/nemar-cli@latest")).toBe(1);
  });

  test("a global update is caught wherever the flag stands on the line", () => {
    expect(caught("bun update -g nemar-cli")).toBe(1);
    expect(caught("npm update --global nemar-cli")).toBe(1);
    expect(caught("bun update nemar-cli -g")).toBe(1);
    expect(caught("npm -g update nemar-cli")).toBe(1);
    expect(caught("bun update --latest anything --global")).toBe(1);
  });

  test("a command built from joined string literals is caught", () => {
    expect(caught('const c = "bun install " + "-g nemar-cli@latest";')).toBe(1);
    expect(caught("const c = 'bun add -g ' + 'nemar-cli';")).toBe(1);
    expect(caught('const c = "bun upd" + "ate -g " + `nemar-cli`;')).toBe(1);
    expect(caught('const c = "bunx nemar" + "-cli@latest";')).toBe(1);
  });

  test("a command split across two adjacent lines is caught once, at its first line", () => {
    const literals = 'const c =\n  "bun install -g " +\n  "nemar-cli@latest";';
    expect(scan("a/b.ts", literals)).toMatchObject([{ file: "a/b.ts", line: 2 }]);
    const leadingPlus = 'const c = "bun update"\n  + " -g nemar-cli";';
    expect(scan("a/b.ts", leadingPlus)).toMatchObject([{ file: "a/b.ts", line: 1 }]);
    expect(caught("To update, run bun install\n-g nemar-cli@latest and try again.")).toBe(1);
    // A whole command on one line beside an innocent neighbor is one finding, not two.
    expect(scan("a/b.ts", "ok\nbun update -g x\nok\n")).toMatchObject([{ line: 2 }]);
  });

  test("a first run, other packages and ordinary prose are left alone", () => {
    // A first run by bunx carries no tag; the welcome mail spells it.
    expect(caught("bunx nemar-cli")).toBe(0);
    expect(caught("bunx nemar-cli auth login")).toBe(0);
    // Other packages, other flags, other words.
    expect(caught("bun install -g typescript")).toBe(0);
    expect(caught("bun install nemar-cli")).toBe(0);
    expect(caught("// update -global state, then install the hook")).toBe(0);
    expect(caught("git annex add -g")).toBe(0);
    expect(caught("update the dataset, then run git config --global-ish")).toBe(0);
    expect(caught("install -g nemarkable")).toBe(0);
  });

  test("the declaration returns installs of the latest tag, never an update", () => {
    // The declaration is skipped by the scan, so what it returns is checked here: each command
    // is one the rules would catch anywhere else, and none is an update.
    for (const method of ["bun", "bunx", "npm"] as const) {
      const command = cliUpdateCommand(method);
      expect(command, method).toEndWith("nemar-cli@latest");
      expect(command, method).not.toMatch(/\bupdate\b/);
      expect(caught(command), method).toBe(1);
    }
  });

  test("the allow-list is empty, and an entry would have to match exactly one line", () => {
    expect(ALLOWED).toEqual([]);
    for (const entry of ALLOWED) {
      const matches = findings.filter((f) => f.file === entry.file && isAllowed(f));
      expect(matches.length, `${entry.file}: ${entry.text}`).toBe(1);
    }
  });
});
