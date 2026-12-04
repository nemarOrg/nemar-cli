# Queue and collisions

Slot claude-worker (max 3), in priority order:
1. P1 (hard), no entry condition.
2. P4 (implement), no entry condition.
3. R1 (hard), no entry condition.
4. R2 (implement), no entry condition.
5. R3 (hard), no entry condition.
6. S1 (implement), no entry condition.
7. P2 (hard), after P1 merges.
8. P3 (hard), after P1 merges.
9. P5a (implement), after P4 merges; P5b (implement), after P4 and P2 merge.

| Pair | Shared | Rule |
| --- | --- | --- |
| P1, P2 | import-release.ts, identifier-screen callback | P2 after P1 merges |
| P1, P3 | `.github/dataset-workflows/onboard-openneuro.yml` (P1: finalize env line; P3: concurrency group), import-recovery.ts, import-state.ts callback, `index.ts` */30 wiring | P3 after P1 merges |
| P2, P4 | weekly report reads `held_cause` | may run together; P4 falls back to its own causes until P2 lands |
| P3, P4 | auto-import.ts (P4 stores the snapshot time at dispatch) | may run together; the second to merge takes the base in and reruns its gates |
| R1, R2, R3 | `shared/identifier-readers.ts` `READERS`, `shared/identifier-scan.ts` (`FindingKind`, `DATE_KINDS`), `shared/identifier-screen-report.ts` (`KIND_TABLE`), `shared/identifier-screen-copy.ts` (`KIND_COPY`), `tsconfig.test.json` and the ratchet floor, `scripts/dev/reader-fp-measure.ts` | may run together; the second and third to merge take the base in and rerun their gates |
| P2, P3 | `backend/src/services/import-retry.ts` | both after P1; the second to merge takes the base in and reruns its gates |
| P2, P4 | `src/commands/admin.ts` (the import command tree), `backend/src/routes/admin/index.ts` | may run together; the second to merge takes the base in |
| P1, P4 | `backend/src/index.ts` (cron and route wiring) | may run together; the second to merge takes the base in |
| S1, R1, R2, R3 | `shared/identifier-scan.ts`, `shared/readers/person-fields.ts` | may run together; the later merges take the base in and rerun gates |
| P1, P2, P4 | migration numbers 0181, 0182, 0183 | renumbered from 0177-0179 after dev took 0180 (seam review) |
