/**
 * The upload path reads an annex key's declared size from one place, `shared/annex-key.ts` (#1934).
 *
 * `src/lib/upload/transfer.ts` used to carry its own `annexKeySize`, a second reading of the key
 * grammar beside the shared one; the size check decides whether an object at the remote is the
 * file, so two readings that disagree on a key would let one path call a short object complete.
 * This file reads every `.ts` file under `src/lib/upload/` and fails on a code line that parses a
 * size out of a key by hand: a regular expression or a `RegExp` string containing `-s(`, `-s\d`
 * or `-s[0-9]`. Import `annexKeyDeclaredSize`, `annexKeyFieldSize` or
 * `isKeyPresentAtDeclaredSize` instead.
 *
 * The scan is by text: a parser written another way (splitting on `-`) is not caught, and a
 * pattern that only matches a key without capturing its size fails here too, which is the cheap
 * direction to be wrong in.
 *
 * Mutation check: paste the old body back into `src/lib/upload/transfer.ts`
 * (`const m = /^[A-Za-z0-9]+-s(\d+)(?:-|$)/.exec(key);`): the last test fails naming the line.
 *
 * CI TIER: unit-pure. Offline: it reads source files from disk and runs nothing.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const UPLOAD_DIR = join(ROOT, "src", "lib", "upload");
const SHARED_DECLARATION = join(ROOT, "shared", "annex-key.ts");

/** A key's size field read by hand: `-s(`, `-s\d` (one or two backslashes), `-s[0-9]`. */
const KEY_SIZE_PARSER = /-s(?:\(|\\{1,2}d|\[0-9\])/;

const isComment = (line: string): boolean => /^\s*(\/\/|\*|\/\*)/.test(line);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function parserLines(source: string): Array<{ line: number; text: string }> {
  return source
    .split("\n")
    .flatMap((text, i) =>
      !isComment(text) && KEY_SIZE_PARSER.test(text) ? [{ line: i + 1, text: text.trim() }] : [],
    );
}

describe("annex key size: one declaration for the upload path", () => {
  test("the pattern catches every parsing shape and skips the shared helpers", () => {
    for (const shape of [
      "  const m = /^[A-Za-z0-9]+-s(\\d+)(?:-|$)/.exec(key);",
      "  const match = key.match(/-s(\\d+)--/);",
      '  const re = new RegExp("-s(\\\\d+)");',
      "  const re = /-s\\d+--/;",
      "  const re = /-s[0-9]+/;",
    ]) {
      expect({ shape, found: parserLines(shape).length }).toEqual({ shape, found: 1 });
    }
    for (const shape of [
      'import { annexKeyDeclaredSize } from "../../../shared/annex-key.js";',
      "  const size = annexKeyFieldSize(key);",
      "  // the key's -s(size) field, read by the shared helper",
      "  const flag = args.includes('-s');",
    ]) {
      expect({ shape, found: parserLines(shape).length }).toEqual({ shape, found: 0 });
    }
  });

  test("the pattern finds the shared declaration itself (the scan is live)", () => {
    expect(parserLines(readFileSync(SHARED_DECLARATION, "utf8")).length).toBeGreaterThan(0);
  });

  test("no file under src/lib/upload/ parses a key's size by hand", () => {
    const files = sourceFiles(UPLOAD_DIR);
    expect(files.length).toBeGreaterThan(0);
    const found = files.flatMap((path) =>
      parserLines(readFileSync(path, "utf8")).map(
        ({ line, text }) => `${relative(ROOT, path)}:${line}: ${text}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
