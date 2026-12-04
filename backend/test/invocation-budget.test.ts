/**
 * One stated per-invocation budget (#2591): the two allowances in `lib/invocation-budget.ts`, and a scan
 * of every comment under `backend/src` and `shared/` for a sentence that pairs them the wrong way round:
 * 1,000 with subrequests (the D1 query allowance taken for the subrequest one), 10,000 with D1 queries or
 * statements, or a bare 1,000 called an invocation's allowance, ceiling or cap without saying it is D1's.
 *
 * The scan reads the files (no network) and takes the comments from the parsed tree, the leading and
 * trailing comment ranges at every node and token, so a template substitution cannot hide the comments
 * after it (a bare scanner loses its place there). A run of line comments on consecutive lines, or a block
 * comment, is cut into sentences, and a sentence that runs over several lines is judged whole. Before
 * judging, a sentence loses the pairings that are right ("10,000 subrequests", "1,000 D1 queries",
 * "1,000 queries") and the uses of 1,000 as a page size or a rate ("per 1,000", "every 1,000", "/1000",
 * "1,000 keys", "1,000 objects", "1,000 to a call", "1000/60s"), so what is left can only be a wrong one.
 * Each rule is proven to fire on a planted sentence, not only to stay quiet.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";
import {
  D1_QUERIES_PER_INVOCATION,
  SUBREQUESTS_PER_INVOCATION,
} from "../src/lib/invocation-budget";
import { REPO, SRC, type Tree, createTree, rel } from "./helpers/ts-scan";

const SHARED = join(REPO, "shared");

/** A sentence of comment text and the line (1-based) it starts on. */
interface Sentence {
  line: number;
  text: string;
}

/** Every comment range of a file, from the parsed tree, in source order and each once. */
function commentRanges(source: string): ts.CommentRange[] {
  const sf = ts.createSourceFile("scan.ts", source, ts.ScriptTarget.Latest, true);
  const seen = new Map<number, ts.CommentRange>();
  const add = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? []) seen.set(r.pos, r);
  };
  const visit = (node: ts.Node) => {
    add(ts.getLeadingCommentRanges(source, node.pos));
    add(ts.getTrailingCommentRanges(source, node.end));
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  return [...seen.values()].sort((a, b) => a.pos - b.pos);
}

/** Every comment of a file, cut into sentences; a blank comment line or a new comment ends one too. */
function commentSentences(source: string): Sentence[] {
  const lineOf = (pos: number) => source.slice(0, pos).split("\n").length;
  const out: Sentence[] = [];
  // Line comments on consecutive lines with nothing but white space between them are one comment.
  let run: { line: number; parts: string[]; end: number; last: number } | null = null;
  const flushRun = () => {
    if (run) out.push(...splitSentences(run.line, run.parts));
    run = null;
  };
  for (const r of commentRanges(source)) {
    const text = source.slice(r.pos, r.end);
    const line = lineOf(r.pos);
    if (r.kind === ts.SyntaxKind.SingleLineCommentTrivia) {
      const body = text.replace(/^\/\/+/, "");
      if (run && line === run.last + 1 && source.slice(run.end, r.pos).trim() === "") {
        run.parts.push(body);
        run.last = line;
        run.end = r.end;
      } else {
        flushRun();
        run = { line, parts: [body], end: r.end, last: line };
      }
    } else {
      flushRun();
      const lines = text
        .replace(/^\/\*+/, "")
        .replace(/\*+\/$/, "")
        .split("\n")
        .map((l) => l.replace(/^\s*\*?/, ""));
      out.push(...splitSentences(line, lines));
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

/** The pairings that are right, and the uses of 1,000 as a page size or a rate, which no rule may see. */
const CORRECT = [
  /\b10,?000\s+subrequests?/gi,
  /\b1,?000\s+(?:D1\s+)?quer(?:y|ies)/gi,
  /(?:\bper|\bevery|\/)\s*1,?000\b/gi,
  /\b1,?000\s*(?:\/|keys\b|objects\b|to a call\b)/gi,
];

/** A 1,000 that is a duration: followed by a time unit, with a space, a hyphen or nothing between. */
const DURATION = /\b1,?000(?:\s+|-)?(?:ms|milliseconds?|msecs?|s|sec|secs|seconds?|minutes?)\b/gi;

const RULES: { name: string; test: (s: string) => boolean }[] = [
  {
    name: "1,000 paired with subrequests",
    test: (s) => /\b1,?000\b/.test(s) && /subrequest/i.test(s),
  },
  {
    name: "10,000 paired with D1 queries or statements",
    test: (s) => /\b10,?000\b/.test(s) && /D1 (?:quer|statement)|\bquer(?:y|ies)\b/i.test(s),
  },
  {
    name: "1,000 called an invocation's allowance without D1",
    // A 1,000 followed by a time unit ("1,000 ms", "1,000-ms", "1000 seconds") is a duration, never an
    // allowance, so it is taken out before this rule looks for a 1,000.
    test: (s) =>
      /\b1,?000\b/.test(s.replace(DURATION, " ")) &&
      !/D1|quer|subrequest/i.test(s) &&
      (/invocation/i.test(s) ||
        (/\bWorkers?\b/.test(s) && /allowance|ceiling|\bcap\b|limit/i.test(s))),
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
      if (rule.test(judged)) found.push(`${rel(abs)}:${s.line} ${rule.name}: ${s.text}`);
    }
  }
  return found;
}

/** The declaring module quotes Cloudflare's rows, the wrong pairings' origin included, so it is not scanned. */
const DECLARING_MODULE = `${SRC}/lib/invocation-budget.ts`;

function scanAll(tree: Tree): string[] {
  return [...tree.walk(SRC), ...tree.walk(SHARED)]
    .filter((abs) => abs !== DECLARING_MODULE)
    .flatMap((abs) => wrongPairings(tree, abs));
}

describe("the per-invocation allowances", () => {
  test("are Cloudflare's Workers Paid figures", () => {
    expect(SUBREQUESTS_PER_INVOCATION).toBe(10_000);
    expect(D1_QUERIES_PER_INVOCATION).toBe(1_000);
  });

  test("no comment under backend/src or shared pairs an allowance with the wrong unit", () => {
    expect(scanAll(createTree())).toEqual([]);
  });

  test("the scan sees the comments of a large file (index.ts), not a prefix of them", () => {
    const source = createTree().read(`${SRC}/index.ts`) ?? "";
    // A line that opens a comment, by text: a lower bound the parsed ranges must reach.
    const byText = source.split("\n").filter((l) => /^\s*(?:\/\/|\/\*)/.test(l)).length;
    const parsed = commentRanges(source).length;
    expect(byText).toBeGreaterThan(500);
    expect(parsed).toBeGreaterThanOrEqual(byText);
    expect(parsed).toBeLessThan(byText * 1.2);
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

  test("on a comment after a template substitution", () => {
    const found = plant(
      "const x = 1;\nconst t = `a ${x} b ${`c ${x}`}`;\n// A Worker may make 1,000 subrequests.\nconst y = t;\n",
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

  test.each([
    ["10,000 D1 queries", "/** D1 allows 10,000 D1 queries an invocation. */\n"],
    ["10,000 D1 statements", "/** A tick may run 10,000 D1 statements. */\n"],
    ["10,000 queries", "/** An invocation may make 10,000 queries. */\n"],
  ])("on %s", (_, text) => {
    const found = plant(text);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("10,000 paired with D1 queries or statements");
  });

  test.each([
    ["1,000 requests", "/** A Worker invocation may make 1,000 requests. */\n"],
    [
      "the 1,000 a paid Worker invocation may make",
      "/** About 800, against the 1,000 a paid Worker invocation may make. */\n",
    ],
    [
      "1,000 requests within 1,000 ms",
      "/** A Worker invocation may make 1,000 requests within 1,000 ms. */\n",
    ],
    [
      "1,000 sockets within 1,000 ms (a unit must end at a word boundary)",
      "/** A Worker invocation may open 1,000 sockets within 1,000 ms. */\n",
    ],
  ])("on %s", (_, text) => {
    const found = plant(text);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("1,000 called an invocation's allowance without D1");
  });

  test("not on the right pairings or a page size", () => {
    expect(
      plant(
        [
          "/** 10,000 subrequests and 1,000 D1 queries in all. */",
          "/** An invocation may make 1,000 queries, a batch counting as one. */",
          "/** A listing is one subrequest per 1,000 objects, ceil(N/1000) LIST subrequests. */",
          "/** One subrequest for every 1,000 objects. */",
          "const url = '1,000 subrequests'; // a string is not a comment",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  test.each([
    [
      "a retry after 1,000 ms",
      "/** A request (`fetch`) and a service-binding call (RPC) retry a statement after 250 ms and 1,000 ms; a scheduled invocation waits longer. */\n",
    ],
    [
      "a 1,000-ms wait",
      "/** Each Worker invocation waits a 1,000-ms backoff before its cap is checked. */\n",
    ],
    ["1000 seconds", "/** An invocation may run for 1000 seconds at most. */\n"],
    ["1,000 milliseconds", "/** An invocation waits 1,000 milliseconds between tries. */\n"],
  ])("not on a duration: %s", (_, text) => {
    expect(plant(text)).toEqual([]);
  });

  test("not across two sentences", () => {
    expect(
      plant("/**\n * It costs 1,000 objects.\n * Each copy is one subrequest.\n */\n"),
    ).toEqual([]);
  });
});
