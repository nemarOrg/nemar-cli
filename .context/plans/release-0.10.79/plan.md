# 0.10.79: accounts-access (G5b), runner feeding, and the 0.10.77/0.10.78 follow-ups (milestone #11)

Release 0.10.79 carries the program's G5b accounts-access slice (one SQL time rule and an expiry migration, keyed address hashes, device sign-ins that do not pile up keys, the cookie half of the sign-in rate limit, collaborator attestation),
the automatic runner feeder that the b7 promotion showed missing,
and every other issue open in the milestone on 2026-12-17 (37 issues; the owner kept them all).
Integration branch `feature/epic-0.10.79`, cut from `origin/dev` at `13577e518` on 2026-12-17 (version 0.10.79-dev1).
Plan pack: this folder, on branch `chore/plan-0.10.79` (worktree `/Volumes/S1/nemar-work/worktrees/plan-0.10.79`).
Work folder: `/Volumes/S1/nemar-work/rel79/` (production log `log.md`; card evidence under `<card id>/`).

## 0. How the manager uses this plan

Start prompt (Claude Code: prefix with `/loop ` and give no interval):

```text
You are the manager of nemar-cli 0.10.79 (milestone #11).
Run one tick of the runbook at /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/runbook.md, exactly as written, using the project:manager-loop skill.
The state is the board beside it: /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/board.md.
Your manager id is mba-claude-opus, the same on every tick.
Do not write product code.
Do not change the plan, a card, a gate, the parity, or a budget limit.
When the runbook says to stop or to ask, or does not cover what you see, record it on the board, ask the owner with a structured question, and stop that thread of work.
```

The lead and the manager are one agent at the owner's request (2026-12-17, "follow the manager-loop with you as the manager"): every judgment call is recorded with `mb decide ... --by lead`.
Precedence: the owner's later instructions override this plan; AGENTS.md overrides the plan.
No question class takes a default at its deadline.
Routing: no frontier trigger; the frontier tier only when the owner asks.
Merge authority (default, accepted with the milestone): step PRs squash-merge into `feature/epic-0.10.79` after their own `project:pr-review-toolkit` review converges and every check is green; F3 merges into nemar-process `dev` and W1 and W2 into website `staging` after the same gate. The owner merges the epic into `dev`, the release PR into `main`, nemarOrg/neuroschema (N1), nemarOrg/docs (E2c), `nemarDatasets/.github` (E2b), any dataset repository PR, and sets every switch.

## Routing (owner, 2026-12-07, unchanged)

Implementers run on Codex (`gpt-6.2-sol`, medium for `implement`, high for `hard`, `gpt-6-luna` max for `simple`).
Planning, rulings, card writing and every `pr-review-toolkit` review stay on Claude (Opus; medium for reviews).
A Claude implementer (Opus) only when a card needs computer use or Codex is unavailable.

## Parity, slots and budget (defaults, accepted with the milestone)

Copied from the 0.10.78 board: Parity as there; Slots `codex` 4 (implementers by default), `claude-worker` 2 (reviewers; a Claude implementer only for computer use or when Codex is unavailable), `claude-opus` 1 (lead); Budget as the 0.10.78 board's rows (Agents today, Agents this wave, Advisor consults). Reviews and review-fix rounds do not spend Agents today (owner, 2026-12-12).

## Owner decisions (2026-12-17)

- Scope: all 37 open issues of the milestone stay in 0.10.79.
- #3268: the runner feeder gets its own owner switch beside the compute switches (`COMPUTE_RUNNER_FEED_ENABLED`); `backend/test/compute-switches-flag.test.ts` is amended to name it as absent from every table; the owner sets it in a reviewed PR. An amendment to the ADR "A job names its executor and its accounting class and a workstation runner pulls its work" records that a cron may dispatch to runners under that switch.
- #1733: keyed hash. An HMAC under an HKDF-derived key from `ENCRYPTION_KEY` with its own versioned label (reuse `backend/src/services/log-pseudonym.ts`), NULL without the secret; a migration sets every existing unkeyed `ip_hash` to NULL (both `web_sessions.ip_hash` and the `ip_hash` inside `device_auth_started` audit details).
- #1016: the owner's attestation recorded on the collaborator grant (who, when, text version; the text lives in `shared/contract/account-copy.ts`).
- Carried: the compute switches are the owner's (AGENTS.md); production promotion and every production write are the owner's; dataset repositories are LIVE.

## Owner decisions (second batch, 2026-12-18)

- Collaborator tiers: a grant is `read` (default) or an explicit `write` tier the owner grants with the same attestation; uploading needs a `write` grant AND the collaborator's own service access. Existing `read_write` collaborator rows are converted after a read-only count, as an owner-approved step (L6); active uploaders may keep `write`.
- records.json (#3155): the new fields are core neuroschema terms if they are core (the lead judged all three core), released as neuroschema 0.8.1 (adding optional terms is a patch); no extension shortcut. Card N1; E2b pins 0.8.1.
- nm000105, nm000106, nm000107 (#3255-#3257): each BIDS fix PR bumps the patch `Version`, so a fixed version and its DOI are published.
- The `sccn` cfman token may be used for read-only Analytics Engine, Observability and GraphQL queries during 0.10.79 (L2, L3, L4).

## Lead rulings (2026-12-17, amended 2026-12-18 after the pack reviews)

1. #3259 (image digest on the stamp): the 0.10.78 load-bearing check found the join through `compute_jobs.image_digest` sufficient. The lead measures it (card L2) before any card; L2 states the rule and the owner question if the rule fails.
2. #3255, #3256, #3257 are live published datasets. No implementer touches a dataset repository. The lead writes the exact owner steps (cards B5, B6, B7); the owner opens and merges each dataset PR; the lead runs the owner-approved revalidation and the C2 move.
3. #1545 (nm000110 requeue and the collapsed-store sweep) and every Hallu or Jamming command are the lead's, with the owner's approval per production write; no implementer runs on a host.
4. #3267 (Resend secret deletion) is owner step O1 (below).
5. Measurement before code: #2975, #1806 and #3104 start with a read-only measurement by the lead (L3, L4, L5), whose result completes their outline cards at checkpoint C1.
6. Migrations are allowed (A1, A2, A5 and any card that states one). Each takes the next free number when its PR opens. They are NOT serialized: when a second migration PR merges the epic in and finds its number taken, it renumbers to the next free number (unapplied files, so renaming is safe) and reruns its tests (queue.md). Numbers are not pre-assigned, because `dev` merges into the epic may carry migrations too. Migrations are proven by the repository's tests and CI, never by a local wrangler replay.
7. A4 (#1354): the cookie half is not built; A4 records why in ADR 0098 and closes the issue (design review: since 0.10.17 a forwarded visitor is keyed by their own address; a session key would add a D1 read on the auth path and weaken the per-address floor on code verification).
8. F1 is split: F1a (the administrator's `--eligible` runner path, available as soon as it merges) and F1b (the tick, on its OWN cron trigger every 30 minutes, `10,40 * * * *`, so its D1 statements never share the 30-minute tick's allowance; the cron guard at `compute-pipeline.ts:1194` re-checks the switch). The owner's decision said "the daily cron"; the 30-minute cadence is the lead's ruling, and the owner's switch PR states it.
9. D1 ships report-only; dispatching `run-pr-merge` needs a new owner switch `PR_MERGE_TAG_SWEEP_DISPATCH_ENABLED`, set nowhere, pinned by a flag test (a dispatch mints a version DOI that cannot be withdrawn).
10. A1 does not rewrite `tokens` (no writer sets it; tokens are API keys). L7 reads the ISO-shaped counts before A1 merges, and D1's caps before D1 merges.
11. A2's migration runs before the Worker deploys, so the old Worker's last unkeyed hashes survive it; A2 writes the owner's post-deploy clearing statements into its migration header, and POST runs them (owner-approved).

## The C2 move (#3105), per dataset

`nemar admin fleet enforce <id> --force` (dry run; read the plan it prints), then `nemar admin fleet enforce <id> --force --apply`; confirm `gh api repos/nemarDatasets/<id>/rulesets --jq '[.[] | select(.name=="NEMAR branch protection" and .enforcement=="active")] | length'` prints 1; remove the classic protection (`gh api -X DELETE repos/nemarDatasets/<id>/branches/main/protection`, owner-approved) unless `enforce --apply` already removed it; confirm `gh api repos/nemarDatasets/<id>/rules/branches/main --jq '[.[] | select(.type=="required_status_checks")] | length'` prints at least 1. Every write here is owner-approved and logged in `/Volumes/S1/nemar-work/rel79/log.md`.

## O1 (#3267), the owner's

When the owner says 0.10.77 and 0.10.78 have settled: `bunx cfman wrangler --account sccn secret delete RESEND_API_KEY -c backend/wrangler-sccn.toml` and `bunx cfman wrangler --account sccn secret delete RESEND_API_KEY -c backend/wrangler-sccn.toml --env dev`; check: `bunx cfman wrangler --account sccn secret list -c backend/wrangler-sccn.toml` and the same with `--env dev` do not list `RESEND_API_KEY`; then a sign-in code mail arrives on production (the owner signs in once). Then the owner moves the secrets manager's SMTP off Resend and closes the Resend account. A Worker rollback past 0.10.77 after the deletion stops mail; roll back first if ever needed.

## Goal

After 0.10.79:
every expiry is written and compared in one SQL time format, and stored rows are normalized;
stored address hashes are keyed and the reversible ones are gone;
a device login surfaces orphaned keys of the same name;
the sign-in rate limit's keying is recorded and #1354 closed;
a collaborator grant carries its owner's attestation and is read or write, and upload needs write plus service access;
a promotion's recompute drains onto the runners without a person once the owner sets the feeder switch;
the 0.10.77 and 0.10.78 follow-ups and the older carried issues are each merged, measured and closed, or moved with a stated reason.
Each step merges into `feature/epic-0.10.79` (or its own repository's integration branch); the epic merges into `dev` after a seam review and the full CI run, and the release PR `dev` to `main` is opened, reviewed and handed to the owner.

## Steps

Tiers: simple, implement, hard, lead. Cards in `cards/`. Depends are enforced by the board.

| ID | Issues | Goal (one line) | Tier | Depends | Repo |
| --- | --- | --- | --- | --- | --- |
| A1 | #1286, #1359 | One SQL time module; every expiry written and compared SQL-side; one migration normalizes stored ISO-Z expiries (not `tokens`) | hard | - | nemar-cli |
| A2 | #1733 | Address hashes keyed by HMAC under their own HKDF label; a migration clears the unkeyed ones | hard | - | nemar-cli |
| A3 | #1329 | A device login and the key lists surface several live keys sharing one name; nothing revoked that is not provably the machine's own | implement | - | nemar-cli |
| A4 | #1354 | ADR 0098 records why the strict bucket stays keyed on the visitor's address; #1354 closes | simple | A2 | nemar-cli |
| A5 | #1016 | A collaborator grant records the owner's attestation and is read (default) or write; upload needs write plus service access | hard | - | nemar-cli |
| A6 | #1016 | A collaborator's GitHub role follows the tier: read -> pull, write and legacy read_write -> push (grant, tier change, reconcile) | hard | A5 | nemar-cli |
| F1a | #3268 | An administrator's `--eligible` fills the runners from the eligible queue (dry run lists memory) | hard | - | nemar-cli |
| F1b | #3268 | A production tick on its own trigger feeds the runners under the owner's new switch | hard | F1a | nemar-cli |
| F2 | #3260 | The observation schema and queue template are vendored at a pinned nemar-process commit with a drift check | implement | T4 | nemar-cli |
| F3 | #3261 | `nemar-runner image pull/check` stages a release's SIF by digest with the job's verified path | hard | - | nemar-process |
| F4 | #3251 | A signed CUDA image's recipe-version print is a fixture asserted like the CPU print | simple | - | nemar-cli |
| W1 | website#658 | The admin coverage view accepts `offered: false` entries | implement | - | website |
| W2 | #1016 | The website's invite form shows the attestation, offers read or write, and sends both | implement | GATE | website |
| N1 | #3155 | neuroschema 0.8.1: `signal_summary.channel_names`, `provenance.version`, `provenance.source_commit` (owner merges and tags) | implement | - | neuroschema |
| T1 | #3245 | The ledger concurrency failures are reproduced under load and fixed at their cause, or proven test timing and made deterministic | hard | - | nemar-cli |
| T2 | #3244 | `compute-derivatives.test.ts` is inside the default typecheck with its errors fixed | implement | - | nemar-cli |
| T3 | #3182, #2332 | unit-pure shard 1's Miniflare deaths are diagnosed and fixed or quarantined with a measured cause | hard | F2 | nemar-cli |
| T4 | #3154 | The onboarding workflow parity check compares a PR against the deployed copy at its base, strict on pushes | implement | - | nemar-cli |
| T5 | #2666 | Eight re-pull test headers are proven by mutation or narrowed | implement | - | nemar-cli |
| D1 | #3228 | A daily sweep reports a merged dataset PR left untagged; re-dispatch only under a new owner switch and only on an unmoved `main` | hard | F1b | nemar-cli |
| D2 | #3236 | The strip script pages the whole catalog and fails loudly on truncation | simple | - | nemar-cli |
| D3 | #3195 | `admin doctor` fix mode under `--json` prints exactly one JSON document | simple | - | nemar-cli |
| D4 | #3167 | The Zarr source check reads a truncated listing as unverifiable; the other two readers are pinned by tests | implement | - | nemar-cli |
| D5 | #1533 | Every 0.10.8 review item is already done, declined or split (union merged in #3173): the lead verifies, comments and closes | lead | - | - |
| D6 | #3157 | Versions get a branded type (bare against tag) at measured call sites | implement | D4, E1, E2a | nemar-cli |
| D7 | #1515 | The fix shipped in #1517 and #2865: the lead reads nm000284's stored finding (read-only) and closes | lead | - | - |
| D8 | #1316 | zod 4 across the repository with the OpenAPI generator working; runs alone, last | hard | A1, A2, A3, A4, A5, F1a, F1b, F2, F4, T1, T2, T3, T4, T5, D1, D2, D3, D4, D6, E1, E2a, E4, E6, A6 | nemar-cli |
| E1 | #2975 | A parallel downloader of one dataset no longer overloads D1 for everyone (partly landed as ADR 0173; dropped if L3 shows the bursts gone) | hard (outline until C1) | C1, E2a | nemar-cli |
| E2a | #3155 | records.json served with an ETag and edge cache | implement | - | nemar-cli |
| E2b | #3155 | The records emitter fills the three neuroschema 0.8.1 fields and pins 0.8.1; backfill `--missing` (owner merges and runs) | implement | N1 | nemarDatasets/.github |
| E2c | #3155 | The docs.nemar.org page for records.json | simple | E2a, E2b | nemarOrg/docs |
| E3 | #1977 | Delivered by #1978 (ADR 0114); the lead records a staging clone and annex get, or moves #1977 to 0.11.0 if staging holds no such dataset | lead | - | - |
| E4 | #1806 | Every served store has a verdict and an absent one shows as unverified | implement (outline until C1) | C1, D1 | nemar-cli |
| E5 | #1545 | nm000110 requeued and the catalog swept for collapsed stores | lead (owner-approved) | - | Hallu |
| E6 | #3104 | The largest unchecked-mirror-file reasons are measured and their readers fixed | implement (outline until C1) | C1 | nemar-cli |
| L2 | #3259 | Measure the stamp-to-job join; close or ask per ruling 1 | lead | - | - |
| L3 | #2975 | Measure the data host's D1 overloads since ADR 0173 (read-only) | lead | - | - |
| L4 | #1806 | Break down the NULL-verdict cohort by reason (read-only) | lead | - | - |
| L5 | #3104 | Count unchecked mirror files by reason word and dataset (read-only) | lead | - | - |
| L6 | #1016 | Count existing read-write collaborators; owner-approved conversion after REL | lead (owner-approved) | GATE | - |
| L7 | #1286, #3228 | Read ISO-shaped expiry counts (before A1 merges) and the dataset merge rate (before D1 merges) | lead | - | - |
| B5 | #3255 | nm000105 fixed in a patch version (owner merge), revalidated, C2 move | lead + owner | - | nemarDatasets |
| B6 | #3256 | nm000106, as B5 | lead + owner | - | nemarDatasets |
| B7 | #3257 | nm000107, as B5 | lead + owner | - | nemarDatasets |
| O1 | #3267 | Delete `RESEND_API_KEY` on production and staging; SMTP off Resend (section O1) | owner | - | - |
| M1 | - | Merge `dev` into the epic (dispatched when `dev` moves, and before GATE) | simple | - | nemar-cli |
| C1 | - | Checkpoint: outline cards E1, E4, E6 completed from L3-L5; anticipation pass | lead | L3, L4, L5 | - |
| GATE | - | Merge `dev` in (M1), seam review, epic PR into `dev`, full CI, owner merge | owner | A1, A2, A3, A4, A5, F1a, F1b, F2, F4, T1, T2, T3, T4, T5, D1, D2, D3, D4, D6, D8, E1, E2a, E4, E6, M1, A6 | nemar-cli |
| REL | - | Release PR `dev` to `main`, release review, owner merge; precondition: the website release with W2 in production (owner; check: the invite form on nemar.org shows the attestation and the access choice) | owner | GATE, W2 | nemar-cli |
| POST | - | Close issues with evidence; the post-release owner steps (F1b switch PR, D1 switch decision, A2-post clearing, L6 conversion, E2b merge and backfill, E2c, N1 tag, B5-B7, O1, E5) on the board | lead | REL | - |

GATE blocks on every nemar-cli code step (dropped steps leave its Depends, logged). Non-blocking, tracked to POST: E2b, E2c, N1, W1, F3, E3, E5, B5-B7, L2-L7 beyond their merge preconditions, O1.

Collisions and file ownership: `queue.md`.

## Risks

- R1: A1's migration rewrites expiry text in `auth_codes` and `orcid_link_intents`; a wrong rewrite keeps dead codes live or kills live ones. Read by: A1 review (a migration test on rows of each shape, an offset value untouched) and L7's counts before merge. Bad read: the advisor before merge.
- R2: A5 changes who may upload; a wrong gate either locks out an owner or lets a read collaborator upload. Read by: A5 review with a security lens (upload gate tests for every tier). Bad read: advisor.
- R3: F1b dispatches production jobs automatically once the owner sets its switch; a wrong cap read could flood the runners. Read by: F1a's and F1b's tests (room, race, switch-off touches nothing) and reviews (concurrency and security lenses); after REL, the lead's owner-approved `nemar admin compute pipeline run nemar-floor --executor runner --eligible --dry-run` before the switch is set, and the first tick's log line after. Bad read: the switch stays unset; owner decides.
- R4: D8 (zod 4) touches every contract; it needs the full suite. Read by: GATE's full CI. Bad read: D8 is reverted from the epic and moved, with the owner told.
- R5: E2 is cross-repository (four PRs, three owner merges, a neuroschema tag and an owner backfill); it may miss the release. Read by C1. Bad read: E2b/E2c move to 0.10.80 with a stated reason; E2a and N1 ship alone.
- R6: D1's report-only sweep on live datasets: a wrong predicate floods the audit log or reports noise. Read by: L7's merge rate and the first week of log lines after REL.
