/**
 * Brain Imaging Data Structure (BIDS) file names, read as entities, a suffix and an extension
 * (BIDS specification, "Entities" and "File name structure").
 *
 * `sub-01_ses-1_task-rest_run-2_eeg.vhdr` is the entities `{sub: "01", ses: "1", task: "rest",
 * run: "2"}`, the suffix `eeg` and the extension `.vhdr`. A name whose parts are not all
 * `key-value` pairs before one bare suffix is not a BIDS name and parses to null. Pure: no I/O.
 */

export interface BidsName {
  /** The key-value pairs before the suffix, in the order they appear. */
  entities: Record<string, string>;
  /** The last underscore-separated part of the stem (`eeg`, `channels`, `participants`). */
  suffix: string;
  /** Everything from the first dot of the base name (`.vhdr`, `.tsv`, `.nii.gz`), or "". */
  extension: string;
}

const KEY_VALUE = /^([A-Za-z0-9]+)-([A-Za-z0-9]+)$/;
const SUFFIX = /^[A-Za-z0-9]+$/;

/** The last path segment. */
export function baseName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? path : path.slice(slash + 1);
}

/** The directory of a path, "" at the dataset root. */
export function dirName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/**
 * The entities, suffix and extension of a BIDS base name, or null when it is not one. A repeated
 * entity key is not a BIDS name either.
 */
export function parseBidsName(name: string): BidsName | null {
  const dot = name.indexOf(".");
  const stem = dot === -1 ? name : name.slice(0, dot);
  const extension = dot === -1 ? "" : name.slice(dot);
  const parts = stem.split("_");
  const suffix = parts.pop();
  if (suffix === undefined || !SUFFIX.test(suffix)) return null;
  const entities: Record<string, string> = {};
  for (const part of parts) {
    const match = KEY_VALUE.exec(part);
    if (match === null || Object.hasOwn(entities, match[1])) return null;
    entities[match[1]] = match[2];
  }
  return { entities, suffix, extension };
}

/**
 * Whether every entity of `file` is in `recording` with the same value, ignoring the keys in
 * `ignore`: the BIDS inheritance principle's test that a metadata file applies to a data file.
 */
export function entitiesApply(
  file: Readonly<Record<string, string>>,
  recording: Readonly<Record<string, string>>,
  ignore: readonly string[] = [],
): boolean {
  for (const [key, value] of Object.entries(file)) {
    if (ignore.includes(key)) continue;
    if (!Object.hasOwn(recording, key) || recording[key] !== value) return false;
  }
  return true;
}
