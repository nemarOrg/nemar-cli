/**
 * `readUpstreamRelease` (`backend/src/services/upstream-release.ts`; ADR 0086, amendment
 * 2026-11-28) over the registries' RECORDED answers (test/fixtures/license-lineage/, 93 to 106,
 * served by the local stand-in): each repository's file list as the rule reads it, and a failed or
 * refused read as null. No request leaves this machine: a request with no recording is a miss.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { annexPointerFacts, heldInRelease } from "../../shared/upstream-held";
import { type StandIn, startStandIn } from "../../test/fixtures/license-lineage/stand-in";
import { MAX_OSF_PAGES, readUpstreamRelease } from "../src/services/upstream-release";

let registries: StandIn;
beforeEach(() => {
  registries = startStandIn();
});
afterEach(() => {
  registries.stop();
});

describe("readUpstreamRelease", () => {
  test("Zenodo: the record's open files", async () => {
    const r = await readUpstreamRelease("10.5281/zenodo.1419151", registries.bases);
    expect(r?.url).toBe("https://zenodo.org/records/1419151");
    expect(r?.files.map((f) => [f.path, f.size])).toEqual([
      ["RemainingDataPatientF.zip", 177949156],
    ]);
    expect(registries.misses).toEqual([]);
  });

  test("figshare: the article version's files", async () => {
    const r = await readUpstreamRelease("10.6084/m9.figshare.29979727.v1", registries.bases);
    expect(r?.url).toBe(
      "https://figshare.com/articles/dataset/Left_Ankle_fNIRS_MI_Dataset/29979727/1",
    );
    expect(r?.files.length).toBeGreaterThan(100);
    expect(registries.misses).toEqual([]);
  });

  test("Dataverse (DR-NTU), found through DataCite's landing page", async () => {
    const r = await readUpstreamRelease("10.21979/n9/c3jrxs", registries.bases);
    expect(r?.url).toBe(
      "https://researchdata.ntu.edu.sg/citation?persistentId=doi:10.21979/N9/C3JRXS",
    );
    expect(r?.files.map((f) => f.path)).toEqual([
      "analysed.zip",
      "Dataset.tab",
      "Legend.txt",
      "original.zip",
    ]);
    expect(registries.misses).toEqual([]);
  });

  test("Mendeley Data: a DOI with no version reads the latest one, with no folders", async () => {
    const r = await readUpstreamRelease("10.17632/vmg9jp4hgc", registries.bases);
    expect(r?.url).toBe("https://data.mendeley.com/datasets/vmg9jp4hgc/1");
    expect(r?.files).toHaveLength(320);
    expect(r?.files.every((f) => f.sha256 !== null)).toBe(true);
    expect(registries.misses).toEqual([]);
  });

  test("OSF: the storage tree, folder by folder and page by page, matches nm000703's archive by SHA-256", async () => {
    const r = await readUpstreamRelease("10.17605/osf.io/kwhde", registries.bases);
    if (r === null) throw new Error("the OSF walk did not read");
    expect(r.files).toHaveLength(104);
    expect(registries.misses).toEqual([]);
    const blobs = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../test/fixtures/upstream-held/nm000703-blobs-ff9c0029.json"),
        "utf-8",
      ),
    ) as { blobs: Record<string, { text: string }> };
    const path = "sourcedata/osf_kwhde/Raw fNIRS data/Raw fnirs data.zip";
    const facts = annexPointerFacts(blobs.blobs[path]?.text ?? "");
    if (facts === null) throw new Error("pointer");
    expect(heldInRelease([{ path, ...facts }], r)).toEqual({
      ok: true,
      matched: [
        { path, upstream: "Raw fNIRS data/Raw fnirs data.zip", size: 1280739069, by: "sha256" },
      ],
    });
  });

  test("a failed read, at any page, is null", async () => {
    registries.override("/records/1419151", { status: 503 });
    expect(await readUpstreamRelease("10.5281/zenodo.1419151", registries.bases)).toBeNull();
    registries.override("68e66f3dcac75888756d324b/?page=2", { status: 500 });
    expect(await readUpstreamRelease("10.17605/osf.io/kwhde", registries.bases)).toBeNull();
    registries.override("/folders/1", { status: 500 });
    expect(await readUpstreamRelease("10.17632/vmg9jp4hgc", registries.bases)).toBeNull();
  });

  test("a source that is no repository's DOI is null without a read; a DOI DataCite lacks is null", async () => {
    expect(await readUpstreamRelease("https://doc.ml.tu-berlin.de/x", registries.bases)).toBeNull();
    expect(registries.requests).toEqual([]);
    // A paper's DOI, which DataCite answers 404 for (recording 17): no landing page, no list.
    expect(await readUpstreamRelease("10.1038/s41597-019-0027-4", registries.bases)).toBeNull();
    expect(registries.misses).toEqual([]);
    expect(MAX_OSF_PAGES).toBeGreaterThanOrEqual(5);
  });
});
