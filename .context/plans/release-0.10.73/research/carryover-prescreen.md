# 0.10.73 carry-over pre-screen (eleven issues)

Date: 2026-12-07.
Worktree: `nemar-cli-worktrees/plan-0.10.73` at `911a8b170` (origin/dev, 0.10.73-dev6).
No production or staging command was run.
GitHub reads only (issues, PRs, Actions run metadata of nemarOrg/nemar-cli and nemarOrg/nemar-db-backup, a shallow clone of nemarOrg/docs into scratch).
"measured" = I ran or read it; "inferred" = reasoning from code or docs, not run.

## Summary table

| Issue | Verdict | Size | Key file |
| --- | --- | --- | --- |
| #2925 | STILL-OPEN | 1 h | `scripts/zarr/hallu-zarr.sh:318` |
| #2892 | PARTLY-FIXED (likely fixed by #2898; not reproduced) | 0 h (close) or 1 h | `backend/test/helpers/compute-s3-standin.ts` |
| #2869 | NEEDS-OWNER (blocked on website#646, then production writes) | 1-2 h owner time | `scripts/withdrawn-datasets.json`, `src/commands/admin.ts:3966` |
| #2859 | STILL-OPEN | 8-12 h (mechanical) + 1 h guard test | 67 `backend/test/*.test.ts` + `helpers/neurobagel-harness.ts` |
| #2839 | DOCS-ONLY (half done) | 1 h | nemarOrg/docs `admin/operations/` |
| #2812 | NEEDS-OWNER (production read + decision) | 1-2 h after the decision | `backend/src/services/enrich-dataset.ts` (no change) |
| #2757 | NEEDS-OWNER (one production read); docs#161 MERGED | 0.5 h | none |
| #2698 | PARTLY-FIXED (503 shipped; cause of the 08:34 burst unknown) | 0 h until the log read | `backend/src/routes/datasets/catalog.ts:925-941` |
| #2475 | PARTLY-FIXED (close; #2792 carries the rest) | 0 h | none |
| #2434 | FIXED-ON-DEV | 0 h (close + quarantine row) | `backend/test/helpers/miniflare-lifecycle.ts`, `compute-harness.ts:138` |
| #1280 | NEEDS-OWNER, then STILL-OPEN (PR #2772 draft, conflicts) | 2 h | `backend/src/services/email.ts:293-304` |

---

## #2925 Processing host: version comparison wraps above 2^63

**Verdict: STILL-OPEN** (measured).

- `DEPLOY_TAG_RE="^${DEPLOY_TAG_PREFIX}/v([0-9]+)\.([0-9]+)\.([0-9]+)\$"` at `scripts/zarr/hallu-zarr.sh:318` accepts any digit count (measured, read).
- `deploy_version` (`:918-920`) already does `$((10#...))` on each field, and `version_lt` (`:923-933`) compares with `((...))`.
- Measured under bash 5.3.20: `$((10#18446744073709551617))` = `1`, `$((10#9223372036854775808))` = `-9223372036854775808`, and `((10#18446744073709551617 < 10#2))` is true.
  So `deploy/v18446744073709551617.0.0` is read as `1.0.0` by `deploy_version` before `version_lt` ever runs, while `sort -rV` (`:951`) ranks it highest.
  The issue names only `version_lt`; the wrap happens one step earlier, in `deploy_version` (measured).
- Same unbounded pattern in `deploy_freshness` for release tags, `grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$'` at `:1358`, fed to `version_lt` at `:1360` (measured, read). Only a warning path, so lower stakes.
- The CI signer already caps fields at nine digits (`scripts/ci/sign-deploy-tag.sh:20,74-78,115`, measured), so no real tag is lost by matching the cap on the host.

**Smallest fix:** `[0-9]{1,9}` in `DEPLOY_TAG_RE` (`:318`) and in the release-tag grep (`:1358`).
A deploy name with a longer field then matches nothing: it is dropped by `deploy_tag_names` (`:951`), by `deploy_tag_appeared` (`:2103`) and by `read_deployed` (`:1034`, a recorded absurd tag reads as a malformed record, which is the safe outcome).
Optionally name it in a warning, as the signer does.

**Files:** `scripts/zarr/hallu-zarr.sh`, `scripts/zarr/test_hallu_zarr_config.py`.

**Test that fails without the fix:** in `test_hallu_zarr_config.py`, beside `test_a_signed_newer_deploy_tag_deploys` (`:2868`): with `deploy/v1.1.0` deployed, sign `deploy/v18446744073709551617.0.0` with the trusted key and assert it is not deployed (the record stays `deploy/v1.1.0`) and that a later signed `deploy/v1.2.0` still deploys.
Today the absurd tag is sorted first and read as `1.0.0` (inferred from the measured arithmetic; not run as a test).
Mutate: restore `[0-9]+` and watch the test fail.

**Risk:** low; host-side script on Hallu, ships with the next signed deploy tag. **Size:** 1 h.
**Collisions:** none with the other ten; none with G3a.

---

## #2892 Flaky: compute-derivatives "read every store is keyed whole" stored 0, later 1

**Verdict: PARTLY-FIXED, most likely fixed by #2898; not reproduced** (measured).

- #2898 (`eff051c5`, merged 2026-12-06) makes the S3 stand-in re-read an object when Miniflare's proxy drops the read (`readObject`, 3 tries, 40 ms x attempt pause) and logs any remaining 500 as `[compute-s3-standin] internal_error op=... error=...` (measured, read the diff).
- It does not retry the write half of a CopyObject (`bucket.put`), by design (a test may count writes). A reset on that put would still answer 500 (inferred; never observed).
- Local runs: 3 sequential + 8 at four-way parallel (two rounds) of `backend/test/compute-derivatives.test.ts`: **11 of 11 runs 164 pass, 0 fail**, zero `internal_error op=` and zero `read_retried` lines (measured; load average 4.5-12).
  The 22 `copy_failed ... status=500` lines per run are injected by tests (`failWith`), not the flake.
- CI: I downloaded `--log-failed` of 60 failed `test.yml` runs created since 2026-12-06. The test ran in 7 of the failed jobs and passed in all 7; no `[compute-s3-standin] internal_error` line appears in any of the 60 logs (measured).

**Recommendation:** close as fixed by #2898 with a reopen-on-recurrence note; the new log line names the cause if it returns.
If the owner prefers keeping it open, the smallest further change is none until the log line fires.
**Size:** 0 h. **Collisions:** none.

---

## #2869 Restore OpenNeuro mirrors withdrawn or private for availability (ADR 0164)

**Verdict: NEEDS-OWNER; blocked** (measured).

- Preconditions in the issue and in ADR 0164 (`.context/decisions/0164-...md`, Decision > Restore): #2868 is CLOSED (measured), nemarOrg/website#646 ("Show a dataset's data availability up front") is still OPEN with no comments (measured). ADR 0164 is still `proposed` until both merge.
- Code is ready: `nemar admin repo restore` (`src/commands/admin.ts:3966`) reverses a withdraw and restores EZID DOIs; `--all` reads `scripts/withdrawn-datasets.json`.
- The checked-in list holds 11 entries: 6 `recovered`, 5 `upstream_403` (on008014, on008017, on008092, on008099, on008115) (measured). The list is not the D1 truth, and the "made private" cohort is not on it (inferred).

**Production read needed (owner/lead):**
`SELECT dataset_id, visibility, withdrawn_at, withdrawn_reason FROM datasets WHERE source = 'openneuro' AND (withdrawn_reason IS NOT NULL OR (visibility = 'private' AND status = 'active'))`, then a per-row confirmation that the reason is availability.
**Production writes:** `nemar admin repo restore <ids> --apply` (mints/reinstates DOIs; owner only).
**Size:** 1-2 h of owner time after website#646 ships. **Collisions:** none.

---

## #2859 Miniflare suites that skip the lifecycle helper

**Verdict: STILL-OPEN, and wider than filed** (measured).

- The helper is `keepMiniflareForFile` / `MiniflareKeeper` in `backend/test/helpers/miniflare-lifecycle.ts:162-243`.
  Users today: `compute-harness.ts`, `compute-ledger.ts`, `compute-derivatives`, `mesh-store-d1`, `publication-review-d1`, `quality-documents`, two CLI tests (measured, grep).
- **67 test files plus `backend/test/helpers/neurobagel-harness.ts`** construct `new Miniflare` without it (measured; list in `no-helper.txt` beside this file).
  The issue says "about 25" plus 8 MeSH suites; the count is about twice that because every `*-migration.test.ts` and the quality, mail, ticket, OIDC and upstream-repull D1 suites are included.
  `neurobagel-harness.ts` is imported by 19 test files (measured).
- No CI evidence in the 60 failed-run logs of a non-helper suite failing from a dead workerd (measured, coarse grep); the issue's risk is cascade, not a current red.

**Smallest fix:** move each file's `beforeAll` start into `keepMiniflareForFile({ start, probe: selectOne })` and read bindings from `current`; move `neurobagel-harness.ts` once, which covers its 19 users.
Plus the guard the comment asks for: a unit test that fails any `backend/test/**/*.ts` containing `new Miniflare(` that neither imports `miniflare-lifecycle` nor sits on a short reasoned allowlist (for example the lifecycle test itself, `heartbeat-check-workerd`, which spawns workerd on purpose: inferred, check each).
**Test that would fail without the fix:** the guard test (mutation: add a bare `new Miniflare` file). Per-file recovery is already proven by `backend/test/miniflare-lifecycle.test.ts` (5 of 5 pass, 4 runs, measured).
**Risk:** low for production (test only); medium for churn: it touches about 68 files that other in-flight PRs also edit. Split into 3-4 PRs by family (migrations, MeSH, OIDC, upstream-repull/quality/mail/neurobagel).
**Size:** 8-12 h (Opus medium; mechanical), plus 1 h for the guard.
**Collisions:** with #1280 (PR #2772 edits `backend/test/mail-admin-routes.test.ts`, which is on the list, measured); with #2434 (same helper; #2434 needs no change). None with G3a (no `data`, `zarr-data`, `s3`, `manifest-*` suite on the list, measured).

---

## #2839 Docs: POST /admin/imports/dispatch-lease and import openneuro --force

**Verdict: DOCS-ONLY, half done** (measured in a shallow clone of nemarOrg/docs at `56bfc99`, 2026-12-07).

- `--force` is already in the generated reference, `src/content/docs/admin/commands.mdx` (the `admin import openneuro` block lists it with the 40-run headroom text) (measured).
- `dispatch-lease` appears nowhere in the docs repo (measured, grep). The prose the issue asks for (one run per id, the headroom of 40 minus queued, unsent ids printed with the command to send them, `rework recover --apply` asking to run again) is not on any operations page (measured; only `commands.mdx` mentions headroom).
- There is no admin endpoint reference page to add the route to (measured: `POST /admin/` appears only in a few operations pages); so the natural home is a short "OpenNeuro import dispatch" section, either a new `admin/operations/openneuro-imports.md` or a section in `upstream-freshness.md`.

**Fix:** one docs PR in nemarOrg/docs, admin-gated page. **Size:** 1 h. **Collisions:** none (docs repo).

---

## #2812 Re-enrich datasets whose MeSH tags were stripped during the 2026-12-03 NLM outage

**Verdict: NEEDS-OWNER** (measured that the code side shipped).

- Epic #2731 is CLOSED in milestone 0.10.70 and merged to main (`c32ef3421`) (measured). `enrich-dataset.ts:988-1011` now has an `unchecked` action and logs it, so a future outage does not strip (measured, read).
- Nothing in code repairs the past; the issue is the candidate list plus a decision.

**Production reads (owner/lead):**
1. `nemar admin mesh status` must show freshness `current` before any re-run.
2. D1: `SELECT dataset_id, json_extract(sweep_stamps, '$.enrichment_updated_at') AS enriched FROM datasets WHERE json_extract(sweep_stamps, '$.enrichment_updated_at') BETWEEN '<outage start>' AND '<outage end>'` with the outage window from the 2026-12-03 incident (start and end not recorded in the issue; needed).
3. For each candidate, its `enrichment_json.keywords` without `subject_scheme` checked offline against NLM `desc2026` (or the mirror).
**Size:** 1-2 h after the decision (a re-enrich per confirmed dataset). **Collisions:** none.

---

## #2757 Epic G2a, open for one production read and docs#161

**Verdict: NEEDS-OWNER (one production read); the docs item is done.**

- nemarOrg/docs#161 "D1 recovery layers and the data plane 503" was MERGED 2026-12-04T07:46Z (measured). Its checkbox can be ticked.
- The GitHub half of the backup-alignment read I did from Actions metadata (measured; job wall-clock `createdAt`..`updatedAt`, which bounds the export but is not its exact window):

| Burst (UTC) | Source | Backup run (UTC) | Aligned |
| --- | --- | --- | --- |
| 2026-11-27 12:11-12:16 | #2475 | 12:10:48-12:17:36 | yes |
| 2026-11-27 13:11 | #2475 | 13:07:09-13:14:08 | yes |
| 2026-11-27 14:08-14:12 | #2475 | 14:07:23-14:13:37 (failed) | yes |
| 2026-12-03 06:18-06:24 | #2698 api `/datasets` | 06:16:02-06:23:14 | yes (06:24 probe at the edge) |
| 2026-12-03 06:36 | #2698 | (none) | all 200, consistent |
| 2026-12-03 ~08:34 | #2698 data host `metadata.json` | none between 06:23 and 12:13 | **no** |

  Backups ran hourly to 2026-11-30, six-hourly to 2026-12-03, and daily at about 04:40 UTC since 2026-12-05 (nemar-db-backup#6 merged 2026-12-04) (measured).
- So the export explains #2475 and the first #2698 burst (measured alignment, causal link inferred), and does not explain the 08:34 data-host burst.

**Production read that settles it (lead):** Analytics Engine `nemar_api_errors` since the 0.10.72 deploy (2026-12-06), grouped by reason (`d1-export`, `d1-reset`, `d1-overloaded`) and minute, against the daily run at about 04:40 UTC; and Workers Logs for 2026-12-03 08:25-08:45 UTC on the data host.
Workers Logs retention is short (7 days on the paid plan, inferred from Cloudflare's published default; not checked for this account): the 2026-12-03 windows lapse around 2026-12-10, so this read is time-boxed.
After that the epic can close. **Size:** 0.5 h. **Collisions:** none.

---

## #2698 GET /datasets intermittently returns 500

**Verdict: PARTLY-FIXED** (measured for the shipped half).

- Ask 3 (503 with Retry-After) shipped in 0.10.72: `guardD1Requests` (`backend/src/lib/d1-guard.ts`, wired at `backend/src/index.ts:415`, commit `b243cbce0`, #2769) replaces a 500 caused by a transient D1 refusal with a 503 and `Retry-After`, on every host including data (ADR 0153) (measured, read). The catalog route's own 500s (`catalog.ts:925-941`) are therefore converted when the cause is transient (inferred from ADR 0153's rule; not run).
  The CLI waits out a 503 on a GET (#2778, inferred from the epic record).
- Ask 1 (find the error): half answered by the alignment above: the 06:18-06:24 burst lines up with the backup export; the 08:34 data-host burst does not.
- Ask 2 (fix the cause): for the export, done by going daily plus the guard; for the 08:34 burst, unknown. A non-transient error (for example a CPU-limit reset or a slow query at high offsets, which the 3-of-3 failures at `offset=600/800` hint at) still answers 500 (inferred).

**Next:** the Workers Logs read above; no code change until its cause is named. If it is the catalog query cost, the fix is in `backend/src/routes/datasets/catalog.ts` (not a G3a file); if it is the data host, it would be in `backend/src/routes/data.ts` (a G3a file: collision).
**Size:** 0 h now; 2-4 h if the log names a slow query.

---

## #2475 Transient 500s on admin publish show/screen/start

**Verdict: PARTLY-FIXED; recommend close** (measured alignment).

- All three burst windows line up with hourly backup runs (table under #2757; measured).
- The guard (ADR 0153) now turns those into a retried read or a 503, and the CLI waits out a 503 on `publish show` (a GET) (inferred from #2769/#2778).
- The other half (a 500 on `start` still dispatched; `screen` may have dispatched twice) was split to #2792, which is OPEN with **no milestone** (measured).
- The two "review could not be read" errors are not explained by anything I can read (inferred: likely the same window).

**Recommendation:** close #2475 pointing at the alignment, #2769 and #2792; put #2792 in a milestone (owner question 3).
**Collisions:** #2792, if taken, touches the publish start/screen routes and `src/commands/admin-publish.ts` (not G3a).

---

## #2434 Miniflare platform proxy refuses or resets connections after a timeout

**Verdict: FIXED-ON-DEV** (measured).

- #2821 (`0760aa3de`) added the per-file keeper; #2848 (`5ff5f7c07`) closed the probe gap the 2026-12-04 comment names: after the binding probe, a forced synchronous proxy read (`miniflare-lifecycle.ts:120-125`) catches a stale R2 reply; the R2-only regression is `backend/test/miniflare-lifecycle.test.ts:373` (measured, read).
- The named path is covered: `compute-harness.ts:138-141` starts through `MiniflareKeeper` with a D1-or-R2 probe, and both `test/compute-user-e2e-cli.test.ts` and `backend/test/zarr-source-check.test.ts` use the harness (measured).
- Runs: `miniflare-lifecycle.test.ts` 4 of 4 runs 5/5 pass; `zarr-source-check.test.ts` 2 of 2 runs 82/82 pass (measured).
  In the 60 failed CI runs since 2026-12-06, `zarr-source-check` appears in 52 logs and never fails; the helper replaced a dead instance three times (`compute-ledger-race` x2, `publication-review-d1` x1) and the file went on (measured).
- `.context/flake-quarantine.md:21` still lists `zarr-source-check.test.ts` under #2434 as `open`; flip it to fixed when closing (measured).

**Residual:** the suites without the helper are #2859. **Size:** 0 h. **Collisions:** none.

---

## #1280 CI on dev delivers real email

**Verdict: NEEDS-OWNER, then STILL-OPEN** (measured).

- Config half fixed: `DEV_EMAIL_ALLOWLIST` is no longer in `backend/wrangler-sccn.toml`; it is a dev Worker secret, documented at `:859-866` as "exact human addresses only, never a domain" (measured). AGENTS.md states the same rule.
- Code half open: `isRecipientAllowlisted` (`backend/src/services/email.ts:293-304`) still honors any `@domain` entry, so a domain put back into the secret delivers again (measured, read).
- PR #2772 ("Dev mail allow-list ignores real-domain entries") is a reviewed DRAFT, last pushed 2026-12-04, base `dev`, 324 commits behind; `git merge-tree` against origin/dev reports a content conflict in `backend/test/backfill-usernames-route.test.ts` (measured). It accepts an `@domain` entry only under `.test`, `.example`, `.invalid`, `.localhost` and logs a warning for any other.
- The issue's step 2 (one email-sending job) has moved: `passwordless-auth.yml:46-51` now runs only after a dev push's deploy, not on every main-targeted push (measured, read); whether it also sends real mail depends on the secret (inferred).
- The owner question's stated default time (2026-12-05 17:00 PT) has passed; the issue does not say what the default was (measured: the comment names only the time).

**Fix after the answer:** rebase #2772 onto dev (one test-file conflict), rerun its targeted tests (`backend/test/email-delivery-fence.test.ts`, `auth-code-echo-fence.test.ts`, `mail-admin-routes.test.ts`, `backfill-usernames-route.test.ts`), undraft, merge.
**Test that fails without it:** `email-delivery-fence.test.ts` cases where `@nemar.org` in the allowlist must not admit `x@nemar.org` (in the PR, inferred from its file list).
**Risk:** if the secret today holds a real `@domain`, merging silently stops that delivery on dev (the intended effect, but staging sign-in for that domain would need the exact address). **Size:** 2 h.
**Collisions:** #2859 (`mail-admin-routes.test.ts`). None with G3a.

---

## Collision map

- G3a data-plane files (`backend/src/routes/data.ts`, `zarr-data.ts`, `services/s3.ts`, `manifest-*.ts`, `src/lib/http-download.ts`): **no collision** for any planned change. Only a contingent one: if the #2698 log read names the data host's `metadata.json` path, its fix lands in `routes/data.ts`.
- Among the eleven: #2859 x #1280 (`backend/test/mail-admin-routes.test.ts`); #2859 x #2434 (same helper, but #2434 needs no change). Everything else is disjoint: #2925 is `scripts/zarr/`, #2839 is the docs repo, #2869/#2812/#2757/#2475 are owner reads or writes with no code.
- #2859 is the churn risk: about 68 backend test files that other 0.10.73 PRs may edit (MeSH, OIDC, upstream-repull, quality, mail suites). Land it in family-sized PRs, late in the milestone or in a quiet window.

## Owner questions (no safe default)

1. **#1280: does the dev `DEV_EMAIL_ALLOWLIST` secret hold only exact addresses today?**
   (A, recommended) Yes, or re-put it now as exact addresses: merge #2772 after a rebase. (B) It holds a domain someone relies on: replace it with the exact addresses first, then merge. (C) Keep `@domain` matching: close #2772 and #1280 as "fenced by the secret's contents only". Only the owner can read the secret.
2. **#2869: restore before or after website#646?**
   (A, recommended) Wait for website#646, as ADR 0164 states, then read the cohort and restore. (B) Restore now with availability shown only in the API record: contradicts ADR 0164's "once the display is live" and needs an ADR note.
3. **#2475/#2792: is #2792 (publish start/screen not safe to repeat) in 0.10.73?**
   (A, recommended) Close #2475 and put #2792 in 0.10.73 or 0.10.74 as its own item. (B) Keep #2475 open as the umbrella.
4. **#2812: re-enrich the confirmed candidates?** Re-enrichment rewrites other enrichment fields too.
   (A, recommended) Re-enrich only datasets with a confirmed stripped MeSH term, after `mesh status` is `current`. (B) Restore only `subject_scheme` on the stripped keywords, no full re-run (needs a small admin write path that does not exist; inferred). (C) Leave as is and close.
5. **#2892: close now or hold?** (A, recommended) Close as fixed by #2898; the new stand-in log line names any recurrence. (B) Keep open one more milestone.

## Production reads needed (none run)

1. #2757/#2698/#2475: Analytics Engine `nemar_api_errors` since 2026-12-06 by reason and minute vs the daily backup at about 04:40 UTC; Workers Logs for 2026-12-03 08:25-08:45 UTC (data host, `metadata.json` 500s) and 06:15-06:40 UTC (`Failed to query datasets`). Time-boxed: the 12-03 logs likely lapse about 2026-12-10 (inferred retention).
2. #2869: the D1 cohort select above, after website#646.
3. #2812: `nemar admin mesh status`; the D1 select by `enrichment_updated_at` in the outage window (window start and end needed).
4. #1280: the owner's knowledge of the `DEV_EMAIL_ALLOWLIST` secret value (not readable through wrangler).

## Evidence files (scratch)

- Issue texts: `issue-<n>.txt`; Miniflare non-helper list: `no-helper.txt`; local run logs: `cd-*.log`, `cdp-*.log`; CI failed-run logs: `runs/<id>.log` (60 runs since 2026-12-06); docs clone: `docs-clone/`.
