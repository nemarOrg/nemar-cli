/**
 * The raw recordings of a BIDS dataset, read from its git listing alone: no data byte is read, so an
 * annexed data file (a symlink, mode 120000) counts like any other.
 *
 * A recording is one raw data file (or one directory-format recording) of a datatype directory,
 * `sub-<label>/[ses-<label>/]<datatype>/`, whose suffix is the datatype, outside `derivatives/`,
 * `sourcedata/` and `code/`. A multi-file format counts once, by its primary file: BrainVision by
 * `.vhdr` (not `.eeg` or `.vmrk`), EEGLAB by `.set` (not `.fdt`), a split FIF by its parts together,
 * a CTF `.ds` or MEF3 `.mefd` directory by the directory, a BTi/4D recording by its directory.
 * The MEG formats are those of the BIDS specification's appendix "MEG file formats": CTF (`.ds`),
 * Neuromag/Elekta/MEGIN and FieldLine (`.fif`), BTi/4D (a directory), KIT/Yokogawa/Ricoh (`.sqd`,
 * `.con`), KRISS (`.kdf`), Itab (`.raw`, with its `.mhd` header) and Artemis123 (`.bin`).
 *
 * `.bidsignore` is not applied: an ignored file in a datatype directory with a data suffix and a
 * data extension still counts. Pure: no I/O.
 */

import { parseBidsName } from "./entities";

/** A git tree entry's mode: a regular file, an executable, a symlink (an annexed file) or a gitlink. */
export type GitMode = "100644" | "100755" | "120000" | "160000";

/** One git-tracked path at the commit: every blob, symlink and gitlink, never a directory. */
export interface TreeEntry {
  path: string;
  mode: GitMode;
  oid: string;
  size: number | null;
}

/** The datatype directories that hold raw recordings. */
export const RECORDING_DATATYPES = ["eeg", "meg", "ieeg", "emg", "nirs", "motion"] as const;
export type RecordingDatatype = (typeof RECORDING_DATATYPES)[number];

/** The extensions of a primary data file, per datatype; companion files (`.eeg`, `.fdt`, `.mhd`) are absent on purpose. */
const PRIMARY_FILE_EXTENSIONS: Readonly<Record<RecordingDatatype, readonly string[]>> = {
  eeg: [".vhdr", ".set", ".edf", ".bdf"],
  ieeg: [".vhdr", ".set", ".edf", ".nwb"],
  emg: [".vhdr", ".set", ".edf", ".bdf"],
  meg: [".fif", ".sqd", ".con", ".kdf", ".raw", ".bin"],
  nirs: [".snirf"],
  motion: [".tsv"],
};

/** Directory-format recordings, per datatype: the directory's extension ("" for BTi/4D). */
const DIRECTORY_EXTENSIONS: Readonly<Partial<Record<RecordingDatatype, readonly string[]>>> = {
  meg: [".ds", ""],
  ieeg: [".mefd"],
};

/** Top-level directories whose content is never a raw recording. */
const EXCLUDED_TOP = new Set(["derivatives", "sourcedata", "code"]);

export interface Recording {
  /** The data path without its extension (a directory recording: the directory), split entity removed. */
  key: string;
  /** The primary path: the data file, the first split part, or the directory. */
  dataPath: string;
  /** Every path that stands for this recording: the primary path and each split part. */
  members: string[];
  /** The folder the recording sits in (`sub-01/ses-1/eeg`). */
  directory: string;
  datatype: RecordingDatatype;
  subject: string;
  session: string | null;
  /** The recording's entities, without `split`. */
  entities: Record<string, string>;
}

const isDatatype = (s: string): s is RecordingDatatype =>
  (RECORDING_DATATYPES as readonly string[]).includes(s);

interface Candidate {
  path: string;
  directory: string;
  datatype: RecordingDatatype;
  subject: string;
  session: string | null;
  entities: Record<string, string>;
  key: string;
}

/** The recording a path stands for, or null. */
function candidateOf(path: string): Candidate | null {
  const segments = path.split("/");
  if (EXCLUDED_TOP.has(segments[0])) return null;
  if (!segments[0].startsWith("sub-")) return null;
  const subject = segments[0].slice(4);
  let at = 1;
  let session: string | null = null;
  if (segments[at]?.startsWith("ses-")) {
    session = segments[at].slice(4);
    at += 1;
  }
  const datatype = segments[at];
  if (datatype === undefined || !isDatatype(datatype)) return null;
  const name = segments[at + 1];
  if (name === undefined) return null;
  const directory = segments.slice(0, at + 1).join("/");
  const parsed = parseBidsName(name);
  if (parsed === null || parsed.suffix !== datatype) return null;
  const isFile = segments.length === at + 2;
  const allowed = isFile
    ? PRIMARY_FILE_EXTENSIONS[datatype]
    : (DIRECTORY_EXTENSIONS[datatype] ?? []);
  if (!allowed.includes(parsed.extension)) return null;
  const entities = Object.fromEntries(
    Object.entries(parsed.entities).filter(([key]) => key !== "split"),
  );
  const stem = name.slice(0, name.length - parsed.extension.length).replace(/_split-[^_]+/, "");
  const recordingPath = isFile ? path : `${directory}/${name}`;
  return {
    path: recordingPath,
    directory,
    datatype,
    subject,
    session,
    entities,
    key: `${directory}/${stem}`,
  };
}

/** The raw recordings of a listing, sorted by key; each counted once. */
export function listRecordings(tree: readonly { path: string }[]): Recording[] {
  const byKey = new Map<string, Recording>();
  for (const entry of tree) {
    const found = candidateOf(entry.path);
    if (found === null) continue;
    const seen = byKey.get(found.key);
    if (seen === undefined) {
      byKey.set(found.key, {
        key: found.key,
        dataPath: found.path,
        members: [found.path],
        directory: found.directory,
        datatype: found.datatype,
        subject: found.subject,
        session: found.session,
        entities: found.entities,
      });
    } else if (!seen.members.includes(found.path)) {
      seen.members.push(found.path);
      seen.members.sort();
      seen.dataPath = seen.members[0];
    }
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
