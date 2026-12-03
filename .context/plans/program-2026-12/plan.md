# nemar-cli backlog: meta problems, triage, groups and release milestones

Advisor report, 2026-12-03.
Read-only: no issue, pull request, milestone, label or repository file was created or changed.
Every count in this file comes from `issues.json` (331 open issues, exported 2026-12-03 14:53 PST) or from a command listed in the appendix.

Terms used below, each defined once here:
pull request (PR), continuous integration (CI), command-line interface (CLI), Architecture Decision Record (ADR), Digital Object Identifier (DOI), Request for Comment (RFC), Brain Imaging Data Structure (BIDS), Medical Subject Headings (MeSH), Security Token Service (STS), Identity and Access Management (IAM), Amazon Web Services (AWS), Cross-Origin Resource Sharing (CORS), Software Package Data Exchange (SPDX), Hierarchical Event Descriptors (HED), Model Context Protocol (MCP), General Data Protection Regulation (GDPR), Open Researcher and Contributor ID (ORCID), electroencephalography (EEG), magnetoencephalography (MEG), intracranial EEG (iEEG), electromyography (EMG).
D1 is Cloudflare's SQL database, S3 is Amazon's object store, EZID is the DOI registrar, and the processing host is the Zarr conversion host.

## The short version

- **Where the 331 open issues go.**
  203 fall into 12 groups, each a candidate epic for one manager.
  63 belong to work that is already running, 34 look fixed or superseded and need a check and a close, 18 wait on a decision or a step only the owner can take, and 13 should be parked.
- **The backlog grows faster than it shrinks.**
  459 issues were opened since 2026-10-01, about 50 a week, and 201 in the last three weeks, of which 143 are still open.
  At least 90 of the 331 open issues (27%) say in their first lines that they were found in a review, deferred from one, or are a follow-up.
  Closing instances will not converge; each manager has to close the class.
- **Four things measured today change the order of work.**
  1. The D1 backup export blocks production for 6 to 8 minutes per run, and four reported bursts of HTTP 500 line up with backup runs to the minute (problem P1).
  2. The nightly full-suite run has been cancelled by its own 50-minute limit on 23 of the last 30 nights and has not been green since 2026-11-10 (problem P2).
  3. The same backup failed 47 runs in a row from 2026-11-27 22:06 to 2026-11-29 20:07 UTC, and no issue records it (problem P2).
  4. Parallel branches already collide on numbers: ADR 0152 exists with two different titles (on `dev` and on the OpenNeuro phase 1 branch), migration 0169 exists with two different names (on `dev` and on the quality-axes epic branch), and that epic branch is 225 commits behind `dev` (problem P12).
- **Order.**
  Foundation first (CI and the runtime floor), then honest deposits and accounts, then review and governance, then serving and records under a minor version, then ecosystem features.
- **Revised on 2026-12-03, evening (section 7).**
  Nothing in this plan warrants a minor version, so all of it ships as 0.10.x patches, one GitHub milestone per patch (`milestones.json`).
  Nemar private keeps 0.11.0; 0.12.0 and 0.13 are not needed now.
- **Concurrency.**
  Start three new managers, never more than six streams in the repository at once, at most ten implementer slots in total, two epic merges into `dev` per day in fixed windows, and one release per day.
  The limit is not agent throughput (the quick-wins loop merged about 60 steps in under a day); it is the owner's attention, the shared `dev` Worker, CI concurrency and the number spaces.

## 0. Method and limits

- I read the first 600 characters of the body and the last comment of every issue that is not owned elsewhere (284 issues), and the full body and comments of about 30 that drive a grouping or a claim.
- "Verified on dev" means a `git grep` on `origin/dev` as fetched on 2026-12-03 (between `22bf51cb` and `2a215087`), not a run of the code.
- "Measured" means I ran the read-only command in the appendix today.
- A "verify and close" verdict is a lead, not a closure: the quick-wins loop's own pre-screen found 6 of 57 screened issues partly fixed, and that loop closed 14 issues by verification alone, so the stale rate is real, but each manager still reruns the decisive check before closing.
- I did not run any production, staging or authenticated NEMAR command, and I did not probe production hosts.
- Two plan packs that the brief did not list are in flight and I treat them as owned: the Cloudflare cost loop (`.context/cf-cost/` on branch `plan/cf-cost`, draft PR #2637, paused on owner reads) and the publication-queue pack (epic #2182, most steps done, owner steps open).
  One epic is in flight and stalled: quality axes (#2524, branch `feature/issue-2524-epic-quality-axes`, last commit 2026-11-29).

## 1. Meta problems

Each entry names the pattern, the issues it explains, the evidence, and the one structural fix that closes several at once.
The group that carries the fix is named at the end; section 3 repeats it per group.

### P1. A D1 export blocks the database, and a blocked query becomes a bare HTTP 500

**Issues:** #1508 (the diagnosis, filed 2026-09-24; the only change since is the schedule), #2475, #2698, #2124, #1995, and the knock-on failures in nemar-citations and in the Open Science Assistant's CI that those issues describe.

**Measured today** (`gh run list --repo nemarOrg/nemar-db-backup`, compared with the times in the issues):

| Issue | Burst reported (UTC) | Backup run (UTC) | Fit |
| --- | --- | --- | --- |
| #2475 | 2026-11-27 12:11 to 12:16 | 12:10:48 to 12:17:36 | inside |
| #2475 | 2026-11-27 13:11 | 13:07:09 to 13:14:08 | inside |
| #2475 | 2026-11-27 14:08 to 14:12 | 14:07:23 to 14:13:37 | inside |
| #2698 | 2026-12-03 06:18:54 to about 06:24, clean at 06:36 | 06:16:02 to 06:23:14 | inside |
| #2124 | 2026-11-10 21:08 to 21:15, 2026-11-11 00:19 to 00:22 | run list starts 2026-11-14; hourly runs then started at :05 to :11 past the hour, the midnight run at :18 to :24 | fits the slots |
| #1995 | 2026-10-29 18:10 to 18:25 | not in the fetched list | first window fits the slot, the second (18:45 to 19:00) does not |
| #2698 | 2026-12-03 08:34 (`metadata.json`) | none | does not fit; a second cause exists |

- The export now takes about 7 minutes (mean 420 s on 2026-12-03), up from 3 to 4 minutes in September (#1508) and about 5 minutes in mid-November (mean 308 s on 2026-11-14).
  It grows with the database.
- The schedule changed from hourly to every 6 hours on 2026-11-30, so the bursts are rarer and longer.
- `git grep "long-running export"` finds nothing in `backend/src`: no route retries or classifies this error, so each one surfaces as whatever that route's catch prints.

**Structural fix (one epic, G2):**
1. Stop exporting from the serving database in serving hours.
   Use D1 Time Travel as the recovery timeline and keep one export a day at the quietest hour as the offline copy; this amends ADR 0004 and should decide #1734 (retention) in the same ADR.
2. One wrapper at the D1 binding, installed once at the Worker entry: retry the export and overload errors with a short backoff for reads, and turn what remains into 503 with `Retry-After`, never a bare 500.
3. Give the error record added in PR #2668 (`nemar_api_errors`) a cause field, so a burst names itself.

The first card is a read, not a build: query the error record for the windows above and confirm or refute this table (`.memory/retest-a-filed-diagnosis.md`).

### P2. Alarms that nobody hears

**Pattern:** a scheduled job fails or is cancelled, the failure is visible only where nobody looks, and the gap is found weeks later by accident.

**Issues:** #1438 (nightly), #1764 (a sync that uploaded nothing for five months and wrote a 108 GB log), #2160 (a token expired and a public site went stale for 11 months), #2161 (an import stuck for days with no alert), #1136 (a minted DOI whose manifest dispatch failed, nothing retries), #627 (up to 7 days before a missing summary is noticed), #2306, #1122.

**Measured today:**
- Nightly (`nightly-tests.yml`): of the last 30 runs, 2 succeeded (2026-11-09 and 11-10), 5 failed and 23 were cancelled.
  The job has `timeout-minutes: 50` and the last run was cancelled at 50 minutes 16 seconds; the suite it runs takes about 80 minutes (`AGENTS.md`).
  The bot that comments on #1438 fires only on failure, so 23 cancelled nights left no trace.
- D1 backup: 47 consecutive failed runs from 2026-11-27 22:06 to 2026-11-29 20:07 UTC (about 46 hours with no backup), 15 in a row on 2026-11-24, and the most recent run (2026-12-03 18:10 UTC) failed.
  The backup is the recovery timeline (ADR 0004).

**Structural fix (G2 builds it, G1 fixes the nightly):**
one heartbeat ledger.
Every scheduled job (Worker cron, GitHub scheduled workflow, host cron) records its last success; one check compares each with its expected cadence; the weekly report, which already arrives whether or not anything is wrong (ADR 0054), lists every job that is late, and "cancelled" counts as "failed".
A new cron or scheduled workflow is not merged without a ledger entry.
#1967 (weekly ticket digest) and #2160 (credential expiry) become sections of that same report, not new mails.

### P3. An effect is recorded before it is confirmed

**Pattern:** the code writes "done", "present", "has access" or "dispatched" when the request was accepted, not when the effect was read back.

**Issues:** #1934 (S3 accepted a truncated multipart object and git-annex recorded it present; one published dataset was affected), #2600 (a failed git-annex branch push is a warning and the step is marked done), #2196 (an expired invitation stays recorded as access; one person blocked on 322 datasets), #626 (GitHub answers 204 when no workflow listens), #1136, #1040 (zip archives with 0-byte entries marked ready), #1804 (complete while 471 named data files are missing), #1524 (the catalog says private, the bucket says public).

**Structural fix:** a house rule and a helper, "record after read-back".
The write that marks a fact happens only after an independent read of the effect (object size equals key size, the collaborator exists on GitHub, a workflow run exists, each archive entry has its declared size), and every recorded fact has one reconcile sweep that answers present, absent or could-not-check.
Carried by G4 (uploads), G5 (collaborators) and G10 (dispatches, archives, bucket policy).

### P4. An infrastructure error becomes a verdict about the data

**Pattern:** a read fails for a reason that has nothing to do with the dataset, and the code stores a terminal answer about the dataset.
The inverse also occurs: an expected outcome is counted as a failure.

**Issues:** #1507 (S3 or credential failure answers 404 "Version not published"), #1833 (a full disk becomes `maxshield_probe_failed` forever), #2569 (HTTP 404 from storage reported as a screen result), #2588 (one transient read leaves 239 good recordings unkeyed), #1666 (a clean retry clears the failure count), #1623, #632, #2576; inverse: #2705 and #2677 (nothing to process counted as failed), #2669 (not signed in exits 0), #2468.

**Already ruled:** ADR 0051, 0053, 0054, 0067 and 0086 ("unchecked is never clean"), and `.memory/sweeps-fail-open-tri-state-fetch.md`.
The rulings exist per feature; the code has no shared shape for them.

**Structural fix:** one result type at every external read, `present | absent | unavailable(kind)`, with one mapping to HTTP (200, 404, 503) and one rule: `unavailable` never writes a verdict.
In the Python converter the same idea is an exception base class for host conditions that no verdict code may wrap.
Each group adds one class guard: a test that fails when a catch block in a sweep, screen or converter writes a terminal status.
Carried by G3, G6, G8 and G12.

### P5. A truncated or first-page read is reported as the whole

**Issues:** #1873 (`ci sync --all` synced 200 of 1,088 repositories and printed success), #1786 (342 of 607 subjects, from GitHub's truncated tree), #2593 (the validator reads 1,000 rows of `participants.tsv`), #1506 and #1785 (the over-bound manifest path), #2334 (ten of N failures), #867 (hardcoded `main`).

**Structural fix:** one paging helper that returns `{ items, complete }`, call sites that must branch on `complete`, and a fixture at limit plus one in every list test.
Carried by G7 (#1873), G9 (#1786, #867), G4 (#2593) and G3.

### P6. Derived state is never re-armed

**Issues:** #2138 (an availability report from October marks files added in November as unavailable), #1567, #1803 (indexes built from commits that have moved), #2576, #2461, #2692 (an identifier result with no commit), #2592 (a validator result not bound to the candidate commit), #1810, #2535.

**Structural fix:** every derived record stores the input it was derived from (commit, engine, version), and one sweep re-arms on mismatch.
ADR 0093 already says "a verdict belongs to the commit it read" for PR reviews; extend that sentence to availability reports, fidelity stamps, serving indexes, identifier results and validator results.
Carried by G6, G8 and G10.

### P7. Time and versions are compared as text

**Issues:** #1286 and #1359 (an expiry written with JavaScript's ISO format compares greater than SQLite's `datetime('now')` until midnight, so a 10-minute code lives for hours), #1163 (`'1.9.0' > '1.10.0'`), possibly #1765.

**Verified on dev:** `backend/src` has 84 `toISOString()` calls and 798 uses of `datetime('now'`; 13 files convert between the two with an ad hoc `.replace("T", " ")`; I found no shared helper under the obvious names; and newer tables (compute derivatives, quality records) add more `expires_at > datetime('now')` comparisons, so each new writer has to remember the format.
Migrations 0064 and 0084 each fixed one table.

**Structural fix:** one module for SQL time (the write helper and the comparison fragment), one migration that normalizes the remaining columns, and one test that fails when an ISO string is bound into a column that any query compares with `datetime('now')`.
Versions get a derived sort key inside the column budget of ADR 0034.
Carried by G5 (auth tables) and G9 (#1163).

### P8. Hand-kept copies drift

**Issues (21):** #1161, #1222, #300, #2658, #2338, #2470, #2535, #2679, #2681, #2509, #2591, #2568, #2328, #1453, #2493, #2203, #1987, #937, #1247, #2336, #2546.
They range from a license table kept in three places to a recipe-name pattern mirrored by the website, to two visibility predicates and two naming rules.

**Structural fix:** every copy takes one of three forms: generated from one declaration, pinned by digest with a byte-equality test (the pattern PR #2657 used for annex key vectors), or deleted.
Add a copies register (one file listing each intentional copy and the test that pins it); a new copy with no register entry fails review.
Carried mainly by G9; every group applies it to its own copies.

### P9. Tests share one process, one dev Worker and the wall clock

**Issues (13):** #1885, #2332, #2377, #2207, #2431, #2434, #2424, #1798, #1438, #2724, #1349, #2622, #2688.

**Evidence:** a full Tests run schedules up to 29 job instances (counted from `test.yml`); unit-pure runs about 17,000 tests in shared processes with a 5-second default timeout; one timed-out test wedges Miniflare for every test after it (#2434); one unit test reaches real AWS S3 (#2724); one test helper changed the mode of the developer's real `git-annex` binary (#2622); every live-tier job of every PR talks to the single dev Worker, which deploys only from `dev`.

**Structural fix (G1):** a Miniflare instance per test file or a reset on timeout, an injected clock for every timing assertion, fixture ids from a counter, a loopback-only guard and a home-directory guard for the unit tier, shard timings refreshed by CI instead of by hand, and a sharded nightly.

### P10. Unbounded work in one Worker invocation

**Issues:** #1510 (five call sites still read a 43 MB manifest to learn whether it exists), #1509, #1506, #2499, #2498, #1580, #2110, #1827, #2591, #1560, #2334, and #2635 in the cost loop.

**Structural fix:** one constants module for the per-invocation budgets (subrequests, D1 queries, bytes), helpers that page or stream by default, and a HEAD where only presence is asked.
Carried by G3, G10 and G12.

### P11. Owner-gated steps have no queue, and dark flags stay dark

**Issues:** the 18 in the owner bucket, plus about 20 inside groups that end in an owner step (#1743, #1732, #1593, #1829, #1545, #2202, #1515, #1977 and others), plus what the boards hold: 17 held steps on the quick-wins board, O1 to O5 on the publication-queue board, O2 and O5 on the cost board, and the Infisical checkpoints.
Flags that shipped dark and still are: the PR review, the publication review (shadow), the re-pull switches, pipeline dispatch, the iEEG geometry switch.

**Structural fix:** one owner queue across all boards.
Each entry is an exact command or dashboard step, the expected result, a time estimate and a decide-by date; the owner works it in a fixed window; a flag gets a date or its path is deleted; and an issue that waits only on the owner is labeled so it stops counting as engineering backlog.

### P12. Number spaces and hot files race across parallel branches

**Measured today:**
- ADR 0152 is "line noise is Zapline-plus..." on `dev` and "the server publishes a held mirror import..." on `feature/issue-2714-p1-release-on-verdict`.
- Migration 0169 is `compute_pipeline_stamps_rerun` on `dev` and `dataset_quality_records` on the quality-axes epic branch, which is 9 commits ahead of and 225 behind `dev`.
- The OpenNeuro phase branches hold 0177 and 0179 while `dev` ends at 0176.
- Hot files: `src/commands/admin.ts` (10,836 lines), `scripts/zarr/generate_zarr.py` (11,582), `backend/src/routes/data.ts` (2,575), `backend/src/index.ts` (2,072), `backend/wrangler-sccn.toml` (964), plus `shared/openapi.json`, `CHANGELOG.md`, the shard timings files and the ADR index.
- `Fixes #N` does not close an issue when the PR merges into `dev`, so closure is manual and the open count overstates the work.

**Issues:** #2128 (the guard exists only as an issue), #2420.

**Structural fix:** numbers are assigned at the gate, not at branch time.
A migration is renumbered in the epic-to-`dev` PR and a CI guard (#2128) refuses a number at or below the base's highest; ADR numbers are handed out by one counter on a program board; each hot file has one writer at a time; an epic branch merges `dev` daily and lives at most five working days; and every manager appends to one closed-on-dev ledger.
G1 builds the guards; section 5 states the rules.

### P13. A fix lives in another repository that no manager may merge

**Issues:** #1045, #1451, #1453, #1075, #2658, #1155 (the dataset organization's workflow repository, which has no CI and whose edits reach every dataset repository, ADR 0020), #1412 and #1560 (docs and website), #2470 and #2336 (nemar-process), #1214 and #944 (biosigio), #937.

**Structural fix:** a cross-repository lane.
The manager opens the PR, the owner merges it in a fixed weekly window, and the dataset workflow repository gets tests and CI first (#1045) so a change can be proven before the fleet sees it.

### P14. Reviews file follow-ups faster than work closes them

**Measured:** 90 of 331 open issues describe themselves as review findings, deferrals or follow-ups; 175 of 331 carry no label; 257 have no comment.

**Structural fix:** a follow-up budget and routing at birth.
A manager closes at least two issues for each one it files; a finding that repeats a class is appended to that class's tracking issue instead of opening a new one; and every new issue carries a territory label (the group) and, where it applies, a class label (P1 to P13).

## 2. Triage of every open issue

One bucket per issue.

| Bucket | Issues |
| --- | --- |
| G1 ci-foundation: CI and test foundation | 23 |
| G2 reliability-floor: Runtime reliability floor | 10 |
| G3 data-plane: Data plane correctness | 13 |
| G4 deposit-path: Deposit path: upload integrity and CLI honesty | 16 |
| G5 accounts-access: Accounts, access and sign-in | 12 |
| G6 publication-flow: Publication flow and identifier screening | 19 |
| G7 repo-governance: Dataset repository governance and PR review rollout | 12 |
| G8 zarr-truth: Zarr conversion truth and coverage | 23 |
| G9 doi-catalog-license: DOI, catalog fields and license single-sourcing | 21 |
| G10 artifact-integrity: Artifact integrity: manifests, archives, availability and re-pull | 13 |
| G11 ecosystem: Ecosystem read APIs and federation | 11 |
| G12 pipeline-quality: Pipeline run state and quality views | 30 |
| Owned elsewhere (running streams) | 63 |
| Likely fixed or stale: verify and close | 34 |
| Owner decision or owner step | 18 |
| Park | 13 |
| Total | 331 |

"Verify and close" rows give the evidence; the manager of the nearest group, or one verify lane under the lead, reruns the check and closes with the quick-wins wording ("Fixed on dev in PR #X; ships in the next release" where that applies).
"Owner decision" rows give the question; section 6 gives my recommended answer for each.

| Issue | Title | Bucket | Reason |
| --- | --- | --- | --- |
| #283 | [EHN] We need some python interface to download | Verify and close | nemar-py exists and is the download path (#1494 comment of 2026-09-29, #1886 body); confirm subject filtering |
| #300 | Harmonize License creation and badge experience | G9 doi-catalog-license | License file creation and detection gaps; the CLI phase of #1222 |
| #308 | Expand IAM removal test coverage | G1 ci-foundation | Rest after PR #2615: the live GET check with real credentials belongs to the live tier |
| #350 | Retire Zenodo: EZID-only for DOI minting | G9 doi-catalog-license | Retire Zenodo; zenodo.ts is still in the backend |
| #376 | Allow dev build to opt into production backend (per-acc... | Park | Lets a dev build reach production; it weakens the environment fence and nobody has asked since April |
| #427 | Duplicate detection: publish-request list display + pre... | G6 publication-flow | Duplicate request rows and duplicate uploads; held as H2 until the owner defines "duplicate" |
| #440 | Phase 5: Decommission GITHUB_ADMIN_PAT (#432) | Owned elsewhere | Infisical epic (GITHUB_ADMIN_PAT decommission) |
| #448 | Updated OpenNeuro dataset | Verify and close | Upstream re-pull shipped: epic #1046 closed 2026-11-26, releases 0.10.26 and 0.10.27 |
| #520 | Slim metadata.json critical-path: factor out a metadata... | Verify and close | page-bundle.json serves the detail page (PR #628, data.ts:1936); confirm the site no longer reads metadata.json at render |
| #583 | Extend unsigned-first / signed-fallback to buildRedirec... | G3 data-plane | Unsigned-first for redirects; held as D23; re-decide against ADR 0095, likely narrow or close |
| #626 | POST /admin/manifest/dispatch: detect zero-listener dis... | G10 artifact-integrity | GitHub's 204 is reported as dispatched when no workflow listens; held as D24 |
| #627 | Page-bundle: structured 'backfill-needed' signal when s... | Verify and close | PR #2654 (722a741d) logs the backfill line; only a docs note remains |
| #632 | Coverage: replace status=0 with error_kind discriminator | G2 reliability-floor | Coverage probe folds five failure kinds into status 0; held as D22c for the escalation rule |
| #817 | Policy: bare-minimum requirements for dataset submissio... | Verify and close | Submission minimums are enforced (ADR 0026, submission-gate.ts, migration 0068, the block in #1656) |
| #833 | feat: Legacy account import + first-login onboarding ga... | G5 accounts-access | Legacy account import, parked "until the need arises"; #2691 is that need |
| #867 | channel/montage gap: 183 EEG-matching nulls (63 iEEG ov... | G9 doi-catalog-license | 183 EEG datasets with null montage: hardcoded main branch, annexed channels.tsv |
| #885 | Epic: Centralize secret management in self-hosted Infis... | Owned elsewhere | Infisical epic |
| #889 | Phase 2: Cut over Cloudflare Workers (dev then prod) | Owned elsewhere | Infisical epic |
| #890 | Phase 3: Cut over GitHub (hybrid) | Owned elsewhere | Infisical epic |
| #891 | Phase 4: AWS + local dev | Owned elsewhere | Infisical epic |
| #892 | Phase 5: Decommission + harden | Owned elsewhere | Infisical epic |
| #919 | Phase 5b: extend step-function pattern to remaining CLI... | Park | Behavior-preserving refactor; its file map predates the admin tree of 0.10.40; rescope after #2669 |
| #921 | Triage dead exports and SSH-probe duplication in lib/ap... | Verify and close | PR #2659 (29c47bd5) removed the dead exports; the rest is tracked as #2669 and #2661 |
| #937 | Productize the wire contract: @nemar/contract npm pkg +... | G11 ecosystem | @nemar/contract package and website adoption remain (items 1 and 3) |
| #941 | STS per-session ListBucket over-scoping (cross-dataset... | G4 deposit-path | Session policies grant ListBucket with no prefix condition (verified on dev); security first |
| #944 | zarr: streaming reader for EDF/BDF/EEGLAB (convert larg... | G8 zarr-truth | EEGLAB half of the streaming reader (in biosigio) |
| #949 | Derive channel count for MEG/iEEG/EMG, not just EEG | G9 doi-catalog-license | Channel count for MEG, iEEG and EMG; held as H8 (catalog semantics the website shows) |
| #993 | Re-import Step 4c: add upstream drift-detection guard (... | Verify and close | Upstream-moved guard merged in PR #1924 (2026-10-24, epic #1046) |
| #998 | Re-import prepare push blocked by branch-protection rul... | Verify and close | Superseded by ADR 0111 (a re-pull lands by pull request); confirm on004078's content |
| #1014 | Co-author dataset surfacing via ORCID match | Park | Future feature, filed "so it isn't lost"; no dependent work |
| #1016 | Collaborator management: owner attestation/disclaimer +... | G5 accounts-access | Owner attestation on invite and download-only access; product phase after #2196 |
| #1032 | GET /admin/datasets: list datasets by archive/zarr status | G9 doi-catalog-license | Admin list by archive and Zarr status; held as H10 (website contract) |
| #1033 | Archive endpoint scraped: 2,511 redirects in one hour a... | G3 data-plane | Archive endpoint scraped (2,511 redirects in an hour); needs the dimensions of #1034 |
| #1034 | recordAccess: add bot, country, and client dimensions s... | G3 data-plane | Access metrics record what was served, never who asked |
| #1037 | Storage is extremely concentrated: 10 datasets hold 39%... | Park | A measurement, not a task; move the numbers into ADR 0012 and close |
| #1040 | Published zip archives can contain silently hollow (0-b... | G10 artifact-integrity | Zip archives with hollow 0-byte entries are marked ready |
| #1043 | Mirror nemarDatasets issues + comments via GitHub App w... | Park | Feature for a website section; no dependent in the next milestones |
| #1044 | Epic: Partial-availability delivery - never hard-fail,... | G10 artifact-integrity | Epic tracker for partial-availability delivery |
| #1045 | Prevention: the shared archive builder has no tests and... | G10 artifact-integrity | The archive builder is inline JavaScript in a repository with no CI; held as B8 |
| #1056 | Test gaps deferred from the v0.9.7 release review | G1 ci-foundation | Callback-route and other test gaps from the 0.9.7 review; card with #1533 |
| #1057 | Seeded test-user github_username points at a stranger's... | G1 ci-foundation | Seed gives test-user a stranger's real GitHub login (still on dev); use a login NEMAR controls |
| #1058 | Zarr converter walks the whole repository, not the BIDS... | Verify and close | Raw-only discovery (ADR 0027); purge of non-raw stores ran 2026-09-02 (issue comment) |
| #1063 | Data-plane telemetry: S3 access logs, rollup, and a Use... | G3 data-plane | S3 access logs and a User-Agent convention; needs an owner step in AWS |
| #1068 | Zarr fidelity: 12 datasets serve one-channel copies of... | Verify and close | Root cause fixed in biosigio; the two "still wrong" datasets are truly single-channel; rest lives in #1545, #1567, #1806 |
| #1074 | [QUALITY] consolidate json files to top level if possible | Park | Rewrites depositor content; mirrors must stay pure (ADR 0111) and authors own their trees |
| #1075 | [QUALITY]: Add to actions a check that an appropriate C... | G7 repo-governance | CHANGELOG entry check in dataset Actions; held as H3 (runs on every dataset repository) |
| #1077 | GDPR alignment: data subject rights, signup consent, co... | Owner decision | Which GDPR pieces are still wanted (rights requests, signup consent, contributor attestation) now that screening exists? |
| #1122 | Finish the the processing host zarr cutover once the on007808 drain r... | G8 zarr-truth | Follow-on items of the the processing host cutover |
| #1136 | No backstop for version-DOI mints whose manifest dispat... | G10 artifact-integrity | DOI minted, manifest dispatch failed, nothing retries |
| #1138 | Manifest sweep heals via GitHub REST, not repository_di... | G10 artifact-integrity | Manifest sweep heals over the slow REST path; held as D24b |
| #1155 | Dataset owners can exfiltrate org-level GitHub App key... | G7 repo-governance | Org-level App key and AWS keys are reachable from dataset-repo workflows; security first |
| #1161 | Audit: policy constants duplicated across languages wit... | G9 doi-catalog-license | Policy constants duplicated across languages; the audit itself is unverified |
| #1163 | Version columns need a derived sortable column, not str... | G9 doi-catalog-license | bids_version and hed_version are compared as text |
| #1198 | Common schema for per-dataset process reports (publishi... | Park | Later effort by its own text; revisit when a second report schema is designed |
| #1214 | Converter: epoched EEGLAB .set (3-D data) fails with 'M... | G8 zarr-truth | Epoched .set served as continuous (owner chose option 1; in biosigio) |
| #1222 | Epic: SPDX-based license handling across CLI, backend,... | G9 doi-catalog-license | Epic: SPDX-based license handling in CLI, backend and website |
| #1233 | Pilot Octokit for one GitHub client module | Park | Approved pilot with no defect behind it; take it when a GitHub client change is next needed |
| #1234 | Replace manual padEnd tables in the CLI with a table li... | G4 deposit-path | Hand-padded tables to a table library (ADR 0037); optional, last |
| #1240 | MEF3 memory projection still under-predicts peak by abo... | G8 zarr-truth | MEF3 memory projection under-predicts the peak by about 1.3x |
| #1247 | Data-plane metadata.json fails neuroschema conformance... | G9 doi-catalog-license | metadata.json fails neuroschema conformance on five fields; held as D13 |
| #1249 | "Service access required" despite approved + sandbox_co... | Verify and close | Resolved for the user on 2026-09-05 (issue comment); cause fixed in PRs #1257 and #1258 |
| #1259 | Widen --debug failing-step capture beyond the upload flow | G4 deposit-path | Remaining half: HTTP trace in --debug for three fetch paths |
| #1261 | Version DOIs are minted without a DataCurator | G9 doi-catalog-license | Version DOIs are minted without a DataCurator; held as H9 (backfill decision) |
| #1267 | revoke: revoked_iam_pending status cannot be written (m... | G5 accounts-access | revoked_iam_pending cannot be stored (CHECK) and two writers still compute it (verified on dev) |
| #1280 | CI on dev delivers real email to @nemar.org mailboxes a... | Verify and close | DEV_EMAIL_ALLOWLIST is now a secret of exact addresses (wrangler-sccn.toml:854); confirm no seeded address is on it |
| #1286 | Auth tables compare ISO timestamps against datetime('now') | G5 accounts-access | ISO expiry compared with datetime('now'): tokens, codes, ORCID intents (still on dev) |
| #1316 | zod 4 bump is blocked by zod-to-openapi's prototype pat... | G1 ci-foundation | zod 4 is blocked by zod-to-openapi's patch order; one dependency card with #2129 |
| #1320 | OpenNeuro re-import fails: S3 bucket annex-uuid belongs... | Owned elsewhere | OpenNeuro 24-hour epic, step P3 (orphan recovery); ask that manager to list it in P3's acceptance |
| #1322 | auth status --refresh can fail once right after a devic... | Verify and close | Seen once; PR #2628 (9c16b800) fixed the message path; close as not reproducible |
| #1329 | Repeated device logins from one machine accumulate live... | G5 accounts-access | Repeated device logins leave live keys on an owner account |
| #1349 | cli.test.ts copies the developer's real nemar config | G1 ci-foundation | cli.test.ts still builds its config path from HOME (verified on dev); isolate it |
| #1354 | The strict auth rate-limit bucket is shared by every we... | G5 accounts-access | Cookie half of the shared strict rate-limit bucket remains |
| #1357 | Pages/Workers-Assets hosts refuse Python-urllib, and zo... | Owner decision | Add a Cloudflare rule so Python-urllib can read nemar.org and docs.nemar.org, or accept the 403? |
| #1359 | Email codes and ORCID link intents expire a day late (J... | G5 accounts-access | Same defect as #1286 for codes and link intents; fix together and close one as duplicate |
| #1370 | Face HED dataset is not present as well as ds005363 | Owned elsewhere | OpenNeuro 24-hour epic for ds005363; on003645 is the owner's re-pull (see #1810) |
| #1371 | NEMAR and EEGDash | Verify and close | A question, answered 2026-09-14; the gap is tracked in #2693 |
| #1379 | Harden the the processing host self-deploy: one merged commit is code... | G8 zarr-truth | One merged commit is code execution on the conversion host; security first |
| #1396 | Two imported datasets are missing content entirely: on0... | Verify and close | PR #1405 and the closing comment of 2026-09-16; confirm on006159 and on008465 |
| #1406 | Epic: anonymous deposit for double-blind review | G6 publication-flow | Epic tracker for anonymous deposit; only the docs phase remains |
| #1412 | Phase 5: anonymous deposit is documented on docs.nemar.org | G6 publication-flow | Public policy page still says anonymous submission is impossible |
| #1436 | search_datasets: no test invokes the tool, and three fi... | G9 doi-catalog-license | Remaining search filter semantics need two owner answers |
| #1438 | Nightly tests failing on dev | G1 ci-foundation | Nightly is cancelled by its own 50-minute limit on 23 of the last 30 nights (measured); shard it |
| #1451 | Central manifest workflow hardcodes S3_BUCKET=nemar and... | G10 artifact-integrity | Central manifest workflow ignores the s3_bucket input; held as H4 |
| #1453 | Python manifest canary still probes raw.githubuserconte... | G10 artifact-integrity | Python canary still probes unauthenticated; held as H4 |
| #1456 | NEMAR secure access API | G11 ecosystem | How EEGDash authenticates to private datasets; answer with service accounts and a snippet |
| #1465 | The browser compute lane cannot read Zarr data unless i... | G3 data-plane | Zarr host admits only NEMAR origins; assessment is in the comment, nothing built |
| #1476 | Add a docs retrieval command to the CLI (nemar docs / n... | G4 deposit-path | `nemar docs` search; held as H11 because it overlaps `nemar admin docs` |
| #1483 | Zarr converter memory: budget trips on long iEEG, and r... | Verify and close | Fixes shipped in 0.10.6 (PRs #1484 to #1489); re-run tracker #1490 closed 2026-09-25 |
| #1491 | Zip file naming convention | Verify and close | PR #1521 (2026-09-29); archive key is <id>_v<version>.zip (data.ts:2210) |
| #1494 | Downloading git-tracked files through data.nemar.org ta... | Verify and close | PR #1519 edge cache (0.10.8); reporter confirmed 2026-09-29; residue is #1537 and cf-cost |
| #1506 | CLI --http cannot download versions over the manifest.j... | G3 data-plane | CLI --http cannot fetch versions over the manifest bound; walk the per-directory listing |
| #1507 | Data plane answers 404 'Version not published' when S3... | G3 data-plane | S3 or credential failure answers 404 "Version not published" (three sites on dev) |
| #1508 | The hourly D1 backup blocks production queries while it... | G2 reliability-floor | D1 export blocks production queries; candidate single cause of the four burst issues below |
| #1509 | Write a per-directory manifest index at publication so... | G3 data-plane | Per-directory manifest index; re-read against ADR 0150 (index dropped at its gate), likely close |
| #1510 | Cron and admin paths still read a whole manifest into m... | G3 data-plane | Five cron and admin call sites still read a whole manifest (verified on dev) |
| #1513 | manifest.json for nm000281 answers 200 (58 MB) on produ... | Verify and close | ADR 0072 bound applies to every dataset and #1785 shows the 413 in production; one HEAD on nm000281 confirms |
| #1515 | Anonymity sweep reports a blinded Funding entry as nami... | Verify and close | PR #1517 (0.10.8); the owner runs one anonymity sweep for nm000284 to confirm |
| #1516 | Data plane: cache brokered git-tracked files behind the... | Verify and close | PR #1519 delivered the gated cache; the stalls live in #1537 |
| #1518 | Keep only the latest version's archive and stop version... | Verify and close | PR #1521 "keep only the latest version's zip"; confirm with one archive inventory |
| #1524 | Bucket policy drift: 23 private catalog datasets are pu... | G10 artifact-integrity | 23 private datasets were publicly readable in S3 (2026-09-28); security first, re-measure |
| #1533 | Type and test follow-ups from the 0.10.8 release review | G1 ci-foundation | Type and test follow-ups from the 0.10.8 review |
| #1537 | Data plane: attribute the rare 20-65 s stalls in Server... | G3 data-plane | Stalls of 20 to 65 s fall outside every measured phase |
| #1543 | Zarr: adopt biosigio 1.2.10 (case-insensitive channels.... | Verify and close | Converter requires biosigio 1.2.14 (processing host-zarr.sh:307); confirm the schema text and close |
| #1544 | Zarr: header channel count for EEGLAB .set (and the oth... | G8 zarr-truth | Header channel count for .set and four other formats |
| #1545 | Requeue nm000110 (all 686 stores collapsed) and sweep t... | G8 zarr-truth | Requeue nm000110 (686 collapsed stores) and sweep the catalog; runs on the processing host |
| #1560 | Admin news list: return summaries once the website pars... | Park | Blocked on a website parser change; the cost today is a few 50 KB posts |
| #1567 | Fidelity sweep: re-check stores it stamped failed befor... | G8 zarr-truth | Fidelity sweep never re-checks stores it stamped failed before 0.10.10 |
| #1568 | Converter: disk admission and resume for large chunked... | G8 zarr-truth | Disk admission and resume for large chunked objects (draft PR #1641) |
| #1569 | Enrichment keeps an unresolvable IsIdenticalTo DOI | G9 doi-catalog-license | An unresolvable IsIdenticalTo is kept; held as D16b; start after the MeSH epic |
| #1576 | citation-counts-sync: guard against a manifest that zer... | G9 doi-catalog-license | Counts sync applies a manifest that zeroes many datasets in one tick |
| #1580 | Persist the S3 Object Lock continuation token so a resu... | G6 publication-flow | Object Lock continuation token; measure pages and resumes before building |
| #1585 | Compute gateway: Tapis job submission on Expanse, work... | Owned elsewhere | Compute program |
| #1593 | Phase 7: registration | G11 ecosystem | Register the Neurobagel node; the 14-day soak ended about 2026-10-30 |
| #1602 | refactor: split buildNeurobagelArtifacts into stage mod... | Park | Refactor with byte-identical goldens; no defect |
| #1623 | Neurobagel writer: three datasets refused with fetch_fa... | G11 ecosystem | Three datasets refused with fetch_failed on every call |
| #1624 | Neurobagel: 15 federated datasets whose participants ta... | G11 ecosystem | 15 mirrors whose participants table does not join the BIDS index |
| #1626 | Phase 8: Zarr stores carry no subject-level metadata | G8 zarr-truth | Stores carry subject-level metadata; needs a reconversion |
| #1630 | Scrub verify: scan JSON-decoded strings, not only raw b... | G6 publication-flow | Scrub verify misses a hash written with JSON escapes |
| #1656 | Publish request: a min_requirements_failed block is nev... | Verify and close | A blocked-request sweeper exists (publication-sweep.ts, named in #2592); confirm it re-runs the minimums |
| #1666 | Ready callback of a retry or deferral run clears the ty... | G8 zarr-truth | A clean retry callback clears the typed failure count the index still carries |
| #1675 | Identifier screening: follow-ups from the 0.10.15 relea... | G6 publication-flow | Identifier screening follow-ups: about ten refusals with no failing-direction test |
| #1679 | Identifier screen: read BrainVision headers (.vhdr, .vm... | Verify and close | BrainVision reader merged in PR #2381 (publication-queue step A2); confirm on one request |
| #1680 | Identifier screen: allow a birth date coarsened to the... | Owner decision | May a birth date coarsened to the month (01-MMM-yyyy) pass the screen? |
| #1704 | Upload: tracking re-reads every new file through filter... | G4 deposit-path | Tracking re-reads every new file through filter-process |
| #1718 | Limiter: a coarse counter for the whole class of site c... | Owner decision | Add one coarse counter for all site callers? |
| #1726 | Epic: Publication review with the same shape as the pul... | G6 publication-flow | Epic tracker; close with #1732 |
| #1732 | Phase 5: Soak on dev, then release with the flag off in... | G6 publication-flow | Soak phase; the production shadow run (PR #2370) replaced part of it, rewrite the acceptance |
| #1733 | Stored session and device-audit IP hashes are unkeyed S... | G5 accounts-access | Stored session and audit IP hashes are unkeyed SHA-256 |
| #1734 | Decide how long database backups are kept, and whether... | Owner decision | How long are D1 backups kept, and are retired password hashes scrubbed from them? |
| #1736 | Identifier screen: root README, CHANGES, LICENSE and da... | G6 publication-flow | Root README, CHANGES, LICENSE and dataset_description.json are not screened (verified on dev) |
| #1740 | Decide ADR 0096: owner edits of an account's email and... | Owner decision | ADR 0096: does an owner edit of email or GitHub handle end the old holder's keys and sessions? |
| #1741 | Run the two acceptance checks 0.10.16 shipped without:... | Owner decision | Run the two 0.10.16 acceptance checks (real dev upload, chunked sample), or waive them? |
| #1742 | Stable manifest URLs are in production while eegdash-vi... | Owner decision | Stable manifest URLs are live and eegdash-viewer#3 is still open (checked 2026-12-03): what breaks, who follows up? |
| #1743 | Turn on the automated review of dataset pull requests i... | G7 repo-governance | Turn on the pull-request review in production: define the soak, then the flag |
| #1745 | Decide whether the strict rate-limit buckets should fai... | Owner decision | Should the strict rate-limit buckets fail closed while the cache stalls? |
| #1750 | First-party processing: where do products live in git a... | Verify and close | Answered by ADR 0123: derivatives live in their own bucket, never the dataset repository |
| #1751 | First-party processing: how large may a product be befo... | Verify and close | Moot under ADR 0123 (no product in git) |
| #1752 | First-party processing: what is the stable name of the... | Verify and close | Naming is decided in the quality epic (ADR 0146, #2524); close with a pointer |
| #1763 | Harden the pull-request review workflow and prompt like... | G7 repo-governance | Harden the pull-request review workflow and prompt like the publication review's |
| #1764 | processing host QA sync has uploaded nothing since 2026-05-18 (Ac... | Verify and close | Job retired and stopped on the processing host 2026-10-13 (issue comment); delete scripts/processing host-qa-sync.sh and close |
| #1765 | Web: account stuck on "Email not verified" - "Email me... | G5 accounts-access | Web account stuck on "Email not verified" after an email change and change back |
| #1766 | Publication review Phase 2: leftovers and follow-ups | G6 publication-flow | Phase 2 leftovers (the admin exit-code item moves to #2669) |
| #1773 | Publication review Phase 3: leftovers and follow-ups | G6 publication-flow | Phase 3 leftovers: a retry hint that answers 404 after publication |
| #1785 | manifest.json 413: listing_url carries the internal /da... | G3 data-plane | The 413 body's listing_url carries /data/ and answers 404 (verified on dev) |
| #1786 | nm000289 subject_count is 342, counted from GitHub's tr... | G9 doi-catalog-license | subject_count is read from GitHub's truncated tree (342 of 607) |
| #1798 | api-test on dev push runs can hit ECONNRESET while the... | G1 ci-foundation | Remaining: order the push-run live jobs after the dev Worker deploy |
| #1800 | Epic: close the Zarr coverage gaps behind the B2.9 gate | G8 zarr-truth | Epic tracker; phases 2 to 6 are open |
| #1802 | Phase 2: publish typed failures on total failure, and g... | G8 zarr-truth | Publish typed failures on total failure; guard zero discovery |
| #1803 | Phase 3: requeue on source-commit drift | G8 zarr-truth | Requeue on source-commit drift |
| #1804 | Phase 4: availability counts header-named companion files | G8 zarr-truth | Availability must count companion files that headers name |
| #1805 | Phase 5: publish failure codes and reasons per dataset | G8 zarr-truth | Failure codes and reasons per dataset in the API |
| #1806 | Phase 6: close the verification gap for the catalog | G8 zarr-truth | 486 of 815 datasets have no fidelity verdict |
| #1810 | on004362 is stale: OpenNeuro ds004362 1.0.1 (metadata f... | Owner decision | Re-pull on004362 through the importer, or merge the hand-made pull request? |
| #1813 | Epic: content-gated, required NEMAR PR review | G7 repo-governance | Epic tracker for the content-gated, required review |
| #1827 | Neurobagel loader: a cold or mass load cannot finish in... | G11 ecosystem | A cold load cannot finish inside the 900 s budget |
| #1829 | Cloudflare: block POST /subjects, rate limit neurobagel... | G11 ecosystem | Cloudflare rules and a tunnel alert for the node (owner dashboard steps) |
| #1833 | The MaxShield probe turns host read errors into a termi... | G8 zarr-truth | MaxShield probe turns a host read error into a terminal verdict |
| #1839 | Enforce still special-cases five live datasets and sele... | G7 repo-governance | Enforce still special-cases five ids and selects the fixture band (verified on dev) |
| #1861 | Phase 9: the 400-name cut (argue first) | G7 repo-governance | Phase 9, the 400-name cut (argue first) |
| #1862 | Phase 10: small evidence additions (argue first) | G7 repo-governance | Phase 10, small evidence additions (argue first) |
| #1873 | ci sync --all covers only the first page of datasets an... | G7 repo-governance | ci sync --all syncs the first 200 of 1,088 repositories and reports success (verified on dev) |
| #1874 | Fleet CI sync: three empty dataset repositories and twe... | Owner decision | Three empty repositories and twelve rows with no repository: keep, initialize or delete each? |
| #1877 | Upload tracking of a many-small-file MEF3 tree on CephF... | G4 deposit-path | About 1 file/s tracking of many small files on CephFS |
| #1884 | Calibration run online cannot fetch private datasets (n... | G7 repo-governance | Calibration cannot fetch private datasets under the isolated git configuration |
| #1885 | unit-pure flakes on 5 s timeouts of backend tests when... | G1 ci-foundation | Remaining: slow shared test process; isolate per file and re-shard |
| #1886 | Public recording-level query endpoint (GET /recordings)... | G11 ecosystem | Public GET /recordings so EEGDash can use NEMAR as its backend |
| #1888 | Search beyond datasets: events/HED, recordings, subject... | G11 ecosystem | Search beyond datasets; long horizon, cut to the recording slice of #1886 |
| #1889 | Incorporate the EEGDash dataset taxonomy (pathology, ex... | G11 ecosystem | EEGDash taxonomy as coded DOI subjects; after the MeSH mirror |
| #1904 | Import 34 OpenNeuro datasets that EEGDash indexes but N... | Owned elsewhere | OpenNeuro 24-hour epic (#2716); superseded by the audit in #2693 |
| #1934 | Uploads can leave truncated S3 objects that git-annex r... | G4 deposit-path | Truncated S3 objects are recorded as present; check size before trusting the location log |
| #1967 | Weekly digest of open support tickets for admins | G2 reliability-floor | Weekly ticket digest; build as a section of the weekly report (owner picks recipients) |
| #1977 | Read datasets held on an authenticated NEMAR data host | Verify and close | PR #1978 (0.10.26); the owner runs one clone and annex get from the dev data host to confirm |
| #1987 | Fence the data plane's S3_ENDPOINT_URL read like the ad... | G3 data-plane | Two raw S3_ENDPOINT_URL reads remain (s3.ts:52, neurobagel-writer.ts:315) |
| #1993 | Check the import's aws s3 cp server-side copy against u... | Owned elsewhere | OpenNeuro 24-hour epic, step P3 (copy-phase 403); outside PR #2641 is open on the same code |
| #1994 | Re-pull: a stopped execute cannot resume with its plan... | G10 artifact-integrity | A stopped re-pull execute cannot resume with its plan |
| #1995 | GET /admin/repulls/:id/screens intermittently answers a... | G2 reliability-floor | Bare 500 bursts on re-pull admin reads; the first window fits a backup slot |
| #2026 | Phase D5: Compute terms, privacy policy and official re... | Owned elsewhere | Compute program |
| #2040 | Remove the private host alias and the owner's name from... | Owner decision | Scrub the private host alias (350 lines, 65 files): when, and by whom? |
| #2083 | Compute admin read: platform usage over time | Owned elsewhere | Compute program |
| #2084 | Compute admin read: ledger versus scheduler accounting,... | Owned elsewhere | Compute program |
| #2091 | Compute: expose per-dataset compute eligibility on a pu... | Owned elsewhere | Compute program (public read merged in PR #2689; verify and close there) |
| #2092 | Compute: document the job environment (staged data, out... | Owned elsewhere | Compute program |
| #2097 | Compute: per-stage times on the job view | Owned elsewhere | Compute program |
| #2110 | Re-pull lock: retry failed keys with shrinking batches... | G10 artifact-integrity | Re-pull lock failed 208 of 311 keys at batch 100; retry with shrinking batches |
| #2111 | Decide: move the docs and private hosts onto first-part... | Park | Parked by the owner until the provider has run with its first real client |
| #2114 | AWS Open Data FAQ forbids NC licenses and gated access... | Owner decision | AWS Open Data FAQ rules out non-commercial licenses and gated data in the sponsored bucket: what is NEMAR's policy? |
| #2115 | [Question/Feature] Recommended workflow for enriching p... | G7 repo-governance | Depositors hit GH013 when enriching published datasets; document and smooth the PR path |
| #2119 | Compute: persistent observer worker on the always-on ho... | Owned elsewhere | Compute program |
| #2121 | Compute: live-job limits and NEMAR's own queue (design,... | Owned elsewhere | Compute program |
| #2123 | Dataset annex keys with a dotless tail that git-annex r... | Owner decision | Approve the advisor's plan of 2026-11-11 for the 763 dotless annex keys? |
| #2124 | Data host: intermittent HTTP 500 on per-file routes (20... | G2 reliability-floor | Data host 500 windows (21:08 to 21:15, 00:19 to 00:22 UTC) fit the backup's slots |
| #2125 | Pin the annex key parser and its vectors against the ce... | Verify and close | PR #2657 (3906be8e); the rest is #2658 |
| #2128 | Add a guard against migration numbers at or below the h... | G1 ci-foundation | Guard against a migration number at or below the base's highest; needed before parallel epics |
| #2129 | Runtime dependency advisory: zod 3.25.76 (GHSA-mrhx-c7x... | G1 ci-foundation | zod advisory (GHSA-mrhx-c7xc-m3w5) and triage of bun audit |
| #2132 | Search: accept correct=0 to turn off spelling correction | G9 doi-catalog-license | correct=0 on the MCP tool and a docs line remain after PR #2608 |
| #2133 | Columns in the dataset table | G9 doi-catalog-license | Null source and null zarr_status in the dataset table |
| #2138 | Stale availability report for nm000337 (generated 2026-... | G10 artifact-integrity | Availability report is not rebuilt when files are added (nm000337) |
| #2141 | No data-only resume: `dataset push` copies under one 2... | G4 deposit-path | Remaining after PR #2630: push renewal, re-track and re-validate on resume |
| #2145 | Portable compute: workstation runners | Owned elsewhere | Compute program |
| #2160 | Monitor expiring and person-bound credentials used by N... | G2 reliability-floor | Expiring and person-bound credentials have no monitor beyond three GitHub tokens |
| #2161 | Failed import prepare leaves an orphan annex-uuid marke... | Owned elsewhere | OpenNeuro 24-hour epic, step P3 (23 orphan quarantines); ask that manager to list it |
| #2182 | Epic: Publication readiness and expanded binary screening | G6 publication-flow | Epic tracker: screening and decision lanes delivered; #2183 and owner steps remain |
| #2183 | Phase 1: Naming policy and contributor evidence | G6 publication-flow | Naming policy and the contributor evidence packet |
| #2192 | Zarr converter: power_line_frequency_for passes Infinit... | G8 zarr-truth | Infinity passes into the store root attributes |
| #2195 | Index NEMAR datasets on Brainlife (EEG, iEEG and other... | G11 ecosystem | Brainlife indexing; a plan exists and the partner is on board |
| #2196 | Collaborator invitations blocked: expired GitHub invite... | G5 accounts-access | An expired invite stays recorded as access: one collaborator blocked on 322 private datasets |
| #2202 | Verify re-publishing an unpublished dataset end to end... | G6 publication-flow | Prove re-publication after unpublish on nm099999 (owner or staging run) |
| #2203 | List and facets hide private datasets from owners and c... | G9 doi-catalog-license | List and facets use another visibility predicate than search (ADR 0126: design first) |
| #2207 | zarr-source-check stall test is timing-sensitive on CI | G1 ci-foundation | Stall test waits on a real timer; give it an injected clock (one test of #2377) |
| #2212 | Update banner command 'bun update -g nemar-cli' stays o... | G4 deposit-path | Update banner recommends a command that cannot cross a 0.x minor (verified on dev) |
| #2216 | dataset download --zarr: swap data files for .bzx packages | Owned elsewhere | RFC program (.bzx is part of RFC-0001) |
| #2217 | Rename store format tag to biosig-zarr (one-time migrat... | Owned elsewhere | RFC program (owner decision of 2026-11-20: lands with the version 3 writer) |
| #2219 | Upload: 30-minute access token cutoff interrupts slow d... | G4 deposit-path | A 30-minute cutoff in slow uploads; find which token first |
| #2220 | Recommend an electrode coordinate system at iEEG submis... | G12 pipeline-quality | Recommend a coordinate system at iEEG submission; a fix pointer of the metadata axis |
| #2221 | Per-dataset data-qa.json: record what each dataset's me... | Verify and close | Metadata completeness checker delivered in #2526 (closed 2026-11-29) |
| #2235 | iEEG geometry P3b: central workflow and Worker dispatch... | Park | Deferred by ruling 29 of the iEEG geometry plan; needs a new owner switch |
| #2239 | Epic: Request for Comment program (biosig-zarr RFC-0001... | Owned elsewhere | RFC program |
| #2240 | RFC program V1: Measure what RFC-0002 needs | Owned elsewhere | RFC program |
| #2241 | RFC program A2: ADR supersedes parts of ADR 0128 | Owned elsewhere | RFC program |
| #2242 | RFC program A1: ADR adopts the RFC process | Owned elsewhere | RFC program |
| #2243 | RFC program S1: Back-catalog scan and conversion throug... | Owned elsewhere | RFC program |
| #2244 | RFC program R1: nemarOrg/rfcs process and checks | Owned elsewhere | RFC program |
| #2245 | RFC program R3: Weekly report shows the RFC clock | Owned elsewhere | RFC program |
| #2246 | RFC program B1: biosig-zarr initialized | Owned elsewhere | RFC program |
| #2247 | RFC program B2: Spec text moves into biosig-zarr | Owned elsewhere | RFC program |
| #2248 | RFC program R2: docs page /policies/rfcs/ | Owned elsewhere | RFC program |
| #2249 | RFC program B3: docs format page becomes a pointer | Owned elsewhere | RFC program |
| #2250 | RFC program B6: Version 3 text on draft/3.0.0 | Owned elsewhere | RFC program |
| #2251 | RFC program B4: RFC-0001 text, draft PR | Owned elsewhere | RFC program |
| #2252 | RFC program B5: Schemas and first conformance vectors | Owned elsewhere | RFC program |
| #2253 | RFC program N1: RFC-0001 announcement drafts | Owned elsewhere | RFC program |
| #2254 | RFC program V2: RFC-0002 text, draft PR | Owned elsewhere | RFC program |
| #2267 | Monthly newsletter (drafted with the Claude API) | Owner decision | Newsletter is blocked on #2306; keep it open or shelve it? |
| #2281 | Refuse to mint any DOI suffix that is not a dataset suffix | G9 doi-catalog-license | Refuse any DOI suffix that is not a dataset suffix, before EZID is called |
| #2282 | Public listing of dataset DOIs for the doi.nemar.org re... | G9 doi-catalog-license | Public listing of dataset DOIs for the registry |
| #2283 | Record the DOI delegation to nemar-doi in an ADR | G9 doi-catalog-license | ADR for the DOI delegation to nemar-doi |
| #2292 | nm000411: Zarr conversion failed, no requeue | G8 zarr-truth | nm000411 failed conversion and was never requeued |
| #2298 | Invalid JSON in coordsystem.json of nm000104, nm000105,... | Owner decision | Three live datasets publish invalid coordsystem.json: fix by a patch version, or leave? |
| #2301 | Compute terms: re-acceptance of a new terms version | G12 pipeline-quality | Re-acceptance of a new compute terms version |
| #2306 | Anthropic federation exchange for nemar-cli returns 401 | Owner decision | Federation exchange answers 401; the owner reads the console audit event |
| #2315 | backfill-usernames --apply re-sends verification mail | G5 accounts-access | backfill-usernames --apply re-sends verification mail (25 accounts in a dry run) |
| #2328 | Compute terms are published; update copy that says they... | G12 pipeline-quality | Copy still says the compute terms are unpublished |
| #2332 | unit-pure shard 1 fails intermittently on Miniflare D1 | G1 ci-foundation | Miniflare D1 connection resets and hangs in unit-pure shard 1 |
| #2333 | Pipeline coverage history in the observability snapshot | G12 pipeline-quality | Pipeline coverage history in the observability snapshot |
| #2334 | Page the full recordings table in the pipeline drill-down | G12 pipeline-quality | Page the full recordings table in the drill-down |
| #2336 | Progress vectors: progressProblem cases, a live-builder... | G12 pipeline-quality | Progress vectors for the launcher's port of the counting rules |
| #2338 | Export the pipeline recipe-name pattern from the contract | G12 pipeline-quality | Export the recipe-name pattern from the contract |
| #2343 | Converter: write each Zarr group's content digest at co... | G8 zarr-truth | Group content digest at commit; store-embedded, so it rides the engine bump |
| #2344 | Derivative key must change when channel types change | G12 pipeline-quality | Derivative key ignores channel types; do inside floor-then-ica's keying step (#2700) |
| #2349 | Remove the moved-admin-command stubs at 0.12.0 | G4 deposit-path | Remove the 70 moved-command stubs; gated on version 0.12.0 |
| #2377 | Flaky unit-pure timeouts in repull CLI and zarr-source-... | G1 ci-foundation | Same class as #1885: timeouts that move between files |
| #2384 | Quality views: private and admin route mounts | G12 pipeline-quality | Private and admin mounts for quality views |
| #2396 | Quality writer rules: own-member lookup for observed_range | G12 pipeline-quality | A data-keyed lookup reaches Object.prototype |
| #2401 | Data-plane file answers: the handler's exposed headers... | G3 data-plane | The global cors() overwrites the file handler's exposed headers |
| #2403 | Run detail should carry runs_without_index_after for a... | G12 pipeline-quality | Run detail lacks runs_without_index_after |
| #2405 | Local MCP server on top of the Zarr engine | Park | Offered to an outside contributor; no NEMAR manager needed |
| #2407 | Zarr stores: carry the cap model and reference for name... | G8 zarr-truth | Stores lack cap model and reference; rides the engine bump |
| #2415 | Admin quality mount: a run's checkpoint outcomes per re... | G12 pipeline-quality | Admin view of a run's checkpoint outcomes per recording |
| #2420 | CI: skip the production deploy test gate when the relea... | G1 ci-foundation | A release is tested three times and deployed twice; skip the duplicate gate |
| #2422 | Identifier epic leftovers: owner steps after the 0.10.1... | Owner decision | Three owner steps left from the identifier epic (dataset comments, IAM user removal, converter request) |
| #2424 | compute-pipeline-input test: random dataset ids can col... | G1 ci-foundation | Random fixture ids collide; allocate from a counter inside the fixture band |
| #2431 | tapis-client test: body cut-off bound flakes under load | G1 ci-foundation | Byte-count assertion depends on chunk timing; assert the cancel instead |
| #2434 | Miniflare platform proxy refuses or resets connections... | G1 ci-foundation | One timed-out test wedges the shared Miniflare proxy for the tests after it |
| #2461 | Serving indexes are built after the version tag: nemar-... | G12 pipeline-quality | Serving index built after the tag; PR #2464 covers part, verify the rest |
| #2468 | pipeline run --json prints text on a refusal | G12 pipeline-quality | pipeline run --json prints text on a refusal |
| #2469 | Refused dispatches use up attempt numbers | G12 pipeline-quality | Refused dispatches use up attempt numbers (a small decision) |
| #2470 | Re-copy the ica-views fixture with the attestation field | G12 pipeline-quality | Re-copy the ica-views fixture with the attestation field |
| #2474 | Lineage: a license permission recorded under an osf.io... | G6 publication-flow | A license permission stored under an osf.io URL stops matching after resolver 3 |
| #2475 | Transient 500s on admin publish show/screen/start under... | G2 reliability-floor | Three 500 bursts match three backup runs to the minute (measured 2026-12-03) |
| #2493 | Pull-request naming rule: honor an upstream title that... | G7 repo-governance | Pull-request naming rule ignores the owner's upstream-title rule of 2026-11-27 |
| #2498 | Outputs entry allowance does not cover JSON escapes | G12 pipeline-quality | Outputs entry allowance does not cover JSON escapes |
| #2499 | Measure presigning 100,000 outputs in one Worker answer | G12 pipeline-quality | Measure presigning 100,000 outputs in one answer |
| #2509 | Reword the launcher's 1 MiB outputs cap after nemar-pro... | G12 pipeline-quality | Comments still describe the launcher's fixed 1 MiB cap |
| #2524 | Epic: quality axes and quality views | G12 pipeline-quality | Epic: quality axes; its branch is 225 commits behind dev since 2026-11-29 |
| #2527 | Phase 2a: signal axis fields and coverage | G12 pipeline-quality | Phase 2a signal axis (PR #2559 open on the stale epic branch) |
| #2528 | Phase B1: public per-recording quality index | G12 pipeline-quality | Phase B1: public per-recording quality index |
| #2529 | Phase 7: annotation and HED axis | G12 pipeline-quality | Phase 7: annotation and HED axis |
| #2530 | Phase 8: per-axis attainments RFC (outline) | G12 pipeline-quality | Phase 8: attainments RFC outline |
| #2535 | Empty NEUROSCHEMA_TRANSITION_LINES after the 0.7.0 back... | G12 pipeline-quality | Empty the neuroschema transition list once a 0.7.0 backend is in production |
| #2544 | Zarr index: channel-name digest per group for channel c... | G8 zarr-truth | Channel-name digest per group in the index |
| #2546 | Port nemar.sensor-labels.v1 for metadata.labels_1020 | G12 pipeline-quality | Port the sensor-labels inference |
| #2568 | admin dataset publish approve --sandbox help says Zenod... | G9 doi-catalog-license | --sandbox help says Zenodo where the code uses the EZID test shoulder (verified on dev) |
| #2569 | Staging identifier screen returns HTTP 404 on stored EE... | G6 publication-flow | Staging screen reports HTTP 404 on stored recordings as a result, not as a scanner fault |
| #2576 | Pipeline dry run reports live_attempt_exists after the... | G12 pipeline-quality | Dry run reports a live attempt after the job has failed |
| #2584 | nemar-ica starts from the stored nemar-floor result (fl... | Owned elsewhere | Compute program (floor-then-ica) |
| #2588 | One transient read failure leaves a whole run unkeyed (... | G12 pipeline-quality | One transient read failure leaves a 240-recording run unkeyed |
| #2591 | Reconcile per-invocation limit comments: 10,000 subrequ... | G2 reliability-floor | Comments disagree on the per-invocation budget (10,000 subrequests, 1,000 D1 queries) |
| #2592 | Use the final BIDS validator result for the exact publi... | G6 publication-flow | Five consumers read the dispatch run, not the final validator result for the exact commit |
| #2593 | dataset validate: false PARTICIPANT_ID_MISMATCH for dat... | G4 deposit-path | False PARTICIPANT_ID_MISMATCH above 1,000 participants (validator reads 1,000 rows) |
| #2595 | Compare normalized Figshare titles in publication review | G6 publication-flow | Figshare titles with literal <b> markup raise a false name difference |
| #2600 | Upload: a failed git-annex branch push after the S3 cop... | G4 deposit-path | A failed git-annex branch push is a warning and the step is still marked done |
| #2607 | Commands that catch broad errors mislabel a corrupt con... | G4 deposit-path | Broad catches report a corrupt config as a network error |
| #2622 | Test helper chmodTreeWritable follows symlinks and can... | G1 ci-foundation | Outside PR #2709 is open; bring it to merge (cleanup followed symlinks into system binaries) |
| #2633 | Cut nemar-api Cloudflare cost to the included allowances | Owned elsewhere | cf-cost manager loop (paused on the owner's reads) |
| #2634 | Stop writing three log events per nemar-api request | Owned elsewhere | cf-cost manager loop |
| #2635 | Answer a data file request without rescanning the manifest | Owned elsewhere | cf-cost manager loop (ADR 0150 accepted, index dropped at the gate) |
| #2636 | Identify the bulk data.nemar.org client and fix the nm0... | Owned elsewhere | cf-cost manager loop |
| #2638 | Attribute and reduce Workers AI neuron usage | Owned elsewhere | cf-cost manager loop |
| #2651 | Redact secret paths regardless of letter case | Verify and close | Fixed in the 0.10.68 seam PR #2695; both patterns carry the i flag (access-log.ts:40, :49) |
| #2656 | data.nemar.org 503: signed S3 HEAD refused on existing... | Owned elsewhere | cf-cost manager loop (PR #2678 merged; confirm in production, then close) |
| #2658 | Merge per-backend annex key vectors into the shared cen... | G10 artifact-integrity | Merge the 23 per-backend key vectors into the central file |
| #2661 | Upload-urls route has no CLI caller after #2659 | G4 deposit-path | upload-urls route has no caller since PR #2659; remove or document |
| #2666 | Prove or narrow the mutation claims in eight more re-pu... | G1 ci-foundation | Eight re-pull test headers claim mutation coverage nobody measured |
| #2669 | Unauthenticated admin commands exit 0 | G4 deposit-path | Unauthenticated admin commands exit 0 (64 call sites; verified on dev) |
| #2672 | Record per-message queue failures in the error dataset | G2 reliability-floor | Per-message queue failures never reach the error dataset |
| #2677 | Pipeline views count nothing_to_process as failed | Verify and close | Duplicate of #2705, which holds the full proposal |
| #2679 | Share the workerd MD5 test shim | G1 ci-foundation | Two copies of the workerd MD5 test shim |
| #2681 | Compute access refusal copy is written at the call site | G12 pipeline-quality | Compute refusal sentences are written at the call site, not in account-copy.ts |
| #2687 | Reduce nemar-api's per-request CPU floor | Owned elsewhere | cf-cost manager loop |
| #2688 | CI never runs the git-annex unverified-remote gate tests | G1 ci-foundation | CI's git-annex predates the unverified-remote gate, so every gate test skips |
| #2691 | Recover legacy accounts stuck in the ORCID sign-in loop | G5 accounts-access | Approved legacy accounts loop at ORCID sign-in |
| #2692 | Show the screened commit on publication identifier results | G6 publication-flow | Identifier results show a timestamp and no screened commit |
| #2693 | OpenNeuro import gap: 67 in-scope datasets missing from... | Owned elsewhere | OpenNeuro 24-hour epic (#2716) |
| #2698 | GET /datasets intermittently returns HTTP 500 (Failed t... | G2 reliability-floor | First burst (06:18 to 06:24 UTC) sits inside the backup run of 06:16 to 06:23 (measured) |
| #2699 | Floor-then-ica C3: requires, parentForRun, staged floor... | Owned elsewhere | Compute program (floor-then-ica) |
| #2700 | Floor-then-ica C4: keying with the parent and DerivedFr... | Owned elsewhere | Compute program (floor-then-ica) |
| #2701 | Floor-then-ica S1: staging validation and Zapline-plus... | Owned elsewhere | Compute program (floor-then-ica) |
| #2705 | Give nothing_to_process its own pipeline run status and... | G12 pipeline-quality | nothing_to_process needs its own run status |
| #2707 | Find where data.nemar.org 206 range answers spend their... | Owned elsewhere | cf-cost manager loop |
| #2713 | Epic: every OpenNeuro dataset public within 24 hours | Owned elsewhere | OpenNeuro 24-hour epic |
| #2714 | Phase 1: publish a held import when its verdict arrives | Owned elsewhere | OpenNeuro 24-hour epic |
| #2715 | Phase 2: fix then publish, and auto-acknowledge mirrors | Owned elsewhere | OpenNeuro 24-hour epic |
| #2716 | Phase 3: uncapped import pace and quarantine recovery | Owned elsewhere | OpenNeuro 24-hour epic |
| #2717 | Phase 4: time-to-publish and availability metrics | Owned elsewhere | OpenNeuro 24-hour epic |
| #2718 | Phase 5: observability dashboard and website | Owned elsewhere | OpenNeuro 24-hour epic |
| #2719 | Phase 7: release and start the uncapped import | Owned elsewhere | OpenNeuro 24-hour epic |
| #2720 | All of OpenNeuro: FIF and NIfTI readers and a defacing... | Owned elsewhere | OpenNeuro 24-hour epic |
| #2721 | Phase 6: FIF, NIfTI and MEF3 identifier readers | Owned elsewhere | OpenNeuro 24-hour epic |
| #2724 | import-finalize-gate test reaches real AWS S3 | G1 ci-foundation | A unit test sends a request to real AWS S3; add a loopback-only guard to the tier |
| #2730 | MeSH validation strips valid MeSH tags when NLM is unre... | Owned elsewhere | MeSH mirror epic |
| #2731 | Epic: local MeSH mirror in D1 | Owned elsewhere | MeSH mirror epic |

### Handoffs to running streams

These are in the "owned elsewhere" bucket, but the stream's own plan does not name them yet, so its manager should be told:

- **OpenNeuro 24-hour epic:** #2161, #1320, #1993, #1370 (the ds005363 half), #1904 and #2693 belong in step P3's acceptance (quarantine recovery by cause) or in the release step; outside PR #2641 touches the same copy-phase code.
- **RFC program:** #2216 and #2217, and the store-embedded items of G8's second wave (#1626, #2343, #2407, #2544) as intake for format version 3.
- **Infisical epic:** #2160 (credential expiry) overlaps its hardening phase, and the IAM user removal in #2422 belongs in its AWS phase.
- **Compute program:** all of G12, if the owner agrees (Q2), and #2091, which PR #2689 appears to have delivered.

## 3. Groups

Twelve groups, each a candidate epic for one manager running `project:manager-loop` with `project:epic-dev`.
Groups are cut by file territory first and by theme second, because two managers in the same files cost more than two themes under one manager.
Sizes are calibrated on the quick-wins loop (about 60 steps merged in under a day with six implementer slots): "manager days" assume three slots and exclude every wait on the owner, on another repository or on a soak.
Security-first cards are marked; they go first in their group and get an advisor consult before the fix.

### G1. CI and test foundation (`ci-foundation`)

- **Goal:** a red check means a defect and a green one means the code ran, for every manager that follows.
- **Issues (23):** #308, #1056, #1057, #1316, #1349, #1438, #1533, #1798, #1885, #2128, #2129, #2207, #2332, #2377, #2420, #2424, #2431, #2434, #2622, #2666, #2679, #2688, #2724.
- **Meta fix it carries:** P9 (test isolation), P12 (the migration-number guard and CI-refreshed shard timings), and the nightly half of P2.
- **Depends on:** nothing.
  Every other group depends on its guards, so it starts first and merges its guards to `dev` before any other new epic reaches the `dev` gate.
- **Risk:** workflow changes reach every stream at once, so they land in small PRs with the tier-routing test green; the seed change for #1057 touches dev D1, which holds real users, so it goes through the seeding path only; the zod bump (#2129, #1316) touches every shared contract and runs alone, last; more shards mean more sign-in mail, so check the 5-per-hour budget of the passwordless test.
- **Size:** about 14 steps, 2 to 3 manager days, plus the dependency card on its own.
- **Files and areas:** `.github/workflows/test.yml`, `nightly-tests.yml`, `deploy-backend.yml`; `test/helpers/`, `backend/test/helpers/`; `test/timings.json`, `test/scrub/timings.json`; `scripts/ci/`; `test/cli.test.ts`; `scripts/seed-dev-db.sql`, `scripts/setup-test-users.ts`; `package.json` and `backend/package.json` for the dependency card.
- **First cards:** a ranked table of the tests that failed without a related diff in the last 30 days; the three guards (migration number #2128, loopback only #2724, home directory #1349); the sharded nightly with an alert on cancel (#1438); Miniflare isolation (#2434, #2332, #1885, #2377); the second git-annex leg (#2688); outside PR #2709 to merge (#2622).
- **Security first:** #1057 (invitations go to a stranger's account), #2129.

### G2. Runtime reliability floor (`reliability-floor`)

- **Goal:** a transient backend condition reads as latency or a 503 with `Retry-After`, never as a bare 500, and every scheduled job that stops is reported within a day.
- **Issues (10):** #632, #1508, #1967, #1995, #2124, #2160, #2475, #2591, #2672, #2698.
- **Meta fix it carries:** P1 (the D1 export) and P2 (the heartbeat ledger).
- **Depends on:** the owner's answer to Q3 for the backup change; the error record from PR #2668 as its measuring tool.
  G3 and G11 depend on its 503 convention.
- **Risk:** the wrapper sits under every route, so it stays one file at the binding with an advisor consult on retrying writes; the backup is the recovery timeline (ADR 0004), so the change must not shorten what can be recovered; the backup workflow lives in another repository and only the owner merges there; a new weekly-report section mails admins, and admin mail is production-only.
- **Size:** about 9 steps, 2 manager days of agent work; the backup change waits on the owner.
- **Files and areas:** `backend/src/index.ts` (entry and `onError` only), a new D1 wrapper module, `backend/src/services/email-outbox.ts`, the coverage probe, the weekly report services, `scripts/ci/probe-github-token.ts`, ADR 0004, and `nemarOrg/nemar-db-backup`.
- **First cards:** read the error record for the windows in P1's table and confirm or refute it; draft the ADR 0004 amendment; the wrapper and the 503 mapping; the heartbeat ledger and its weekly-report section; credential expiry as a ledger source (#2160).

### G3. Data plane correctness (`data-plane`)

- **Goal:** the data host tells absence from failure, never reads a manifest whole outside the request path, and gives every client a way to enumerate any version.
- **Issues (13):** #583, #1033, #1034, #1063, #1465, #1506, #1507, #1509, #1510, #1537, #1785, #1987, #2401.
- **Meta fix it carries:** P4 (three answers for every storage read), P10 (budgets), P5 (the over-bound manifest path).
- **Depends on:** the cost loop finishing, because it works in the same files; the simplest arrangement is that the cost loop's manager takes G3 as its next wave.
  G2's 503 convention.
- **Risk:** these routes are a public contract read by the website, EEGDash, nemar-py and nemar-citations, and a 404 that becomes a 503 changes client behavior, so it ships with a notice (see R4); the edge cache serves stale headers for 300 seconds and is keyed by URL (ADR 0066, ADR 0072); redirects for anonymous deposits must not leak (ADR 0065), which is why #583 was held.
- **Size:** about 10 steps, 2 manager days.
- **Files and areas:** `backend/src/routes/data.ts`, `zarr-data.ts`; `backend/src/services/s3.ts`, `manifest-source.ts`, `manifest-queries.ts`, `manifest-sweep.ts`, `access-metrics.ts`, `doctor/checks/missing-manifest.ts`; `backend/src/routes/admin/datasets-lifecycle.ts`; `src/lib/http-download.ts`.

### G4. Deposit path: upload integrity and CLI honesty (`deposit-path`)

- **Goal:** an upload that says "complete" is complete on S3 and on GitHub, a resumed upload repeats only what is missing, and a CLI command's exit code tells a script the truth.
- **Issues (16):** #941, #1234, #1259, #1476, #1704, #1877, #1934, #2141, #2212, #2219, #2349, #2593, #2600, #2607, #2661, #2669.
- **Meta fix it carries:** P3 (record after read-back, starting with object size against key size) and the inverse half of P4 (exit codes).
- **Depends on:** G1's second git-annex leg and loopback guard; owner canaries for anything that writes to a real bucket, because agents cannot run those (`.memory/classifier-denies-real-bucket-writes.md`).
- **Risk:** #1934 is silent corruption in a published dataset's object, so the detection ships before the performance work; a tighter STS policy (#941) can break every upload and download, so it is proven on dev with the fleet end-to-end test before production; git-annex behavior differs across the two versions in use; outside contributors have open PRs in these files.
- **Size:** about 14 steps, 3 to 4 manager days, two owner canaries.
- **Files and areas:** `src/lib/upload/`, `src/lib/git-annex/`, `src/commands/dataset.ts`, `src/lib/update-check.ts`, `src/lib/admin-command.ts` and the `requireAuth` helper in `src/commands/admin.ts`; `backend/src/services/sts.ts`, `backend/src/routes/datasets/upload.ts`.
- **Security first:** #941, #1934.

### G5. Accounts, access and sign-in (`accounts-access`)

- **Goal:** nobody is locked out of an account or a dataset they are entitled to, and every expiry and grant means what it says.
- **Issues (12):** #833, #1016, #1267, #1286, #1329, #1354, #1359, #1733, #1765, #2196, #2315, #2691.
- **Meta fix it carries:** P7 (the SQL time module and the normalizing migration) and P3 for collaborators (a grant is recorded when GitHub confirms it, with a reconcile sweep).
- **Depends on:** owner answers Q10 to Q12 and the decisions #1740, #1745 and #1718; the website repository for the cookie half of #1354 and for #1765.
- **Risk:** every change to revocation must keep the cascade and the caller counts in the docblocks (hard rule); dev D1 holds about 609 real addresses, and #2315 is exactly a command that mails them by accident; ORCID has no usable sandbox, so tests use the local stand-in; widening the `users` status CHECK would rebuild the table that holds real people, so prefer a separate column (Q12).
- **Size:** about 11 steps, 3 manager days, one owner-run production repair for #2196.
- **Files and areas:** `backend/src/routes/auth*.ts`, `routes/admin/users.ts`, the collaborator and invite routes, `backend/src/services/auth-code.ts`, `web-session.ts`, `github/collaborators.ts`, `backend/src/middleware/auth.ts`, `rateLimit.ts`; migrations; `src/commands/auth.ts`.
- **Security first:** #1733, #1329, and the three decisions above.

### G6. Publication flow and identifier screening (`publication-flow`)

- **Goal:** a publication request has one verdict bound to one commit, the screen reads every file a person can read, and a fixed dataset moves without an administrator noticing by hand.
- **Issues (19):** #427, #1406, #1412, #1580, #1630, #1675, #1726, #1732, #1736, #1766, #1773, #2182, #2183, #2202, #2474, #2569, #2592, #2595, #2692.
- **Meta fix it carries:** P6 (every result names the commit it read) and P4 (a scanner fault is not a finding).
- **Depends on:** the OpenNeuro 24-hour epic being on `dev`, because it rewrites the approve path and adds readers in the same files; the publication-queue owner steps (O1 to O5, calibration); owner answers Q14 and Q15.
- **Risk:** publication mints DOIs that cannot be withdrawn and locks objects; the standing anonymous deposit `nm099998` must never be published with a name (ADR 0065); widening the screen (#1736) will raise findings across the published catalog, which may only be reported, never repaired (ADR 0088); auto-deny mail reaches depositors.
- **Size:** about 14 steps, 3 to 4 manager days, plus the owner's calibration.
- **Files and areas:** `backend/src/services/publication-*.ts`, `submission-gate.ts`, `routes/datasets/publication.ts`, `routes/callbacks/identifier-screen.ts`; `shared/identifier-scan.ts`, `shared/name-follows-upstream.ts`, `shared/license-permission.ts`; `scripts/identifier-fleet-lib.ts`, `scripts/scrub/`; `src/commands/admin-publish-*.ts`; the docs repository for #1412.
- **Security first:** #1736, #1630.

### G7. Dataset repository governance and PR review rollout (`repo-governance`)

- **Goal:** a dataset repository cannot leak an organization credential, the fleet tools act on the whole fleet, and the PR review is on in production as a required check.
- **Issues (12):** #1075, #1155, #1743, #1763, #1813, #1839, #1861, #1862, #1873, #1884, #2115, #2493.
- **Meta fix it carries:** P13 (the cross-repository lane, starting with tests and CI for the dataset workflow repository), P11 (a dated flag), P5 (#1873).
- **Depends on:** the Infisical epic's GitHub phase for the credential split of #1155; the owner's calibration of the review model; owner answer Q8 and Q9.
  G10 builds on the CI that this group adds to the workflow repository.
- **Risk:** a workflow edit reaches every dataset repository at once (ADR 0020), and that organization is shared by dev and production; rotating the App key is a production secret operation; a required check can block every open dataset PR (86 to 130 were open in October); model spend has a daily cap.
- **Size:** about 11 steps, 3 manager days of agent work; calendar time is set by the credential split and the soak, one to two weeks.
- **Files and areas:** `.github/dataset-workflows/`, `scripts/ci/pr-review*.ts`, `backend/src/services/github/workflows.ts` (the shim templates, which still reference the App key on dev), `branch-protection.ts`, `backend/src/routes/admin/fleet.ts`, `backend/src/constants.ts`, `shared/naming-rule.ts`, the `ci` commands in `src/commands/admin.ts`, and `nemarDatasets/.github`.
- **Security first:** #1155 (start its design card in R1, under the lead, because most of the fix is owner work that takes calendar time), #1763.
- **Note:** #2493 here and #2595 in G6 need one shared title normalizer; G6 writes it and G7 uses it.

### G8. Zarr conversion truth and coverage (`zarr-truth`)

- **Goal:** every served store has a verdict, every failure has a public reason, a host problem is never recorded as a property of a recording, and the catalog is reconverted once, not once per fix.
- **Issues (23):** #944, #1122, #1214, #1240, #1379, #1544, #1545, #1567, #1568, #1626, #1666, #1800, #1802, #1803, #1804, #1805, #1806, #1833, #2192, #2292, #2343, #2407, #2544.
- **Meta fix it carries:** P4 and P6 for the converter, and its own rule: every change that alters stored bytes or store-embedded metadata rides one engine bump.
  #1626, #2343, #2407, #2544, #1214, #944 and #1544 each imply a catalog-wide reconversion if shipped alone.
- **Depends on:** nothing for wave 1 (failure truth, requeue, sweeps, host hardening: #1833, #1666, #1802, #1803, #1805, #1567, #1806, #2192, #2292, #1379).
  Wave 2 (the engine bump) waits for RFC-0001 to close, because ADR 0128 forbids patching embedded store metadata and the RFC proposes format version 3.
  Reader changes land in biosigio first.
- **Risk:** the processing host is a shared production host that pulls `main` hourly and runs the new code one run late; a reconversion of about 900 datasets is days of compute and restamps public stores; `generate_zarr.py` is one 11,582-line file, so one writer at a time inside the group.
- **Size:** wave 1 about 10 steps, 2 to 3 manager days; wave 2 about 9 steps plus the reconversion.
- **Files and areas:** `scripts/zarr/` (Python, its own CI job), `backend/src/routes/callbacks/zarr-ready.ts`, `backend/src/services/zarr-fidelity-sweep.ts`, `availability-report.ts`, `shared/zarr-index.schema.json`, and the biosigio repository.
- **Security first:** #1379.

### G9. DOI, catalog fields and license single-sourcing (`doi-catalog-license`)

- **Goal:** one declaration each for what a DOI is, what a catalog field means and what a license is, with every consumer generated from it or pinned to it.
- **Issues (21):** #300, #350, #867, #949, #1032, #1161, #1163, #1222, #1247, #1261, #1436, #1569, #1576, #1786, #2132, #2133, #2203, #2281, #2282, #2283, #2568.
- **Meta fix it carries:** P8 (the copies register), P7 for versions, P5 (#1786, #867).
- **Depends on:** the MeSH mirror epic being released (same enrichment code and migrations) for everything except the DOI boundary; the answers in Q18 for the held steps; the answer to #2114 before the license tiers are fixed.
- **Risk:** EZID is the registrar and a minted DOI cannot be withdrawn; `metadata.json` is a public contract; `datasets` is under a column budget (ADR 0034); a visibility change on list and facets can leak private rows through a shared cache (ADR 0126), and the vector visibility switch is the owner's; a change to the MCP tool surface can break the Open Science Assistant's NEMAR prompt.
- **Size:** three epics in sequence under one manager.
  9a, the DOI boundary (#2281, #2282, #2283, #350, #2568, #1261): about 6 steps, 1 to 2 days.
  9b, catalog fields (#1163, #949, #867, #1786, #2133, #1247, #1576, #2203, #1032, #1436, #2132, #1569): about 10 steps, 3 days.
  9c, SPDX (#1222, #300, #1161): three phases across the CLI, the backend and the website, about a week.
- **Files and areas:** `backend/src/services/doi.ts`, `datacite.ts`, `zenodo.ts`, `routes/callbacks/version-doi.ts`; `routes/datasets/catalog.ts`, `dataset-filters.ts`, `dataset-metadata-columns.ts`, `data-router.ts`; `shared/license*.ts`, `src/lib/license.ts`, `backend/src/lib/license.ts`; `backend/src/mcp/tools/search-datasets.ts`; migrations; the website and neuroschema repositories.

### G10. Artifact integrity: manifests, archives, availability and re-pull (`artifact-integrity`)

- **Goal:** every artifact NEMAR derives from a dataset (manifest, zip, availability report, bucket policy entry, re-pull lock) is either present and whole or known to be missing, with a retry that someone would notice failing.
- **Issues (13):** #626, #1040, #1044, #1045, #1136, #1138, #1451, #1453, #1524, #1994, #2110, #2138, #2658.
- **Meta fix it carries:** P3 as a dispatch ledger (every dispatch records the callback it expects and a deadline; a sweep re-dispatches or reports), P6 (reports are rebuilt when their input moves), P13.
- **Depends on:** the OpenNeuro 24-hour epic released; G9a merged (shared files `central-manifest.ts` and `version-doi.ts`); G7's CI in the workflow repository; G2's ledger pattern.
- **Risk:** a bucket policy edit changes public exposure, and the policy has a 20 KB ceiling with more than a hundred exclusions, so measure before any write; object locks cannot be undone; a re-pull merge mints a version DOI, so the owner's switches stay off and are never added to the Wrangler file; archive rebuilds cost storage (ADR 0012).
- **Size:** about 10 steps, 3 manager days, plus cross-repository windows.
- **Files and areas:** `backend/src/services/github/dispatch.ts`, `manifest-sweep.ts`, `central-manifest.ts`, `availability-report.ts`, `bucket-policy.ts`, the re-pull routes and `src/lib` re-pull modules, the S3 lock route; `nemarDatasets/.github` (`generate-manifest.yml`, `emit_manifest.py`, the archive builder).
- **Security first:** #1524.

### G11. Ecosystem read APIs and federation (`ecosystem`)

- **Goal:** one outside consumer (EEGDash) can use NEMAR as its backend for recording-level reads, and the Neurobagel node is registered and stays healthy.
- **Issues (11):** #937, #1456, #1593, #1623, #1624, #1827, #1829, #1886, #1888, #1889, #2195.
- **Meta fix it carries:** P8 across repositories (the published contract, #937).
- **Depends on:** the owner's pick (Q17); the cost loop's budget, because a recording-level query is new D1 and CPU load; G3's status conventions.
- **Risk:** a new public API is permanent; private datasets must never appear (`.memory/whole-row-select-defeats-field-withholding.md`); the Neurobagel node runs on a shared host under hard limits (ADR 0082) and registration involves a partner.
- **Size:** one feature epic of about 8 phases (a week) and a Neurobagel close-out of 5 steps, most of them owner steps.
- **Files and areas:** a new recordings route and its contract in `shared/contract/`, `backend/src/mcp/`, `shared/neurobagel/`, `backend/src/services/neurobagel-writer.ts`, host scripts, the website and docs repositories.

### G12. Pipeline run state and quality views (`pipeline-quality`)

- **Goal:** a pipeline run's state is true at every read, and the quality-axes epic is finished or rebuilt on current `dev`.
- **Issues (30):** #2220, #2301, #2328, #2333, #2334, #2336, #2338, #2344, #2384, #2396, #2403, #2415, #2461, #2468, #2469, #2470, #2498, #2499, #2509, #2524, #2527, #2528, #2529, #2530, #2535, #2546, #2576, #2588, #2681, #2705.
- **Meta fix it carries:** P4 (#2588, #2576, #2705), P8 (#2338, #2336, #2470, #2509, #2681, #2328, #2535).
- **Depends on:** the compute program, which owns the neighboring files; I recommend its driver runs this group as a small-card lane, as the quick-wins loop ran compute cards as lane F, not a new independent manager (Q2).
  #2344 belongs inside the floor-then-ica keying step (#2700).
- **Risk:** the compute switches are the owner's; a derivative key change (ADR 0123) orphans stored derivatives; the epic branch is 225 commits behind `dev` and its migration 0169 collides with one already applied, so the first card is a rebase with a renumber, or a rebuild.
- **Size:** about 20 small cards (3 manager days) and the epic's remaining phases across three repositories (one to two weeks).
- **Files and areas:** `backend/src/services/compute-*.ts`, `quality-*.ts`, `routes/admin/compute-pipeline.ts`, `shared/contract/compute-*.ts`, `shared/metadata-quality/`, `test/fixtures/quality/`; nemar-process, neuroschema, the website.

## 4. Milestones

**The version labels in this section are superseded by section 7:** every milestone below ships as 0.10.x patches, 0.11.0 belongs to the multi-backend work (#2737), and no 0.12.0 release is planned.
The milestone names R0 to R6, their content, order and gates stand.

Version numbers are labels for planning.
CI owns the real numbers (ADR 0016), and other streams release in between.

| Milestone | Indicative versions | What lands | Starts when | Done when |
| --- | --- | --- | --- | --- |
| R0 Close-out | 0.10.69 | No new manager. The release already on `dev`; the verify-and-close sweep (34 issues); the owner bucket answered; labels; the program board | now | the open count is true, and Q1, Q2 and Q5 to Q7 are answered |
| R1 Foundation | 0.10.70 to 0.10.72 | G1, G2, G8 wave 1; the design card for #1155 | the program board exists | G1's guards are on `dev`; the nightly is green three nights running; the D1 decision is made and the wrapper is in production |
| R2 Honest deposits and accounts | 0.10.73 to 0.10.76 | G4, G5 | G1's guards on `dev`; Q10 to Q12 answered | #1934, #2196, #2691 and #941 are fixed in production |
| R3 Review and governance | 0.10.77 to 0.10.80 | G6, G7 | the OpenNeuro 24-hour epic is released; the owner window exists | results are commit-bound; #1155 is closed; the PR review flag has its date or is on |
| R4 Serving and records | 0.11.0 | G3, G9a, then G10 | the cost loop is closed; R1's 503 convention is in production | one client notice covers every public-contract change |
| R5 Catalog and ecosystem | 0.11.x | G9b, G9c, G11, G8 wave 2 | the MeSH mirror is released; RFC-0001 has closed (for wave 2); Q17 answered | the copies register is complete; the catalog is reconverted once |
| R6 Removals | 0.12.0 | #2349, the unused upload-urls route (#2661), Zenodo wording | the owner's date | the changelog lists every removed path |
| Continuous | rides any release | G12, under the compute driver | Q2 answered | the quality-axes epic is merged or rebuilt |

The OpenNeuro 24-hour epic, the MeSH mirror, floor-then-ica, the cost loop and the RFC program release on their own schedule; R1 and R2 are placed so that nothing in them touches their files.

Rough calendar, set by gates and not by agent time:
R0 two days;
R1 about a week (three green nights, the owner's backup decision);
R2 about a week (two owner canaries, one production repair);
R3 two weeks (the credential split and the soak);
R4 one to two weeks;
R5 at least three weeks (the RFC window and the reconversion).
That is eight to ten weeks to drain the 203 grouped issues, and only if the follow-up budget of P14 brings the inflow of about 50 issues a week down.

### Why this order

1. **Foundation first.**
   Every later group pays for flaky shards with reruns, for a dead nightly with no backstop behind the release train, and for 500 bursts with false alarms during verification.
   The number guards have to exist before four epics race for the same migration and ADR numbers; two collisions exist today with only three.
2. **Deposits and accounts second.**
   These are the defects that hurt a named person now: a published dataset held a truncated object, one collaborator is blocked on 322 datasets, legacy account holders cannot sign in.
   Their files (the CLI, `sts.ts`, the auth routes) are the ones no running stream touches.
3. **Review and governance third.**
   G6 cannot start before the 24-hour epic lands, G7 needs calendar time for a credential split and a soak, and both need the owner window to exist.
4. **Serving and records fourth, under a minor version.**
   G3 waits for the cost loop and G9b for the MeSH mirror.
   Their changes alter what clients see (a 503 where a 404 was, new `metadata.json` conformance, list visibility, a DOI listing), so they ship together with one notice to the website, EEGDash, nemar-py, nemar-citations and the Open Science Assistant.
5. **Ecosystem last.**
   A recordings API and a single reconversion are worth building on a floor that already tells the truth.

### What can run in parallel

| Pair | Safe together | Why, or the rule that makes it safe |
| --- | --- | --- |
| G1 with any group | yes | no other manager edits `test.yml` or the shard timings while G1 runs |
| G2 with G1, G8 | yes | G2 edits only the entry wrapper and `onError` in `index.ts`; a change to `scheduled()` takes the hot-file token |
| G8 with any TypeScript group | yes | Python files and its own CI job; one writer at a time for `generate_zarr.py` inside the group |
| G4 with G5 | yes | the CLI and `sts.ts` against the auth and collaborator routes |
| G6 with G7 | mostly | serialize cards that touch `.github/dataset-workflows/` and the title normalizer |
| G6 with the 24-hour epic | no | same orchestrator, screen and approve path |
| G3 with the cost loop | no | same files; give both to one manager |
| G9b with the MeSH mirror | no | same enrichment code and migrations |
| G9a with G10 | no | `central-manifest.ts` and `version-doi.ts`; run 9a first |
| G7 with G10 | in sequence | both change the dataset workflow repository; G7 adds its CI first |
| G12 with floor-then-ica | no | same compute services; one driver |

### Capacity, and why three

- **CI concurrency.**
  A full Tests run schedules up to 29 job instances.
  The organization is on GitHub's Free plan, whose published limit is 20 concurrent standard-runner jobs (confirm in the organization's settings), so one full run already queues behind itself and two simultaneous pushes wait on each other.
  Phase PRs should run the pure tiers only; the live tiers belong to the epic-to-`dev` PR.
- **One dev Worker.**
  Every live-tier job of every PR talks to the same dev Worker and dev D1, and the Worker redeploys on every merge to `dev` (#1798).
  This is the real ceiling: live-tier runs do not parallelize safely.
- **The `dev` train.**
  Each epic merge triggers the version bump, a dev deploy and a rerun of any open release PR, and the release PR's sign-in test may send five mails an hour.
  Two merge windows a day, at least two hours apart, and a release PR opened only after the day's last window.
  One release a day at most.
- **The owner.**
  The quick-wins loop raised at least 6 questions and held 17 steps in a day; the cost loop carries 8 owner steps and at least 5 questions after a day.
  Six streams at that rate is more than one person can answer, so the count of open owner items is the throttle: above ten, managers dispatch only cards that cannot raise a question (verification, tests, class guards).
- **The machine.**
  More than 40 worktrees exist today; each fresh one needs two `bun install` runs; local `workerd` runs exhaust loopback ports (`.memory/local-workerd-port-exhaustion.md`).

**Recommendation.**
Start three new managers now (G1, G2, G8 wave 1) beside the three streams that are running (24-hour epic, MeSH mirror, compute).
Hold the total at six streams and at ten implementer slots across all boards, three per manager and four for G1.
When the 24-hour epic and the MeSH mirror release, their places go to G4 and G5.
Never run more than four of the twelve groups at once.

## 5. Rules for every manager brief, and what to change in the process

### Rules to carry in every brief (beyond `AGENTS.md`)

1. **Territory.**
   The plan pack lists the manager's file globs, and no card edits outside them.
   A hot file (`src/commands/admin.ts`, `backend/src/index.ts`, `backend/wrangler-sccn.toml`, `shared/openapi.json`, `shared/contract/account-copy.ts`, the shard timings, the ADR index, `test.yml`) needs the token from the program board.
2. **Pre-screen first.**
   The first wave reproduces every issue on `origin/dev` and re-measures every stated cause; what is fixed is closed with its evidence.
3. **Fix the class.**
   Every fix card names its problem class (P1 to P13) and ships the class guard, a test or check that fails on the next instance, or says why none is possible.
4. **Three answers, not two.**
   An external read returns present, absent or unavailable.
   Unavailable never writes a verdict, a zero or "clean".
5. **Record after read-back.**
   A step is done when its effect was read, not when its request was accepted.
6. **Whole means whole.**
   A paged read branches on `complete`, and its test has a fixture at limit plus one.
7. **Bounded by default.**
   No whole-manifest read, unpaged list or unbounded loop on a Worker path; the card states its budget.
8. **Time through one helper.**
   Until G5 lands it, write SQLite's format into any column that SQL compares with `datetime('now')`.
9. **No new hand-kept copy.**
   Generate it, pin it by digest, or do not make it; register the ones that stay.
10. **Tests prove the dangerous direction.**
    Real code paths, a revert check against `origin/dev`, a mutation that widens the bound, the entry point not the helper, no wall-clock assertion, no request beyond loopback in the unit tier, no real config directory, fixture ids from the fixture band.
11. **No production or staging commands by implementers.**
    A spawned CLI gets an environment built from nothing.
    The manager's read-only production reads are listed in its plan, and any real write is handed to the owner as an exact command.
12. **Mail and people.**
    Dev D1 holds real addresses, so no card selects users by a generic predicate; a new cron is production-only and registers a heartbeat.
13. **Migrations are numbered at the gate.**
    Before the epic-to-`dev` PR, rebase and renumber so every new migration is above the highest on `dev`; never edit an applied one; a data migration on `users` or on a live dataset's rows gets an advisor.
14. **ADR numbers come from the program board**, and code and cards cite an ADR by its title, not by a number from a plan.
15. **Phase PRs run targeted tests and the quick gates**; the live tiers and the full run belong to the epic-to-`dev` PR; an implementer never waits on a long job.
16. **Reading CI.**
    `gh pr checks` unpiped; "no checks reported" is a failure; check `mergeable` first; one rerun of a flaky check, then an entry in G1's quarantine list; never `[skip ci]` inside a PR that will be squash-merged.
17. **Epic branch hygiene.**
    Merge `dev` in daily; five working days at most; when a branch waits on the owner for more than two days, merge what is done behind its flag and close the branch.
18. **Other repositories.**
    Open the PR, queue it for the owner window, never merge it; never merge into the dataset workflow repository (ADR 0020); a behavior change lists its docs PR on the card.
19. **Security first.**
    A card that touches authorization, credentials, S3 access, anonymity, DOIs, data integrity or concurrency gets an advisor before the fix and goes first in its group.
20. **Follow-up budget.**
    Close two issues for each one filed; append a repeat finding to its class issue; label every new issue with its territory at birth.
21. **Closure.**
    The quick-wins wording, and a line in the shared closed-on-dev ledger that the release review reads.
22. **Machine hygiene.**
    No `git stash`; a scratch directory per step with a working-directory guard; `bun install` at the root and in `backend/` of a fresh worktree; `df` before each dispatch; remove a worktree when its PR merges.

### What I would change in the current process

- **A program board above the managers.**
  One page, owned by the lead, ticked twice a day: territories and hot-file tokens, the ADR counter, the two `dev` windows, the owner queue with decide-by dates, global budgets, the closed-on-dev ledger, and the last tick of every board.
  Managers read it at each tick and write to it only through the lead.
  Today each board is an island, and the collisions in P12 are the result.
- **Epic branches, not direct merges to `dev`.**
  The quick-wins loop merged about 60 PRs straight into `dev`, each with a version bump and a dev deploy.
  At four managers that is several hundred deploys a week; phase PRs into an epic branch and one gated merge per epic keeps the train to two windows a day.
- **The release PR is opened once a day, after the last window**, by the lead, with one seam review of `main...dev`.
- **Plan-pack review checks class guards.**
  Keep at most two review rounds per PR.
  Add one question to the pack review: does each card name its class and its guard?
  This is the cheapest place to stop instance fixes.
- **Defaults at the deadline for three classes** (Q7).
  Every current plan says no question may take a default, which makes the owner the critical path for a test timeout value.
- **One owner window and one owner queue** (Q5), with every owner step written as a command, an expected result and a time.
- **A stalled-stream rule.**
  A board with no tick for three days is reported on the program board.
  The quality-axes branch sat for four days and fell 225 commits behind; the copy of the publication-queue board on `dev` still says "running" with a last tick of 2026-11-25.
- **Labels applied once, from the table in section 2.**
  A territory label per group, `owner-step`, `fixed-on-dev`, `cross-repo`, and a class label where one applies; 175 of 331 open issues carry no label today.
- **Routing.**
  The owner's rule of 2026-12-02 (Opus at medium effort for implementers and reviewers, Opus at the highest effort for the lead, Haiku at maximum effort for mechanical cards) is on the quick-wins board; the cost board still names another model for workers and reviewers and should be brought in line when it resumes.
- **A global agent budget.**
  Per-board daily limits (200 on quick-wins, 100 on the cost loop) add up without anyone choosing the sum; put one daily total on the program board.

## 6. Owner decisions to ask up front

### Program questions

| ID | Needed by | Question | Recommended answer |
| --- | --- | --- | --- |
| Q1 | R0 | Count the cost loop (#2633 family) and the publication-queue pack as owned streams, and give the cost loop's manager G3 when its owner reads are done? | Yes. One manager per file territory. |
| Q2 | R0 | Who owns the quality-axes epic (#2524) and the 30 pipeline and quality follow-ups? | The compute driver, as one small-card lane (G12). Rebase the epic branch this week or rebuild it from `dev`. |
| Q3 | R1 | Replace the export-based D1 backup, which blocks production for about 7 minutes per run? | Yes. Time Travel as the timeline, one export a day at the quietest hour, a retry wrapper and 503 in the Worker. Amend ADR 0004 and decide #1734 in it. |
| Q4 | R1 | The nightly cannot finish inside its 50-minute limit. Shard it, or retire it? | Shard it like `test.yml`, alert on cancel as on failure, close #1438, one bot issue per distinct failure. |
| Q5 | R0 | Will the owner hold fixed windows for other-repository merges, dashboard steps and prepared production commands? | Two 45-minute windows a week and a 15-minute question pass each day. |
| Q6 | R0 | Adopt the program board, numbers at the gate, and hot-file tokens? | Yes; the lead owns the board. |
| Q7 | R0 | May a manager take the recommended default at a question's deadline for: closing a verified-stale issue, a test-only choice, doc wording? | Yes for those three. Never for switches, production writes, DOIs, visibility, policy text or other-repository merges. |
| Q8 | R1 | Approve the credential split for #1155 (a dispatcher credential that can only dispatch to the workflow repository, the AWS cleanup job moved there, then rotate the App key)? | Yes, with the Infisical GitHub phase. It is the most severe open security item. |
| Q9 | R2 | Give each dark flag a decide-by date: PR review, publication auto-deny, Neurobagel registration, re-pull switches, pipeline dispatch? | Register Neurobagel now (the soak ended about 2026-10-30). PR review by the end of R3. Re-pull switches stay off until #1994 and #2110 are fixed, then decide. |
| Q10 | R2 | After the code fix for #2196, will the owner run the prepared batch re-invite for the 322 datasets? | Yes. |
| Q11 | R2 | One migration that normalizes every expiry column to SQLite's format, as migration 0084 did for sessions? | Yes. A live code or link intent may expire up to a day off, once. |
| Q12 | R2 | For #1267, drop the pseudo-status and record a deferred IAM cleanup in its own column? | Yes. Widening the CHECK rebuilds the table that holds real people. |
| Q13 | R1 | One Zarr engine bump for every store-embedded change, aligned with RFC-0001's version 3? | Yes. No store-embedded change ships alone. |
| Q14 | R3 | Widen the identifier screen to root documents (#1736), knowing published datasets will show new findings? | Yes: gate new requests, report only for published datasets (ADR 0088), and count the findings on a fleet scan first. |
| Q15 | R3 | For #427, what is a duplicate? | A re-request reuses the denied row. A duplicate deposit is the same upstream DOI or `IsIdenticalTo`, or a key set that matches a public dataset almost entirely; warn the depositor and flag it for the administrator, never block. |
| Q16 | R4 | Ship the public-contract changes together under a minor version with one client notice? | Yes. |
| Q17 | R5 | Which feature gets a manager? | `GET /recordings` (#1886) only. Cut #1888 to that slice, take #1889 after the MeSH mirror, keep Brainlife (#2195) as an owner-led partner task, park #1043 and #2405. |
| Q18 | R4 | Release the steps the quick-wins loop held? | #949: count per modality in new fields, leave `n_channels` alone. #1261: thread the uploader identity and backfill through the existing refresh route. #1032: yes, admin-only. #1247: fix the producer for three fields, extend the schema for `anonymous` and `data_papers`. #632: error kinds now, escalate after two consecutive permanent kinds. #626 and #1138: heal by dispatch with G10's ledger. #1476: add search to `nemar admin docs` and expose public pages as `nemar docs`. #1075: check that an entry exists, no model. #1569: drop only on the registrar's "no such DOI", never on a timeout. |

### The owner bucket, issue by issue

| Issue | Recommended answer |
| --- | --- |
| #1077 | Keep two pieces as small G5 issues: a data-subject request procedure that covers backups (#1734), and a recorded signup consent. Contributor attestation and identifier linting are covered by the upload attestation, #2183 and the identifier epic. Close the umbrella. |
| #1357 | Add one Cloudflare rule that lets any client read the machine-readable surfaces (`llms.txt`, the Markdown mirrors, `version.json`); accept the 403 elsewhere and document a named User-Agent. |
| #1680 | Accept month precision as a review finding that warns and never gates (the shape of ADR 0090); a full date stays a blocker. Record it as an ADR amendment. |
| #1718 | Yes. One coarse counter is cheap, and the per-visitor buckets rest on a header the website sets. |
| #1734 | Option C: scrub the retired hashes once and state a retention schedule, in the ADR 0004 amendment of Q3. |
| #1740 | Revoke the account's keys and sessions when either field changes, and require the new email to be verified. It is the cascade rule. |
| #1741 | Make the real dev upload G4's acceptance canary, run the chunked sample once, then close. |
| #1742 | Ask EEGDash to merge or close viewer PR 3 by a date. If the viewer works in production today, record that in ADR 0095 and close. |
| #1745 | Fail closed only on routes that send mail or spend money, with a short `Retry-After`. Read the stall log count since 0.10.17 first. |
| #1810 | Re-pull by hand through `nemar admin repull` with the switches off, and close the hand-made PR. It is also the first real exercise of #1994 and #2110. |
| #1874 | Delete the twelve rows with no repository after confirming they hold no S3 objects. Ask the owners of the three empty repositories once, then archive after 30 days. |
| #2040 | One codemod by the lead at the R4 boundary when no epic branch is open; a CI grep guard in G1 stops new occurrences until then. |
| #2114 | Ask AWS in writing. Until the answer: keep accepting non-commercial licenses, add no new gated data to the sponsored bucket, and finish moving private data out. Decide before G9c fixes the license tiers. |
| #2123 | Approve. The plan leaves v1.0.0 untouched; the larger problems it found for on003104 (an incomplete zip, a stale availability report, no keys registered at the S3 remote) go to G10. |
| #2267 | Shelve until #2306 is solved. |
| #2298 | Fix by a patch version through the normal PR flow, owner-run, one dataset first. |
| #2306 | Ten minutes in the console's audit log; then #2267 can be scheduled or closed. |
| #2422 | Remove the IAM user in the Infisical AWS window, post the dataset comments from one template, file the converter request. |

## Appendix: commands behind the measurements

All read-only, run on 2026-12-03 between 14:53 and about 15:40 PST.

- Backup runs: `gh run list --repo nemarOrg/nemar-db-backup --limit 400 --json createdAt,updatedAt,conclusion`.
  Note that the run of 2026-11-27 14:07:23 to 14:13:37 UTC concluded as a failure and still coincides with a burst.
- Nightly: `gh run list --workflow nightly-tests.yml --limit 30 --json createdAt,conclusion`, and `gh run view <id> --json jobs` for the last run (cancelled 10:02:24 to 10:52:40 UTC against `timeout-minutes: 50`).
- Job instances per run: the `jobs` and `strategy.matrix` of `.github/workflows/test.yml` (15 jobs, 29 instances).
- Number collisions: `git ls-tree --name-only <branch> .context/decisions/` and `backend/src/db/migrations/` for `origin/dev`, `origin/feature/issue-2714-p1-release-on-verdict`, `origin/feature/issue-2717-p4-publish-metrics`, `origin/feature/issue-2524-epic-quality-axes`; `git rev-list --count` both ways for the quality-axes branch.
- Issue flow: `gh issue list --state all --search "created:>=2026-10-01" --limit 1500 --json number,state,createdAt,closedAt`.
- Merged PRs that mention an open issue: `gh pr list --state merged --limit 1400 --json number,title,body,mergedAt,baseRefName`, matched against the open numbers.
- "Verified on dev": `git grep` on `origin/dev` for the string each issue names (for example `bun update -g`, `Zenodo sandbox`, `revoked_iam_pending`, `LIVE_DATASETS`, `limit: 1000`, `s3:prefix`, `listing_url`, `getManifest(`, `BIOSIGIO_FLOOR`, `JSON_EXCLUDED`, `secrets.NEMAR_APP_PRIVATE_KEY`).
- Time handling: `git grep -c "\.toISOString()"` and `git grep -c "datetime('now'"` over `backend/src`.
- Not done: no production or staging request, no authenticated NEMAR command, no check of `eegdash` beyond the state of viewer PR 3 (open).

## 7. Revision of 2026-12-03 (evening): version numbers, nemar private, and one milestone per patch

This section supersedes the version labels of section 4 (R4 at 0.11.0, R5 at 0.11.x, R6 at 0.12.0).
The groups, their order and their gates stand.

**The answer in three lines.**
None of this plan's work warrants a minor version: all of it ships as 0.10.x patches.
The "removals" release at 0.12.0 is not a release at all; #2349 keeps the date the changelog promised and waits for whichever minor comes second.
Nemar private should keep 0.11.0, the number it already carries; it is the one change in sight that does warrant a minor, and 0.13 is not needed.

### 7.0 Owner answers recorded on 2026-12-03

- Program questions Q1 to Q5, Q7 to Q9, Q13 and Q17 of section 6 are answered as recommended.
  Q6, Q10 to Q12, Q14 to Q16 and Q18 are still open.
- The D1 backup is replaced: Time Travel plus one daily export with retries, by an amendment of ADR 0004 that also decides #1734.
- A manager may apply a stated default after a posted deadline, never for switches, DOIs, visibility or production writes.
- On the milestones: "We have nemar private also coming ... move it to 0.13, only if the minor bumps are warranted", and then "let's first make sure the minor bumps are warranted".

### 7.1 What nemar private is, where it stands, and the version it claims

See nemarOrg/nemar-private#143 (the 0.11.0 multi-backend vision memo, internal) and the tracking issue #2737 with #2738 to #2746 in the `0.11.0` milestone.
In short: an access-controlled data tier served by a second first-party backend; nemar-cli receives only generic changes, and the CLI's backend resolver, the removal of `--host` and where the API key travels are what make it a minor release.

### 7.2 What warrants a minor bump in this repository

**What the rules say.**
ADR 0016 and the release pipeline page give the mechanics and nothing else: CI numbers every patch, and a person bumps by hand in two cases only, cutting a minor or major (`./scripts/bump-version.sh minor-dev0` on `dev`, then the release PR) or tagging an explicit pre-release.
No rule says when a minor is due, so the criterion has to come from what a minor does and from what past minors were.

**What a minor does.**
- It moves the caret boundary.
  In a 0.x package, `^0.10.69` admits 0.10.70 and refuses 0.11.0, so `bun update -g nemar-cli` does not cross a minor.
  #2212 is that effect in the field: a user followed the update banner and stayed on 0.8.75 while 0.10.25 was current, and the banner still prints that command on `dev` (`src/lib/update-check.ts:183`).
- It reaches installed CLIs only.
  The version is the npm package's; the Worker deploys from `main` at every patch, and no client of `api.nemar.org` or `data.nemar.org` ever reads it.
- It forces nothing.
  What forces an upgrade is `MIN_CLI_VERSION` in `backend/src/middleware/cliVersion.ts` (0.6.4 today).

**What past minors were.**

| Minor | Date | What it marked | Patches in its line |
| --- | --- | --- | --- |
| 0.8.0 | 2026-04-26 | the platform cutover, with the CLI's default API address changed | 76 |
| 0.9.0 | 2026-07-21 | the decomposition of the large source files, behavior-preserving | 17 |
| 0.10.0 | 2026-09-08 | sign-in by the device flow for every user, named keys, account kinds | 69 so far |

What shipped as patches inside 0.10: a 413 on over-bound manifests (0.10.7), the removal of password sign-in and stable manifest addresses (0.10.16), the authenticated data host (0.10.26), the whole admin command tree with every old path failing on purpose (0.10.40), the compute gateway and the sign-in provider.

**The working rule.**
Cut a minor when a release changes what an installed CLI must do to keep working for someone who is not an administrator: where it finds the service, how it signs in or where its credential travels, the shape of its stored configuration, or the removal of a public command or flag with no compatibility layer.
Do not cut one for a server-side behavior change, for administrator-only path changes (ADR 0135 chose a stub and a patch), for removing something that already fails, for a new additive subsystem, or as a label for a batch or a notice.
0.8.0 and 0.10.0 fit the rule; 0.9.0 is the one minor it would not have cut.

**One precondition for any minor.**
#2212 has to ship in a 0.10.x patch first, so that the last 0.10 installs print a command that crosses the boundary.
It is in 0.10.77 below.

### 7.3 Verdicts

| Proposed minor | Warranted | Reason | Where the work goes |
| --- | --- | --- | --- |
| This plan's R4, "Serving and records", at 0.11.0 | No | Every change in it is server-side (a 503 where a 404 was, `metadata.json` conformance, a DOI listing, list visibility) or additive in the CLI. No installed CLI has to change, and the clients it affects never see the package version. Precedent: 0.10.7 and 0.10.16 changed the same public documents as patches. | Patches 0.10.73, 0.10.85, 0.10.87, 0.10.89 and 0.10.90. The "one notice to clients" stays as a requirement of those releases: a "Public contract" block in the changelog, `nemar admin notice set`, the docs page, and a note to the four client repositories. |
| This plan's R5 at 0.11.x | No | Same reasoning; a label, not a boundary. | Patches 0.10.86, 0.10.91, 0.10.93, 0.10.94 and 0.10.95. |
| This plan's R6, "Removals", at 0.12.0 | No, not as a release | #2349's "0.12.0" is a date, not a reason: the restructure plan's question 9 reads "until the next minor version after the release (0.11 or 0.12, whichever comes second)", the owner answered 0.12.0, and the 0.10.40 changelog told users the stubs stay until then. Removing a stub turns one exit-1 line into another. It rides a minor; it does not cause one. | #2349 stays as written, with no date and no milestone until a second minor is warranted. #2661 goes to 0.10.80 and the Zenodo wording to 0.10.85. |
| Nemar private, "one CLI over several backends" | **Yes, at 0.11.0** | It replaces the stored `apiUrl` and the data-host list with a resolver (#2739), replaces `--host` with `--backend` and keeps no compatibility layer, stops sending the API key beyond the build's own hosts and introduces audience-bound tokens (#2741), and adds a contract version the CLI refuses when it does not know it (#2738). That is where the CLI finds the service and where its credential travels: the class of 0.8.0 and 0.10.0. It also has a stated release criterion instead of a batch. | The existing `0.11.0` milestone, unchanged. |
| 0.12.0 | Nothing planned | It is the next minor after 0.11.0, whenever one is warranted; #2349 rides it. | no milestone yet |
| 0.13 | Not needed | The condition for it (0.11 and 0.12 taken by other work) does not hold. | none |

**Plainly: nemar private should take 0.11.0, not 0.13.**
It already does in the memo, in PR 143, in #2737, in the GitHub milestone and in the private repository's own milestones and epics, so keeping it costs nothing and moving it would mean edits in two repositories for no gain.

**How to cut it.**
The additive pieces of #2738 to #2746 ship in 0.10.x patches as they are ready, behind the resolver or their switches; #2737's criterion already assumes that, since it asks for them "in production" before the release.
The pieces that break an installed CLI (the `--host` removal, the stored configuration change, the key no longer sent beyond the build's hosts) are held to the commit that cuts 0.11.0, so the caret boundary and the break coincide.

### 7.4 What 0.11.0 needs from this plan first

The backend contract will copy today's data-plane answers into a conformance suite that a second repository pins byte for byte.
Whatever is wrong on that day is wrong in two places afterward, so the fixes below come first.

| 0.11.0 work item | Needs first | Patch milestone |
| --- | --- | --- |
| #2738 backend contract and conformance suite | the 503 convention (G2a) and the data host's absent-against-unavailable answers, working listing link and exposed headers (G3a), so the suite pins 404 as absent and 503 as unavailable; #937 decided in the same breath, because it is the same question of how a contract leaves this repository | 0.10.72, 0.10.73 |
| #2739 resolver and #2740 cross-backend reads | the update banner and exit-code fixes in the same files (G4a); one visibility predicate for list, facets and search (#2203 in G9b) before a merged list is shown; #1977's acceptance check | 0.10.77, 0.10.91, the sweep in 0.10.70 |
| #2741 audience-bound tokens | the SQL time module and the expiry migration (G5b), the owner's answer on #1740, and the revocation cascade: a new token kind adds itself to the cascade and to the caller counts in the two docblocks | 0.10.79 |
| #2742 Zarr on authenticated hosts | RFC-0001, because a new index kind is a format change, and wave 1 of G8 | 0.10.75, 0.10.95 |
| #2743 upload to an authenticated host | upload truth (#1934, #2600) and the prefix-scoped credentials (#941), so the second backend does not inherit a path that records success before it is read back | 0.10.77 |
| #2745 compute on non-public inputs | floor-then-ica and run-state truth (#2588, #2576, #2344) | 0.10.83 |
| #2746 authenticated MCP server | the MCP parameters of #2132 and the tool surface settled in G9b | 0.10.91 |

The 0.11.0 work counts as one of the six streams of section 4, not a seventh.
Its first item, #2738, should start after 0.10.73 is released; its CLI items after 0.10.77; its token item after 0.10.79.

### 7.5 Milestones, one per patch release

`milestones.json`, beside this file, holds the same list in the form `[{"title": ..., "description": ..., "issues": [...]}]`.
The first 11 are firm: they are section 4's R1 and R2, cut into slices that each fit one epic branch and one release.
The other 15 are provisional slots for section 4's R3 to R5; their order and content are planned, their numbers are placeholders.
The descriptions in the file are written for a public repository.

**Firm: foundation, then deposits and accounts (112 issues, of which 34 are the verify-and-close sweep).**

| Milestone | Slice | Issues | Starts when |
| --- | --- | --- | --- |
| 0.10.70 | G1a ci-foundation | #2128, #2724, #1349, #2622, #1057, #2424, #2679, plus the 34 verify-and-close issues of section 2 | now; 0.10.69 is in its release PR (#2748) |
| 0.10.71 | G1b ci-foundation | #1438, #2434, #2332, #1885, #2377, #2207, #2431, #1798, #2688, #2420 | 0.10.70's guards on dev |
| 0.10.72 | G2a reliability-floor | #1508, #2698, #2475, #2124, #1995, #2672, #2591 | the error record confirms the backup windows (first card) |
| 0.10.73 | G3a data-plane | #1507, #1785, #1506, #2401, #1987, #583 | 0.10.72's 503 convention; the cost loop's owner reads done |
| 0.10.74 | G2b reliability-floor | #632, #2160, #1967 | 0.10.72 released |
| 0.10.75 | G8a zarr-truth | #1833, #1666, #1802, #1803, #1805, #1567, #1806, #2192, #2292, #1379, #1545, #1122 | now (Python, own CI job); runs beside G1 and G2 |
| 0.10.76 | G1c ci-foundation | #2666, #1056, #1533, #308, #2129, #1316 | 0.10.71 released; the dependency card runs alone, last |
| 0.10.77 | G4a deposit-path | #1934, #2600, #941, #2141, #2219, #2212, #2669, #2607 | 0.10.71 released (second git-annex leg, loopback guard); owner canary on the test fixture |
| 0.10.78 | G5a accounts-access | #2196, #2691, #1765, #833, #2315, #1267 | owner answers on the repair command and the status column |
| 0.10.79 | G5b accounts-access | #1286, #1359, #1329, #1354, #1733, #1016 | 0.10.78 released (same routes) |
| 0.10.80 | G4b deposit-path | #1704, #1877, #2593, #2661, #1259, #1476, #1234 | 0.10.77 released (same files) |

**Provisional slots (124 issues).**

| Milestone | Slice | Issues | Starts when |
| --- | --- | --- | --- |
| 0.10.81 | G6a publication-flow | #2592, #2692, #2595, #2474, #2569, #1773, #1766, #1580, #2202 | the OpenNeuro 24-hour epic is released |
| 0.10.82 | G7a repo-governance | #1155, #1873, #1839, #1763, #1884, #2493, #2115, #1075 | the credential split is approved and scheduled; the owner window exists |
| 0.10.83 | G12a pipeline-quality | #2576, #2588, #2705, #2469, #2468, #2338, #2336, #2470, #2509, #2681, #2328, #2535, #2396, #2498, #2499, #2344, #2461, #2301 | the compute driver takes the lane; floor-then-ica keying merged |
| 0.10.84 | G6b publication-flow | #1736, #1630, #1675, #2183, #2182, #427, #1412, #1406, #1726, #1732 | 0.10.81 released; the fleet count of new findings is known |
| 0.10.85 | G9a doi-catalog-license | #2281, #2282, #2283, #350, #2568, #1261 | the OpenNeuro 24-hour epic is released (shared DOI callback files) |
| 0.10.86 | G11a ecosystem | #1593, #1623, #1624, #1827, #1829 | the owner's registration step and dashboard window |
| 0.10.87 | G10a artifact-integrity | #626, #1136, #1138, #1451, #1453, #2658, #1045 | 0.10.85 released; CI exists in the dataset workflow repository |
| 0.10.88 | G7b repo-governance | #1743, #1813, #1861, #1862 | 0.10.82 released; the owner's calibration and soak |
| 0.10.89 | G3b data-plane | #1510, #1509, #1537, #1033, #1034, #1063, #1465 | the cost loop is closed |
| 0.10.90 | G10b artifact-integrity | #1040, #1044, #2138, #1524, #2110, #1994 | 0.10.87 released; the re-pull switches stay the owner's |
| 0.10.91 | G9b doi-catalog-license | #1163, #949, #867, #1786, #2133, #1247, #1576, #2203, #1032, #1436, #2132, #1569 | the MeSH mirror is released |
| 0.10.92 | G12b pipeline-quality | #2524, #2527, #2528, #2529, #2530, #2546, #2220, #2384, #2415, #2403, #2334, #2333 | the epic branch is rebased or rebuilt |
| 0.10.93 | G9c doi-catalog-license | #1222, #300, #1161 | the license policy question (#2114) is answered |
| 0.10.94 | G11b ecosystem | #1886, #1888, #1889, #1456, #937, #2195 | 0.10.89 released; decided together with the backend contract (#2738) |
| 0.10.95 | G8b zarr-truth | #1626, #2343, #2407, #2544, #1214, #944, #1544, #1240, #1568, #1804, #1800 | RFC-0001 has closed |

**Minor.**

| Milestone | What | Issues | State |
| --- | --- | --- | --- |
| 0.11.0 | One nemar CLI and one sign-in over several backends | #2737 (tracking), #2738, #2739, #2740, #2741, #2742, #2743, #2744, #2745, #2746 | exists on GitHub (milestone 1); do not recreate it |

### 7.6 How to run patch milestones under ADR 0016

- **A title is a train slot, not a promise.**
  CI numbers releases, and the 24-hour epic, the MeSH mirror, compute, the cost loop and the 0.11.0 items release in between, so a slice may ship in a later patch than its milestone names.
- **Issues move, titles do not.**
  When a tag exists, close its milestone and move every issue that did not ship to the next open one.
  Never rename a milestone to match, and never bump a version by hand to make a title true.
- **Create a rolling window.**
  Create 0.10.70 to 0.10.80 now; keep the provisional slots in `milestones.json` as a queue and create each one when it is two releases away.
- **A release may carry two slices**, one per `dev` merge window, and other streams' epics.
  Their managers add their own issues to the milestone they ship in.
- **Closure.**
  An issue closes when its PR merges into `dev`, with the closed-on-dev ledger line; the milestone closes at the tag.

### 7.7 What is in no patch milestone

- The 18 owner-decision issues and the 13 parked ones (section 2).
- The 63 issues owned by running streams; each stream assigns its own.
- #2349, by section 7.3.
- The ten 0.11.0 issues, which have their milestone.
