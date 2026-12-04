# G2b: one heartbeat ledger for every scheduled job (milestone 0.10.74)

Program plan section 1, problem P2 (owner-approved): every scheduled job that stops is reported within a day.
Issues: #632, #2160, #1967, #2776.
Base: the G2b epic branch, cut by the manager from the G2a epic head (`feature/issue-2757-epic-reliability-floor`, 0404f72b or later);
every line number below is as of 0404f72b and shifts with merges.
Worker preamble: `cards/README.md`. Cards: `cards/B1.md` to `cards/B9.md`.

## Design

**What the ledger proves.**
A row says a job ran to the end, or failed, or was cancelled, and when.
It is liveness, not health: a job's own verdicts (coverage alarms, sweep errors) stay in its own section.
"Cancelled" and "timed out" count as failed.
A job that never settles (an evicted `waitUntil`, a hung fetch) writes nothing and becomes late.

**Schema** (one migration, number: next free above the highest on `dev` and open epics; 0180 is the MeSH mirror's).
Times in SQLite's `YYYY-MM-DD HH:MM:SS` (program rule 8).
- `job_heartbeats`: `job_id` (primary key), `source` (`worker`, `github`, `host`), `first_seen_at`, `last_started_at`, `last_finished_at`, `last_outcome` (`ok`, `failed`, `cancelled`, `timed_out`, `disabled`), `last_ok_at`, `last_failed_at`, `consecutive_failures`, `last_error` (an error class name or a fixed word, at most 64 characters, never a message), `last_run_url`, `last_d1_calls`, `last_d1_statements`, `updated_at`.
- `scheduled_tick_runs`: one row per Worker tick (`cron`, `started_at`, `finished_at`, `jobs`, `jobs_failed`, `d1_calls`, `d1_statements`), pruned after 14 days (about 700 rows).
- `credential_states`: `label` (primary key), `source` (`worker`, `ci`, `host`), `state` (`ok`, `expiring`, `expired`, `rejected`, `no_expiry`), `expires_at`, `checked_at`.

**Registry** (code, not data: `backend/src/services/heartbeat-registry.ts`).
One entry per job: `id`, `source`, the tick (`30m` or `daily`) or the repository, workflow file and `cron`, or the host and push source; `everyMinutes`, `graceMinutes`, `environments` (`production` or `all`), and `wired` (false for a push source the owner has not installed yet).
Grace: 90 minutes for the 30-minute jobs, 6 hours for daily ones, 1 day for weekly, 2 days for monthly, and for GitHub workflows the larger of 2 hours and a quarter of the cadence.
Late: `now - (last_ok_at ?? first_seen_at) > every + grace`.
Failing: the last outcome is not `ok`, even inside the grace.
"Reported within a day" means within 24 hours after a job's grace runs out, or after its first failed run.

**Source 1, Worker cron sub-jobs (44 today: 17 on `*/30 * * * *`, 27 on the daily trigger).**
`heartbeatHandlers(handlers)` wraps the default export inside `guardD1Handlers`, so the D1 guard's per-invocation state is in place.
At a tick's start it writes the tick row and the tick's own heartbeat (`tick-30m`, `tick-daily`) in one batch;
each job's call becomes `beat("<id>", () => job(env))`, which finds the tick through its own `AsyncLocalStorage`, runs the job, upserts the job's row when it settles (one statement), and returns the job's own outcome unchanged, so every existing `.then` and `.catch` stays;
after the handler returns, one `ctx.waitUntil` settles every beat and writes the tick's totals.
Outside a tick (an admin route, a test) `beat` just runs the work.
**#2776:** the D1 guard already sees every statement; it gains two counters per invocation and per `beat` scope, `calls` (a batch is one) and `statements` (a batch counts its length), because Cloudflare's per-invocation limit is stated for queries and we do not assume how it counts a batch.
The threshold uses statements, the larger number: a tick above 800 (80% of 1,000) is reported.

**Source 2, GitHub scheduled workflows: pulled, not pushed.**
The daily check reads, per registered workflow, its `state` (`active`, `disabled_inactivity`, ...) and its last 10 completed runs of event `schedule`, with the tri-state reader of `services/rfc-weekly.ts` (a token as a courtesy on public repositories, retried without it on 401, 403 or 404).
An unavailable read writes nothing and reports the job as "could not read" (rule 6), never as on time.
Per repository, one `GET /repos/{r}/actions/runs?event=schedule` also finds a scheduled workflow that has no registry entry.
Registered today: nemar-cli `nightly-tests`, `credential-probe`, `check-summary-drift`, `bump-validator`, and B9's `scheduled-watch`;
`nemarOrg/nemar-citations` `nightly-pipeline`; `nemarOrg/nemar-observability` `health-monitor` and `manifest-monitor`; `nemarOrg/rfcs` `rfc-clock` (all public);
`nemarOrg/nemar-db-backup` `backup` (private: QB2).
`nemarDatasets/.github` has no scheduled workflow today; the unregistered-workflow read covers it.

**Source 3, host crons: pushed.**
`POST /webhooks/heartbeat` (a route module registered in `routes/webhooks/index.ts`, no `index.ts` edit) takes `{ job?, outcome, started_at, finished_at, error?, credentials? }` with `Authorization: Bearer <source>.<hmac>`, where the token is HMAC-SHA256 of one new Worker secret `HEARTBEAT_PUSH_SECRET` over the source name, so a token can report only its own source's jobs (QB3).
`scripts/ops/heartbeat-run.sh <job> -- <command>` wraps a crontab line, keeps the command's exit code, and reads its header from a 0600 file (`curl -H @file`), so the token is in no argument list.
The host edits (Hallu's Zarr cron `30 * * * *`, `scripts/hallu-sync.sh`, anything on nemaring) are owner steps (QB4); until then those entries are `wired: false`, listed as "not wired yet" and raise no attention.

**The daily check** (`heartbeat-check`, a new job in the production-only block of the 30-minute tick).
It runs once per UTC day, at the first tick at or after 12:00 UTC, by an atomic claim on its own ledger row; 12:00 is well after the daily tick, so it never races the daily jobs.
Being on the other trigger, it also sees the daily tick stop, and the daily tick's own row sees it.
It pulls the GitHub sources, probes the Worker's own credentials (B6), evaluates every registry entry, flags ticks above 800 statements in the last 24 hours, prunes old tick rows, and then reports.
**Where it reports within a day:** one tracking issue on `nemarDatasets/.github`, the repository and credential of the weekly report, titled "Scheduled jobs late or failing", mentioning `@nemarAdmin` when opened and in a comment whenever a problem is added (QB1).
The body is rewritten to the current state each day (ADR 0053's shape) and the issue closes only when every read succeeded and nothing is late, failing or over the threshold (ADR 0052).
It is production-only, refuses outside production on its own, and is not in `DEV_CRON_ALLOWLIST`; ledger writes themselves are harmless on the dev Worker.
**Who watches the checker:** `scheduled-watch.yml` in nemar-cli (B9) reads a public `GET /webhooks/heartbeat` that answers only `{ "last_check_at": ... }`.
It fails red and opens one issue with the built-in `GITHUB_TOKEN` when the check is older than 26 hours or unreadable.
At the 15:00 UTC watch, 13:00 UTC yesterday is the freshness limit and 12:00 UTC yesterday is stale, per the lead's 2026-12-04 review ruling.
The check pulls the watcher's runs in turn.

**The weekly report** (ADR 0054: the Monday issue on `nemarDatasets/.github`, public, counts and fixed words only).
Four new sections, each `null` (unknown, attention) when its read fails, all decided in `shared/contract/weekly-attention.ts` so the CLI's exit code agrees:
- Scheduled jobs: every registry entry with status (on time, late, failing, not wired) from the ledger alone, last success and last outcome (B7); a workflow the check could not read simply ages into late.
- D1 statements per tick: per trigger, ticks recorded, median and maximum calls and statements, ticks above 800 (B7, #2776).
- Credentials: counts by state; attention when one expires within 30 days, has expired or was refused (B7, #2160; names: QB7).
- Support tickets: counts of unrestricted tickets with no excluded account, never a reference, subject, address or assignee (B8, #1967; QB6).

**#632** (B3): the coverage probe's error variant gains `error_kind` (`permission`, `transport`, `upstream_5xx`, `timeout`, `invalid`) from a typed `S3ReadError` thrown by `loadVersionJson` with unchanged messages; totals break out per kind and keep `error`; `check-summary-drift.yml` escalates to P1 only on a permission majority seen twice (QB5).

**The class guard (a new cron or scheduled workflow is not merged without a ledger entry).**
Unit tests that read the source: every `ctx.waitUntil(` in `scheduled()` passes through `beat` with a registered id of its tick (B2);
every trigger in `backend/wrangler-sccn.toml` (production and `[env.dev]`) has a tick entry, and every `.github/workflows/*.yml` with `on.schedule` has an entry whose `cron` equals the file's (B1).
Other repositories cannot be scanned from a unit test: the daily check's unregistered-workflow read covers them at run time.
B2 adds one line to `AGENTS.md`'s cron rule pointing at the new ADR, "Every scheduled job reports to one heartbeat ledger" (B1 drafts it; number from the lead).
When the MeSH mirror epic adds its cron branch, whichever of the two merges second adds the `beat` calls and registry entries; B2's guard fails until it does.

## Steps

| Step | Title | Tier | Depends | Needs |
|---|---|---|---|---|
| B1 | Ledger core: migration, registry, `beat`, D1 counters, ADR | worker-hard | none | none |
| B2 | Wire `scheduled()` through `beat`; the waitUntil guard | worker-hard | B1 | index.ts token |
| B3 | Coverage probe error kinds and escalation (#632) | worker | none | QB5 before merge |
| B4 | Daily check: GitHub pull, lateness, tracking issue | worker-hard | B1, B2 | index.ts token; QB1, QB2 |
| B5 | Push endpoint, public last-check read, host wrapper | worker-hard | B1 | QB3 before merge |
| B6 | Credential expiry source (#2160) | worker-hard | B4, B5 | QB3 |
| B7 | Weekly sections: jobs, D1 per tick, credentials; admin read | worker | B4, B8 | QB7 |
| B8 | Weekly section: support ticket counts (#1967) | worker | none | QB6 before merge |
| B9 | `scheduled-watch.yml`, the checker's watcher | worker | B5 | none |

**Two slots.** Slot 1: B1, B2, B4, B6 (the critical path, about 5 days).
Slot 2: B3 and B8 at once (no ledger dependency), then B5 when B1 merges, B9 after B5, B7 after B4.
B8 merges before B7 because both edit the weekly report's facts, headline and body.
B6 and B7 can run together: B7 reads `credential_states`, which exists from B1.

## Hot-file lines

- `backend/src/index.ts`, B2: one import line; line 2083 (`export default guardD1Handlers(workerHandlers);` becomes `guardD1Handlers(heartbeatHandlers(workerHandlers))`); and the job's call expression on, or on the line after, each `ctx.waitUntil(` at 982, 1002, 1026, 1054, 1078, 1099, 1132, 1173, 1195, 1213, 1233, 1255, 1278, 1302, 1326, 1349, 1376 (30-minute) and 1429, 1433, 1442, 1450, 1463, 1469, 1488, 1504, 1527, 1547, 1569, 1591, 1610, 1628, 1667, 1708, 1759, 1795, 1855, 1887, 1926, 1969, 1990, 2010, 2029, 2044, 2060 (daily). Nothing else.
- `backend/src/index.ts`, B4: one import line, and one `ctx.waitUntil(beat("heartbeat-check", ...))` block of about 15 lines inside `if (!isNonProductionEnv(env))` of the 30-minute branch, after the `runOidcLogoutRetryTick` block (ends at 1389).
- `AGENTS.md` (B2): one sentence in "Dev D1 shares production users", by the manager's leave.
- `.context/decisions/README.md`: the manager adds the ADR rows (B1's new ADR, B8's amendment of ADR 0112) at the seam.
- Not touched: `backend/wrangler-sccn.toml` (no new trigger; the secret is set by the owner), `shared/openapi.json`, `src/commands/admin.ts` (no CLI command in G2b; the JSON of the admin route is the admin view), the shard timings, `test.yml`.

## Owner steps (after merge, before or at release)

O1 set `HEARTBEAT_PUSH_SECRET` on the production Worker; O2 mint tokens with `scripts/ops/mint-heartbeat-token.ts` into the nemar-cli repository secret `HEARTBEAT_TOKEN` and the host token files; O3 wrap the host crontab lines and flip `wired` in a pull request; O4 check the nemarOrg App installation (QB2); O5 merge the docs pull request on `nemarOrg/docs` (the admin operations page) that the manager opens at the seam.

## Owner questions

| ID | Question | Options | Recommended | Default may apply |
|---|---|---|---|---|
| QB1 | Where does the daily check report within a day? | (a) one tracking issue on `nemarDatasets/.github`, `@nemarAdmin` on open and on each new problem; (b) an issue on nemar-cli, needing the nemarOrg App to write issues there (unverified); (c) the weekly report only, which misses "within a day" | (a): same repository, credential and audience as the weekly report; no mail | No: a new public surface |
| QB2 | `nemar-db-backup` is private. What reads its run list? | (a) the nemarOrg App installation (`GITHUB_APP_INSTALLATION_ID_NEMAR_ORG`) if it covers that repository with Actions: read; (b) a push step at the end of `backup.yml` with a source token (an owner merge there); (c) `GITHUB_ADMIN_PAT`, person-bound | (a), no new credential; (b) if the App lacks it | No: credentials |
| QB3 | The push credential | (a) one new Worker secret, per-source HMAC tokens, rotation rotates all; (b) reuse `NEMAR_WEBHOOK_TOKEN`; (c) no push: hosts unmonitored, CI credentials unreported | (a); (b) is refused because that token also authorizes DOI webhooks | No: credentials |
| QB4 | Which host crons exist, and will the owner wrap them? | (a) the owner lists Hallu's and nemaring's crontabs (read only) and wraps each; (b) only Hallu's Zarr cron and `hallu-sync.sh` now | (a); entries stay `wired: false` until then | Yes: unwired entries raise no attention |
| QB5 | #632 escalation (program Q18: "error kinds now, escalate after two consecutive permanent kinds"). What is "consecutive"? | (a) the drift run re-probes once after 15 minutes and opens P1 only if both are a permission majority; (b) two consecutive weekly runs, state from the previous run's artifact | (a): P1 the same day, no state across runs | No: alert policy |
| QB6 | #1967 in a public report | (a) counts of unrestricted tickets with no excluded account, and attention for an escalated ticket untouched for 7 days; (b) also the oldest tickets' references and queues; (c) keep #1967 as per-recipient mail, lifting P2's no-new-mail rule | (a); per-recipient lists stay in the admin portal | No: privacy |
| QB7 | #2160 credential names in the public report | (a) counts by state only, names and dates in `GET /admin/heartbeats`; (b) also name nemar-cli's own secrets, already public in workflow files and run logs | (a) | No: the issue keeps names out on purpose |

## What the design does not cover

- #1967: per-recipient digests, the `support_digest` preference (API, CLI copy, website) and owner-only restricted counts are not built; the admin portal's Mail tab stays the place for detail.
- #2160: the reusable probe in other repositories, re-enabling idle repositories' schedules (the check only reports `disabled_inactivity`), the credential register (admin docs), moving to non-expiring credentials and removing unread ones are owner or cross-repository work. Worker credentials probed: `GITHUB_ADMIN_PAT` and the GitHub App only; the Cloudflare token's type is unknown here.
- #2776 is measured, not answered: whether a tick fits in 1,000 is known from the first production week; cutting it is other groups' work.
- #632: the CLI's table does not show the kinds (`src/commands/admin.ts` is hot); the JSON carries them.
- nemar-observability's own Worker cron is seen only through its `health-monitor` workflow. A stolen push token can report a false `ok` for its own source's jobs (stated residual).
- The backup's cadence entry follows whatever `backup.yml` says on its `main`; when nemar-db-backup#6 merges, the manager changes the entry the same day.
