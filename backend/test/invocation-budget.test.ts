/**
 * One stated per-invocation budget (#2591): the two allowances in `lib/invocation-budget.ts`, and a scan
 * of every comment under `backend/src` for a sentence that pairs them the wrong way round: 1,000 with
 * subrequests (the D1 query allowance taken for the subrequest one), or 10,000 with D1 queries.
 *
 * The scan reads the files (no network) with TypeScript's own scanner, so only comment text is judged,
 * and a sentence that runs over several comment lines is judged whole. Before judging, a sentence loses
 * the pairings that are right ("10,000 subrequests", "1,000 D1 queries", "1,000 queries") and the uses
 * of 1,000 as a page size or a rate ("per 1,000", "every 1,000", "/1000", "1,000 keys", "1,000 objects",
 * "1,000 to a call", "1000/60s"), so what is left can only be a wrong one.
 * Each rule is proven to fire on a planted sentence, not only to stay quiet.
 */

import { describe, expect, test } from "bun:test";
import ts from "typescript";
import {
  D1_QUERIES_PER_INVOCATION,
  SUBREQUESTS_PER_INVOCATION,
} from "../src/lib/invocation-budget";
import { SRC, type Tree, createTree, rel } from "./helpers/ts-scan";

/** A sentence of comment text and the line (1-based) it starts on. */
interface Sentence {
  line: number;
  text: string;
}

/** Every comment of a file, cut into sentences; a blank comment line or a new comment ends one too. */
function commentSentences(source: string): Sentence[] {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    source,
  );
  const lineOf = (pos: number) => source.slice(0, pos).split("\n").length;
  const out: Sentence[] = [];
  // Line comments that follow each other on consecutive lines are one comment.
  let run: { line: number; parts: string[]; last: number } | null = null;
  const flushRun = () => {
    if (run) out.push(...splitSentences(run.line, run.parts));
    run = null;
  };
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia) {
      const line = lineOf(scanner.getTokenStart());
      const body = scanner.getTokenText().replace(/^\/\/+/, "");
      if (run && line === run.last + 1) {
        run.parts.push(body);
        run.last = line;
      } else {
        flushRun();
        run = { line, parts: [body], last: line };
      }
    } else if (kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      flushRun();
      const lines = scanner
        .getTokenText()
        .replace(/^\/\*+/, "")
        .replace(/\*+\/$/, "")
        .split("\n")
        .map((l) => l.replace(/^\s*\*?/, ""));
      out.push(...splitSentences(lineOf(scanner.getTokenStart()), lines));
    } else if (
      kind !== ts.SyntaxKind.WhitespaceTrivia &&
      kind !== ts.SyntaxKind.NewLineTrivia &&
      run !== null
    ) {
      flushRun();
    }
  }
  flushRun();
  return out;
}

function splitSentences(firstLine: number, lines: string[]): Sentence[] {
  const out: Sentence[] = [];
  let current: Sentence | null = null;
  lines.forEach((raw, i) => {
    const text = raw.trim();
    if (text === "") {
      if (current) out.push(current);
      current = null;
      return;
    }
    // A sentence ends at ". ", "! " or "? ", and at a line that ends with one of them.
    const pieces = text.split(/(?<=[.!?])\s+/);
    pieces.forEach((piece, j) => {
      if (!current) current = { line: firstLine + i, text: piece };
      else current.text += ` ${piece}`;
      const ends = j < pieces.length - 1 || /[.!?]$/.test(piece);
      if (ends) {
        out.push(current);
        current = null;
      }
    });
  });
  if (current) out.push(current);
  return out;
}

/** The pairings that are right, and the uses of 1,000 as a page size, which the rules must not see. */
const CORRECT = [
  /\b10,?000\s+subrequests?/gi,
  /\b1,?000\s+(?:D1\s+)?quer(?:y|ies)/gi,
  /(?:\bper|\bevery|\/)\s*1,?000\b/gi,
  /\b1,?000\s*(?:\/|keys\b|objects\b|to a call\b)/gi,
];

const RULES = [
  {
    name: "1,000 paired with subrequests",
    number: /\b1,?000\b/,
    noun: /subrequest/i,
  },
  {
    name: "10,000 paired with D1 queries",
    number: /\b10,?000\b/,
    noun: /D1 quer/i,
  },
];

/** The wrong pairings of one file's comments, as `file:line rule: sentence`. */
function wrongPairings(tree: Tree, abs: string): string[] {
  const source = tree.read(abs);
  if (source === null) throw new Error(`no such file: ${abs}`);
  const found: string[] = [];
  for (const s of commentSentences(source)) {
    let judged = s.text;
    for (const re of CORRECT) judged = judged.replace(re, " ");
    for (const rule of RULES) {
      if (rule.number.test(judged) && rule.noun.test(judged)) {
        found.push(`${rel(abs)}:${s.line} ${rule.name}: ${s.text}`);
      }
    }
  }
  return found;
}

function scanAll(tree: Tree): string[] {
  return tree.walk(SRC).flatMap((abs) => wrongPairings(tree, abs));
}

describe("the per-invocation allowances", () => {
  test("are Cloudflare's Workers Paid figures", () => {
    expect(SUBREQUESTS_PER_INVOCATION).toBe(10_000);
    expect(D1_QUERIES_PER_INVOCATION).toBe(1_000);
  });

  test("no comment under backend/src pairs an allowance with the wrong unit", () => {
    expect(scanAll(createTree())).toEqual([]);
  });
});

describe("the comment scan fires", () => {
  const PLANTED = "services/__planted_budget.ts";
  const plant = (text: string) =>
    wrongPairings(createTree({ [PLANTED]: text }), `${SRC}/${PLANTED}`);

  test("on 1,000 subrequests in a block comment, with its line", () => {
    const found = plant(
      "const a = 1;\n/**\n * The cap. A Worker may make\n * 1,000 subrequests.\n */\n",
    );
    expect(found).toEqual([
      `${PLANTED}:3 1,000 paired with subrequests: A Worker may make 1,000 subrequests.`,
    ]);
  });

  test("on 1000 and subrequests in a run of line comments", () => {
    const found = plant(
      "// The Workers Paid\n// cap is 1000 subrequests, so we cap it.\nconst a = 1;\n",
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("1,000 paired with subrequests");
  });

  test("on a 1000-subrequest ceiling", () => {
    expect(plant("/** Past the 1000-subrequest ceiling it fails. */\n")).toHaveLength(1);
  });

  test("on 10,000 D1 queries", () => {
    const found = plant("/** D1 allows 10,000 D1 queries an invocation. */\n");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("10,000 paired with D1 queries");
  });

  test("not on the right pairings or a page size", () => {
    expect(
      plant(
        [
          "/** 10,000 subrequests and 1,000 D1 queries in all. */",
          "/** A listing is one subrequest per 1,000 objects, ceil(N/1000) LIST subrequests. */",
          "/** One subrequest for every 1,000 objects. */",
          "const url = '1,000 subrequests'; // a string is not a comment",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  test("not across two sentences", () => {
    expect(
      plant("/**\n * It costs 1,000 objects.\n * Each copy is one subrequest.\n */\n"),
    ).toEqual([]);
  });
});
