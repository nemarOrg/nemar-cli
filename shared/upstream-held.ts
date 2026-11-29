/**
 * What a public-upstream acknowledgment may cover beyond images, documents and tooling files: a
 * finding, or a file the screen did not read, that is part of the public upstream release itself
 * (ADR 0086, amendment 2026-11-28).
 *
 * The screen's report carries kinds and counts only, never the path of a flagged file. So the rule
 * works from the other side: for each finding kind (and each reason a read fell short) it names
 * every file of the screened commit the finding could have come from, by the reader that reads it,
 * and asks that EVERY one of them be a file of the upstream release: the same path (at the
 * dataset's root, or under `sourcedata/<one folder>/`) and the same size in bytes, and the same
 * checksum wherever both sides give one of the same algorithm. A file that is not in the upstream
 * release, a size nobody knows, a file count that does not agree with the screen's own count, or a
 * kind no reader's file can stand for leaves the request to a person.
 *
 * Pure: no network and no reader code (the Worker bundle does not take the readers). The reader
 * extensions are written out here and checked against the registry by
 * `test/upstream-held.unit.test.ts`.
 */

import type { FindingKind } from "./identifier-scan";
import type { ScreenReport } from "./identifier-screen-report";

/** The screen's format readers, as `shared/identifier-readers.ts` names them. */
export type HeldReaderId =
  | "edf"
  | "brainvision"
  | "nirx"
  | "snirf"
  | "hdf5"
  | "eeglab"
  | "homer-nirs"
  | "mat"
  | "zip";

/**
 * Each reader's extensions, exactly as its `FormatReader.extensions` lists them. A path is a
 * reader's file when it ends with one of them (lowercase), the longest match winning, as
 * `readerFor` decides.
 */
export const HELD_READER_EXTENSIONS: Readonly<Record<HeldReaderId, readonly string[]>> = {
  edf: [".edf", ".bdf"],
  brainvision: [".vhdr", ".vmrk"],
  nirx: [".hdr", ".inf"],
  snirf: [".snirf"],
  hdf5: [".h5", ".hdf5"],
  eeglab: [".set"],
  "homer-nirs": [".nirs"],
  mat: [".mat"],
  zip: [".zip"],
};

/** The reader whose extension `path` ends with (longest first); null when none. */
export function heldReaderOf(path: string): HeldReaderId | null {
  const lower = path.toLowerCase();
  let best: { id: HeldReaderId; length: number } | null = null;
  for (const [id, extensions] of Object.entries(HELD_READER_EXTENSIONS) as Array<
    [HeldReaderId, readonly string[]]
  >) {
    for (const e of extensions) {
      if (lower.endsWith(e) && (!best || e.length > best.length)) best = { id, length: e.length };
    }
  }
  return best ? best.id : null;
}

const MAT_FAMILY: readonly HeldReaderId[] = ["mat", "homer-nirs", "eeglab"];
const HDF5_FAMILY: readonly HeldReaderId[] = [
  "hdf5",
  "snirf",
  "mat",
  "homer-nirs",
  "eeglab",
  "nirx",
];
/**
 * The SNIRF kinds, and the readers whose modules import the SNIRF module (NIRx and EEGLAB read a
 * subject id with its rule). Wider than what is emitted today, never narrower: the test that holds
 * this table to the reader modules follows their imports.
 */
const SNIRF_FAMILY: readonly HeldReaderId[] = ["snirf", "nirx", "eeglab"];

/**
 * The readers whose files a finding of each kind can come from: the reader that emits it and
 * every reader whose module imports its module (SNIRF and MATLAB v7.3 files are read by the HDF5
 * rules; Homer `.nirs` and EEGLAB `.set` by the MATLAB rules; NIRx reads a subject id by the SNIRF
 * rule), a superset by construction. A ZIP archive's members are read by every
 * reader, so `.zip` files are always added. `null`: no reader's file can stand for the kind (a
 * path, a sidecar, a scans table, the depositor's own code), so it is never acknowledged by the
 * upstream rule. A `Record` over the union, so a new kind fails the typecheck here until it is
 * placed.
 */
export const KIND_ORIGIN_READERS: Readonly<Record<FindingKind, readonly HeldReaderId[] | null>> = {
  "edf-unreadable": null,
  "edf-patient-nonascii": ["edf"],
  "edf-recording-nonascii": ["edf"],
  "edf-patient-name": ["edf"],
  "edf-patient-code": ["edf"],
  "edf-patient-recordnumber": ["edf"],
  "edf-patient-age": ["edf"],
  "edf-patient-freetext": ["edf"],
  "edf-patient-birthdate": ["edf"],
  "edf-recording-startdate": ["edf"],
  "edf-recording-freetext": ["edf"],
  "edf-recording-technician": ["edf"],
  "edf-startdate": ["edf"],
  "edf-startdate-unparsed": ["edf"],
  "path-subject-label": null,
  "participants-identifier-column": null,
  "json-identifier-key": null,
  "acq-time-dated": null,
  // Images, documents and tooling files are acknowledged by the rule of 2026-11-25 already.
  "image-or-document-file": null,
  "tooling-debris": null,
  // Read in text files, the depositor's code and every reader's free text: never only upstream.
  "local-user-path": null,
  "snirf-subject-name": SNIRF_FAMILY,
  "snirf-subject-freetext": SNIRF_FAMILY,
  "snirf-measurement-date": SNIRF_FAMILY,
  "hdf5-freetext": HDF5_FAMILY,
  "hdf5-freetext-name": HDF5_FAMILY,
  "hdf5-identifier-field": HDF5_FAMILY,
  "brainvision-comment-name": ["brainvision"],
  "brainvision-segment-date": ["brainvision"],
  "brainvision-marker-text": ["brainvision"],
  "nirx-subject-name": ["nirx"],
  "nirx-subject-freetext": ["nirx"],
  "nirx-demographics": ["nirx"],
  "nirx-header-date": ["nirx"],
  "nirx-freetext": ["nirx"],
  "eeglab-subject-name": ["eeglab"],
  "eeglab-subject-freetext": ["eeglab"],
  "eeglab-event-name": ["eeglab"],
  "eeglab-history-name": ["eeglab"],
  "eeglab-setname-name": ["eeglab"],
  "mat-freetext": MAT_FAMILY,
  "mat-freetext-name": MAT_FAMILY,
  "mat-identifier-field": MAT_FAMILY,
};

/**
 * The reasons a read fell short that the upstream rule may cover, and whose files they leave
 * unread: a recording a reader read only in part or could not read (the readers whose tally shows
 * a partial or failed read), or the EDF/BDF headers. Every other reason (a sidecar, a code or text
 * file, a scans or participants table, the history, the manifest) is never covered: those files are
 * NEMAR's or the depositor's own, not the upstream's.
 */
export const HELD_INCOMPLETE_REASONS: ReadonlySet<string> = new Set([
  "recordings-unread",
  "limit",
  "time",
  "companion-missing",
  "encrypted",
  "corrupt",
  "unsupported-version",
  "unsupported-filter",
  "unsupported-datatype",
  "external-link",
  "content-absent",
  "edf-headers-oversize",
  "edf-headers-sampled",
  "edf-headers-unread",
]);

/** What must be shown to be upstream for one request; empty lists when nothing beyond 2026-11-25. */
export interface HeldNeed {
  /** The finding kinds the rule of 2026-11-25 does not cover. */
  kinds: FindingKind[];
  /** The incomplete reasons, when the screen is incomplete. */
  reasons: string[];
  /** Every reader whose files must all be upstream, sorted. */
  readers: HeldReaderId[];
}

export type HeldNeedResult =
  | { ok: true; need: HeldNeed }
  | { ok: false; reason: "finding_kind" | "screen_incomplete" };

/** Whether a need asks for nothing beyond the rule of 2026-11-25. */
export function needsNothing(need: HeldNeed): boolean {
  return need.kinds.length === 0 && need.reasons.length === 0;
}

/**
 * What a report needs from the upstream: the kinds outside `covered` (each must have origin
 * readers), the incomplete reasons (each must be in {@link HELD_INCOMPLETE_REASONS}, and a reader
 * reason must show in some reader's tally), and the readers whose files must all be upstream.
 * Refuses `finding_kind` for a kind no reader's file can stand for and `screen_incomplete` for a
 * reason outside the set, a failed side read, or an incompleteness the tallies cannot place.
 */
export function heldNeed(report: ScreenReport, covered: ReadonlySet<FindingKind>): HeldNeedResult {
  const scan = report.scan;
  if (!scan) return { ok: false, reason: "finding_kind" };
  const readers = new Set<HeldReaderId>();
  const kinds = new Set<FindingKind>();
  const byKind = scan.findings_by_kind ?? {};
  const byFile = scan.edf_bdf_files_by_kind ?? {};
  for (const [k, n] of [...Object.entries(byKind), ...Object.entries(byFile)] as Array<
    [FindingKind, number | undefined]
  >) {
    if ((n ?? 0) <= 0 || covered.has(k)) continue;
    const origin = Object.hasOwn(KIND_ORIGIN_READERS, k) ? KIND_ORIGIN_READERS[k] : null;
    if (!origin) return { ok: false, reason: "finding_kind" };
    kinds.add(k);
    for (const r of origin) readers.add(r);
  }
  // A flagged EDF/BDF file with no header kind to place it is never covered.
  if ((scan.edf_bdf_files_flagged ?? 0) > 0 && !Object.values(byFile).some((n) => (n ?? 0) > 0)) {
    return { ok: false, reason: "finding_kind" };
  }
  // A failed side read (a sidecar, table or text file) is never covered, incomplete or not.
  if ((scan.side_reads_failed ?? 0) > 0) return { ok: false, reason: "screen_incomplete" };
  const reasons: string[] = [];
  if (scan.incomplete !== false) {
    const listed = scan.incomplete_reasons ?? [];
    if (listed.length === 0) return { ok: false, reason: "screen_incomplete" };
    const tallies = scan.read_by_format;
    for (const reason of listed) {
      if (!HELD_INCOMPLETE_REASONS.has(reason)) return { ok: false, reason: "screen_incomplete" };
      reasons.push(reason);
      if (reason.startsWith("edf-headers-")) {
        readers.add("edf");
        continue;
      }
      // A reader reason: the readers that read something only in part or not at all.
      if (!tallies) return { ok: false, reason: "screen_incomplete" };
      const short = (
        Object.entries(tallies) as Array<[HeldReaderId, { partial: number; failed: number }]>
      )
        .filter(([, t]) => t.partial > 0 || t.failed > 0)
        .map(([id]) => id);
      if (short.length === 0) return { ok: false, reason: "screen_incomplete" };
      for (const r of short) readers.add(r);
    }
  }
  if (kinds.size > 0) readers.add("zip");
  return {
    ok: true,
    need: { kinds: [...kinds].sort(), reasons: reasons.sort(), readers: [...readers].sort() },
  };
}

/**
 * The paths of the screened commit that must all be upstream: every path whose reader is in
 * `need.readers`. Refuses (`null`) when, for any of those readers, the number of such paths is not
 * the number of files the screen's own tally says that reader was given: a file routed by its
 * storage key rather than its name, or a recording read from the history, would otherwise go
 * unaccounted for.
 */
export function heldCandidates(
  need: HeldNeed,
  paths: readonly string[],
  report: ScreenReport,
): string[] | null {
  const tallies = report.scan?.read_by_format;
  if (!tallies) return null;
  const wanted = new Set(need.readers);
  const counts = new Map<HeldReaderId, number>();
  const out: string[] = [];
  for (const p of paths) {
    const r = heldReaderOf(p);
    if (r === null || !wanted.has(r)) continue;
    counts.set(r, (counts.get(r) ?? 0) + 1);
    out.push(p);
  }
  for (const r of wanted) {
    if ((counts.get(r) ?? 0) !== (tallies[r]?.files ?? 0)) return null;
  }
  return out.sort();
}

// ---------------------------------------------------------------------------
// The commit's files and the upstream release's files
// ---------------------------------------------------------------------------

/** A file of the screened commit: its size and checksums, from its annex key or its git blob. */
export interface CommitFile {
  path: string;
  /** Bytes; null when it could not be established. */
  size: number | null;
  md5: string | null;
  sha256: string | null;
}

/** A file of the upstream release, as its repository lists it (registry text, never deposit content). */
export interface ReleaseFile {
  /** The path inside the release (`folder/name.ext`, or the name for a flat release). */
  path: string;
  size: number | null;
  md5: string | null;
  sha256: string | null;
}

/** A public upstream release's file list. */
export interface UpstreamRelease {
  /** The source id the lineage named (a DOI). */
  source: string;
  /** The page or API URL the list was read from, recorded in the reason. */
  url: string;
  files: ReleaseFile[];
}

const HEX = (n: number) => new RegExp(`^[0-9a-f]{${n}}$`);
const HEX64 = HEX(64);
const HEX32 = HEX(32);

/**
 * A git-annex pointer's content (an unlocked file's `/annex/objects/<key>`, or a locked file's
 * symlink target `../.git/annex/objects/xx/yy/<key>/<key>`) as size and checksum; null when the
 * text is not a pointer. Only the SHA256(E) and MD5(E) backends give a checksum.
 */
export function annexPointerFacts(
  text: string,
): { size: number | null; md5: string | null; sha256: string | null } | null {
  const t = text.trim();
  if (t.length > 1024 || /\s/.test(t)) return null;
  const m = /(?:^|\/)annex\/objects\/(?:[^/]+\/)*([^/]+)$/.exec(t);
  if (!m) return null;
  const key = m[1] as string;
  const sep = key.indexOf("--");
  if (sep < 0) return null;
  const fields = key.slice(0, sep);
  const name = key.slice(sep + 2);
  const backend = fields.split("-")[0] ?? "";
  const s = /-s(\d+)(?=-|$)/.exec(fields);
  const size = s ? Number.parseInt(s[1] as string, 10) : null;
  const digest = (backend.endsWith("E") ? name.split(".")[0] : name)?.toLowerCase() ?? "";
  return {
    size: size !== null && Number.isSafeInteger(size) ? size : null,
    sha256: /^SHA256E?$/.test(backend) && HEX64.test(digest) ? digest : null,
    md5: /^MD5E?$/.test(backend) && HEX32.test(digest) ? digest : null,
  };
}

/** How a commit file matched its upstream file: by checksum, or by path and size. */
export type MatchedBy = "sha256" | "md5" | "size";

export interface HeldMatch {
  path: string;
  upstream: string;
  size: number;
  by: MatchedBy;
}

export type HeldResult = { ok: true; matched: HeldMatch[] } | { ok: false; absent: string[] };

/** The release paths a commit path can be: itself, or its rest under `sourcedata/<one folder>/`. */
function releasePathsOf(path: string): string[] {
  const parts = path.split("/");
  const out = [path];
  if (parts[0] === "sourcedata" && parts.length > 2) out.push(parts.slice(2).join("/"));
  return out;
}

/**
 * Whether EVERY commit file is a file of the release: the same path (see {@link releasePathsOf})
 * and the same size, both known, and the same checksum wherever both give one of the same
 * algorithm. Never on the name alone. Lists every file that is not, when any is not.
 */
export function heldInRelease(files: readonly CommitFile[], release: UpstreamRelease): HeldResult {
  const byPath = new Map<string, ReleaseFile[]>();
  for (const f of release.files) byPath.set(f.path, [...(byPath.get(f.path) ?? []), f]);
  const matched: HeldMatch[] = [];
  const absent: string[] = [];
  for (const c of files) {
    let hit: HeldMatch | null = null;
    for (const p of releasePathsOf(c.path)) {
      for (const u of byPath.get(p) ?? []) {
        if (c.size === null || u.size === null || c.size !== u.size) continue;
        if (c.sha256 && u.sha256 && c.sha256 !== u.sha256.toLowerCase()) continue;
        if (c.md5 && u.md5 && c.md5 !== u.md5.toLowerCase()) continue;
        const by: MatchedBy = c.sha256 && u.sha256 ? "sha256" : c.md5 && u.md5 ? "md5" : "size";
        hit = { path: c.path, upstream: u.path, size: c.size, by };
        break;
      }
      if (hit) break;
    }
    if (hit) matched.push(hit);
    else absent.push(c.path);
  }
  return absent.length > 0 ? { ok: false, absent } : { ok: true, matched };
}

// ---------------------------------------------------------------------------
// Where a source's file list is read, and how each repository's answer reads
// ---------------------------------------------------------------------------

/** The repositories whose file list NEMAR reads, by source DOI. */
export type ListingPlan =
  | { registry: "zenodo"; record: string }
  | { registry: "figshare"; article: string; version: string | null }
  | { registry: "mendeley"; id: string; version: string | null }
  | { registry: "osf"; guid: string }
  | { registry: "dataverse"; doi: string };

/**
 * Where a source's file list is read, from its id (a DOI, lowercased by the lineage). A DOI of a
 * repository not listed here (a paper, a repository whose file list NEMAR does not read) is null:
 * the request is reviewed individually. A Dataverse DOI is recognized only by its DataCite landing
 * page, so any other DOI goes to DataCite first ({@link ListingPlan} `dataverse`).
 */
export function listingPlanOf(sourceId: string): ListingPlan | null {
  const doi = sourceId.trim().toLowerCase();
  let m = /^10\.5281\/zenodo\.(\d+)$/.exec(doi);
  if (m) return { registry: "zenodo", record: m[1] as string };
  m = /^10\.6084\/m9\.figshare\.(\d+)(?:\.v(\d+))?$/.exec(doi);
  if (m) return { registry: "figshare", article: m[1] as string, version: m[2] ?? null };
  m = /^10\.17632\/([a-z0-9]+)(?:\.(\d+))?$/.exec(doi);
  if (m) return { registry: "mendeley", id: m[1] as string, version: m[2] ?? null };
  m = /^10\.17605\/osf\.io\/([a-z0-9]{5,})$/.exec(doi);
  if (m) return { registry: "osf", guid: m[1] as string };
  if (/^10\.\d{4,9}\/\S+$/.test(doi)) return { registry: "dataverse", doi };
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const sizeOf = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
const hexOf = (v: unknown, n: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/^(md5|sha256):/i, "").toLowerCase();
  return HEX(n).test(s) ? s : null;
};

/**
 * A Zenodo record's files (`/api/records/<id>`); null unless the record is published and its
 * files are open (`metadata.access_right` `open`).
 */
export function zenodoReleaseFiles(body: unknown): ReleaseFile[] | null {
  if (!isRecord(body) || !Array.isArray(body.files)) return null;
  const meta = isRecord(body.metadata) ? body.metadata : {};
  if (meta.access_right !== "open") return null;
  if (body.status !== undefined && body.status !== "published") return null;
  return body.files.flatMap((f) => {
    if (!isRecord(f) || typeof f.key !== "string") return [];
    const md5 =
      typeof f.checksum === "string" && f.checksum.startsWith("md5:")
        ? hexOf(f.checksum, 32)
        : null;
    return [{ path: f.key, size: sizeOf(f.size), md5, sha256: null }];
  });
}

/**
 * A figshare article's files (`/v2/articles/<id>`); null when it is embargoed, confidential or a
 * metadata record. A link-only file is not a file of the release.
 */
export function figshareReleaseFiles(body: unknown): ReleaseFile[] | null {
  if (!isRecord(body) || !Array.isArray(body.files)) return null;
  if (body.is_embargoed !== false || body.is_confidential === true) return null;
  if (body.is_metadata_record === true) return null;
  return body.files.flatMap((f) => {
    if (!isRecord(f) || typeof f.name !== "string" || f.is_link_only === true) return [];
    return [
      {
        path: f.name,
        size: sizeOf(f.size),
        md5: hexOf(f.computed_md5, 32),
        sha256: null,
      },
    ];
  });
}

/**
 * A Dataverse version's files (`/api/datasets/:persistentId/versions/:latest-published/files`); a
 * restricted file is not public and is left out.
 */
export function dataverseReleaseFiles(body: unknown): ReleaseFile[] | null {
  if (!isRecord(body) || body.status !== "OK" || !Array.isArray(body.data)) return null;
  return body.data.flatMap((f) => {
    if (!isRecord(f) || f.restricted !== false || !isRecord(f.dataFile)) return [];
    const d = f.dataFile;
    if (typeof d.filename !== "string") return [];
    const dir =
      typeof f.directoryLabel === "string" && f.directoryLabel !== "" ? `${f.directoryLabel}/` : "";
    const checksum = isRecord(d.checksum) ? d.checksum : {};
    const type = typeof checksum.type === "string" ? checksum.type.toLowerCase() : "";
    return [
      {
        path: `${dir}${d.filename}`,
        size: sizeOf(d.filesize),
        md5: hexOf(d.md5, 32) ?? (type === "md5" ? hexOf(checksum.value, 32) : null),
        sha256: type === "sha-256" ? hexOf(checksum.value, 64) : null,
      },
    ];
  });
}

/** A Mendeley Data version's root files (`/public-api/datasets/<id>/files?folder_id=root`). */
export function mendeleyReleaseFiles(body: unknown): ReleaseFile[] | null {
  if (!Array.isArray(body)) return null;
  return body.flatMap((f) => {
    if (!isRecord(f) || typeof f.filename !== "string") return [];
    const c = isRecord(f.content_details) ? f.content_details : {};
    return [
      {
        path: f.filename,
        size: sizeOf(c.size ?? f.size),
        md5: null,
        sha256: hexOf(c.sha256_hash, 64),
      },
    ];
  });
}

/** One page of an OSF storage folder: its files, its sub-folders' listing URLs, and the next page. */
export function osfFolderPage(
  body: unknown,
): { files: ReleaseFile[]; folders: string[]; next: string | null } | null {
  if (!isRecord(body) || !Array.isArray(body.data)) return null;
  const files: ReleaseFile[] = [];
  const folders: string[] = [];
  for (const x of body.data) {
    if (!isRecord(x) || !isRecord(x.attributes)) return null;
    const a = x.attributes;
    if (a.kind === "folder") {
      const rel = isRecord(x.relationships) ? x.relationships.files : null;
      const href =
        isRecord(rel) && isRecord(rel.links) && isRecord(rel.links.related)
          ? rel.links.related.href
          : null;
      if (typeof href !== "string") return null;
      folders.push(href);
      continue;
    }
    if (a.kind !== "file" || typeof a.materialized_path !== "string") return null;
    const extra = isRecord(a.extra) ? a.extra : {};
    const hashes = isRecord(extra.hashes) ? extra.hashes : {};
    files.push({
      path: a.materialized_path.replace(/^\/+/, ""),
      size: sizeOf(a.size),
      md5: hexOf(hashes.md5, 32),
      sha256: hexOf(hashes.sha256, 64),
    });
  }
  const links = isRecord(body.links) ? body.links : {};
  return { files, folders, next: typeof links.next === "string" ? links.next : null };
}

/** The shortest reason text naming what the upstream holds: `<n> files (<kinds and reasons>)`. */
export function heldSummary(need: HeldNeed, matched: number): string {
  const what = [...need.kinds, ...need.reasons.map((r) => `unread:${r}`)];
  return `${matched} file${matched === 1 ? "" : "s"} matched (${what.join(", ")})`;
}
