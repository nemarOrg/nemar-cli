/**
 * Lookups against the local MeSH mirror's active generation.
 *
 * Every key goes through {@link normalizeMeshTerm} in TypeScript and is compared with the stored
 * normalized columns, never through SQL `lower()`. Substring matching uses the trigram label index,
 * which needs at least {@link MESH_MIN_SUBSTRING_CHARS} characters to say anything.
 */

import type { D1Database, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";
import { normalizeMeshTerm } from "./normalize";
import type { MeshMirrorState } from "./store";

/** A substring or prefix shorter than this is refused: the trigram index cannot match it. */
export const MESH_MIN_SUBSTRING_CHARS = 3;

export type MirrorLookup =
  | { status: "found"; ui: string; label: string; matched: "label" | "entry" | "contains" }
  | { status: "not_found" }
  /**
   * The term is an entry term of `candidates` descriptors. Picking one would be a guess, and so
   * would matching it as part of some label, so the ladder ends here.
   */
  | { status: "ambiguous"; candidates: number }
  | { status: "unavailable"; reason: string };

export interface MeshDescriptorHit {
  ui: string;
  label: string;
}

export type MeshSearchMatch = "exact" | "contains" | "startswith";

export type MeshSearchResult =
  | { status: "ok"; descriptors: MeshDescriptorHit[] }
  | { status: "refused"; reason: "term_too_short"; minLength: number };

/** Shortest label first, then the normalized label, then the UI: one order for every listing. */
const HIT_ORDER = "ORDER BY length(d.label_norm), d.label_norm, d.ui";

/** Characters, not UTF-16 units, as SQLite's `length()` counts them. */
function charLength(s: string): number {
  return Array.from(s).length;
}

/** `n` as one FTS5 phrase, so punctuation in a label (`potentials, visual`) is not query syntax. */
function ftsPhrase(n: string): string {
  return `"${n.replaceAll('"', '""')}"`;
}

/**
 * Descriptors of `generation` whose normalized label contains `n`, at most `limit` (all when
 * `limit` is null). The index finds candidates and `instr` keeps only labels that really contain
 * `n` as written: the trigram tokenizer folds characters (a final sigma matches a medial one), so
 * an index match alone is not a substring match.
 */
function containsStatement(
  db: D1Database,
  generation: number,
  n: string,
  limit: number | null,
): D1PreparedStatement {
  const sql = `SELECT d.ui, d.label, d.label_norm
                 FROM mesh_label_fts f
                 JOIN mesh_descriptors d ON d.id = f.rowid
                WHERE mesh_label_fts MATCH ?
                  AND d.generation = ?
                  AND instr(d.label_norm, ?) > 0
                ${HIT_ORDER}`;
  return limit === null
    ? db.prepare(sql).bind(ftsPhrase(n), generation, n)
    : db.prepare(`${sql} LIMIT ?`).bind(ftsPhrase(n), generation, n, limit);
}

/** Characters that are syntax in a `u`-flag regular expression. */
const REGEX_SYNTAX = /[\\^$.*+?()[\]{}|/]/g;

/**
 * Whether `n` occurs in `labelNorm` as whole words: bounded on each side by the label's start or
 * end, or by a character that is neither a Unicode letter nor a digit.
 */
function containsAsWholeWords(labelNorm: string, n: string): boolean {
  const escaped = n.replace(REGEX_SYNTAX, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(labelNorm);
}

/**
 * Look `term` up in the mirror's served release, in this order: a descriptor whose preferred
 * label is the term (`label`); an entry term that belongs to exactly one descriptor (`entry`; a
 * term shared by two or more descriptors ends the lookup as `ambiguous`, since picking one would
 * be a guess); a descriptor whose label contains the term as whole words, for terms of at least
 * three characters, shortest label first, then normalized label, then UI (`contains`). The whole
 * words rule keeps a fragment from correcting to an unrelated label (`eep` is inside `sleep`).
 *
 * `state` is read once by the caller per validation run. No served release, or a database error,
 * answers `unavailable`, never `not_found`: an empty or failing mirror says nothing about MeSH.
 */
export async function lookupMeshInMirror(
  db: D1Database,
  term: string,
  state: MeshMirrorState,
): Promise<MirrorLookup> {
  const active = state.active;
  if (!active) return { status: "unavailable", reason: "mirror_empty" };
  const n = normalizeMeshTerm(term);
  if (n === "") return { status: "not_found" };
  const g = active.generation;

  const statements = [
    db
      .prepare(`SELECT d.ui, d.label FROM mesh_descriptors d
                 WHERE d.generation = ? AND d.label_norm = ? ${HIT_ORDER} LIMIT 1`)
      .bind(g, n),
    db
      .prepare(`SELECT d.ui, d.label
                  FROM mesh_terms t
                  JOIN mesh_descriptors d ON d.generation = t.generation AND d.ui = t.ui
                 WHERE t.generation = ? AND t.term_norm = ?
                 ORDER BY d.ui`)
      .bind(g, n),
  ];
  // Every substring candidate is read, because the whole words rule below can reject the first
  // ones in order.
  if (charLength(n) >= MESH_MIN_SUBSTRING_CHARS) {
    statements.push(containsStatement(db, g, n, null));
  }

  let results: D1Result<MeshDescriptorHit & { label_norm?: string }>[];
  try {
    results = await db.batch<MeshDescriptorHit & { label_norm?: string }>(statements);
  } catch (err) {
    return {
      status: "unavailable",
      reason: `mirror_error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const [byLabel, byEntry, byContains] = results.map((r) => r.results);
  if (byLabel.length > 0) {
    return { status: "found", ui: byLabel[0].ui, label: byLabel[0].label, matched: "label" };
  }
  if (byEntry.length === 1) {
    return { status: "found", ui: byEntry[0].ui, label: byEntry[0].label, matched: "entry" };
  }
  if (byEntry.length > 1) return { status: "ambiguous", candidates: byEntry.length };
  const hit = byContains?.find((r) => containsAsWholeWords(r.label_norm ?? "", n));
  if (hit) return { status: "found", ui: hit.ui, label: hit.label, matched: "contains" };
  return { status: "not_found" };
}

/**
 * List descriptors of `generation` by preferred label only (entry terms are not searched), as
 * NLM's descriptor lookup does: `exact` label, label `contains` the term, or label `startswith`
 * it, in the lookup ladder's order, at most `limit`. `labelNorm` is normalized again here, so a
 * caller that passes a raw label cannot miss. `contains` and `startswith` refuse a term shorter
 * than {@link MESH_MIN_SUBSTRING_CHARS} characters.
 */
export async function searchMeshDescriptors(
  db: D1Database,
  generation: number,
  labelNorm: string,
  match: MeshSearchMatch,
  limit: number,
): Promise<MeshSearchResult> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`limit must be a positive integer, got ${limit}`);
  }
  const n = normalizeMeshTerm(labelNorm);
  if (match !== "exact" && charLength(n) < MESH_MIN_SUBSTRING_CHARS) {
    return { status: "refused", reason: "term_too_short", minLength: MESH_MIN_SUBSTRING_CHARS };
  }
  let statement: D1PreparedStatement;
  if (match === "exact") {
    statement = db
      .prepare(`SELECT d.ui, d.label FROM mesh_descriptors d
                 WHERE d.generation = ? AND d.label_norm = ? ${HIT_ORDER} LIMIT ?`)
      .bind(generation, n, limit);
  } else if (match === "contains") {
    statement = containsStatement(db, generation, n, limit);
  } else {
    // Every label that starts with `n` sorts at or after `n` and before `n` followed by the
    // highest code point, so the (generation, label_norm) index answers it as a range.
    statement = db
      .prepare(`SELECT d.ui, d.label FROM mesh_descriptors d
                 WHERE d.generation = ? AND d.label_norm >= ? AND d.label_norm < ?
                 ${HIT_ORDER} LIMIT ?`)
      .bind(generation, n, `${n}\u{10FFFF}`, limit);
  }
  const rows = await statement.all<MeshDescriptorHit>();
  return { status: "ok", descriptors: rows.results.map((r) => ({ ui: r.ui, label: r.label })) };
}
