/**
 * What counts as a placeholder in a sidecar value or a table cell: a field that is there but says
 * nothing. The metadata checker counts a placeholder apart from a real value and from a missing key,
 * so "declared as n/a" is never folded into "present" or "absent". Pure: no I/O.
 */

import { STANDARD_MISSING_VALUES } from "../neurobagel/participants";

/**
 * The placeholder strings of a sidecar value, compared case-insensitively after trimming, plus the
 * bracketed `[Unspecified1]` form a converter writes ({@link UNSPECIFIED}).
 *
 * A JSON value is a placeholder when it is `null`, an empty or blank string, one of these strings,
 * an empty array, an empty object, or an array whose every element is a placeholder. A number or a
 * boolean is never a placeholder: there is no "0 means missing" guess.
 */
export const JSON_PLACEHOLDER_STRINGS: readonly string[] = ["n/a", "na", "tbd", "todo"];

/** `Unspecified`, `[Unspecified]`, `[Unspecified1]`: the converter's stand-in for a missing value. */
export const UNSPECIFIED = /^\[?unspecified\d*\]?$/i;

/** Whether a sidecar value is a placeholder (see {@link JSON_PLACEHOLDER_STRINGS}). */
export function isPlaceholderValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return (
      trimmed === "" ||
      JSON_PLACEHOLDER_STRINGS.includes(trimmed.toLowerCase()) ||
      UNSPECIFIED.test(trimmed)
    );
  }
  if (Array.isArray(value)) return value.every(isPlaceholderValue);
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/** Whether a table cell is a placeholder: one of BIDS' missing values (`""`, `n/a`, `N/A`, `NA`) after trimming. */
export function isPlaceholderCell(cell: string): boolean {
  return STANDARD_MISSING_VALUES.includes(cell.trim());
}

/** How a sidecar key reads after inheritance: absent when the key is missing. */
export function classifyKey(
  sidecar: Readonly<Record<string, unknown>>,
  key: string,
): "present" | "placeholder" | "absent" {
  if (!Object.hasOwn(sidecar, key)) return "absent";
  return isPlaceholderValue(sidecar[key]) ? "placeholder" : "present";
}

/**
 * The negations an `EthicsApprovals` entry may hold instead of an approval, compared after
 * {@link normalizeEthicsEntry}. Ethics only: elsewhere "none" can be a real statement (a
 * `SubjectArtefactDescription` of "none" says no artifacts were noted), so the shared list above
 * stays as it is.
 */
export const ETHICS_NEGATIONS: readonly string[] = [
  "none",
  "nil",
  "no",
  "not applicable",
  "not available",
  "unknown",
  "n/a",
  "n.a",
  "na",
  "tbd",
  "todo",
];

/**
 * An ethics entry for comparison: lowercased, surrounding whitespace and punctuation removed (every
 * leading and trailing character that is not a letter or a digit), inner runs of whitespace
 * collapsed to one space. `" None. "` becomes `none`, `"n.a."` becomes `n.a`, `"-"` becomes "".
 */
export function normalizeEthicsEntry(entry: string): string {
  return entry
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/\s+/g, " ");
}

/**
 * Whether an `EthicsApprovals` value states no approval. The rule, written out:
 * - a value that {@link isPlaceholderValue} calls a placeholder is one;
 * - a string is one when, after {@link normalizeEthicsEntry}, it is empty or in {@link ETHICS_NEGATIONS};
 * - an array is one when every entry is one (an empty array included);
 * - any other value (a number, an object) is not judged here: the rule's caller decides its shape.
 */
export function isEthicsPlaceholder(value: unknown): boolean {
  if (isPlaceholderValue(value)) return true;
  if (typeof value === "string") {
    const normal = normalizeEthicsEntry(value);
    return normal === "" || ETHICS_NEGATIONS.includes(normal);
  }
  if (Array.isArray(value)) return value.every(isEthicsPlaceholder);
  return false;
}
