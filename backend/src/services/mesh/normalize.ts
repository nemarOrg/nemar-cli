/**
 * The one normalization of a MeSH label or entry term. Every stored `label_norm` and `term_norm`
 * and every lookup key goes through this function, in TypeScript and never in SQL: SQLite's
 * `lower()` folds ASCII only, so a key normalized in SQL would disagree with a stored one on any
 * non-ASCII term (`Åland Islands`).
 */
export function normalizeMeshTerm(s: string): string {
  return s.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}
