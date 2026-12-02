/**
 * #1569: an IsIdenticalTo DOI that stage 1d finds no record for is dropped;
 * one whose lookup got no answer is kept.
 *
 * No test here reaches a DOI registry. Stage 1d runs the real resolver with
 * the run's registry cache already holding each registry's answer (the
 * records fetchRegistryRecord stores for an HTTP 404 or a 503) and with a
 * deadline that has already passed, so a lookup missing from the cache comes
 * back `failed` without a request ever starting.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NemarMetadataV2 } from "../../shared/datacite-constants";
import { resolveDoisForEnrichment } from "../src/services/doi-metadata";
import {
  type RegistryCache,
  type RegistryRecord,
  classifyRegistryStatus,
} from "../src/services/doi-registry";
import { dropUnresolvedIdentities } from "../src/services/enrich-dataset";

const TYPO_DOI = "10.38119/openneuro.ds002721"; // the on002721 typo for 10.18112
const NO_ANSWER_DOI = "10.18112/openneuro.ds009999";
const SOURCE_DOI = "10.18112/openneuro.ds002721.v1.0.2";

function cacheWith(entries: Record<string, RegistryRecord>): RegistryCache {
  return new Map(Object.entries(entries).map(([k, v]) => [k, Promise.resolve(v)]));
}

async function stage1d(dois: string[], cache: RegistryCache) {
  return resolveDoisForEnrichment(dois, cache, 10, AbortSignal.abort());
}

const metadata = (): NemarMetadataV2 => ({
  version: "2.0",
  related_identifiers: [
    { identifier: TYPO_DOI, identifier_type: "DOI", relation_type: "IsIdenticalTo" },
    { identifier: NO_ANSWER_DOI, identifier_type: "DOI", relation_type: "IsIdenticalTo" },
    { identifier: SOURCE_DOI, identifier_type: "DOI", relation_type: "IsDerivedFrom" },
    { identifier: TYPO_DOI, identifier_type: "DOI", relation_type: "References" },
  ],
});

describe("dropUnresolvedIdentities (#1569)", () => {
  test("the registry statuses the cache records stand for", () => {
    expect(classifyRegistryStatus(404)).toBe("absent");
    expect(classifyRegistryStatus(503)).toBe("failed");
  });

  test("drops an unresolved IsIdenticalTo, keeps a failed one and every other relation", async () => {
    const resolution = await stage1d(
      [TYPO_DOI, NO_ANSWER_DOI],
      cacheWith({
        [`DataCite:${TYPO_DOI}`]: { outcome: "absent" },
        [`Crossref:${TYPO_DOI}`]: { outcome: "absent" },
        [`DataCite:${NO_ANSWER_DOI}`]: { outcome: "failed", detail: "HTTP 503" },
        [`Crossref:${NO_ANSWER_DOI}`]: { outcome: "absent" },
      }),
    );
    expect(resolution.unresolved).toEqual([TYPO_DOI]);
    expect(resolution.failed).toEqual([NO_ANSWER_DOI]);

    const out = dropUnresolvedIdentities(metadata(), resolution);
    expect(out.dropped).toEqual([TYPO_DOI]);
    expect(out.result.related_identifiers).toEqual([
      { identifier: NO_ANSWER_DOI, identifier_type: "DOI", relation_type: "IsIdenticalTo" },
      { identifier: SOURCE_DOI, identifier_type: "DOI", relation_type: "IsDerivedFrom" },
      { identifier: TYPO_DOI, identifier_type: "DOI", relation_type: "References" },
    ]);
  });

  test("matches the DOI regardless of resolver prefix and case", async () => {
    const resolution = await stage1d(
      [TYPO_DOI],
      cacheWith({
        [`DataCite:${TYPO_DOI}`]: { outcome: "absent" },
        [`Crossref:${TYPO_DOI}`]: { outcome: "absent" },
      }),
    );
    const out = dropUnresolvedIdentities(
      {
        version: "2.0",
        related_identifiers: [
          {
            identifier: "https://doi.org/10.38119/OpenNeuro.ds002721",
            identifier_type: "DOI",
            relation_type: "IsIdenticalTo",
          },
        ],
      },
      resolution,
    );
    expect(out.dropped).toEqual(["https://doi.org/10.38119/OpenNeuro.ds002721"]);
    expect(out.result.related_identifiers).toEqual([]);
  });

  test("keeps everything when the lookup never got an answer", async () => {
    // Nothing cached and the deadline already passed: every lookup fails.
    const resolution = await stage1d([TYPO_DOI, NO_ANSWER_DOI], new Map());
    expect(resolution.failed).toEqual([TYPO_DOI, NO_ANSWER_DOI]);
    expect(resolution.unresolved).toEqual([]);
    const before = metadata();
    const out = dropUnresolvedIdentities(before, resolution);
    expect(out.dropped).toEqual([]);
    expect(out.result).toBe(before);
  });

  test("enrichDataset drops them after the lookup, before the LLM merge, and reports them", () => {
    const source = readFileSync(
      join(import.meta.dir, "../src/services/enrich-dataset.ts"),
      "utf-8",
    );
    const call = source.indexOf("dropUnresolvedIdentities(seededWithOrcids, doiResolution)");
    expect(call).toBeGreaterThan(source.indexOf("doiResolution = await resolveDoisForEnrichment("));
    expect(call).toBeLessThan(source.indexOf("mergeWithExisting(seededWithOrcids"));
    expect(source).toContain("seededWithOrcids = identities.result;");
    expect(source).toContain("unresolved_identity_dois_dropped: identities.dropped");
  });
});
