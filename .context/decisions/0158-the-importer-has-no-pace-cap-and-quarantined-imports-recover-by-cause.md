# ADR 0158: The importer has no pace cap, and quarantined imports recover by cause

**Status:** proposed
**Date:** 2026-12-03
**Owner:** Seyed Yahya Shirazi
**Supersedes:** nothing; changes the dispatch-lost mechanism ADR 0053 describes

Epic #2713, issue #2716.
The owner's decision of 2026-12-03: no pace cap; back off only on upstream or GitHub rate signals.

## Context

The auto-import tick dispatched one dataset per tick behind a 25-minute gate (`AUTO_IMPORT_MIN_INTERVAL_MIN`), and `onboard-openneuro.yml` ran every import in one concurrency group, `onboard-openneuro-${{ github.ref }}`.
GitHub keeps one pending run per group, so with more than one dispatch waiting, each new one cancelled the pending one before it started.
On 2026-12-03, 77 import jobs were quarantined and nothing retried most of them: the retry engine admits a quarantine only with the upstream or mirror-lag marker.
By cause: 15 `not_found_dataset`, 12 `reached_complete`, 23 `unambiguous_orphan` (13 at finalize, which ADR 0156 resolves), about 12 copies refused with S3 403 at HeadObject, 4 upstream inaccessible or mirror lag, 7 with no failure line.

## Decision

1. **No pace, one dataset per run.**
   Each 30-minute tick dispatches every eligible dataset, one id per `repository_dispatch`.
   The workflow's group is `onboard-openneuro-${{ github.event.client_payload.openneuro_ids || inputs.openneuro_ids }}`.
   Every dispatcher sends one id per run: the server, and the CLI (`admin import openneuro`, `rework recover --apply`), which fans a list out into one `gh workflow run` per id once the org copy is live.
   The CLI sends at most the queue's headroom (40 minus queued runs) and lists the rest; more than 40 ids need `--force`, which also sends past the headroom.
   It leases what it sends through `POST /admin/imports/dispatch-lease` (`manual_import_dispatch`), so the server never sends one of those ids meanwhile.
   Under the old org copy, or one it cannot read, the CLI keeps the old comma-joined runs in chunks of 30.
   So two runs of one dataset share a group and wait for each other, and different datasets run at once.
   `AUTO_IMPORT_MIN_INTERVAL_MIN` stays as an emergency brake: unset or `0` means none, and neither production nor staging sets it.
2. **Release order, enforced.**
   Once per tick the Worker reads the org copy of the workflow (an authenticated raw read of nemarDatasets/.github `main`).
   Until that copy carries the per-dataset group, the budget is one dispatch only when no run is queued and no import is in flight, else none.
   The one dispatch goes through a slot the tick and the daily sweep share (`auto_import_single_dispatch_slot`, one conditional INSERT, 25 minutes), so the two firing at 03:00 cannot both send one.
   A failed read counts as not carrying the group.
3. **The lease.**
   A dispatch writes a reservation keyed by source id before it sends: `auto_import_dispatch` for a new import, `import_retry_dispatch` for a retry, `manual_import_dispatch` for the CLI, each with `dispatched_until`, 3 hours on.
   The job's `workflow_run_url` is cleared at the same time.
   Until then the dataset is no candidate of the tick, the fast first retry or the daily engine.
   The lease ends at the run's first import-state callback, since each one carries its run URL.
   It also ends when GitHub refuses the dispatch with a 4xx (`auto_import_dispatch_refused`).
   A dispatch with a 5xx or no answer keeps it, since GitHub may have queued the run.
   No migration.
4. **Back-off, not a cap.**
   A back-off is recorded (`auto_import_backoff`: 15 minutes, doubling to 2 hours) on any of these:
   - a GitHub 429;
   - a GitHub 403 with rate evidence (`retry-after`, `x-ratelimit-remaining: 0`, or "secondary rate limit");
   - an OpenNeuro 429 or 5xx;
   - more than 40 queued runs in `nemarDatasets/.github` (one `GET .../actions/runs?status=queued&per_page=1` per tick).

   While it runs, nothing is dispatched.
   A 403 without rate evidence, or a queue read that fails without a rate signal, is logged as an error and stops the tick, with no back-off.
   The budget is 40 minus (queued runs plus import jobs `preparing`, `copying` or `finalizing`).
   Runs queued past what can start within the stuck sweep's six hours would be marked failed and quarantined.
   A tick stops at its first failed dispatch.
   A tick that had headroom and ran to its end clears an expired back-off (`auto_import_backoff_cleared`); a tick with no headroom clears nothing.
   The daily retry sweep reads the same back-off and budget and stops at its first failed dispatch.
5. **The retry lanes.**
   The first retry of a failure (`recovery_attempts = 0`, not `incomplete`, not a copy OpenNeuro refused) is dispatched by the tick 30 to 60 minutes after the failure, without reading the bucket first.
   Later retries keep the daily engine, which reads it; `MAX_RECOVERY_DISPATCHES_PER_TICK` is 25.
   Before every retry dispatch a lane claims the job with one conditional UPDATE: on the `recovery_attempts` it read, only while the job is still `failed`, `incomplete` or `quarantined`, and only if the dataset is unleased.
   It dispatches only when exactly one row changed.
   The claim also moves a quarantined job to `failed`, so the retried run's own failure is recorded (the callback never writes over a quarantine) and recovery, the parks and the failure issue see it (#2161).
   A retry that fails upstream again, when the error before it carried the upstream marker (`prior_upstream` on its lease row), sends no second mail.
   A job whose attempt started after its failure is in neither lane for six hours: another dispatch went for it.
6. **Quarantines recover by cause, once each.**
   The tick runs `recoverQuarantinedImports` after discovery, at most 25 jobs a tick, and records each decision as `import_quarantine_recovered`:
   - `reached_complete` becomes `incomplete` with `integrity_checked_at` cleared, so the daily engine reads the bucket and recovers or re-sends it; never straight to `complete`;
   - `not_found_dataset` is decided only from an exact discovery scan: listed, it becomes `failed`; not listed, " (not listed by OpenNeuro's in-scope discovery on YYYY-MM-DD)" is appended to `last_error` (ADR 0051), since the in-scope scan cannot tell a deletion from a change of modality;
   - a copy whose every failed object is refused (HeadObject 403, then `curl exit 22` on the versioned URL) gets the upstream marker appended and waits the engine's base back-off of 6 hours;
   - a prepare or copy failure with no failure line, or recovery's generic `unambiguous_orphan` before finalize, becomes `failed`;
   - upstream and mirror-lag quarantines stay in their lane; anything else is listed for a person.

   The read selects only texts a cause acts on, so the jobs it leaves alone never fill its bound.
7. `recoverRow` sets `stage` to `finalize` and appends "recovered" to `last_error` once.

## Consequences

The importer runs at the rate GitHub and OpenNeuro allow; a backlog drains as fast as runs start.
Every quarantine is retried, reclassified as reached, or listed with a cause; a recovered job that fails the same way is not recovered again.
Until the owner merges the org copy of the workflow, the importer sends at most one dataset at a time, and only when nothing is queued or importing: slower than before this ADR, never faster. The live parity test fails until then.
ADR 0053's dispatch-lost alarm now has these causes: GitHub refuses the dispatch (403 or 422), the workflow was renamed or removed, or the job write after an accepted dispatch keeps failing.
Its old first cause, one never-attempted dataset re-picked every tick, is gone: the lease holds such a dataset for 3 hours.
The prepare side of #2161 (a marker written before the remote is recorded) is the CLI's and stays open.

## Alternatives considered

- **A lease column on `import_jobs`:** needs a migration, and a dispatch whose job write fails would have no lease.
- **Per-job concurrency on `matrix.dataset_id`:** locks each job, not the run, so a second run's prepare could overlap the first run's copy.
- **Retrying the S3 403 copies in the general lane:** both reads fail at OpenNeuro on every attempt (diagnosed from run 45103382851, ds009133, and run 36108057214, ds008861); only OpenNeuro can change that, which the upstream lane and its maintainer report cover.

## Receipts

- Production import status, 2026-12-03 (77 quarantined).
- `src/lib/s3-server-copy.ts` (`batchServerSideCopy`, `isAccessDeniedError`), `src/lib/import-openneuro.ts` (`ensureRootMetadataUnannexed`: an anonymous reader cannot fetch a versioned URL).
- nemarDatasets/.github runs 45103382851 and 36108057214.
