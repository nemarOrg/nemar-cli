# Program board, December 2026

Owner: the lead (manager id `program-lead`).
Managers read this board at every tick and write to it only through the lead (SendMessage to the lead session, `triage`).
Plan: [plan.md](plan.md) (advisor plan with the owner's answers in section 7.0); milestones: [milestones.json](milestones.json).

## Owner decisions of 2026-12-03

- Nemar private is 0.11.0 (nemarOrg/nemar-private#143, tracking #2737); everything else ships as 0.10.x patches; #2349 waits for the next minor after 0.11.0.
- One GitHub milestone per patch release; 0.10.70 to 0.10.80 created (milestones 2 to 12, 112 issues); 0.10.81 to 0.10.95 stay provisional in milestones.json.
- The ten program defaults in plan section 6 are accepted.
- Replace the export-based D1 backup with Time Travel plus a daily export with retries; amend ADR 0004 and decide #1734 there.
- Managers may apply a stated default past a posted deadline, except for switches, DOIs, visibility and production writes.
- Managers review (pr-review-toolkit, at most two rounds, every finding fixed or rejected with a reason) and squash-merge phase PRs into their own epic branch on that PR's green Tests run; the epic-to-dev merge and every dev-to-main release belong to the lead.
- Workers and reviewers on Opus medium (hard cards Opus high, mechanical cards Haiku max); never Sonnet.
- 2026-12-04 routing amendment (owner): implementers also run on Codex, about half and half: Opus medium -> gpt-6.2-sol medium; Opus high/xhigh -> gpt-6.2-sol xhigh; all of it on Codex if Claude dispatches are refused for usage. PR review stays Claude Opus medium. Codex dispatch per the manager-loop skill's platforms.md recipe.

## Streams

| Stream | Manager | Milestones | Epic branch | State | Last tick |
| --- | --- | --- | --- | --- | --- |
| 0.10.69 release | lead | release PR #2748 | dev -> main | done: backend live 2026-12-04 02:15:45 UTC | 2026-12-04 |
| R0 close-out sweep (34 likely fixed) | g1-ci-foundation (pre-screen wave) | 0.10.70 (part) | G1 epic | starting | |
| G1 CI and test foundation | g1-ci-foundation | 0.10.70 done on dev; 0.10.71 (G1b), 0.10.76 | G1a merged (#2801, 5a18112f); G1b epic #2813 feature/issue-2813-epic-g1b-test-isolation | G1b merged to dev (#2871, fee905e6) for 0.10.71 | 2026-12-04 |
| G2 runtime reliability floor | g2-reliability-floor | 0.10.72 done on dev; 0.10.74 (G2b) | G2a merged (#2800, 3ea42b71); G2b epic #2804 feature/issue-2804-epic-heartbeat-ledger | G2b: B1 #2806, B3 #2815, B8 #2814 merged into epic #2804; B2, B5 next after the 08:00 UTC budget reset (paused) | 2026-12-04 |
| G8 wave 1 Zarr failure truth | done (manager finished) | 0.10.75 (#1806 to 0.10.76) | merged to dev (#2808, f9d52544) | done; staging exits 77 until owner step 0 | 2026-12-04 |
| MeSH mirror #2731 | done | 0.10.71 | merged to dev (#2807, c32ef342) | done; issues closed | 2026-12-04 |
| OpenNeuro 24 h #2713 | on-streamline session | 0.10.72 (Release A, epic-to-dev about 2026-12-05), 0.10.74 (Release B, F1, about 2026-12-07) | feature/issue-2713-epic-openneuro-24h | running | |
| Compute program | compute driver | (own) | various | running | |
| Cost loop #2633, publication queue | paused, owned | | | paused | |

At most six streams and ten implementer slots in total; never more than four of the twelve groups at once.

## Hot-file tokens

A hot file needs the token before a card edits it; ask the lead, who records holder and expiry here.
Hot files: `src/commands/admin.ts`, `backend/src/index.ts`, `backend/wrangler-sccn.toml`, `shared/openapi.json`, `shared/contract/account-copy.ts`, `test/unit-pure-timings.json` and the other shard timings, `.context/decisions/README.md`, `.github/workflows/test.yml`.

| File | Holder | Since | Expires |
| --- | --- | --- | --- |
| `test/unit-pure-timings.json` | shared, append-only (one row per new pure test; no edits to others' rows) | 2026-12-03 | standing |
| `src/commands/admin.ts` (OpenNeuro) | on-streamline: P1 removes `--screen-wait-minutes`; P4, P2 register `import metrics`, `import held` | 2026-12-04 | Release A merge |
| `backend/src/index.ts` (OpenNeuro) | on-streamline: release sweep in the */30 production branch, `/stats` mount, P3 tick wiring | 2026-12-04 | Release A merge |
| `backend/wrangler-sccn.toml` (OpenNeuro) | on-streamline: `IMPORT_ADMIN_USER_ID` in [vars]; remove `AUTO_IMPORT_MIN_INTERVAL_MIN` | 2026-12-04 | Release A merge |
| `.context/decisions/README.md` | shared, append-only (own rows; G2 may reword the 0004 and 0097 rows it amends) | 2026-12-03 | standing |
| `backend/src/index.ts` (G2b) | g2-reliability-floor: B2 heartbeat wrap of every ctx.waitUntil in scheduled(), B4 block after runOidcLogoutRetryTick | 2026-12-04 | G2b epic-to-dev merge |

## Counters

- ADR numbers: 0153 g2-reliability-floor (transient condition answers 503 with Retry-After); 0154 g8-zarr-truth (processing host deploys only owner-signed tags); 0155 mesh-mirror-manager (MeSH mirror); 0156 to 0159 on-streamline (P1 release on verdict, P2 held causes, P3 pace and quarantine, F1 FIF scrub); 0160 g8-zarr-truth (failed conversion retried once on engine or reader change; partially supersedes ADR 0033); 0161 g2-reliability-floor (heartbeat ledger); 0162 g1-ci-foundation (default data host derives from the API host; partially supersedes ADR 0114); next free is 0163; the OpenNeuro epic holds its own on its branch and renumbers at its epic-to-dev merge. Ask the lead for a number; cite ADRs by title in code and cards.
- D1 migrations: dev's highest is 0176; the OpenNeuro epic holds 0177 to 0179; MeSH holds 0180; number at the gate, above the highest on dev and on any open epic branch.

## Owner queue

| Item | From | Ask | Decide by |
| --- | --- | --- | --- |
| Repin production `COMPUTE_RUNTIME_IMAGE` to nemar-process v0.1.6 right after the 0.10.69 deploy, before 03:00 UTC | release #2748 | owner step | at deploy |
| G2 A0 reads R3 (Workers Logs, dashboard; before 2026-12-04 12:00 UTC) and R1, R2, R4 (Analytics Engine and D1 analytics, need an Analytics-read token); commands in G2's reads/A0-production-reads.md | g2 | owner read | 2026-12-04 12:00 UTC (R3) |
| OpenNeuro Release A: merge the nemarDatasets/.github PR with P3's per-dataset concurrency group BEFORE the Worker deploys; then watch the first 24 h (dispatch counts, held causes, time to publish). Auto-publish of held mirrors mints DOIs (owner decision) | on-streamline | owner merge + watch | at Release A deploy |
| OpenNeuro Release B: nm099999 FIF-scrub canary, then corrections of on004078, on007523, on007353 in every version, then the combined OpenNeuro message | on-streamline | owner steps | after Release B |
| G8 release (0.10.75), signed host deploys (#1379, PR #2768, ADR 0154): (1) BEFORE the release reaches main: create an ed25519-sk signing key; on the host check git >= 2.34 and OpenSSH >= 8.2, place ~/.config/nemar/zarr-deploy-allowed-signers (absolute path, outside the clone), confirm the crontab sets no ZARR_DRIVER_REF; (2) right after auto-tag creates vX.Y.Z: sign and push deploy/vX.Y.Z; (3) on the host, `hallu-zarr.sh --verify-deploy` shows that tag (the first run after the release resets to main once unverified, the next verifies); until (1) and (2) every run exits 77 without touching the queue; (4) staging: sign deploy-dev/vN.0.0 tags; #1379 closes after one run on the node | g8-zarr-truth | owner steps | before the G8 release reaches main |
| G8 release (0.10.75), failed-row requeue (ADR 0160, PR #2791): after release the first reconcile treats every legacy failed row as stale; at most 25 re-arm unattended, above that all are held with FAILED REQUEUE PENDING ACK; preview with `hallu-zarr.sh --preview-engine-bump`, release with `touch /mnt/local/zarr-state/.zarr-engine-bump-ack` on the host | g8-zarr-truth | owner step | after the G8 release |
| nemarOrg/docs#161 (G2a docs) merge when 0.10.72 reaches production | g2-reliability-floor | lead merges for the owner | at 0.10.72 release |
| MeSH docs PR on nemarOrg/docs (closes docs#162: public lookup, enrichment, admin page) merge when MeSH (#2807) is in production | lead | lead merges for the owner | at the MeSH release |
| G8 dev merge (#2808): right after it, remove ZARR_DRIVER_REF=dev from the staging cron line, place the anchor, sign deploy-dev/v1.0.0 on the merge commit; staging exits 77 until then. Before the 0.10.75 release: remove ZARR_DRIVER_REF=main from the production cron | g8-zarr-truth | owner steps | at #2808 merge |
| Lead checks for #2822 (ADR 0162): after G1b's epic-to-dev, the first nightly shards run the production-host deny step; at the next release PR, e2e-upload runs it; after that release, the first deployed dev push runs it in passwordless-auth. Each must pass before #2822 closes | g1-ci-foundation | lead check | per event |
| G8 docs nemarOrg/docs#163 merge at the production release carrying G8; advisor-recommended GitHub tag ruleset on refs/tags/deploy/** and refs/tags/deploy-dev/** | g8 | lead merges docs; owner decides ruleset | at release |
| nemar-infisical H1 one-time setup (age key offline, R2 bucket nemar-infisical-offsite with lock and lifecycle rules, writer and reader tokens into Infisical, repo secrets and variables, host install and first run, cron, drills): checklist in nemarOrg/nemar-infisical#5 | infisical | owner session with the lead (Chrome) | open |

## Closed-on-dev ledger

Managers append `issue | PR | commit` here through the lead; the release review reads it.

| Issue | PR | Commit |
| --- | --- | --- |

## Log

- 2026-12-03: program set up; milestones 0.10.70 to 0.10.80 created; G1, G2, G8 wave 1 managers started.
- 2026-12-03: G1 started epic #2755; dev D1 read for #1057 run by the lead (nemarAdmin unused; test-user is id 3).
- 2026-12-03: G2 started epic #2757; lead ran R5 (Time Travel available on nemar-db); R1-R4 queued for the owner.
- 2026-12-05 ~22:00 UTC: owner set `MIRROR_PR_TOKEN` (approved in nemarOrg; the `fork-mirror` environment is limited to `main`, verified). Lead, by owner instruction, ran `hallu-zarr.sh --verify-deploy` on hallu (exit 0: deploy/v0.10.71 deployed, v0.10.70 refused as a downgrade) and wrapped the `hallu-zarr` and `hallu-sync` crontab lines with `scripts/ops/heartbeat-run.sh` (backup `~/.config/nemar/crontab.before-heartbeat-2026-12-05` on the host; the staging `--test` line is not wrapped, it has no registry entry).
- 2026-12-05 23:48 UTC (owner approved the production reads and the post-deploy runbook): ledger read at `GET /admin/heartbeats`: 63 jobs, 58 on time, 3 not wired, `heartbeat-check` FAILING (first production run 21:30:07 UTC, `TypeError`, no stack; `credential_states` empty as a result; fix in progress for 0.10.72), `observability-health-monitor` late (no row yet; re-read after the check is fixed). `hallu-sync` reported ok at 23:00 UTC; `hallu-zarr` has not reported, because the wrapper reports when a run ends and the 22:30 run was still converting (a long drain can outlast the registry's one-hour grace: decide the grace before flipping `wired`). Ticks: 30-minute tick 160 to 161 D1 calls, release sweep tick 5 (posted on #2776, which closes after the first daily tick). Runbook: `nemar admin import held` = 5 held (3 license-unknown, 2 no-rule; none release-gate or data-unverified, so no finalize); `screen-batch` batch 5 on the two no-rule mirrors (on008003, on003987) dispatched; `fleet sweep availability --all --summaries` stored 1,026 summaries, 1 dataset fails every pass (not yet named: the route's JSON carries no id). `import metrics`: 49 mirrors not public 24 h after the snapshot (27 quarantined, 14 upstream-inaccessible, 5 held-for-screen, 1 mirror-lag, 2 unknown), which #2868 and #2869 (ADR 0164) address. Closed #2714 #2715 #2716 #2717 #2721 #1967 #632 with receipts; open on 0.10.71 until their events: #1515 (03:00 UTC sweep), #2822 (nightly shards and first deployed dev push), #2776 (daily tick), #2160 (credential rows). Installed CLI on the laptop updated to 0.10.71.
- 2026-12-05 ~23:55 UTC: 0.10.72 work started (Fable agents, one effort step down): `heartbeat-check` TypeError fix; #2868 (mirror tree gate, ADR 0164); #2797 and #2892 (compute-derivatives flakes) and #2860 (d1-migration-check temp dir). Not started: #2859 (25 Miniflare suites), #2839 (docs), #2869 (owner restore step after #2868 and website#646). #2799 (merged, cf8a30a6) still owes its CHANGELOG entry at the 0.10.72 seam.
- 2026-12-06 ~03:30 UTC (still the 2026-12-05 session; Fable agents one effort step down): merged into dev for 0.10.72: #2896 (e10724da; `heartbeat-check` failed in production because `fetch` was called with `redirect: "error"`, which workerd refuses and Bun accepts; five call sites now `manual`; a workerd test of the real scheduled entry; #2895 stays open until the ledger shows the check ok in production), #2899 (bce88de4; #2860 closed), #2898 (eff051c5; #2797 closed, #2892 open: cause unconfirmed, the stand-in now logs it), #2897 (9e3187b8; #2868 closed: mirror passes the tree gate only with an applied recovery report covering exactly the missing keys; r1 2 Important + 5 suggestions fixed, r2 2 Important fixed, one CI failure of its own fixed; migration 0186). Owner rulings: #2900 = fix the copy for a missing object over 5 GB from an unpinned source (implementation started); pending: re-pull of an incomplete mirror (ADR 0111 amendment), on006159 needs an applied recovery run, ledger `last_error` stays class-only (lead default, ADR 0161). Not in #2897: sticky `quarantined` blocks only the automatic release; availability not on the API record (website#646); docs pages. Plan packs pushed, no PR: `chore/plan-g5a-accounts-access` (12 owner questions, Q4 to Q9 and Q11 take no default) and `chore/plan-g4a-deposit-path` (11 owner questions; #1934 reproduced locally); first waves need no owner answer and are not started. G3a (0.10.73) not started: the plan gives it to the cost loop's manager. Owed at the 0.10.72 seam: #2799's CHANGELOG entry, seam review, release PR.

## Rulings

- 2026-12-04: merge gate for phase PRs into an epic: green when every Tests check passes and the only non-pass is a cancelled or E403 `publish` job whose exact version answers 200 on registry.npmjs.org (logged per PR); G1 card A11 fixes the class. Refined 2026-12-04: the head's Tests run must also show completed/success in `gh run list --commit <sha> --workflow Tests` (checks can exit 0 while Tests is still queued).
- 2026-12-04: G1 daily agent limit 50 for 2026-12-03/04.
- 2026-12-04: #2724 instance fix (seam in src/lib/import-openneuro.ts) handed to the OpenNeuro epic; G1 keeps the class guard.
- 2026-12-04: G8 owner answers: owner-signed deploy tags, signed deploy-dev tags for staging, ed25519-sk single signer.

## Rule: deployed dataset workflows

A change to a workflow in nemarDatasets/.github that nemar-cli keeps an authoring copy of (`.github/dataset-workflows/`) lands together with its nemar-cli sync PR to dev, in the same lead window; `test/dataset-workflow-parity.test.ts` otherwise fails unit-pure shard 3 on every open PR (happened twice: .github#173 then #2752; .github#174 then #2824).

## Unplaced issues (no milestone until their group's slot exists)

#627, #998 (G10); #2796, #1068, #1483 (G8 wave 2; #2796 needs a design before any reconversion, shared owner question: keep prior good stores during a --clean rebuild); #1656, #1679 (G6). #520 moved to 0.10.73 (G3a).

## Patch notes for later groups

- Release notes for G8 (0.10.75): the Zarr index may now carry the optional `empty_reason: "no_raw_recordings"`; readers (website, EEGDash, biosigio clients) must tolerate it. A run that would leave a serving dataset with zero stores refuses without `--ack-remove-all-stores`.

- G3: `s3Cfg` in backend/src/services/dataset-reindex.ts duplicates `s3OptionsFromEnv` but drops `S3_ENDPOINT_URL` (hand-kept copy, P8).
- 2026-12-04 01:50 UTC: 0.10.69 merged to main (b6412aa2); owner repins COMPUTE_RUNTIME_IMAGE after deploy.
- 2026-12-04: MeSH epic placed in 0.10.71; D1 export must skip the mirror's derived and FTS5 tables (told G2).
- 2026-12-04: OpenNeuro epic placed: Release A 0.10.72, Release B 0.10.74; ADRs 0156-0159; #2724 seam patch accepted by on-streamline.
- 2026-12-04: three streams edit backend/src/index.ts and backend/wrangler-sccn.toml (G2, MeSH, OpenNeuro), and two edit src/commands/admin.ts (MeSH, OpenNeuro): each epic-to-dev merge rebases on dev and the lead checks those files at the gate. #2161, #1320, #1993 go into OpenNeuro P3's acceptance; #1370, #1904, #2693 are settled by production reads in Release A's first-24-hour watch.
- 2026-12-04 02:15:45 UTC: 0.10.69 backend live (deploy run 47246092546; the first run 47245995667 failed its gate on the Miniflare D1 flake, sent to G1b as its first card). Owner repin of COMPUTE_RUNTIME_IMAGE due before 03:00 UTC.
- 2026-12-04: G8 merged #2768 (signed host deploys, ADR 0154) into its epic; the lead will not open the release that carries it until owner step (1) is confirmed.
- 2026-12-04: #2772 (#1280) made a draft by the lead so it cannot merge into dev when #2801's branch is deleted; #1280 moved to 0.10.71 pending the owner's DEV_EMAIL_ALLOWLIST answer.
- 2026-12-04: G1a merged to dev (#2801, merge 5a18112f); issues #2424 #1057 #2128 #1764 #2771 #2679 #2751 #1349 closed with receipts; #2772 retargeted to dev as a draft.
- 2026-12-04: #1057 dev seed run by the lead: pre-read as expected, seed applied, post-read test-user -> nemarAdmin, five fixtures with trailing hyphens, test-web NULL; nemarDatasets invitation scan for test-user-gh running.
- 2026-12-04: owner answers: G2b QB1 (a), QB3 (a), QB5 (a), QB6 (a); #2808 merge when green; MeSH trigram probe run by the lead (passed: [{"rowid":1}]; probe D1 deleted); #2812 (re-enrich outage-stripped datasets) yes, in 0.10.73.
- 2026-12-04: safety monitor flagged the MeSH manager (instruction poisoning); lead reviewed its commits, #2812 and #2807 (only docs, the dev merge and the granted cron line) and its own account: no instruction taken from read content, no production command; the 'outside agent' its workers reported to was its own id. Resumed. One stray write: impl-F2 put a backup file in /tmp/x and removed it.
- 2026-12-04: G2a merged to dev (#2800, merge 3ea42b71).
- 2026-12-04: owner authorized the lead to merge owner-window PRs on his behalf and to work through owner steps with him in Chrome. Merged nemarOrg/nemar-db-backup#6 (f98e68fd; daily export, retries, Time Travel bookmarks, MeSH tables skipped) and nemarOrg/nemar-infisical#5 (2677e7df; offsite backup scripts, dark until the H1 setup).
- 2026-12-04 05:01 UTC: SECURITY: production D1 held live copies of the seeded CI keys (test-admin admin key nemar_test_9f57c, last used 2026-12-04 04:59:27 UTC; test-user nemar_test_aeef8, last used 2026-03-18). Revoked by the lead with the owner's approval through the owner CLI (rows 2 and 3, revoked_at 05:01:14/16). Verified: dev /users/me 200, production 401; dev copies still used by CI at 05:02. Root-cause investigation running; a CI 401 watch is on; the fix goes through G1.
- 2026-12-04: MeSH docs PR being written for nemarOrg/docs (closes docs#162), held until MeSH is in production.
- 2026-12-04: root cause of the production key use: test/contract-live.test.ts:141 leaves the admin key in the shared test config; test/datalad-commands.test.ts clones a missing dataset, dev 404s, the CLI falls back to data hosts chosen by build (source run: https://private.nemar.org, production), which authenticates against production D1. Since #1978 (2026-10-27). Seed reached production 2026-01-15 before dev had its own D1. Fix plus guards handed to G1b as a security-first card (0.10.71).
- 2026-12-04 05:12 UTC: owner approved; lead tombstoned the five production fixture accounts (ids 7-11) through DELETE /admin/users/by-id (masked, revoked, no live tokens). Dev untouched.
- 2026-12-04: MeSH docs PR nemarOrg/docs#164 open (closes docs#162); merge at the MeSH production release; its policy line in policies/ai-use.md needs its effective date set to the merge day; admin/commands.mdx regenerates after release. Docs note: the public lookup matches preferred labels only (as NLM does); entry terms are used by enrichment only.
- 2026-12-04: G2 paused at its daily budget; resume after 08:00 UTC with B2 (beat wrap of scheduled()) and B5 (push endpoint). Owner queue for G2: QB2, QB4 (default), QB7; Q1/Q2 on #2757; production reads R1, R2, R4 (R3's window has expired).
- 2026-12-04: MeSH mirror merged to dev (#2807, merge c32ef342; F2 #2819 683a2862 into the epic first, dev merged into the epic by the lead at fd34c228). #2730, #2731, #2732-#2736 closed with receipts. Worktree epic-mesh-mirror kept: it holds the manager's uncommitted board edits.
- 2026-12-04: G1b merged #2830 (S1, #2822, ADR 0162) into its epic as fbf34e85; the deny step proven in api-test and e2e-sandbox (7 production hosts resolve to loopback; dev reachable). Known limit: the docs session host is not denied (session, not key).
- 2026-12-04: G8 wave 1 merged to dev (#2808, merge f9d52544; dev merged into the epic by the lead at b7051d8a, ADR conflicts resolved, tolerated gaps now 146 and 156-159). Closed #1833 #2192 #1802 #1666 #1567 #1805 with receipts; #1379 open until one signed run on the node; #1803 #2292 open for owner steps; #1806 in 0.10.76. Owner step 0 (staging cron) due now.
- 2026-12-04 07:35-07:48 UTC: RELEASE 0.10.70 (#2836, merge 49025ebb, tag v0.10.70 at 97c16096): G1a, MeSH, G2a, G8 wave 1, seam fixes #2835. Backend deployed once (run 47290396945). Owner signed deploy/v0.10.70 (verified on the host: next run deploys it). MeSH first sync by the lead: 31,110 descriptors, 267,012 terms, freshness current; public lookup answers with NLM attribution. Docs merged: nemarOrg/docs#161, #163, #164. Host cron lines no longer set ZARR_DRIVER_REF; anchor in place; staging verified on deploy-dev/v2.0.0 (v1.0.0 signed a pre-G8 commit by a pasted-line wrap; superseded).
- 2026-12-04: lead removed 32 merged worktrees (disk 18 GiB -> 37 GiB free).
- 2026-12-04 (owner): a nemar-process related merge into dev is coming; it counts toward the next release (0.10.71) and goes to production with it. Lead watches for the PR, gates it (merge gate, Claude review if not already reviewed) and includes it in the 0.10.71 release PR and changelog. Not yet opened at 09:20 UTC.
- 2026-12-04 ~10:05 UTC: lead merged nemarDatasets/.github#175 (comment ADR 0154 -> 0158) before syncing the live epics; G1b and G2b epic heads went red on dataset-workflow-parity. Fixed by cherry-picking beb83f0f onto both (G2b 624d0695, G1b b81c45de). Rule already in memory: sync every live epic in the same window as any .github onboarding change.
- 2026-12-04: OpenNeuro Release B = #2799 (F1, FIF scrub, ADR 0159), green at 7b0bfd09, HELD off dev until the 0.10.71 release PR merges, then merged by the lead for 0.10.72 (milestone set). Owner after its deploy: canary C12 on nm099999, then corrections on007523, on004078, on007353 per .context/scrub-runbook.md "FIF recordings (ADR 0159)", each with a public issue first.
- 2026-12-04 12:16 UTC: #2852 (nemar-process floor memory) merged by the owner's account before its review fixes; lead's fix PR (branch fix/floor-memory-review) must merge before the 0.10.71 release PR. website#644 (quality record cap 4 MiB) merged to staging; website#643 merged.
- 2026-12-04: OpenNeuro 24h track HANDED TO THE LEAD (on-streamline session closing). Lead owns:
  1. 0.10.71 (Release A, #2838): after deploy merge nemarOrg/docs#165 and #166; with the owner run `nemar admin dataset publish screen-batch` (paced, runbook 4b) and `nemar admin fleet sweep availability --all --summaries` (runbook 5); close #2826; first-24h watch per .context/plans/openneuro-24h/ runbook (reconcile #1370, #1904, #2693; count import_auto_rescreen rows with reason `stale`). (#2851 + .github#175 done.)
  2. 0.10.72: #2799 (F1) then owner C12 on nm099999 and corrections on007523, on004078, on007353 (public issue first; private only during each run), .context/scrub-runbook.md "FIF recordings (ADR 0159)".
  3. After the corrections: the owner sends the one combined OpenNeuro message; draft /Volumes/S1/nemar-work/openneuro-communique/draft.md needs the FIF outcome added (lead drafts, owner sends).
  4. Owed to the owner (production read, owner queue): count of hand-made batch acknowledgments since 2026-11-28 on screens short only on `time` or `recordings-unread` (non-mirror datasets).
  5. Follow-ups: #2811, #2827, #2828, #2829, #2837, #2839, #2797, #2753, #2720 (to be placed in milestones).
  Worktree epic-openneuro-24h holds two board-only local commits (droppable); f1-fif-scrub holds #2799's branch.
- 2026-12-04: G2b epic #2863 merged into dev (c212b4d3) for 0.10.71; owner set HEARTBEAT_PUSH_SECRET (Infisical prod /backend + Worker), HEARTBEAT_TOKEN, hallu header file (verified 17:5x UTC). Sweep: closed #1513, #1491, #1058; #1515, #1518, #1977, #1396 stay on 0.10.70 pending owner checks. Owner rule: issues stay on their milestone until a release addresses them.
- 2026-12-04 ~15:50 PT: G1b merged into dev (#2871, fee905e6) after seam r1 (5 fixed), owner items (mesh-store-d1 on the keeper, ADR 0162 accepted; G9 #2772, rest of G5 #2859, G6 #2377 descoped), r2 delta clean. Closed #2813 #2849 #2837 #2207 #2431 #2823 #2688 #2420 #1438. b4 drift: nemar-process #164 broke the recipe drift test on every PR; owner chose the b3 pin, #2872 merged (19c6c92f); #2866 must undo the pin when b4 ships (owner: image release, sign, repin COMPUTE_RUNTIME_IMAGE). test.yml token released.
- 2026-12-04 ~16:40 PT: 0.10.71 release prep: milestones reconciled (Release A phases and G2b issues into 0.10.71; #2730/#2731 to 0.10.70; #1515 to 0.10.71; #2434 #1280 #2839 to 0.10.72; #2332 #1885 #2377 to 0.10.76); #1798 closed on the fee905e6 dev push; release seam review ready-with-fixes, fixes and CHANGELOG in #2874 (r1 3 Important + 5 suggestions fixed, 1 rejected); release PR body drafted, opens after #2874 merges.
- 2026-12-05 ~14:00 PT (loop stopped; session by hand, agents on Fable one effort step down by owner instruction for this session): #2866 (b4 registry move) had merged to dev at 18:49 UTC by the owner's account, after the handoff; folded into the 0.10.71 CHANGELOG and release body. Merged: #2874 (28039eee), #2888 (d6b266fc; hand-made mirror of outside PR #2709, r2 approved, #2709 and #2622 closed; the mirror workflow failed because MIRROR_PR_TOKEN is not set in the fork-mirror environment), #2889 (2bdd1bb6; delta seam review fixes: a b4 floor re-run is by hand, the daily dispatcher is off in production). Release PR opened: #2890. Outside PR #2641 (bru): r1 changes needed (stale marker across attempts, one 403 marking a shard, divergence from ADR 0158's refusal lane); lead carries the fixes on fix/pr-2641-upstream-refusal-lane for 0.10.72 (worktree fix-2641-refusal-lane, ADR 0158 amended, r2 fixes in progress), held off dev until #2890 merges. Owner: staging COMPUTE_RUNTIME_IMAGE repin to v0.1.8 owed since #2866 reached dev; production repin right after the 0.10.71 deploy; set MIRROR_PR_TOKEN. Worktrees removed: pin-process-b3, g1b-dev-merge-gate.
- 2026-12-05 21:05 to 21:10 UTC (owner: "you can drive them"): lead merged the release PR #2890 (merge commit efc46818, green after one rerun of the flaky compute-derivatives test, filed as #2892); auto-tag v0.10.71, one production deploy from the strip commit 8ed8ec72, /health answers 0.10.71; lead repinned COMPUTE_RUNTIME_IMAGE to the nemar-process v0.1.8 digest on staging (before the merge) and on production at 21:07 UTC, about a minute after the deploy. Then for 0.10.72: #2891 merged (7448d352; outside PR #2641 closed), #2799 (F1 FIF scrub) merged with dev at 2b49f6c6 (conflicts: ADR index, adr-index TOLERATED_GAPS now [146], timings), waiting on CI. Still the owner's: sign deploy/v0.10.71 (key is the owner's), MIRROR_PR_TOKEN, post-deploy runbook (import held, screen-batch, availability sweep), hallu cron wrap, docs #165 #166 #167, website release.
- 2026-12-05 ~21:40 UTC: owner signed and pushed deploy/v0.10.71 (on 8ed8ec72); npm latest is 0.10.71. Lead, by owner instruction: merged docs #165, #166, #167 and #169 (command reference regenerated from the v0.10.71 tag); ran the website release (prepare-release to 0.2.49 at 706a185, staging CI green on attempt 3 after two timing flakes, website#650 and the quality-view drawing budget; release PR website#651 merged, v0.2.49 tagged, Release workflow green); merged #2799 into dev (cf8a30a6) for 0.10.72, which came without a CHANGELOG entry (owed at the 0.10.72 release seam). Still the owner's: MIRROR_PR_TOKEN (steps given), the production post-deploy runbook (import held, screen-batch, availability sweep), the hallu cron wrap, hallu-zarr.sh --verify-deploy. Open: observed-event closes for #1515, #2822, #2776 and the Release A and G2b issues; flake #2892.
