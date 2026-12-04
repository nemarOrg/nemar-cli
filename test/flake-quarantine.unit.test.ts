/**
 * Keeps `.context/flake-quarantine.md` a register that can be trusted.
 *
 * A flaky check gets one rerun and then a row in that list, so the row is the
 * only record of the flake. A row with no run to point at, no issue that fixes its class, a state
 * nothing defines, or a test file that no longer exists is a claim nothing else checks. This file
 * checks every row against the rules the list states and against the repository on disk.
 *
 * Real filesystem, no network, no mocks.
 *
 * CI TIER: unit-pure. Offline: it reads the list and the repository's files from disk and runs
 * nothing.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const LIST = join(ROOT, ".context", "flake-quarantine.md");

const COLUMNS = ["Test or job", "Signature", "Evidence", "Reported by", "Class fix", "State"];
/** The one Class fix value allowed to name no issue or pull request. */
const NONE_YET = "none yet (G1b)";
/** A backticked path in Test or job that names a test file, a Python test or a workflow. */
const TEST_FILE = /\.(test\.ts|py|yml)$/;

interface Row {
  /** 1-based line number in the list, for the test name. */
  line: number;
  cells: string[];
}

interface Table {
  header: string[];
  rows: Row[];
  /** Lines that start with a pipe but sit outside the table, as `line N: text`. */
  strays: string[];
}

/** One table line split into trimmed cells; `\|` is a literal pipe inside a cell. */
function cellsOf(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replaceAll("\\|", "|").trim());
}

/** A line of a Markdown table: it starts with a pipe once its indentation is gone. */
function isTableLine(line: string): boolean {
  return line.trimStart().startsWith("|");
}

/**
 * The one table in the list: its header, its rows, and every other line that starts with a pipe.
 * A blank line ends a Markdown table, so a row after one renders as prose; such lines are returned
 * as strays for the test to fail on, rather than skipped.
 */
function parseTable(text: string): Table {
  const lines = text.split("\n");
  const start = lines.findIndex(isTableLine);
  if (start < 0) throw new Error(`${LIST} has no table`);
  if (!/^\|\s*:?-{3,}/.test((lines[start + 1] ?? "").trim())) {
    throw new Error(`${LIST} has no separator line under the table header`);
  }
  let end = start + 1;
  while (end < lines.length && isTableLine(lines[end] ?? "")) end++;
  const rows = lines.slice(start + 2, end).map((line, i) => ({
    line: start + 3 + i,
    cells: cellsOf(line),
  }));
  const strays: string[] = [];
  for (const [i, line] of lines.entries()) {
    if ((i < start || i >= end) && isTableLine(line)) strays.push(`line ${i + 1}: ${line.trim()}`);
  }
  return { header: cellsOf(lines[start] ?? ""), rows, strays };
}

/** A file that exists, or a glob that matches at least one file, under the repository root. */
function pathExists(path: string): boolean {
  if (path.includes("*")) {
    const matches = new Bun.Glob(path).scanSync({ cwd: ROOT });
    return matches.next().done !== true;
  }
  return existsSync(join(ROOT, path));
}

/** Every rule the row breaks, each as a sentence naming the column, value or path at fault. */
function violationsOf(row: Row): string[] {
  if (row.cells.length !== COLUMNS.length) {
    return [`has ${row.cells.length} cells, expected ${COLUMNS.length}`];
  }
  const values = new Map(COLUMNS.map((name, i): [string, string] => [name, row.cells[i] ?? ""]));
  const get = (name: string): string => values.get(name) ?? "";

  const problems = COLUMNS.filter((name) => get(name) === "").map((name) => `${name} is empty`);
  const evidence = get("Evidence");
  if (evidence && !/#\d+|\b\d{8,}\b/.test(evidence)) {
    problems.push("Evidence names no run id, job id or PR number");
  }
  const classFix = get("Class fix");
  if (classFix && !/#\d+/.test(classFix) && classFix !== NONE_YET) {
    problems.push(`Class fix names no issue or PR and is not exactly "${NONE_YET}"`);
  }
  const state = get("State");
  if (state && state !== "open" && !/^fixed \(#\d+\)$/.test(state)) {
    problems.push(`State "${state}" is neither open nor fixed (#PR)`);
  }
  for (const match of get("Test or job").matchAll(/`([^`]+)`/g)) {
    const path = match[1] ?? "";
    if (TEST_FILE.test(path) && !pathExists(path)) {
      problems.push(`path ${path} does not exist in the repository`);
    }
  }
  return problems;
}

const table = parseTable(readFileSync(LIST, "utf8"));

describe("flake quarantine list", () => {
  test("the table has the six columns in order and at least one row", () => {
    expect(table.header).toEqual(COLUMNS);
    expect(table.rows.length).toBeGreaterThan(0);
  });

  test("no line outside the table starts with a pipe, so no row is skipped", () => {
    expect(table.strays).toEqual([]);
  });

  for (const row of table.rows) {
    test(`row at line ${row.line}: ${row.cells[0] || "(no test or job)"}`, () => {
      expect(violationsOf(row)).toEqual([]);
    });
  }
});
