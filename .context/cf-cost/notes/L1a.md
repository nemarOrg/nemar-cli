# L1a: card S2C fitted to ADR 0150 (2026-12-02)

Read: ADR 0150 at #2664's head `2f55dee84cc8e8ff6db67ac6a49382398ce95096` (open; head rechecked before writing).
No stop: the ADR keeps the per-path cache, ungated, first into `dev`, for manifests of at least 256 KiB.

## S2C changes (the ADR wins)

- `Depends:` "S2 merged (#2664)"; `Plan:` names ADR 0150.
- Key: the ADR's `.../<ETag>/<normalized path>`, each part escaped; no SHA-256 of the path, no `.json`.
- Order: memo, then per-path cache, then scan; a per-path answer is memoized.
- Freshness: also read after a 304 (copy restamped, no scan); never on `rewrite`.
- Floor: bytes the scan read (at least 262,144), plus a per-isolate under-floor record; the edge copy has no `Content-Length`.
- `Server-Timing`: `desc="answer"`, not `"path-cache"`.
- Scope adds `ResolvePathQuery` (it exposes its normalized path, ADR item 2).
- `JSON.stringify`-altered entries are not stored (I10); ADR acceptance per its `Accepted when` line.
- Tests: (a) to (e) and the three revert checks kept; (f) to (j) and two revert checks added. Existing nm000132 `Server-Timing` tests and `git-file-broker.test.ts`'s put count still hold (read, not run).

## Patch notes

- `queue.md`: "S2C after L1" is now after #2664; S2C and S9 both edit `fileOrIndexHandler`, so the second to merge merges `origin/dev`.
- L1: item 2 still lists S2C's `Plan:` line; S5's item 6 order contradicts the ADR (memo, index, per-path cache, scan).
- Acceptance gap: if S2C merges before O7 (2026-12-04) and the D1 gate fails, nothing accepts ADR 0150; hold S2C's merge or plan a docs pull request (owner or advisor call).
