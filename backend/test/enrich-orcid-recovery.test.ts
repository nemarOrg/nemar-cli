/**
 * #530: authors are recovered from a corrupt `.nemar/metadata.json` even when
 * nested affiliations sit between the author's name and its ORCID.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { recoverAuthorsFromCorruptJson } from "../src/services/enrich-dataset";

describe("recoverAuthorsFromCorruptJson (#530)", () => {
  test("ORCID directly inside the author object", () => {
    const content = `{"version": "2.0",, "authors": {"Jane Roe": {"orcid": "0000-0002-1825-0097"}}}`;
    expect(recoverAuthorsFromCorruptJson(content)).toEqual({
      "Jane Roe": { orcid: "0000-0002-1825-0097" },
    });
  });

  test("ORCID after a nested affiliations array (the reported case)", () => {
    const content = `{"version": "2.0", "authors": {{"John Doe": {"affiliations": [{"name": "UCSD"}], "orcid": "0000-0001-2345-6789"}}}`;
    expect(recoverAuthorsFromCorruptJson(content)).toEqual({
      "John Doe": { orcid: "0000-0001-2345-6789" },
    });
  });

  test("several authors, one without an ORCID, and braces inside a string", () => {
    const content = `{"version": "2.0", "authors": {
      "A One": {"affiliations": [{"name": "Lab {B}"}], "orcid": "0000-0001-0000-000X"},
      "B Two": {"affiliations": [{"name": "Dept \\"C\\""}]},
      "C Three": {"orcid": "0000-0003-0000-0001"},
    }`;
    expect(recoverAuthorsFromCorruptJson(content)).toEqual({
      "A One": { orcid: "0000-0001-0000-000X" },
      "B Two": {},
      "C Three": { orcid: "0000-0003-0000-0001" },
    });
  });

  test("v1 shape with a sibling affiliation string", () => {
    const content = `{"version": "1.0" "authors": {"Ann Lee": {"affiliation": "UCSD", "orcid": "0000-0002-0000-0002"}}}`;
    expect(recoverAuthorsFromCorruptJson(content)).toEqual({
      "Ann Lee": { orcid: "0000-0002-0000-0002" },
    });
  });

  test("an ORCID outside `authors` is not taken for an author", () => {
    const content = `{"version": "2.0", "contributors": [{"name": "X", "orcid": "0000-0001-0000-0001"}], "funding": {"Grant": {"orcid": "0000-0001-0000-0002"}},, "authors": {"Y": {"affiliations": [{"name": "Z", "orcid": "0000-0001-0000-0003"}]}}}`;
    expect(recoverAuthorsFromCorruptJson(content)).toEqual({ Y: {} });
  });

  test("a malformed ORCID is not kept, and nothing found means nothing returned", () => {
    expect(recoverAuthorsFromCorruptJson(`{"authors": {"Q": {"orcid": "not-an-orcid"}},}`)).toEqual(
      { Q: {} },
    );
    expect(recoverAuthorsFromCorruptJson("{{ not json at all")).toEqual({});
  });

  test("enrichDataset uses the helper on the corrupt-JSON path", () => {
    const source = readFileSync(
      join(import.meta.dir, "../src/services/enrich-dataset.ts"),
      "utf-8",
    );
    expect(source).toContain(
      "const recoveredAuthors = recoverAuthorsFromCorruptJson(nemarContent);",
    );
  });
});
