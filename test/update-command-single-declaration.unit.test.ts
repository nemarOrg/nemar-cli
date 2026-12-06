/**
 * The command that updates the CLI is declared once, in `shared/cli-update.ts` (#2212).
 *
 * Four hand-kept copies told people how to update: the banner printed `bun update -g nemar-cli`,
 * which cannot cross a 0.x minor version, three Worker messages ended with
 * `bun install -g nemar@latest`, which names another package, and one more Worker message
 * repeated the banner's. This file reads every source file of the CLI, the Worker and the shared
 * modules and fails, naming file and line, on a command of either kind outside the declaration.
 *
 * A README or a test may still spell an install command; only shipped source is read.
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

const RULES: Rule[] = [
  {
    pattern: /\bupdate\s+(?:-g|--global)\b/,
    why: "a global update keeps the recorded caret range and cannot cross a 0.x minor version",
  },
  {
    pattern: /\binstall\s+(?:-g|--global)\s+nemar@/,
    why: "`nemar` is not this package's name",
  },
  {
    pattern: /\badd\s+(?:-g|--global)\s+nemar/,
    why: "a second spelling of the update command",
  },
];

/**
 * A line outside this card's reach, allowed until its owner replaces it with the declared command.
 * The entry is exact (one file, one text, one line) and the last test fails once the line is
 * gone, so the allowance cannot outlive the copy it covers or cover a second one.
 */
const PENDING: { file: string; text: string }[] = [
  {
    file: "backend/src/routes/admin/datasets-lifecycle.ts",
    text: "update the CLI (bun update -g nemar-cli) and rerun",
  },
];

interface Finding {
  file: string;
  line: number;
  text: string;
  why: string;
}

/** Every finding in `text`, which is the content of `file`. */
function scan(file: string, text: string): Finding[] {
  const found: Finding[] = [];
  text.split("\n").forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.pattern.test(line)) {
        found.push({ file, line: index + 1, text: line.trim(), why: rule.why });
        break;
      }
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
const isPending = (f: Finding) => PENDING.some((p) => p.file === f.file && f.text.includes(p.text));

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
  });

  test("no source file outside the declaration spells an update command", () => {
    const report = findings
      .filter((f) => !isPending(f))
      .map((f) => `${f.file}:${f.line}: ${f.text} (${f.why})`);
    expect(report).toEqual([]);
  });

  test("the rules catch each copy that existed, and the old banner's command", () => {
    const caught = (line: string) => scan("x.ts", line).length;
    expect(caught('const cmd = "bun update -g nemar-cli";')).toBe(1);
    expect(caught("message: `Run: bun install -g nemar@latest`,")).toBe(1);
    expect(caught("update the CLI (bun update -g nemar-cli) and rerun")).toBe(1);
    expect(caught('"bun add -g nemar-cli"')).toBe(1);
    expect(caught('"npm update --global nemar-cli"')).toBe(1);
    // A finding names its file and its line.
    expect(scan("a/b.ts", "ok\nbun update -g x\n")[0]).toMatchObject({ file: "a/b.ts", line: 2 });
  });

  test("the rules leave the declared commands and ordinary prose alone", () => {
    const caught = (line: string) => scan("x.ts", line).length;
    // Every command the declaration returns would pass the first two rules anywhere; the file is
    // skipped whole only so that it may explain the commands it replaced.
    for (const method of ["bun", "bunx", "npm"] as const) {
      expect(caught(cliUpdateCommand(method)), method).toBe(0);
    }
    expect(caught("// update -global state, then install the hook")).toBe(0);
    expect(caught("git annex add -g")).toBe(0);
  });

  test("the declaration's Bun command is not the one that cannot cross a minor version", () => {
    // The declaration is skipped by the scan, so its returned commands are checked here.
    for (const method of ["bun", "bunx", "npm"] as const) {
      const command = cliUpdateCommand(method);
      expect(command, method).toEndWith("nemar-cli@latest");
      expect(command, method).not.toMatch(/\bupdate\b/);
    }
  });

  test("each pending line still exists exactly once; remove its entry when it is replaced", () => {
    for (const pending of PENDING) {
      const matches = findings.filter((f) => f.file === pending.file && isPending(f));
      expect(matches.length, `${pending.file}: ${pending.text}`).toBe(1);
    }
  });
});
