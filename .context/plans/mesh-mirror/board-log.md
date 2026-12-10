# MeSH mirror epic #2731: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T15:08-08:00 | D1 generation-keyed tables in nemar-db; serve only activated releases | mesh-mirror-manager | owner said a D1 table; generations keep a half-loaded release unserved |
| 2026-12-03T15:08-08:00 | D2 FTS5 trigram over normalized preferred labels; B-tree for exact and entry terms; contains/startswith need 3+ chars | mesh-mirror-manager | NLM descriptor lookup is label-only (EEG exact answers []); trigram = substring parity; no contentless_delete dependency |
| 2026-12-03T15:08-08:00 | D3 one normalizeMeshTerm (NFKC, lowercase, trim, collapse ws) in TS only; ambiguous entry terms never correct | mesh-mirror-manager | measured: 267,012 normalized terms, each maps to exactly one descriptor in 2026 |
| 2026-12-03T15:08-08:00 | D4 ladder: mirror label, entry, contains; current mirror miss is final; NLM only if mirror empty/failing/stale; OLS4 only if NLM down; OLS4 never strips | mesh-mirror-manager | a current mirror holds NLM's yearly set; re-asking NLM adds latency and outage exposure without changing the answer |
| 2026-12-03T15:08-08:00 | D5 tri-state found/not_found/unavailable; log action unchecked; 10 s timeout; per-call breaker | mesh-mirror-manager | unchecked is ADR 0067's word for a check that could not run; one outage costs one timeout per source per run |
| 2026-12-03T15:08-08:00 | D6 output shapes unchanged; value_uri http://id.nlm.nih.gov/mesh/<UI> | mesh-mirror-manager | keep DataCite output and existing tests stable |
| 2026-12-03T15:08-08:00 | D7 resumable steps (chunk 4,000 / purge / check); gzip sniffed; truncation never activates; floors 25k desc, 200k terms, 90% of active | mesh-mirror-manager | NLM sends Content-Encoding x-gzip; bounded steps fit an admin request and the Worker limits |
| 2026-12-03T15:08-08:00 | D8 dedicated prod-only cron 20 5 * * *; check every 30 days or when not current; probe Y and Y+1 with HEAD, 3xx/404 absent | mesh-mirror-manager | own invocation keeps the daily tick's subrequest budget; desc2027 answers 302 today |
| 2026-12-03T15:08-08:00 | D9 one freshness function: empty, stale (behind year or newer file unloaded), current | mesh-mirror-manager | validator, status, public route and alert must agree |
| 2026-12-03T15:08-08:00 | D10 public route NLM-compatible, labels only, headers carry acknowledgment and version, ACAO *, no key, global limiter, 503 when empty | mesh-mirror-manager | clients switch by base URL; NLM terms need acknowledgment, no endorsement, version |
| 2026-12-03T15:08-08:00 | D11 admin GET /admin/mesh, POST /admin/mesh/sync one step; nemar admin mesh status\|sync | mesh-mirror-manager | owner can run the first sync at once |
| 2026-12-03T15:08-08:00 | D12 mesh_alerts category; conditions empty, behind_year (from Jan 4), newer_release_unloaded (3 days); weekly cap | mesh-mirror-manager | storage-policy-alert precedent; no noise from transient NLM failures |
| 2026-12-03T15:08-08:00 | D13 mirror rows excluded from the hourly backup; restored DB without rows reads as empty | mesh-mirror-manager | lib.sh would export the FTS virtual table (dies) and data.sql would near 100 MB; see owner-items Q1 |
| 2026-12-03T15:08-08:00 | D14 ADR written at finalization; cite decisions by content | mesh-mirror-manager | ADR 0152 already taken by #2723; numbers race |
| 2026-12-03T15:08-08:00 | D16 migration number picked at push (0180 today: 0177, 0179 claimed by #2723, #2722) | mesh-mirror-manager | owner constraint |
| 2026-12-03T15:08-08:00 | Pack review: one fresh Opus-high reviewer for design and executability; P1 dispatched alongside it | mesh-mirror-manager | P1 is a self-contained bug fix; fleet cap 3 |
| 2026-12-03T15:13-08:00 | Migrations above 0179; ADR number checked against origin/dev, open PRs and feature/issue-2713-epic-openneuro-24h before taking one | owner | coordinator relay of the lead's note: #2713 holds 0177-0179 and ADR numbers |
| 2026-12-03T15:23-08:00 | Pack review: all 16 findings accepted; P2 to P6 cards and plan amended (state-guarded writes, AUTOINCREMENT ids, id-list purge, refused fingerprint, W/ ETag, Y=max, clock injection, 4 chunk steps per cron run, check_failing and load_refused alerts, PR-comment review record, lint gate) | mesh-mirror-manager | each finding verified against code or cards; none contradicts a settled decision |
| 2026-12-03T15:46-08:00 | Merged origin/dev into the epic branch (0b981b7d) to take #2729's live-NLM skip and the 0.10.69 fixes | mesh-mirror-manager | P1's tri-state turns the NLM outage into unchecked, which the pre-#2729 live test asserted as scheme_removed |
| 2026-12-03T17:13-08:00 | P3 check probes {active year, UTC year, UTC year + 1}, target the highest present | mesh-mirror-manager | with only Y=max(active,UTC) and Y+1, a January before NLM publishes the new year fails every check although the active file exists |
| 2026-12-03T17:13-08:00 | P4: P1 test's expected unchecked reason gains the mirror prefix | mesh-mirror-manager | designed behavior of the mirror-first ladder, not a weakening |
| 2026-12-03T17:15-08:00 | P4: an entry term that maps to 2+ descriptors ends the ladder: keyword kept as given, unchecked, reason mirror: ambiguous_entry, no live call | mesh-mirror-manager | D3 says ambiguity never corrects; it is a real MeSH term, so neither the contains rung nor a strip may decide it |
| 2026-12-03T17:16-08:00 | Validator contains rung matches whole words only (Unicode letter/digit boundaries); the public route keeps NLM-parity substring search | mesh-mirror-manager | review measured eep->Sleep; erp would hit Herpes; substring correction drifts meaning, and parity with NLM's old contains is not worth wrong tags |
| 2026-12-03T17:31-08:00 | Probe set excludes every year below the active release's year | mesh-mirror-manager | round-2 review reproduced a 2027 to 2026 rollback when desc2027 answered 302; the January case still probes the active year |
| 2026-12-03T17:45-08:00 | Program board rules apply: hot-file tokens from the lead (admin.ts, index.ts, wrangler toml, openapi.json, decisions README); timings append-only; ADR number from the lead; publish-job merge-gate ruling | owner | coordinator relay of the program lead, 2026-12-03 |
| 2026-12-03T17:45-08:00 | ADR 0155 assigned to the MeSH mirror; additive-only tokens until epic-to-dev: admin.ts (import + addCommand), decisions README (0135 line + 0155 row), index.ts (one /mesh mount, one GET / entry, one early-return cron branch), wrangler toml (prod cron string only), openapi.json (P5 entry only) | owner | program lead grant via coordinator, 2026-12-03 |
| 2026-12-03T17:45-08:00 | #2730 and #2731 in milestone 0.10.71; epic-to-dev merge belongs to the lead, after G1a's guards reach dev | owner | program lead |
| 2026-12-03T18:55-08:00 | admin.ts grant extended to the seven mesh_alerts sibling lines of storage_alerts | owner | program lead grant via coordinator; asks that CLI and backend category lists agree and alerts stay production-only |
| 2026-12-03T19:01-08:00 | Mesh alert evaluated before and after the cron's step loop; empty alerts only with no load updated in 48 h and a check attempted | mesh-mirror-manager | a run killed mid-loop would otherwise never alert; the first production load spans two runs and must not mail empty |
| 2026-12-03T19:06-08:00 | Merge gate also requires gh run list --commit <head> --workflow Tests to show a completed success run | owner | program lead refinement: gh pr checks can exit 0 while Tests is still queued |
| 2026-12-03T19:15-08:00 | A loading release counts as in progress for the empty alert only while lastError is null, updatedAt within 48 h and startedAt within 72 h | mesh-mirror-manager | round 2 showed each failed step refreshes updated_at, so a stuck load hid the empty alert for 35 days |
| 2026-12-03T20:33-08:00 | Wrangler comment block granted for the seam fix; #2807 waits for the owner's trigram probe or acceptance; re-enrichment out of scope (#2812) | owner | program lead via coordinator |
| 2026-12-03T20:42-08:00 | Remote D1 supports the trigram tokenizer (probe 2026-12-04); 0180 stands; #2812 approved by the owner for a later milestone | owner | program lead relay |
| 2026-12-03T20:46-08:00 | Safety hold lifted: abd552d is this manager's own id; resume F2, merge on a completed successful Tests run, report #2807 reviewed and green; after the lead merges, close #2730 and #2732-#2736 and remove worktrees | owner | program lead, 2026-12-04 |

## Log

| Time | Event |
|---|---|
| 2026-12-03T15:11-08:00 | dispatched impl-P1 and the pack reviewer; P2 waits for the pack review |
| 2026-12-03T15:21-08:00 | P1 report verified: PR 2750 head c64efcb7, 7 files in scope, acceptance tests 30 pass on head; deviations accepted; r1 panel started |
| 2026-12-03T15:21-08:00 | pack review: 16 findings (8 Important, 8 Suggestion), all accepted; cards P2-P6 and plan amended before P2 dispatch |
| 2026-12-03T15:25-08:00 | P1 r1: contract 1 Moderate (outage observability); verification 1 Important (NLM item-shape guard untested), 1 Moderate (OLS shape guard); empty-base suggestion; all accepted, sent to impl-P1 |
| 2026-12-03T15:31-08:00 | P1 fixes verified on ef0995b0 (40 tests pass); review record posted as PR comment; CI watch running |
| 2026-12-03T15:46-08:00 | P1 CI on ef0995b0: unit-pure timings missing (diff; sent to impl-P1), live NLM test failed under the outage (base; dev merge fixes), dataset-workflow-parity drift from nemarDatasets/.github #173 (infra; PR #2752 into dev) |
| 2026-12-03T15:56-08:00 | P2 report verified (PR 2756, migration 0180); deviations accepted; r1 panel started |
| 2026-12-03T16:01-08:00 | P1 merged into epic as b7367b63 (checks green on ab1d5b29); #2730 commented, stays open until dev |
| 2026-12-03T16:03-08:00 | P2 r1: contract Imp (freshness null rule), Sug (counts in batch), Sug (zero-term record), residual begin race; verification Imp (retire-guard race untested), Sug (record cap untested); all accepted |
| 2026-12-03T16:32-08:00 | P2 CI on adc1bfad: unit-pure shard 6 failed on test/repull-pipeline-run.test.ts (5 s timeout, exit 143), unrelated to the diff; one rerun of failed jobs started |
| 2026-12-03T16:50-08:00 | P2 merged into epic as 19290bdc after one rerun of an unrelated flake; checkpoint: P3 and P6 cards amended with the merged store API (sameMeshFile, writeMeshSyncState, raced) |
| 2026-12-03T16:54-08:00 | dispatched impl-P3 and impl-P4 from a6a40096; a zsh word-splitting slip created a stray worktree and a local branch named origin/feature/...; both removed, remote ref intact |
| 2026-12-03T17:13-08:00 | P3 (PR 2780, b014883d) and P4 (PR 2779, 08039862) verified: in scope, tests pass on head; deviations accepted; three reviewers running |
| 2026-12-03T17:16-08:00 | P4 r1: contract Imp (ambiguity fell to contains), Sug (FTS quoting tests); verification Mod (instr untested; trigram folds final sigma), Mod (tie-break untested); all accepted; plus whole-word contains ruling |
| 2026-12-03T17:16-08:00 | P3 r1 contract: Imp (force lost when first step loads or purges), Sug (purge-cost comment); residuals accepted: NLM fetch timeouts, 404 on chunk GET abandons; waiting on verification |
| 2026-12-03T17:19-08:00 | P3 r1 verification: Imp (malformed file never tested to abandon), Mod (gzip sniffing and cut gzip never reached via the stand-in), Mod (force dropped; same as contract); all accepted |
| 2026-12-03T17:48-08:00 | P4 merged as 604ac640; impl-P3 to merge the epic in (timings, store.ts) and push |
| 2026-12-03T18:00-08:00 | P5 verified (PR 2787, 9 files, 27 tests pass on head); deviations accepted pending review; r1 panel started |
| 2026-12-03T18:03-08:00 | P5 r1: contract Imp (ACAO * with credentials breaks NEMAR origins), Sug (D1 error falls to bare 500); verification Imp (year check untested apart from UTC year), Mod (notice on empty), Mod (GET /mesh counts masked); constants move rejected with reason |
| 2026-12-03T18:11-08:00 | P3 CI: two pins caused by the diff (admin --help group count, api/admin export pin); P5 follow-up 11f5bf37 pushed |
| 2026-12-03T18:40-08:00 | P3 merged as 7c6e8180; P5 CI red on its own test's 5 s hook timeout, sent back with the epic merge |
| 2026-12-03T18:55-08:00 | lead check: no test ties the CLI admin alert list to ADMIN_ALERT_CATEGORIES (mail-categories.unit pins backend only); to be added in P6's fix round via the CLI's real help output |
| 2026-12-03T19:01-08:00 | P6 r1: contract Imp (flaky duration compare), Imp (alert after loop only); verification Imp (alert wiring untested), Imp (log level untested), Sug (boundaries), Sug (guard); all accepted |
| 2026-12-03T19:02-08:00 | P5 merged as 5f99df66; P6 must merge the epic in (index.ts import block, timings rows) |
| 2026-12-03T19:06-08:00 | retro-check: Tests completed/success on every merged phase head (ab1d5b29, adc1bfad, f4dbe25e, b7cda217, a298adc3) |
| 2026-12-03T19:08-08:00 | F1 PR 2795: ADR 0155 with 4 corrections from code; TOLERATED_GAPS 153,154; live NLM test timeoutMs 60 s; implementer notes ADR 0153/0154 duplicates on other branches (lead's) |
| 2026-12-03T19:32-08:00 | P6 CI bfbc37d8: cron-sweep-wiring pin needs runMeshSyncCron declared (diff); shard 4 locale install fault (infra, reruns with the next push) |
| 2026-12-03T19:45-08:00 | P6 CI 707da164: only failure is the German locale install on shard 1 (infra); one rerun of failed jobs |
| 2026-12-03T19:52-08:00 | P6 merged as f9343ea7; F1 unblocked |
| 2026-12-03T20:07-08:00 | F1 merged as a0e3a9c8 (Tests completed/success on e2908ce7); every phase merged; finalizing: dev merge, epic PR, seam review |
| 2026-12-03T20:11-08:00 | opened epic-to-dev PR #2807 at c2b78f23; migration 0180 and ADR 0155 unclaimed elsewhere at open time |
| 2026-12-03T20:20-08:00 | seam review: ready-with-fixes; PR body extended (trigram merge gate box, nemar-db-backup#6, docs#162, manual issue closes); docs issue nemarOrg/docs#162 opened; F2 fix PR dispatched; wrangler comment grant asked of the lead |
| 2026-12-03T20:24-08:00 | epic PR c2b78f23: push-run Tests success; PR-run Tests failed only on the German locale install (infra); the F2 merge will produce a new head and run |
| 2026-12-03T20:33-08:00 | owner-items Q3 expanded (exact commands, expected JSON, refusal forms); #2812 filed; merging dev with G1a into the epic |
| 2026-12-03T20:40-08:00 | dev with G1a merged into epic (cd43a435): typecheck, lint, migration-number-check --base origin/dev, G1a tests pass; local all-MeSH run hit a 5 s hook timeout in mesh-validate-mirror-d1 under load; added to F2 |
