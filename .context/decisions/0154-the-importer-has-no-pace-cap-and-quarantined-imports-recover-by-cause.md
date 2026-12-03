# ADR 0154: The importer has no pace cap, and quarantined imports recover by cause

**Status:** proposed
**Date:** 2026-12-03
**Owner:** Seyed Yahya Shirazi
**Supersedes:** nothing

Epic #2713, issue #2716.
The owner's decision of 2026-12-03: no pace cap; back off only on upstream or GitHub rate signals.

## Context

The auto-import tick dispatched one dataset per tick behind a 25-minute gate (`AUTO_IMPORT_MIN_INTERVAL_MIN`), and `onboard-openneuro.yml` ran every import in one concurrency group, `onboard-openneuro-${{ github.ref }}`.
GitHub keeps one pending run per group, so with more than one dispatch waiting, each new one cancelled the pending one before it started.
On 2026-12-03, 77 import jobs were quarantined and nothing retried most of them: the retry engine admits a quarantine only with the upstream or mirror-lag marker.
By cause: 15 `not_found_dataset`, 12 `reached_complete`, 23 `unambiguous_orphan` (13 at finalize, which ADR 0152 resolves), about 12 copies refused with S3 403 at HeadObject, 4 upstream inaccessible or mirror lag, 7 with no failure line.

## Decision

1. **No pace.**
   Each 30-minute tick dispatches every eligible dataset, one id per `repository_dispatch`.
   The workflow's group is `onboard-openneuro-${{ github.event.client_payload.openneuro_ids || inputs.openneuro_ids }}`: two runs of one dataset wait for each other, different datasets run at once.
   A manual batch of several ids is its own group; the server never sends a dataset it has in flight, so a manual batch is started only for ids the importer is not running.
   `AUTO_IMPORT_MIN_INTERVAL_MIN` stays as an emergency brake: unset or `0` means none, and production sets none.
2. **The lease.**
   A dispatch writes its slot reservation (`audit_log`, `auto_import_dispatch`, keyed by source id) before it sends, with `dispatched_until`, 3 hours on, and clears the job's `workflow_run_url` when it stamps the attempt.
   Until then, the dataset is no candidate of the tick, the fast first retry or the daily engine.
   The lease ends at the run's first import-state callback (each carries its run URL) or when GitHub refuses the dispatch with an HTTP status (`auto_import_dispatch_refused`); a dispatch with no answer keeps it.
   No migration: the lease is audit rows and an existing column.
3. **Back-off, not a cap.**
   A GitHub 403 or 429, an OpenNeuro 429 or 5xx, or more than 40 queued runs in `nemarDatasets/.github` (one `GET .../actions/runs?status=queued&per_page=1` per tick) records a back-off (`auto_import_backoff`: 15 minutes, doubling to 2 hours), and the tick dispatches nothing until it ends.
   A tick that runs to its end clears it (`auto_import_backoff_cleared`).
   A queue read that fails without a rate signal skips the tick.
   A tick dispatches at most 40 minus the queued count: runs queued past what starts within the stuck sweep's six hours would be marked failed and quarantined.
   The tick stops at the first failed dispatch.
4. **Fast first retry.**
   The first retry of a failed import (a mirror lag, a transient copy failure; `recovery_attempts = 0`, not `incomplete`) is dispatched by the tick 30 to 60 minutes after the failure, without reading the bucket first; later retries keep the daily engine, which reads it.
   `MAX_RECOVERY_DISPATCHES_PER_TICK` is 25, a rate safeguard equal to the candidate batch.
5. **Quarantines recover by cause, once each** (`recoverQuarantinedImports`, run by the tick after discovery, 25 a tick, each decision audited as `import_quarantine_recovered`):
   - `reached_complete` becomes `incomplete` with `integrity_checked_at` cleared, so the daily engine reads the bucket and recovers or re-sends it; never straight to `complete`;
   - `not_found_dataset` is re-checked against the tick's discovery: listed, it becomes `failed`; not listed, " (not found upstream on YYYY-MM-DD)" is appended to `last_error` (ADR 0051);
   - a copy whose every failed object is refused (HeadObject 403, then `curl exit 22` on the versioned URL) gets the upstream marker appended, joining that lane;
   - a prepare or copy failure with no failure line, or recovery's generic `unambiguous_orphan` before finalize, becomes `failed`;
   - upstream and mirror-lag quarantines stay in their lane; anything else is listed for a person.
6. `recoverRow` sets `stage` to `finalize` and appends "recovered" to `last_error` once.

## Consequences

The importer runs at the rate GitHub and OpenNeuro allow, and a backlog drains 40 runs a tick.
Every quarantine is retried, reclassified as reached, or listed with a cause; a recovered job that fails the same way is not recovered again.
The org copy of `onboard-openneuro.yml` must be updated by the owner before this ships: until then the live parity test fails, and the old single group cancels all but one pending run.
A dispatch refused for a reason that is not a rate signal stops its tick, and the next tick tries again.

## Alternatives considered

- **A lease column on `import_jobs`:** needs a migration, and a dispatch whose job write fails would have no lease.
- **Per-job concurrency on `matrix.dataset_id`:** locks each job, not the run, so a second run's prepare could overlap the first run's copy.
- **Retrying the S3 403 copies in the general lane:** both reads fail at OpenNeuro on every attempt (diagnosed from run 45103382851, ds009133, and run 36108057214, ds008861); only OpenNeuro can change that, which the upstream lane and its maintainer report cover.

## Receipts

- Production import status, 2026-12-03 (77 quarantined).
- `src/lib/s3-server-copy.ts` (`batchServerSideCopy`, `isAccessDeniedError`), `src/lib/import-openneuro.ts` (`ensureRootMetadataUnannexed`: an anonymous reader cannot fetch a versioned URL).
- nemarDatasets/.github runs 45103382851 and 36108057214.
