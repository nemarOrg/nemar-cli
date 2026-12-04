# G8 wave 1: Zarr conversion truth (0.10.75): log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T16:01-08:00 | D1: board Parity worker-hard = Opus high and claude-worker Max = 2, per the owner's program routing of 2026-12-03 and this manager's two slots | owner |  |
| 2026-12-03T16:01-08:00 | D2: #2192 stays in wave 1; the finite check changes output only where today's store root is not valid JSON, no store that converts today changes a byte (C1 acceptance pins byte identity for finite values) | manager |  |
| 2026-12-03T16:01-08:00 | D3: C1 carries #1833 and #2192 together (same file, one writer, one review cycle), two atomic commits | manager |  |
| 2026-12-03T16:01-08:00 | D4: #1379 design is the advisor ruling: owner-signed deploy/vX.Y.Z tags, allowed-signers anchor outside the clone, fail closed (exit 77) on a missing anchor, keep converting on a re-verified checkout when a newer tag is rejected | advisor |  |
| 2026-12-03T16:01-08:00 | D5: pre-screen of 2026-12-03 found all ten code issues open on origin/dev 1ccc01e8; nothing closed as already fixed | manager |  |
| 2026-12-03T16:03-08:00 | D6: lead ruling 16:10: Q1 to Q3 change how a production host deploys, so no default at deadline; the lead asks the owner. Q4 may take its default at 2026-12-05 16:00 | lead |  |
| 2026-12-03T16:03-08:00 | D7: ADR 0154 assigned to A1; the ADR index is a shared append-only hot file (one row per new ADR, no token) | lead |  |
| 2026-12-03T16:05-08:00 | D8: Q1 (#1803) design: the push webhook stamps the existing zarr_requeue_at lever when isZarrTriggerPath matches on main; a read-only find_source_drift.py lists drift (recording_changed, metadata_only, source_unreachable, unchecked) for the owner's one-time requeue; no hallu-zarr.sh change, so Q1 no longer waits on A1 | manager |  |
| 2026-12-03T16:12-08:00 | D9: C3 amended per advisor ruling: remove-all guard counts at the index level (dry merge_index), shared raw-store helper, publish-retry abandon, node refusal still guarded, deterministic forced per error, three more tests | advisor |  |
| 2026-12-03T16:22-08:00 | D10: C1 deviations accepted: PermissionError without errno is a host condition (measured: real MNE raises it so on a mode-0 file); MemoryError keeps the existing retryable recording_memory_exceeded; one expected skip; stand-in mne in one old test; byte identity after normalizing two clock fields | manager |  |
| 2026-12-03T16:35-08:00 | D11: B1 deviations accepted (shared clause constant, eight vector shapes, test placement, version pinned in the vector) | manager |  |
| 2026-12-03T16:39-08:00 | D12: A1 deviations accepted (non-bare fixture origin, ZARR_DRIVER_URL for offline bootstrap, re-checkout of a still-valid recorded tag, reason 'not a commit', PGP and X.509 verifiers pinned off, empty or in-clone anchor exits 77, --verify-deploy in a throwaway repo, --test no longer sets ZARR_DRIVER_REF=dev); 0154 also goes in the Load-bearing list; 0029 gets a pointer note to 0154 in the fix round | manager |  |
| 2026-12-03T16:52-08:00 | D13: Q1 deviations accepted (root test/ placement, compute_worklist as the recording rule, D1 error shape, requeue --status per state); the PR says Part of #1803, not Fixes, until the nm000238 lag is traced from R-reads | manager |  |
| 2026-12-03T17:15-08:00 | D14: #2292 class fix (Q2): failed rows record the engine and biosigIO they failed under and re-arm once when either changes, behind the engine-requeue guard; legacy rows count as stale so the owner acks once | manager |  |
| 2026-12-03T17:38-08:00 | D15: C3 deviations accepted; no new ADR for the remove-all refusal (pinned by tests and stated in code; ADR 0023 stands); a dry-merge exception failing closed with 'index refused' and exit 1 is accepted | manager |  |
| 2026-12-03T17:43-08:00 | D16: owner answers relayed by the lead: Q1 accept signed deploy tags; Q2 deploy-dev/* signed tags for staging; Q3 ed25519-sk, one signer; Q4 hash-locking is a separate issue | owner |  |
| 2026-12-03T17:43-08:00 | D17: lead ruling: ADR gap handled by a TOLERATED_GAPS entry for 0153 on the epic branch (in the A1 PR), naming G2's ADR, removed when dev with 0153 is merged into the epic | lead |  |
| 2026-12-03T17:44-08:00 | D18: lead merge-gate ruling: a phase PR is green when every Tests check passes and the only non-pass is a cancelled or E403 publish job whose exact version answers 200 on registry.npmjs.org; logged per PR. Flakes relayed to G1 by the lead. 0.10.69 is on main | lead |  |
| 2026-12-03T18:37-08:00 | D19: Q2 deviations accepted (shared guard counting, unknown reader skips the reader check, --no-engine-requeue stops failed retries, probe-nothing means a non-version last line, one test replaced). My card missed ADR 0033's 'failed and data_failed stay terminal'; Q2 needs a new ADR partially superseding that sentence; number asked of the lead; no merge before it | manager |  |
| 2026-12-03T18:37-08:00 | D20: lead assigned ADR 0160 'A failed conversion is retried once when the engine or reader that failed it changes' (partially supersedes ADR 0033's terminal-row sentence, marked, never deleted); conditions: PR body states the most failed/data_failed rows a release can re-arm unattended (from code or a fixture) and the host's existing daily caps stay the bound | lead |  |
| 2026-12-03T19:06-08:00 | D21: lead refinement: before a phase merge, gh run list --commit <head> --workflow Tests must show a completed run with conclusion success, in addition to gh pr checks exit 0 (scripted in the session's gatemerge.sh) | lead |  |
| 2026-12-03T19:14-08:00 | D22: C5 (the --clean unlisting of a served recording whose rebuild fails, an ADR 0023 gap) needs a design decision against the index invariant and the deferral rule; filed as #2796 for wave 2, before the reconversion, not built in wave 1 (follow-up budget: one filed against the wave-1 closures) | manager |  |
| 2026-12-03T19:16-08:00 | D23: lead granted shared/openapi.json to G8 for B2 (#1805), regenerated with bun run generate-openapi only, until the epic-to-dev merge; at a conflict regenerate from merged sources (MeSH P5 also changes it) | lead |  |
| 2026-12-03T19:54-08:00 | D24: B2 keeps per-code counts (codes, codes_truncated) in zarr_data_failures and drops the five examples: ADR 'Operational rows carry counts and pointers, not per-file lists' rejects truncated per-file lists in this column; reasons per recording stay at detail_ref, the published index (C3 publishes it for total failures). Detail response only, as #1805 asks. My card missed the ADR | manager |  |
| 2026-12-03T19:57-08:00 | D25: B2 deviations accepted (catalog.ts projection, code cut 64, caps declared once, three tests updated, detail only per #1805) | manager |  |

## Log

| Time | Event |
|---|---|
| 2026-12-03T16:02-08:00 | 16:06 epic #2754 and branch created; advisor ruled on #1379; A1 (Opus high) and C1 (Opus medium) dispatched |
| 2026-12-03T16:03-08:00 | 16:12 lead: ADR 0154 to A1 (forwarded); R1, R2, R3 D1 part, R3 host, R4, R5 go to the owner via the program board; B3 waits on R1 |
| 2026-12-03T16:07-08:00 | 16:35 cards B1, Q1, C3 written; advisor check of C3 started (rule 19) |
| 2026-12-03T16:07-08:00 | 16:07 correction: the previous line's time is 16:07, not 16:35 |
| 2026-12-03T16:08-08:00 | 16:15 pre-screen #2292: zarr_queue.reconcile never requeues a failed or data_failed row except on a dataset version change or an explicit request, so a failure stays after the code that caused it is fixed (P6); outline step Q2 |
| 2026-12-03T16:08-08:00 | 16:15 #1122: nemarDatasets/.github#103 merged 2026-09-29 (done); zarr-python-test is a required check on neither dev nor main (GitHub setting, owner); the rest are host steps (R5) |
| 2026-12-03T16:12-08:00 | 16:20 C3 advisor ruling in and applied to the card; new outline C5 for the --clean index gap the advisor found (tracked on the board, not a new issue, per the follow-up budget) |
| 2026-12-03T16:22-08:00 | 16:30 C1 report in, PR #2764 head bde9bf1c, scope 3 files inside the card; r1 panel of two started; B1 dispatched into the free slot (C3 waits for C1's merge) |
| 2026-12-03T16:24-08:00 | 16:24 C1 gate rerun on head bde9bf1c: 886 tests, 1 failure, TestDrainAdmitsAgainstScratch.test_what_in_flight_recordings_hold_is_counted_in_the_pool_path (wall-clock ordering assertion); it fails identically on the epic branch base under load average 34 to 41, so it is not the diff (P9, for G1's quarantine list) |
| 2026-12-03T16:27-08:00 | 16:40 C1 r1 in: verification 3 Moderate (host subtests pass when the probe never runs; memory docstrings; eeglab_fdt_layout wraps OSError into fdt_declaration_refused, guard blind to tuples), contract 1 Moderate (same eeglab handler). All fix on the branch; not substantial, no round 2 |
| 2026-12-03T16:27-08:00 | 16:40 residual for the report: stores already published with a non-finite power_line_frequency are not repaired by C1 (needs reconversion; wave 2 or a measured cleanup) |
| 2026-12-03T16:32-08:00 | 16:58 C1 fixes verified at c61606a9: host subtests now assert the injected condition, docstrings reworded, eeglab_fdt_layout re-raises host conditions, guard widened to OSError-family tuples and raise-of-local-name (revert check named eeglab_fdt_layout) |
| 2026-12-03T16:35-08:00 | 17:05 B1 report in, PR #2766 head e3b0407c, 4 files inside the card; r1 panel started; Q1 dispatched (Opus high) into the free slot |
| 2026-12-03T16:37-08:00 | 17:10 B1 r1 in: contract 1 Moderate (errored rows stay candidates; comment and note wrong), verification none (116 pass, 7 mutations each red). Fix sent; not substantial, no round 2 |
| 2026-12-03T16:37-08:00 | 17:10 hygiene: B1 verification reviewer left scratchpad/g8/b1-verif (with node_modules) and ref refs/remotes/origin/pr-2766 in the primary checkout; its own deletion was refused by permissions, so I leave them for the user |
| 2026-12-03T16:38-08:00 | 17:20 B1 fix verified at f79a3bc5 (comment reworded, errored-legacy-stamp test added, 117 pass); slot free, nothing dispatchable until C1 merges (C3) or A1 merges (Q2) |
| 2026-12-03T16:38-08:00 | 16:38 correction: log lines stamped 16:40 to 17:20 were written between 16:24 and 16:38; from here every line carries the clock time |
| 2026-12-03T16:39-08:00 | 16:39 A1 report in, PR #2768 head 75b0f3fe, 5 files inside the card; adr-index test red only on the missing 0153 (G2's), asked the lead; r1 panel of three started |
| 2026-12-03T16:52-08:00 | 16:52 A1 r1 in: contract 2 (forced fetch lets a writer overwrite the verified tag = DoS; relative anchor resolved in the clone), maintainability 3 (deleted tag kept and ADR wrong; staging freshness and numbering; verify-tag errors all read unknown signer, no tool floors), verification 2 (unreadable record untested; --no-checkout untested). All fix; substantial (authorization-like), so r2 delta after the push |
| 2026-12-03T16:52-08:00 | 16:52 Q1 report in, PR #2773 head c797fd1b, 6 files inside the card; r1 panel started |
| 2026-12-03T16:56-08:00 | 16:56 #2764 CI on c61606a9: unit-pure shard 1 failed 'the import window boundary is inclusive > a dataset at exactly the window edge is counted' (TypeScript, untouched by this Python-only diff), shard 3 failed installing the German locale (apt, infrastructure). One rerun of the failed jobs started (rule 16) |
| 2026-12-03T16:56-08:00 | 16:56 Q1 r1 in: verification Important (one-row tests cannot catch WHERE OR 1=1), Moderate (fetch failure as unchecked untested); contract Moderate (exit 1 collides with crash). All fix, sent |
| 2026-12-03T16:56-08:00 | 16:56 hygiene: Q1 verification reviewer left scratchpad/g8/q1-verif (node_modules); its deletion was refused by permissions; left for the user |
| 2026-12-03T17:01-08:00 | 17:01 #2766 CI on f79a3bc5: only failure is the timings guard (new test file has no entry in test/unit-pure-timings.json, a G1 hot file); fix: fold the vector test into zarr-fidelity-sweep.test.ts, sent to the implementer. Rule for later cards: no new TypeScript test file without the timings token |
| 2026-12-03T17:02-08:00 | 17:02 Q1 fixes at ad072060: second-row byte-identity test (OR 1=1 mutant red), fetch-failure and rewritten-main unchecked tests, exit codes 0/2/3 documented and tested, PR body Part of #1803. One test-only commit used --no-verify; the next commit's hook typechecked the tree. Leftover scratchpad/g8/Q1/probe (its rm was refused) left for the user |
| 2026-12-03T17:04-08:00 | 17:04 B1 at 14089535: vector test folded into zarr-fidelity-sweep.test.ts, new file deleted, timings check passes locally (189 pass); CI rerunning |
| 2026-12-03T17:11-08:00 | 17:11 A1 r1 fixes at 8bcf58b6: quarantine fetch plus recorded tag object (rewritten), absolute canonical anchor, immutable tags, staging skip and command, verify-tag stderr in reasons, tool floors git 2.34 and OpenSSH 8.2, unreadable-record and --no-checkout tests, ADR 0029 pointer; r2 delta started |
| 2026-12-03T17:13-08:00 | 17:13 A1 r2 delta: no actionable findings (32 targeted tests pass). Residual below the bar: --verify-deploy skips check_clone_origin, so a wrong-origin clone reads as deploys while a run refuses (round-1 code, outside the fix diff; for the report). Reviewer left scratchpad/g8/arch and g8/h.sh (rm refused) |
| 2026-12-03T17:14-08:00 | 17:14 C1 #2764 squash-merged into the epic branch as e7ba5335 (checks green on c61606a9 after one rerun of two infrastructure/unrelated failures) |
| 2026-12-03T17:14-08:00 | 17:14 C3 dispatched (Opus high) on e7ba5335 |
| 2026-12-03T17:32-08:00 | 17:32 Q1 #2773 squash-merged into the epic branch as e186b185 (all checks green on ad072060) |
| 2026-12-03T17:32-08:00 | 17:32 #2766 CI on 14089535: unit-pure shard 2/6 exited 1 with 0 failed tests in both parts (8692 of 8698 passed, 6 skipped) and many 'Unhandled error' lines from other files; the B1 files passed; one rerun of the failed jobs started (rule 16) |
| 2026-12-03T17:38-08:00 | 17:38 C3 report in, PR #2781 head 398d8ba4, 3 files inside the card, 901 pure tests OK; r1 panel started. Implementer's scratch g8/C3 left (rm refused), for the user |
| 2026-12-03T17:42-08:00 | 17:42 B1 #2766 squash-merged into the epic branch as 5484f97a (green after one rerun of shard 2) |
| 2026-12-03T17:43-08:00 | 17:43 lead: owner answered Q1 to Q4; 0153 tolerated-gap route chosen; flakes go to G1 directly; the lead handles the scratch cleanup and the stray ref |
| 2026-12-03T17:45-08:00 | 17:45 A1 at 1cd5811b: 0153 tolerated in test/adr-index.unit.test.ts (11 pass), docs name ed25519-sk and one signer; waiting for CI |
| 2026-12-03T17:56-08:00 | 17:56 C3 r1 in: contract Important (an all-deferred run at a new HEAD still unlists every store, remove empty so the guard is skipped; reproduced), verification Important (lost-race ETag assertion dropped, mutant survives) and Moderate (write_failed_callback docstring). All fix; r2 delta after the push. Reviewer scratch g8/c3-verif, g8/c3-base, g8/c3probe left (rm refused) |
| 2026-12-03T18:04-08:00 | 18:04 C3 r1 fixes at c526dcde: would-serve-zero check on every publish over a serving index (after the total-failure branch; removal after the check), deferral refusals and partial-deferral tests, lost-race ready ETag test, docstring; r2 delta started |
| 2026-12-03T18:06-08:00 | 18:06 C3 r2 delta clean (16 tests OK; revert and removal-order mutations red). Residual for the report: a dataset whose stale stores are all deferred now fails retryable each tick (ending failed after the attempt cap) while its old index keeps serving, so D1 can say failed for a serving dataset, as the existing total-failure-over-serving-index path already does |
| 2026-12-03T18:06-08:00 | 18:06 #2768 CI on 1cd5811b: shard 5 German locale apt (G1 #2771), shard 6 'the package itself > writes the label track's sidecar and its ownership record, the same every time' hit the 5 s timeout (unrelated TypeScript); one rerun of the failed jobs started |
| 2026-12-03T18:19-08:00 | 18:19 A1 #2768 squash-merged into the epic branch as 75a10ed4 (green after one rerun of two unrelated failures) |
| 2026-12-03T18:19-08:00 | 18:19 Q2 dispatched (Opus medium) on 75a10ed4 |
| 2026-12-03T18:27-08:00 | 18:27 #2781 CI on c526dcde: patch-duration-test red, 2 pre-existing TestMainRetryPendingRound tests (single-store fixture with a deferred stale store) now refused by the moved guard; caused by the diff, fix attempt 1 sent (give each fixture a second current store; no ack) |
| 2026-12-03T18:37-08:00 | 18:37 Q2 report in, PR #2791 head 2b261c50, 4 files inside the card; r1 panel started; ADR number requested. Implementer scratch g8/Q2 left (rm refused) |
| 2026-12-03T18:38-08:00 | 18:38 C3 CI fix at afc23a15: the two deferral tests now keep B served (A deferred), guard untouched, no ack; full tier 1649 passed, minimal 905 OK; with the guard disabled the two still pass (not weakened) |
| 2026-12-03T18:46-08:00 | 18:46 Q2 r1 in: contract 2 Moderate, verification 2 Moderate (7 queue and 4 driver mutations all red). Fixes, ADR 0160 and the lead's two conditions sent. Reviewer left scratch g8/verif-2791, zq_2791.py, hz_2791.sh and ref refs/remotes/review/pr2791 (rm refused) |
| 2026-12-03T18:54-08:00 | 18:54 Q2 fixes at d6136327: ADR 0160 (0033 note), gaps 155 to 159 tolerated on the epic, unattended re-arm bound 25 per release (minus stamp-only done rows) pinned by a test, host caps named, preview and stats list what an ack releases, driver re-raise tested, docs fixed; 181 queue and 310 driver tests pass |
| 2026-12-03T18:59-08:00 | 18:59 #2781 CI on afc23a15: zarr tiers green; integration-dev shard 1 failed 'autoImportTick dispatches at the discovered tag > the dispatch payload and the audit row carry the tag OpenNeuro reports as latest (attempt 3)' (live tier, unrelated OpenNeuro import code); one rerun started |
| 2026-12-03T19:09-08:00 | 19:09 #2791 CI on d6136327: zarr-python-test failed in test_admission_ledger.py TestPeers.test_an_unreadable_document_is_removed_not_trusted (['4003.json'] != []), a file this PR does not touch; one rerun started; if it recurs, G1 quarantine |
| 2026-12-03T19:13-08:00 | 19:13 C3 #2781 squash-merged into the epic branch as ed86792e (Tests run completed success on afc23a15 after one rerun) |
| 2026-12-03T19:13-08:00 | 19:13 C4 dispatched (Opus medium) on ed86792e |
| 2026-12-03T19:14-08:00 | 19:14 filed #2796 (C5 finding) for wave 2; C5 dropped from wave 1 |
| 2026-12-03T19:15-08:00 | 19:15 Q2 #2791 squash-merged into the epic branch as 6b1d7f12 (Tests completed success on d6136327 after one rerun of an unrelated admission-ledger test) |
| 2026-12-03T19:22-08:00 | 19:22 C4 report in, PR #2798 head 02c97647, 5 files inside the card, no deviations; r1 panel started |
| 2026-12-03T19:28-08:00 | 19:28 C4 r1 in: contract 1 Moderate (stale clamp comments; residual: publish-then-fail body sends run failures), verification 1 Moderate (mutant 'failure_entries or index failures' survives; 5 backend mutations red). All fix plus the publish-then-fail restatement; sent. Reviewer scratch g8/rev-c4-verif left (rm refused) |
| 2026-12-03T19:36-08:00 | 19:36 C4 fixes at 5caec972: mixed-path retry test (mutant red), clamp comments reworded, publish-then-fail body restates the published index (published_failures), 907 minimal tests OK |
| 2026-12-03T19:46-08:00 | 19:46 C4 #2798 squash-merged into the epic branch as 1061205d (Tests completed success on 5caec972) |
| 2026-12-03T19:47-08:00 | 19:47 B2 dispatched (Opus medium) on 1061205d with the openapi token |
| 2026-12-03T19:54-08:00 | 19:54 B2 report in, PR #2805 head ac4cd047; verification found the five examples conflict with ADR 0036; sent back before review |
| 2026-12-03T19:57-08:00 | 19:57 B2 revised at 80235493 (examples dropped; codes kept; 147 backend and 104 root tests pass); r1 panel started |
| 2026-12-03T19:59-08:00 | 19:59 B2 r1 in: projection garbage rejection untested (Important, both reviewers), truncation boundary, toMatchObject weakening, ZARR_FAILURE_CODES_MAX docblock. All fix, sent. Residual: a numeric-looking code would sort first by JS key order (codes are snake_case today). Reviewer scratch g8/verif-2805, g8/rv-bak, g8/b2c left (rm refused) |
| 2026-12-03T20:02-08:00 | 20:02 B2 fixes at e25533b6: projection garbage tests (3 mutants red), 20/21 boundary (>= red), toEqual restored, docblock corrected; plus a non-string code counts as uncoded; 152 backend and 104 root tests pass |
| 2026-12-03T20:12-08:00 | 20:12 #2805 CI on e25533b6: shard 6 'the package itself > writes the label track's sidecar and its ownership record, the same every time' hit the 5 s timeout again (second time today, also on #2768); unrelated; one rerun started; reported to the lead for G1 |
| 2026-12-03T20:20-08:00 | 20:20 B2 #2805 squash-merged into the epic branch as 4ce230d5 (Tests completed success on e25533b6 after one rerun) |
| 2026-12-03T20:20-08:00 | 20:20 #1806 moved from 0.10.75 to 0.10.76: its first acceptance item is a production measurement (R1) the owner has not run; the epic closes without it (brief rule: work that misses a slot moves to the next milestone) |
