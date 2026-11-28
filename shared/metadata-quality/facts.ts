/**
 * The facts the metadata checker classifies, read once from one commit's listing and the texts it
 * asked for: per recording, its sidecar after inheritance and its nearest channels, electrodes and
 * coordinate-system files; per dataset, the description, the README, `participants.tsv`, the events
 * sidecars and the reader's facts for the commit. The NEMAR items and the legacy profile are two
 * aggregations of these same facts. Pure: no I/O.
 */

import {
  type FolderIndex,
  applicableFiles,
  indexFolders,
  mergeSidecars,
  nearestFiles,
} from "../bids/inheritance";
import { type Recording, type TreeEntry, listRecordings } from "../bids/recordings";
import { type TsvTable, parseTsv } from "../neurobagel/tsv";
import { firstReadme } from "../readme-candidates";
import type { CheckerInput, FileText, ReaderFacts } from "./types";

/** Why a unit could not be decided; each is a reason word the inventory declares. */
export type UnknownReason =
  | "file_unreadable"
  | "invalid_json"
  | "invalid_tsv"
  | "ambiguous_inheritance"
  | "reader_pending";

/** A file-derived fact: no file, the parsed value, or why it could not be read. */
export type Loaded<T> =
  | { kind: "none" }
  | { kind: "ok"; value: T }
  | { kind: "unknown"; reason: UnknownReason };

/** Entity keys an electrodes or coordinate-system file may carry that a recording does not. */
const SPACE_ONLY = ["space"] as const;

export interface RecordingFacts {
  recording: Recording;
  /** The merged `*_<datatype>.json` (an empty object when none applies). */
  sidecar: Loaded<Record<string, unknown>>;
  /** The nearest applicable `*_channels.tsv`. */
  channels: Loaded<TsvTable>;
  /** The nearest applicable `*_electrodes.tsv` files (two spaces may both apply). */
  electrodes: Loaded<TsvTable[]>;
  /** The paths of those electrodes files, read or not (the legacy profile asks only that one exists). */
  electrodePaths: string[];
  /** Whether an applicable `*_coordsystem.json` parses as an object. */
  coordsystem: Loaded<true>;
}

export interface CheckerFacts {
  recordings: RecordingFacts[];
  /** The root `dataset_description.json` parsed as an object. */
  description: Loaded<Record<string, unknown>>;
  /** The first README by `README_CANDIDATES`, as text. */
  readme: Loaded<string>;
  /** The root `participants.tsv`. */
  participants: Loaded<TsvTable>;
  /** The texts of every readable `*_events.json` (the legacy HED line only). */
  eventsSidecars: string[];
  /** The reader's facts when they are of this commit, else null. */
  reader: ReaderFacts | null;
}

const DATA_TOP_EXCLUDED = new Set(["derivatives", "sourcedata", "code"]);
const isReadableMode = (entry: TreeEntry | undefined) =>
  entry !== undefined && (entry.mode === "100644" || entry.mode === "100755");

/** A listing's lookups, built once. */
export interface ListingIndex {
  byPath: ReadonlyMap<string, TreeEntry>;
  folders: FolderIndex;
  recordings: Recording[];
}

/** Index a listing: its entries by path, its folders and its recordings. */
export function indexListing(tree: readonly TreeEntry[]): ListingIndex {
  const metadataPaths = tree
    .filter((e) => !DATA_TOP_EXCLUDED.has(e.path.split("/")[0]))
    .map((e) => e.path);
  return {
    byPath: new Map(tree.map((e) => [e.path, e])),
    folders: indexFolders(metadataPaths),
    recordings: listRecordings(tree),
  };
}

type Chains = {
  sidecar: ReturnType<typeof applicableFiles>;
  channels: ReturnType<typeof nearestFiles>;
  electrodes: ReturnType<typeof nearestFiles>;
  coordsystem: ReturnType<typeof nearestFiles>;
};

/** The metadata files that apply to one recording. */
export function chainsOf(listing: ListingIndex, recording: Recording): Chains {
  const base = { folder: recording.directory, entities: recording.entities };
  return {
    sidecar: applicableFiles(listing.folders, {
      ...base,
      suffix: recording.datatype,
      extension: ".json",
    }),
    channels: nearestFiles(listing.folders, { ...base, suffix: "channels", extension: ".tsv" }),
    electrodes: nearestFiles(
      listing.folders,
      { ...base, suffix: "electrodes", extension: ".tsv", ignore: SPACE_ONLY },
      true,
    ),
    coordsystem: nearestFiles(
      listing.folders,
      { ...base, suffix: "coordsystem", extension: ".json", ignore: SPACE_ONLY },
      true,
    ),
  };
}

/** Every `*_events.json` outside derivatives, sourcedata and code. */
export function eventsSidecarPaths(listing: ListingIndex): string[] {
  const paths: string[] = [];
  for (const files of listing.folders.values()) {
    for (const f of files) if (f.suffix === "events" && f.extension === ".json") paths.push(f.path);
  }
  return paths.sort();
}

/** The README's path in the listing, or null. */
export function readmePath(listing: ListingIndex): string | null {
  return firstReadme([...listing.byPath.keys()].filter((p) => !p.includes("/")));
}

/** Read one path's text: a symlink or gitlink is unreadable (annexed), a path not given failed to fetch. */
function textOf(input: CheckerInput, listing: ListingIndex, path: string): FileText {
  if (!isReadableMode(listing.byPath.get(path))) return { kind: "unreadable", reason: "annexed" };
  return input.texts.get(path) ?? { kind: "unreadable", reason: "fetch_failed" };
}

/** A leading UTF-8 byte order mark, dropped before parsing as `parseTsv` drops it (`JSON.parse` refuses it). */
const BOM = "\uFEFF";

function loadJsonObject(text: FileText): Loaded<Record<string, unknown>> {
  if (text.kind === "unreadable") return { kind: "unknown", reason: "file_unreadable" };
  const body = text.text.startsWith(BOM) ? text.text.slice(1) : text.text;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { kind: "unknown", reason: "invalid_json" };
    }
    return { kind: "ok", value: parsed as Record<string, unknown> };
  } catch {
    return { kind: "unknown", reason: "invalid_json" };
  }
}

function loadTsv(text: FileText): Loaded<TsvTable> {
  if (text.kind === "unreadable") return { kind: "unknown", reason: "file_unreadable" };
  const parsed = parseTsv(text.text);
  return parsed.ok
    ? { kind: "ok", value: parsed.table }
    : { kind: "unknown", reason: "invalid_tsv" };
}

/** Read every fact of the input once. */
export function readFacts(input: CheckerInput, listing: ListingIndex): CheckerFacts {
  const json = new Map<string, Loaded<Record<string, unknown>>>();
  const tsv = new Map<string, Loaded<TsvTable>>();
  const readJson = (path: string) => {
    let found = json.get(path);
    if (found === undefined) {
      found = loadJsonObject(textOf(input, listing, path));
      json.set(path, found);
    }
    return found;
  };
  const readTsv = (path: string) => {
    let found = tsv.get(path);
    if (found === undefined) {
      found = loadTsv(textOf(input, listing, path));
      tsv.set(path, found);
    }
    return found;
  };

  const recordings = listing.recordings.map((recording): RecordingFacts => {
    const chains = chainsOf(listing, recording);
    return {
      recording,
      sidecar: sidecarOf(chains.sidecar, readJson),
      channels: firstTable(chains.channels, readTsv),
      electrodes: allTables(chains.electrodes, readTsv),
      electrodePaths: chains.electrodes.ok ? chains.electrodes.paths : [],
      coordsystem: anyObject(chains.coordsystem, readJson),
    };
  });

  const descriptionPath = "dataset_description.json";
  const description: Loaded<Record<string, unknown>> = listing.byPath.has(descriptionPath)
    ? readJson(descriptionPath)
    : { kind: "none" };

  const readmeAt = readmePath(listing);
  let readme: Loaded<string> = { kind: "none" };
  if (readmeAt !== null) {
    const text = textOf(input, listing, readmeAt);
    readme =
      text.kind === "text"
        ? { kind: "ok", value: text.text }
        : { kind: "unknown", reason: "file_unreadable" };
  }

  const participants: Loaded<TsvTable> = listing.byPath.has("participants.tsv")
    ? readTsv("participants.tsv")
    : { kind: "none" };

  const eventsSidecars = eventsSidecarPaths(listing).flatMap((path) => {
    const text = textOf(input, listing, path);
    return text.kind === "text" ? [text.text] : [];
  });

  const reader =
    input.reader !== null && input.reader.sourceCommit === input.sourceCommit ? input.reader : null;

  return { recordings, description, readme, participants, eventsSidecars, reader };
}

function sidecarOf(
  chain: ReturnType<typeof applicableFiles>,
  readJson: (path: string) => Loaded<Record<string, unknown>>,
): Loaded<Record<string, unknown>> {
  if (!chain.ok) return { kind: "unknown", reason: chain.reason };
  const parsed: Record<string, unknown>[] = [];
  for (const path of chain.chain) {
    const loaded = readJson(path);
    if (loaded.kind === "unknown") return loaded;
    if (loaded.kind === "ok") parsed.push(loaded.value);
  }
  return { kind: "ok", value: mergeSidecars(parsed) };
}

function firstTable(
  nearest: ReturnType<typeof nearestFiles>,
  readTsv: (path: string) => Loaded<TsvTable>,
): Loaded<TsvTable> {
  if (!nearest.ok) return { kind: "unknown", reason: nearest.reason };
  return nearest.paths.length === 0 ? { kind: "none" } : readTsv(nearest.paths[0]);
}

function allTables(
  nearest: ReturnType<typeof nearestFiles>,
  readTsv: (path: string) => Loaded<TsvTable>,
): Loaded<TsvTable[]> {
  if (!nearest.ok) return { kind: "unknown", reason: nearest.reason };
  if (nearest.paths.length === 0) return { kind: "none" };
  const tables: TsvTable[] = [];
  for (const path of nearest.paths) {
    const loaded = readTsv(path);
    if (loaded.kind === "unknown") return loaded;
    if (loaded.kind === "ok") tables.push(loaded.value);
  }
  return { kind: "ok", value: tables };
}

function anyObject(
  nearest: ReturnType<typeof nearestFiles>,
  readJson: (path: string) => Loaded<Record<string, unknown>>,
): Loaded<true> {
  if (!nearest.ok) return { kind: "unknown", reason: nearest.reason };
  if (nearest.paths.length === 0) return { kind: "none" };
  let unknown: Loaded<true> | null = null;
  for (const path of nearest.paths) {
    const loaded = readJson(path);
    if (loaded.kind === "ok") return { kind: "ok", value: true };
    if (loaded.kind === "unknown") unknown = loaded;
  }
  return unknown ?? { kind: "none" };
}

/** A table's column index by a case-insensitive header name, or -1. */
export function columnOf(table: TsvTable, name: string): number {
  const lower = name.toLowerCase();
  return table.header.findIndex((h) => h.trim().toLowerCase() === lower);
}

/** A stored recording's channel-count signature: its groups' (name, channel count), sorted by name. */
export function channelSignature(
  groups: ReadonlyArray<{ name: string; nChannels: number | null }>,
): string {
  const pairs = groups.map((g) => [g.name, g.nChannels] as const);
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify(pairs);
}
