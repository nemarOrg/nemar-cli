/**
 * The public-upstream rule for recording findings and partial reads (`shared/upstream-held.ts`;
 * ADR 0086, amendment 2026-11-28), from real-shaped data: the registries' recorded answers in
 * test/fixtures/license-lineage/ (93 to 102) and the screened commits' trees and git-annex pointers
 * of two queued datasets in test/fixtures/upstream-held/ (provenance in its README).
 *
 * - nm000807 converts Zenodo record 1419151; its NIRx header dates come from the one archive it
 *   holds, `sourcedata/zenodo_1419151/RemainingDataPatientF.zip`, byte for byte Zenodo's file.
 * - nm000646 converts figshare article 29979727 v1; its SNIRF measurement dates come partly from
 *   the converted `sub-*` recordings, which are not files of the figshare release.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { READERS } from "../shared/identifier-readers";
import type { FindingKind } from "../shared/identifier-scan";
import {
  FINDING_KINDS,
  type ScreenReport,
  parseScreenReport,
} from "../shared/identifier-screen-report";
import { ACK_ELIGIBLE_KINDS } from "../shared/upstream-ack";
import {
  type CommitFile,
  HELD_READER_EXTENSIONS,
  type HeldReaderId,
  KIND_ORIGIN_READERS,
  type UpstreamRelease,
  annexPointerFacts,
  dataverseReleaseFiles,
  figshareReleaseFiles,
  heldCandidates,
  heldInRelease,
  heldNeed,
  heldReaderOf,
  listingPlanOf,
  mendeleyReleaseFiles,
  osfFolderPage,
  zenodoReleaseFiles,
} from "../shared/upstream-held";

const LINEAGE = join(import.meta.dir, "fixtures/license-lineage");
const HELD = join(import.meta.dir, "fixtures/upstream-held");
const json = (dir: string, f: string): unknown => JSON.parse(readFileSync(join(dir, f), "utf-8"));

interface RecordedTree {
  tree: Array<{ path: string; type: string; mode: string; size?: number }>;
}
interface RecordedBlobs {
  blobs: Record<string, { text: string; byteSize: number; isBinary: boolean }>;
}

function blobPaths(file: string): string[] {
  return (json(HELD, file) as RecordedTree).tree
    .filter((e) => e.type === "blob")
    .map((e) => e.path);
}

/** The commit files the Worker would build: annex key facts from the recorded pointers. */
function commitFiles(treeFile: string, blobsFile: string, paths: readonly string[]): CommitFile[] {
  const tree = new Map(
    (json(HELD, treeFile) as RecordedTree).tree.map((e) => [e.path, e] as const),
  );
  const blobs = (json(HELD, blobsFile) as RecordedBlobs).blobs;
  return paths.map((p) => {
    const b = blobs[p];
    const facts = b ? annexPointerFacts(b.text) : null;
    if (facts) return { path: p, ...facts };
    return { path: p, size: tree.get(p)?.size ?? null, md5: null, sha256: null };
  });
}

/** A version-2 report as the screen writes it for these commits (counts from the stored screens). */
function v2(o: {
  kinds: Partial<Record<FindingKind, number>>;
  byFormat: Record<string, { files: number; read: number; partial?: number }>;
  reasons?: string[];
  total: number;
}): ScreenReport {
  const read_by_format = Object.fromEntries(
    Object.entries(o.byFormat).map(([k, t]) => [
      k,
      { files: t.files, read: t.read, partial: t.partial ?? 0, failed: 0 },
    ]),
  );
  const reasons = o.reasons ?? [];
  return parseScreenReport({
    version: 2,
    scanner: "identifier-scan@68bf651",
    head: "88fd47fcb49b3cff4a1cdde8ec472682f87c543b",
    scan: {
      id: "nm000807",
      version: null,
      scanned_at: "2026-11-27T12:00:00.000Z",
      manifest_source: "clone",
      status: "review",
      incomplete: reasons.length > 0,
      incomplete_reasons: reasons,
      files: { total: o.total, edf_bdf: 0, header_read: 0, header_read_failed: 0 },
      findings_by_kind: o.kinds,
      unscreened_formats: { "zip:.set": 31 },
      read_by_format,
    },
  });
}

const NM807 = v2({
  kinds: { "image-or-document-file": 3, "nirx-header-date": 31 },
  byFormat: { snirf: { files: 31, read: 31 }, zip: { files: 1, read: 1 } },
  total: 229,
});
const NM646 = v2({
  kinds: { "image-or-document-file": 5, "snirf-measurement-date": 32, "nirx-header-date": 12 },
  byFormat: {
    nirx: { files: 12, read: 12 },
    snirf: { files: 36, read: 36 },
    "homer-nirs": { files: 12, read: 12 },
    mat: { files: 12, read: 12 },
    zip: { files: 12, read: 12 },
  },
  total: 380,
});

function release(source: string, url: string, files: UpstreamRelease["files"] | null) {
  if (files === null) throw new Error("the recorded listing did not read");
  return { source, url, files };
}

const ZENODO_1419151 = release(
  "10.5281/zenodo.1419151",
  "https://zenodo.org/records/1419151",
  zenodoReleaseFiles(json(LINEAGE, "94-zenodo-records-1419151.json")),
);
const FIGSHARE_29979727 = release(
  "10.6084/m9.figshare.29979727.v1",
  "https://figshare.com/articles/dataset/Left_Ankle_fNIRS_MI_Dataset/29979727/1",
  figshareReleaseFiles(json(LINEAGE, "96-figshare-article-29979727-v1.json")),
);

describe("the reader table agrees with the screen's registry", () => {
  test("each reader's extensions are exactly its FormatReader's", () => {
    const registry = Object.fromEntries(READERS.map((r) => [r.id, [...r.extensions].sort()]));
    const ours = Object.fromEntries(
      Object.entries(HELD_READER_EXTENSIONS).map(([id, e]) => [id, [...e].sort()]),
    );
    expect(ours).toEqual(registry);
  });

  test("a path's reader is the registry's longest match, in any letter case", () => {
    expect(heldReaderOf("sub-01/nirs/a_nirs.SNIRF")).toBe("snirf");
    expect(heldReaderOf("sourcedata/x/a.zip")).toBe("zip");
    expect(heldReaderOf("sourcedata/x/a.hdr")).toBe("nirx");
    expect(heldReaderOf("README")).toBeNull();
  });

  test("every kind is placed, and a kind a reader module emits names that reader", () => {
    expect(Object.keys(KIND_ORIGIN_READERS).sort()).toEqual([...FINDING_KINDS].sort());
    // The modules each reader's file is read by, following their imports of other reader modules:
    // a kind literal anywhere in that closure may be emitted while reading that reader's file.
    const MODULE_OF: Record<string, HeldReaderId> = {
      brainvision: "brainvision",
      eeglab: "eeglab",
      "hdf5-generic": "hdf5",
      "homer-nirs": "homer-nirs",
      "mat-generic": "mat",
      nirx: "nirx",
      snirf: "snirf",
    };
    const dir = join(import.meta.dir, "../shared/readers");
    const source = new Map(
      readdirSync(dir)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => [f.slice(0, -3), readFileSync(join(dir, f), "utf-8")] as const),
    );
    const closure = (m: string, seen = new Set<string>()): Set<string> => {
      if (seen.has(m)) return seen;
      seen.add(m);
      for (const dep of (source.get(m) ?? "").matchAll(/from "\.\/([a-z0-9-]+)"/g)) {
        closure(dep[1] as string, seen);
      }
      return seen;
    };
    const kinds = new Set<string>(FINDING_KINDS);
    for (const [mod, reader] of Object.entries(MODULE_OF)) {
      for (const m of closure(mod)) {
        for (const lit of (source.get(m) ?? "").matchAll(/"([a-z0-9]+(?:-[a-z0-9]+)+)"/g)) {
          const k = lit[1] as FindingKind;
          if (!kinds.has(k)) continue;
          const origin = KIND_ORIGIN_READERS[k];
          if (origin === null) continue;
          expect({ kind: k, readers: origin.includes(reader) }).toEqual({ kind: k, readers: true });
        }
      }
    }
    // The EDF header kinds are the EDF reader's (scanEdfHeader in identifier-scan.ts).
    for (const k of FINDING_KINDS.filter((k) => k.startsWith("edf-") && k !== "edf-unreadable")) {
      expect(KIND_ORIGIN_READERS[k]).toContain("edf");
    }
  });

  test("kinds read outside recordings are never covered by the upstream rule", () => {
    for (const k of [
      "local-user-path",
      "acq-time-dated",
      "json-identifier-key",
      "path-subject-label",
      "participants-identifier-column",
      "edf-unreadable",
    ] as FindingKind[]) {
      expect(KIND_ORIGIN_READERS[k]).toBeNull();
    }
  });
});

describe("heldNeed", () => {
  test("a recording kind needs its readers and every archive", () => {
    expect(heldNeed(NM807, ACK_ELIGIBLE_KINDS)).toEqual({
      ok: true,
      need: { kinds: ["nirx-header-date"], reasons: [], readers: ["nirx", "zip"] },
    });
  });

  test("a kind read outside recordings refuses, whatever else is there", () => {
    const r = v2({
      kinds: { "nirx-header-date": 1, "local-user-path": 1 },
      byFormat: { zip: { files: 1, read: 1 } },
      total: 10,
    });
    expect(heldNeed(r, ACK_ELIGIBLE_KINDS)).toEqual({ ok: false, reason: "finding_kind" });
  });

  test("a partial read needs the readers whose tally shows it; a sidecar reason refuses", () => {
    const partial = v2({
      kinds: { "image-or-document-file": 3 },
      byFormat: { snirf: { files: 51, read: 51 }, zip: { files: 1, read: 0, partial: 1 } },
      reasons: ["limit"],
      total: 508,
    });
    expect(heldNeed(partial, ACK_ELIGIBLE_KINDS)).toEqual({
      ok: true,
      need: { kinds: [], reasons: ["limit"], readers: ["zip"] },
    });
    const oversize = v2({
      kinds: { "image-or-document-file": 3 },
      byFormat: { snirf: { files: 51, read: 51 } },
      reasons: ["json-oversize"],
      total: 508,
    });
    expect(heldNeed(oversize, ACK_ELIGIBLE_KINDS)).toEqual({
      ok: false,
      reason: "screen_incomplete",
    });
  });
});

describe("heldCandidates", () => {
  test("nm000807: the one archive, and the counts agree with the screen's", () => {
    const need = heldNeed(NM807, ACK_ELIGIBLE_KINDS);
    if (!need.ok) throw new Error("need");
    expect(heldCandidates(need.need, blobPaths("nm000807-tree-88fd47fc.json"), NM807)).toEqual([
      "sourcedata/zenodo_1419151/RemainingDataPatientF.zip",
    ]);
  });

  test("a count the screen's tally does not share is refused (a file the names do not show)", () => {
    const need = heldNeed(NM807, ACK_ELIGIBLE_KINDS);
    if (!need.ok) throw new Error("need");
    const twoArchives = v2({
      kinds: { "nirx-header-date": 31 },
      byFormat: { snirf: { files: 31, read: 31 }, zip: { files: 2, read: 2 } },
      total: 229,
    });
    expect(heldCandidates(need.need, blobPaths("nm000807-tree-88fd47fc.json"), twoArchives)).toBe(
      null,
    );
  });
});

describe("heldInRelease (the rule: every candidate file is upstream)", () => {
  test("nm000807: the archive is Zenodo's file, by path and size", () => {
    const paths = ["sourcedata/zenodo_1419151/RemainingDataPatientF.zip"];
    const files = commitFiles("nm000807-tree-88fd47fc.json", "nm000807-blobs-88fd47fc.json", paths);
    expect(files[0]).toEqual({
      path: paths[0] as string,
      size: 177949156,
      md5: null,
      sha256: "13e8596d8106f1bf2678e5965c7cf1fb7d8196268588588460e4be8eb132de1c",
    });
    expect(heldInRelease(files, ZENODO_1419151)).toEqual({
      ok: true,
      matched: [
        {
          path: paths[0] as string,
          upstream: "RemainingDataPatientF.zip",
          size: 177949156,
          by: "size",
        },
      ],
    });
  });

  test("nm000646: the converted recordings are not files of the figshare release", () => {
    const need = heldNeed(NM646, ACK_ELIGIBLE_KINDS);
    if (!need.ok) throw new Error("need");
    const paths = heldCandidates(need.need, blobPaths("nm000646-tree-4eb878be.json"), NM646);
    if (paths === null) throw new Error("counts");
    const files = commitFiles("nm000646-tree-4eb878be.json", "nm000646-blobs-4eb878be.json", paths);
    const got = heldInRelease(files, FIGSHARE_29979727);
    expect(got.ok).toBe(false);
    if (got.ok) return;
    // Every converted recording, and only those: the sourcedata copies are figshare's files.
    expect(got.absent.length).toBeGreaterThan(0);
    expect(got.absent.every((p) => /^sub-[^/]+\/nirs\/.*_nirs\.snirf$/.test(p))).toBe(true);
    const sourcedata = files.filter((f) => f.path.startsWith("sourcedata/"));
    expect(sourcedata.length).toBeGreaterThan(0);
    expect(heldInRelease(sourcedata, FIGSHARE_29979727).ok).toBe(true);
  });

  test("one file that is not upstream refuses the whole request, whatever else matched", () => {
    const paths = ["sourcedata/zenodo_1419151/RemainingDataPatientF.zip"];
    const files = commitFiles("nm000807-tree-88fd47fc.json", "nm000807-blobs-88fd47fc.json", paths);
    const extra: CommitFile = {
      path: "sub-01/nirs/sub-01_nirs.snirf",
      size: 10,
      md5: null,
      sha256: null,
    };
    expect(heldInRelease([...files, extra], ZENODO_1419151)).toEqual({
      ok: false,
      absent: ["sub-01/nirs/sub-01_nirs.snirf"],
    });
  });

  test("the name alone never matches: a size nobody knows, or another size, is absent", () => {
    const path = "sourcedata/zenodo_1419151/RemainingDataPatientF.zip";
    for (const size of [null, 177949155]) {
      expect(heldInRelease([{ path, size, md5: null, sha256: null }], ZENODO_1419151)).toEqual({
        ok: false,
        absent: [path],
      });
    }
  });

  test("Mendeley Data's SHA-256 is compared with the annex key's", () => {
    const listed = mendeleyReleaseFiles(json(LINEAGE, "101-mendeley-vmg9jp4hgc-files-1.json"));
    if (listed === null) throw new Error("listing");
    expect(listed).toHaveLength(320);
    const r = {
      source: "10.17632/vmg9jp4hgc",
      url: "https://data.mendeley.com/datasets/vmg9jp4hgc/1",
      files: listed,
    };
    // The pointer recorded from nm000836's screened commit (its key's hash is Mendeley's).
    const pointer =
      "/annex/objects/SHA256E-s5260559--df459e825c48d768de8593299e167b20fd31fbbddacb278cbd7b73c7088d0bc8.mat\n";
    const facts = annexPointerFacts(pointer);
    if (facts === null) throw new Error("pointer");
    const path = "sourcedata/mendeley_vmg9jp4hgc/A0110.mat";
    expect(heldInRelease([{ path, ...facts }], r)).toEqual({
      ok: true,
      matched: [{ path, upstream: "A0110.mat", size: 5260559, by: "sha256" }],
    });
    const other = { ...facts, sha256: "0".repeat(64) };
    expect(heldInRelease([{ path, ...other }], r)).toEqual({ ok: false, absent: [path] });
  });
});

describe("annex pointers", () => {
  test("an unlocked pointer, a locked symlink and an MD5E key read; other text does not", () => {
    expect(
      annexPointerFacts(
        "../../.git/annex/objects/Xk/7q/MD5E-s12--0123456789abcdef0123456789abcdef.edf/MD5E-s12--0123456789abcdef0123456789abcdef.edf",
      ),
    ).toEqual({ size: 12, md5: "0123456789abcdef0123456789abcdef", sha256: null });
    expect(annexPointerFacts('{"Name": "not a pointer"}')).toBeNull();
    expect(annexPointerFacts("/annex/objects/nokey")).toBeNull();
  });
});

describe("listing plans and the repositories' answers", () => {
  test("a source DOI names its repository", () => {
    expect(listingPlanOf("10.5281/zenodo.1419151")).toEqual({
      registry: "zenodo",
      record: "1419151",
    });
    expect(listingPlanOf("10.6084/m9.figshare.29979727.v1")).toEqual({
      registry: "figshare",
      article: "29979727",
      version: "1",
    });
    expect(listingPlanOf("10.17632/vmg9jp4hgc")).toEqual({
      registry: "mendeley",
      id: "vmg9jp4hgc",
      version: null,
    });
    expect(listingPlanOf("10.17605/osf.io/kwhde")).toEqual({ registry: "osf", guid: "kwhde" });
    expect(listingPlanOf("10.21979/n9/c3jrxs")).toEqual({
      registry: "dataverse",
      doi: "10.21979/n9/c3jrxs",
    });
    expect(listingPlanOf("https://doc.ml.tu-berlin.de/simultaneous_EEG_NIRS/")).toBeNull();
  });

  test("Zenodo: open files read; files that are not open are not a release", () => {
    const body = json(LINEAGE, "94-zenodo-records-1419151.json") as Record<string, unknown>;
    expect(zenodoReleaseFiles(body)).toEqual([
      {
        path: "RemainingDataPatientF.zip",
        size: 177949156,
        md5: "e20f13cc791180283954d49cd5fb5c8b",
        sha256: null,
      },
    ]);
    const meta = body.metadata as Record<string, unknown>;
    for (const access of ["restricted", "embargoed", "closed"]) {
      expect(
        zenodoReleaseFiles({ ...body, metadata: { ...meta, access_right: access } }),
      ).toBeNull();
    }
  });

  test("figshare: an embargoed or confidential article is not a release", () => {
    const body = json(LINEAGE, "96-figshare-article-29979727-v1.json") as Record<string, unknown>;
    expect(figshareReleaseFiles(body)?.length).toBeGreaterThan(100);
    expect(figshareReleaseFiles({ ...body, is_embargoed: true })).toBeNull();
    expect(figshareReleaseFiles({ ...body, is_confidential: true })).toBeNull();
  });

  test("Dataverse (DR-NTU): every public file of the latest published version", () => {
    const files = dataverseReleaseFiles(json(LINEAGE, "98-dataverse-drntu-c3jrxs-files.json"));
    expect(files?.map((f) => [f.path, f.size])).toEqual([
      ["analysed.zip", 1640865472],
      ["Dataset.tab", 101093],
      ["Legend.txt", 1059],
      ["original.zip", 1879958988],
    ]);
    const body = json(LINEAGE, "98-dataverse-drntu-c3jrxs-files.json") as { data: unknown[] };
    const restricted = {
      ...body,
      data: body.data.map((f) => ({ ...(f as object), restricted: true })),
    };
    expect(dataverseReleaseFiles(restricted)).toEqual([]);
  });

  test("OSF: a storage page gives its files and its folders' listings", () => {
    const page = osfFolderPage(json(LINEAGE, "102-osf-kwhde-files-root.json"));
    expect(page?.files).toEqual([]);
    expect(page?.folders).toHaveLength(3);
    expect(
      page?.folders.every((h) =>
        h.startsWith("https://api.osf.io/v2/nodes/kwhde/files/osfstorage/"),
      ),
    ).toBe(true);
    expect(page?.next).toBeNull();
  });
});
