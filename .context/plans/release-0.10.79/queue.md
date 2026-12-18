# 0.10.79 queue and collisions

Slots dispatch in the Steps order of the board; `status` applies Depends.
Lead steps (L2-L7, D5, D7, E3, E5, B5-B7) run in the lead's own time, never in an implementer slot.

## First dispatches (no Depends)

F1a, A1, A2, A5, A3, T4, T1, T2, T5, D2, D3, D4, E2a, N1, F3, F4, W1.
Priority when slots are short: F1a (the runners wait on it; F1b and D1 follow it), A1, A2, A5 (security and migrations; review takes longest), T4 (heads T4 -> F2 -> T3), N1 (heads N1 -> E2b -> E2c, with owner merges between), then the rest in table order.
Lead steps to start at once: L7 (a merge precondition of A1 and D1), L3, L4, L5 (they unlock C1), L2, D5, D7, E3, and the B5-B7 owner-steps files.

## Collisions

| Pair | Shared | Rule |
| --- | --- | --- |
| A1, A2, A5 | `backend/src/db/migrations/` numbering | may run together; each takes the next free number when its PR opens; a PR that merges the epic in and finds its number taken renames its unapplied migration to the next free number, updates every reference, and reruns its tests (numbers are not pre-assigned: `dev` merges may carry migrations) |
| A2, A4 | the ADR 0098 file | A4 after A2 (Depends) |
| A2, A3 | `backend/src/routes/auth-device.ts` | may run together; the second to merge takes the epic in and reruns its gates |
| A3, A5 | `shared/contract/account-copy.ts` | may run together; the second to merge takes the epic in; on a conflict keep both keys |
| A5, W2 | the attestation contract | W2 after GATE (Depends), so the website's drift test reads A5 on `dev` |
| F1a, F1b | the runner queue file | F1b after F1a (Depends) |
| F1b, D1, E4 | `backend/src/index.ts` (scheduled blocks), `heartbeat-registry.ts`, `test/heartbeat-registry.unit.test.ts` | chain F1b -> D1 -> E4 (Depends); each states the registry count as base plus its own job |
| T4, F2, T3 | `.github/workflows/test.yml`, `test/unit-pure-timings.json` | chain T4 -> F2 -> T3 (Depends) |
| T1, T3 | `.context/flake-quarantine.md`; both run 50 to 100 loaded local runs | never both in flight: the manager does not dispatch T3 while T1 is active, nor T1 while T3 is active; on a file conflict keep both rows; T1 never edits the Miniflare helpers |
| T2, T3 | `backend/test/helpers/*` | may run together; T2 makes type-only fixes |
| D4, D6 | `backend/src/services/zarr-source-check.ts` | D6 after D4 (Depends) |
| E1, D6 | `backend/src/services/data-router.ts` | D6 after E1 (Depends); if E1 is dropped at C1 it leaves D6's Depends (logged) |
| E2a, D6 | `backend/src/services/s3.ts` | D6 after E2a (Depends) |
| E2a, E1 | `backend/src/routes/data.ts` | E1 after E2a (Depends) |
| A5, D6 | `src/commands/dataset.ts` | may run together; D6 touches three lines; the second to merge takes the epic in |
| D3, any | `src/commands/admin.ts` (lines ~8929-8962 only) | may run with others; the second to merge takes the epic in |
| D8, all | dependencies, lockfiles, every zod import | D8 runs alone, after every other nemar-cli code step (its Depends), before GATE |
| E4, shared contract | `shared/contract/*`, MCP files (E4 only if C1 puts them in scope) | checked again at C1 when E4 is completed |
| any card, `test/unit-pure-timings.json` | appended rows | keep both rows on a conflict |
