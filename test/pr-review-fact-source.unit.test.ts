/**
 * The sentence a check gives for where a finding came from (`factSource`, epic #1851, issue #1869).
 * The three codes the review script decides from the files (the original authors' text, the
 * original authors' fields, a replaced recording) each say what was found; before this they fell
 * to the default, "found from the files, not by the reviewer", which names no change at all.
 */

import { describe, expect, test } from "bun:test";
import { FINDING_CODES, type FindingCode, factSource } from "../shared/pr-review";

const DEFAULT_TEXT = "found from the files, not by the reviewer";

/** Codes whose sentence names what was found, each in its own words. */
const OWN_TEXT: readonly FindingCode[] = [
  "description_missing",
  "description_cut",
  "title_author_year",
  "title_doi",
  "title_template_field",
  "name_author_year",
  "name_doi",
  "name_template_field",
  "name_unchecked",
  "original_text_altered",
  "original_field_altered",
  "recording_replaced",
];

describe("factSource", () => {
  test("each code the script decides from the original content has its own sentence", () => {
    const text = factSource("original_text_altered");
    const field = factSource("original_field_altered");
    const recording = factSource("recording_replaced");
    for (const s of [text, field, recording]) {
      expect(s.startsWith(`${DEFAULT_TEXT}: `)).toBe(true);
    }
    expect(text).toContain("README or CHANGES");
    expect(field).toContain("dataset description");
    expect(recording).toContain("data file");
    expect(new Set([text, field, recording]).size).toBe(3);
  });

  test("a sentence is plain: one line, no period of its own, no em-dash", () => {
    for (const code of FINDING_CODES) {
      const s = factSource(code);
      expect(s).not.toContain("\n");
      expect(s.endsWith(".")).toBe(false);
      expect(s).not.toContain("—");
    }
  });

  test("every code is placed: it has its own sentence or is named here as using the default", () => {
    const own = FINDING_CODES.filter((c) => factSource(c) !== DEFAULT_TEXT);
    const defaulted = FINDING_CODES.filter((c) => factSource(c) === DEFAULT_TEXT);
    // A new code lands in neither list until someone decides which it is.
    expect([...own].sort()).toEqual([...OWN_TEXT].sort());
    expect(own.length + defaulted.length).toBe(FINDING_CODES.length);
  });
});
