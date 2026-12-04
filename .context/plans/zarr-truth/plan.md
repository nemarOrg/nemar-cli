# G8 wave 1: Zarr conversion truth (milestone 0.10.75)

Manager: `g8-zarr-truth`.
Epic: #2754, branch `feature/issue-2754-epic-zarr-truth`, worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-zarr-truth`.
Program plan: branch `chore/program-2026-12`, `.context/plans/program-2026-12/plan.md`, sections 1 (P4, P6), 3 (G8), 5 (rules 1 to 22) and 7.

## Goal

Every served store has a verdict, every failure has a public reason,
and a host problem is never recorded as a property of a recording.

## Territory

`scripts/zarr/` (Python, uv only, Ruff and Ty, its own CI job `zarr-python-test`),
`backend/src/routes/callbacks/zarr-ready.ts`, `backend/src/services/zarr-fidelity-sweep.ts`, `backend/src/services/sweep-stamps.ts`,
the dataset detail route and its contract for #1805 and #1806, their tests,
and `.context/plans/zarr-truth/`.
Hot files need the lead's token: `shared/openapi.json` (#1805), `.context/decisions/README.md` (the #1379 ADR).
`scripts/zarr/generate_zarr.py` has one writer at a time inside this group.
`scripts/zarr/hallu-zarr.sh` has one writer at a time inside this group.

## Out of scope (wave 2, milestone 0.10.95)

Anything that changes stored bytes or store-embedded metadata of a store that converts today:
#1626, #2343, #2407, #2544, #1214, #944, #1544, the engine bump, any reconversion.
A card that finds it must change such bytes stops and reports.
#2192 stays in wave 1: it changes output only for a sidecar whose value is not finite, where today's store root is not valid JSON (decision D2 in the log).

## Pre-screen (2026-12-03, `origin/dev` at `1ccc01e8`)

| Issue | Verdict | Evidence |
|---|---|---|
| #1379 | open | `setup()` still runs `git reset --hard origin/$DRIVER_REF`; main's head and release tags are unsigned bot objects; no tag ruleset |
| #1833 | open | `is_maxshield_fif` wraps every exception in `MaxShieldProbeFailed` |
| #2192 | open | `power_line_frequency_for` accepts any `v > 0`, Infinity included |
| #1802 | open | total failure: "index left untouched", returns 1; no zero-discovery guard |
| #1666 | open | `zarrFailureColumns` clamps `failure_count` by per-run `errors`; `hadErrors` reads `errors` only |
| #1803 | open | `zarr_queue.reconcile` compares versions and engine only, never the source commit |
| #1567 | open | sweep candidates re-select a stamped dataset only when `zarr_source_commit` moves; no logic version |
| #1805 | open | `zarr_data_failures` holds count, pointer and flags; no codes |
| #1806 | open, needs a production read (R1) | candidate SQL excludes non-public, anonymous, non-ready and zero-store rows |
| #2292 | open, needs production reads (R3) | public API: failed 2026-10-18, 8 typed of 15 errors, no requeue, no index |
| #1545 | owner step | requeue and detector sweep run on the host (R4) |
| #1122 | owner steps | host follow-ons (R5) |

## Steps

| ID | Issues | Card | Tier | Depends | Files |
|---|---|---|---|---|---|
| A1 | #1379 | cards/A1.md | worker-hard (Opus high) | advisor ruling (in) | `hallu-zarr.sh`, `test_hallu_zarr_config.py`, a new ADR, `.rules/release-and-repull.md` |
| C1 | #1833, #2192 | cards/C1.md | worker (Opus medium) | none | `generate_zarr.py`, `test_generate_zarr.py` |
| C3 | #1802 | cards/C3.md | worker-hard | C1 merged | `generate_zarr.py`, tests |
| C4 | #1666 | cards/C4.md | worker | C3 merged | `generate_zarr.py`, `zarr-ready.ts`, tests |
| Q1 | #1803 | cards/Q1.md | worker-hard | A1 merged (shares `hallu-zarr.sh`) | `zarr_queue.py`, `hallu-zarr.sh`, tests |
| B1 | #1567 | cards/B1.md | worker | none | `zarr-fidelity-sweep.ts`, `sweep-stamps.ts`, tests |
| B2 | #1805 | cards/B2.md | worker | C4 merged; token for `shared/openapi.json` | `zarr-ready.ts`, dataset route, contract, OpenAPI |
| B3 | #1806 | outline until R1 returns | worker | R1, B1 | sweep, dataset route |
| O1 | #2292 | manager diagnosis from R3, then an owner requeue | - | C3, Q1 released | none |
| O2 | #1545, #1122 | owner queue entries | - | - | none |

Slot order. Slot 1: A1, Q1, B1, B3. Slot 2: C1, C3, C4, B2.
Each converter card (C1, C3, C4) starts only after the previous one merged into the epic branch.

## Class guards (program rule 3)

- P4 in the converter: one predicate `is_host_condition(exc)` and a static test that fails when an `except` that catches a broad exception raises a coded exception without first re-raising host conditions (C1).
- Non-finite values in stored JSON: the root-attribute writer refuses a non-finite value (C1).
- P6: every sweep stamp records the logic version it was judged under, and the candidate predicate re-arms on a mismatch (B1); the queue re-arms on source-commit drift (Q1).
- P4 in the callback: a body that publishes an index restates the index's failure state, and the backend never derives "clean" from a per-run count (C4).

## Production reads and owner steps

Neither the manager nor a worker runs these. Each goes to the lead as written.

- R1 (#1806), read-only D1:
  `bunx cfman wrangler --account sccn d1 execute nemar-db --remote --json --command "SELECT CASE WHEN status!='active' THEN 'inactive' WHEN visibility!='public' THEN 'not_public' WHEN anonymous=1 THEN 'anonymous' WHEN zarr_status IS NULL THEN 'zarr_status_null' WHEN zarr_status!='ready' THEN 'zarr_'||zarr_status WHEN COALESCE(zarr_store_count,0)=0 THEN 'ready_zero_stores' WHEN github_repo IS NULL THEN 'no_repo' WHEN json_extract(sweep_stamps,'$.zarr_verify_attempted_at') IS NULL THEN 'eligible_never_attempted' ELSE 'eligible_attempted_no_verdict' END AS reason, COUNT(*) AS n FROM datasets WHERE json_extract(sweep_stamps,'$.zarr_verify_status') IS NULL GROUP BY reason ORDER BY n DESC"`.
  Expected: one row per reason, counts summing to the cohort with no verdict (486 of 815 in October).
- R2 (#1567), read-only D1:
  `bunx cfman wrangler --account sccn d1 execute nemar-db --remote --json --command "SELECT dataset_id, json_extract(sweep_stamps,'$.zarr_verified_at') AS at, json_extract(sweep_stamps,'$.zarr_verify_mismatch_count') AS m FROM datasets WHERE json_extract(sweep_stamps,'$.zarr_verify_status')='failed' ORDER BY at"`.
  Expected: the datasets stamped failed, with their stamp times; those before 2026-09-29 are the re-check cohort.
- R3 (#2292), read-only D1:
  `bunx cfman wrangler --account sccn d1 execute nemar-db --remote --json --command "SELECT dataset_id, zarr_status, zarr_errors, zarr_failure_count, zarr_deterministic, zarr_data_failures, zarr_failed_at, zarr_requeue_at, zarr_source_commit, latest_version FROM datasets WHERE dataset_id='nm000411'"`,
  and on the host (owner): `sqlite3 /mnt/local/zarr-state/zarr-queue.db "SELECT * FROM jobs WHERE dataset_id='nm000411'"` and `grep -n 'nm000411' /mnt/local/zarr-state/.nm-zarr.log* | grep -E 'error|failed|code' | tail -40`.
  Expected: the queue row's status and attempts, and the failure codes of the 2026-10-18 run.
- R4 (#1545), owner, read-only against the serving bucket: `python3 scripts/zarr/find_collapsed_channel_stores.py --dataset nm000110`.
  Expected: 0 flagged stores if nm000110 was reconverted since 2026-09-29, else 686.
- R5 (#1122), owner, on the host: `crontab -l | grep -n ZARR_DRIVER_REF`, `ls -l /data/projects/yahya/nemar/hallu-zarr.sh`, and `sqlite3 /mnt/local/zarr-state/zarr-queue.db "SELECT status, COUNT(*) FROM jobs GROUP BY status"`.
  Expected: no `ZARR_DRIVER_REF=dev` line; the hand copy is a shim or absent; the stranded `data_failed`/`failed` counts.

## Risks

- The processing host pulls `main` hourly and runs new code one run late; nothing here reaches it before a release, and no one in this group runs a command on it.
- A1 changes how the host deploys: the release that carries it halts conversion (exit 77) until the owner has placed the trust anchor and signed the first deploy tag. The epic-to-`dev` PR states the owner steps and their order; the lead schedules them.
- `generate_zarr.py` is 11,582 lines; one writer at a time; the converter tests take about two minutes locally (871 tests, 65 skipped, measured 2026-12-03).
- Baselines on `origin/dev` at `1ccc01e8`: `uvx ruff check --target-version py312 --line-length 100 scripts/zarr/` reports 79 errors; `uvx ty check scripts/zarr/generate_zarr.py scripts/zarr/zarr_queue.py` reports 44 diagnostics. No card raises either.
