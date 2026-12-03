# ADR 0152: The server publishes a held mirror import when its verdict arrives

**Status:** accepted
**Date:** 2026-12-03
**Owner:** Seyed Yahya Shirazi

Epic #2713, issue #2714.
Supersedes the part of ADR 0089 that has finalize wait for the identifier screen and approve a clear verdict ("Finalize requests publication and waits for the verdict", and the outcome words that come with it).
The rest of ADR 0089 (the scrub before the copy, the copy manifest, the importer's own holds, logs with counts and fixed words) stands.

## Context

ADR 0089 had finalize request publication, poll the identifier screen for at most 45 minutes, and approve a clear verdict.
The screen's watchdog deadline is 50 minutes, and nothing on the server approved a verdict that arrived after finalize stopped waiting: on 2026-12-03, 8 `on` requests sat `requested` for 3 to 42 days, one with a clean screen.
Five of the eight never reached the wait: finalize's request got HTTP 500 for a request the server had recorded, and the run exited.
Recovery then quarantined four of those jobs as `unambiguous_orphan`, because it never looked at an open request.
Approval also never checked the data in S3: no publication step gates on it, and `s3_public_read` only probes.
What proved the data was finalize's size-checked tree check, which no record kept.

## Decision

**Finalize never approves a mirror.**
It runs its tree check, reports it, requests publication, writes the importer's own holds on the request (ADR 0089), and exits 0 with "requested; the server publishes it when every gate clears".
A request in force is success: a fresh one, an open one an earlier run left, one held while BIDS validation runs, and one the server recorded behind a 5xx.
A 5xx is logged with its status and body and followed by a status read; a request in force there is success, and the request is otherwise tried again, three times in all.
The cause of the November 500s was not found: in all five runs the request and the import-state callback from the same runner failed within a second (four after a hang of about 300 s), and a callback from another runner 5 s later succeeded; Worker logs from then are past retention, and `nemar_api_errors` records the next one.

**The tree check is recorded.**
Finalize posts it to the import-state callback (the finalize step carries `NEMAR_WEBHOOK_TOKEN`) as `import_jobs.data_verified_at`, `data_verified_commit` (the commit whose tree it read) and `data_verified_keys`, migration 0177.
The fields ride the existing payload, so a Worker that predates them ignores them; the workflow and the CLI may ship first.
Every statement that starts an import attempt stamps `attempt_started_at` and clears the previous attempt's check in the same statement (`ATTEMPT_START_SET_SQL`): the import route's seed of the job (`POST /admin/datasets/import`), the retry route (`POST /admin/imports/:id/retry`), the auto-import's re-dispatch of a failed import, the retry engine's dispatch, and the import-state `preparing` callback (which the onboard workflow does not post today).

**The approval refuses a mirror without it.**
`runPublicationApproval` refuses an `on` dataset whose job's attempt began after migration 0177 (it carries `attempt_started_at`) and has no recorded check, with the code `data_unverified` and a sentence.
A job whose attempt predates the migration keeps today's manual approval.

**The server releases, through the approve-dispatch path only** (`backend/src/services/import-release.ts`).
`releaseHeldImport` claims the request with the existing approval lease, signs the dispatch token and dispatches the `approve-publication` executor, through the same `claimAndDispatchApproval` the website's Approve button uses.
It never runs `runPublicationApproval` in the Worker: Object Lock pages through the bucket after the irreversible DOI publish, and only a caller that loops on `hasMore` finishes it (ADR 0080).
The lease is the only claim: a callback, the tick and an administrator's own approval racing on one request give one run.
A release requires: an `on` id; the import job `complete`; the request in force `requested` with no live lease; a recorded tree check whose commit is the screened commit, or an ancestor of it that only NEMAR's own writes moved past (at most 20 commits touching only `.github/` and enrichment's files, `isEnrichmentPath`, the privacy ledger excluded); the screen's gate `clear`, or `acknowledge` with an acknowledgment on record; and the run's account an active administrator.
The run is attributed to the request's `requested_by` (the import's admin account), or, for an acknowledged screen, to the administrator who acknowledged, because the approval's screen gate honors an acknowledgment only for its recorder.
Every orchestrator check still runs on the executor's calls; the release only decides when to dispatch.

**One re-screen per request.**
A screen whose commit `main` has moved past, or whose gate is `rerun` (unreported, error, none), is re-run once, claimed by an `import_auto_rescreen` audit row written only when none exists for the request; its callback releases it.
A second verdict that is not clear stays held for an administrator.

**The triggers**: the identifier-screen callback, and the 30-minute tick (`sweepHeldImports`), which also re-checks a mirror request blocked while BIDS validation was pending (green releases it to the screen, red holds it as `bids_validation_failed`) and re-dispatches, once, a mirror run left `approving` whose lease lapsed on an error (the executor resumes from `steps_completed`).
An acknowledgment recorded without an approval is found by the tick.
All of them are production only: the dev Worker shares `nemarDatasets`, and its dispatch id pattern accepts `on` ids.

**Recovery never quarantines this attempt's request.**
`decideImportRecovery` answers `awaiting_publication` when the stage is `finalize`, the error is the generic orphan kind or the reporter's "no failure line", and the dataset's open request was filed at or after `attempt_started_at`.
The job is then left `complete` at `finalize`, its `last_error` kept with "awaiting publication" appended, and `integrity_checked_at` cleared so the integrity check runs again; no failure issue is filed for it.
A failure in prepare or copy, a specific error, or an open request older than the attempt is decided as before.

## Consequences

- A mirror whose screen is clear, or acknowledged, is published without a person, minutes after its verdict, whatever the finalize job's timeout.
- Finalize no longer waits up to 25 minutes for BIDS validation, or up to 45 for the screen; a run ends after its request.
- The release attributes publications to the importer's account (or the acknowledging administrator), as finalize's own approvals did.
- Until the finalize step carries the webhook token, finalize cannot record its check, and every new mirror whose attempt began after migration 0177 is refused by the approval as `data_unverified`, by the server and by hand alike: the org copy of the workflow must ship with or before the Worker.
- `--trust-upstream`'s skipped CI check no longer reaches an approval: the executor's run applies `ci_check` as any approval does.
- The acknowledgment of a batch (the upstream acknowledgment route) waits for the next tick; calling `releaseHeldImport` from that route would make it immediate.
- A held request whose verdict cannot change (a spent re-screen on a moved head, a check of another commit) is read by the tick every 30 minutes, at most 20 a tick, with one GitHub read each.

## Alternatives considered

- **Raise finalize's wait past the watchdog.** Every run would hold a runner for the screen's worst case, and a verdict later than that would still be approved by nobody.
- **Approve in the Worker.** Object Lock's pages after the DOI publish need a caller that loops; a Worker that stops half way leaves a published DOI over unlocked data (ADR 0080).
- **A new claim column for the release.** A second claim beside the lease would let a release and a web click both believe they own a request; the lease already says who does.
- **Require the verified commit to equal the screened commit exactly.** Enrichment commits `.nemar/metadata.json` after validation, so nearly every release would wait for a person; the comparison accepts only paths that hold no annexed data.

## Receipts

- `backend/src/services/import-release.ts`, `backend/src/services/approval-dispatch.ts` (`claimAndDispatchApproval`), `backend/src/services/identifier-screen.ts` (`approvalContentGate`), `backend/src/services/import-recovery.ts` (`isAwaitingPublication`), `backend/src/routes/callbacks/import-state.ts`, `backend/src/db/migrations/0177_import_jobs_data_verified.sql`, `src/lib/import-publication.ts`, `src/lib/import-openneuro.ts` (`reportDataVerified`).
- Tests: `backend/test/import-release.test.ts`, `backend/test/import-release-migration.test.ts`, `backend/test/import-state-data-verified.test.ts` (with the frozen `dev` validator), `backend/test/import-recovery-decision.test.ts`, `test/import-finalize-screen.test.ts`.
- The held-import release of 2026-12-03 and the five finalize runs (42178026896, 43438681875, 44227305713, 44448335933, 45536907391 on `nemarDatasets/.github`).
- ADR 0080 (the approve-dispatch path), ADR 0086 (the screen's gate), ADR 0089 (superseded in part), ADR 0105 (the dispatch token and attribution), ADR 0051 (`last_error`), ADR 0053 (a held publication is not a failed import).
