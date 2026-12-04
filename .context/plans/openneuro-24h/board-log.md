# OpenNeuro 24-hour publication: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T08:56-08:00 | Lead and manager are one Opus xhigh session; owner's instruction 2026-12-03 | owner |  |
| 2026-12-03T08:56-08:00 | Scope current 646 first; auto-acknowledge unread formats and images on mirrors; no pace cap; FIF, NIfTI, MEF3 readers in TypeScript with biosigio as oracle | owner |  |
| 2026-12-03T09:13-08:00 | Photographs and faces on mirrors stay excluded from automatic acknowledgment (inside the ADR 0086 amendment); FIF anonymized-birthday rule goes to the owner with R1's measurement | lead |  |
| 2026-12-03T09:22-08:00 | P1: HTTP 500 cause waived for resilience (5xx then request-in-force is success, 5xx logged); data gate only for attempts after 0177; publish.ts and the finalize env line added to P1 Scope | lead |  |
| 2026-12-03T09:47-08:00 | P4 deviations accepted: auto-import.ts and import-coverage-sweep.ts one-line wiring; backlog = snapshot before MIN(first_seen_at) | lead |  |
| 2026-12-03T09:57-08:00 | P1 deviations: ancestor-commit data gate pending r1 review; cf-ray logging and --screen-wait-minutes removal and ADR 0089 status line go into P1's fix round (src/lib/api/client.ts and src/commands/admin.ts added to scope); test reaching real AWS filed as #2724 | lead |  |
| 2026-12-03T10:06-08:00 | PR 2723 Critical: attempt_started_at must be stamped at every attempt start (server-side), imports.ts and attempt-start paths added to P1 scope; all 15 r1 items accepted | lead |  |
| 2026-12-03T10:16-08:00 | P4 clock rule: start at first_seen_at only when a recorded scan between created and first_seen_at missed the dataset; else created (accepted over 'unknown') | lead |  |
| 2026-12-03T14:24-08:00 | FIF birthday: exempt files with MNE anonymize marks, other real birthdays identifier | owner |  |
| 2026-12-03T14:24-08:00 | on004078/on007523 names: verify, then ADR 0085 scrub plan with dry run plus OpenNeuro note; owner runs the write | owner |  |
| 2026-12-03T14:24-08:00 | Docs PR for new kind anchors may be opened now; owner merges it before the reader PRs | owner |  |
| 2026-12-03T14:28-08:00 | R3: start-date offset rule accepted; session_name scanned with the subject-id rule at review severity (to send with R3's fix round) | lead |  |
| 2026-12-03T14:28-08:00 | R2: comment-extension cap raised so large PAR comments get the free-text rules; no PAR-specific rule (to send with R2's fix round) | lead |  |
| 2026-12-03T14:28-08:00 | OpenNeuro: one combined unsent draft at /Volumes/S1/nemar-work/openneuro-communique/; owner sends | owner |  |
| 2026-12-03T14:44-08:00 | P2 adds fif-meas-date, nifti-dicom-date, mef3-start-date to ACK_CREDITED_KINDS and fif, nifti, mef3 to ACK_DATE_READERS under ADR 0157 | owner |  |
| 2026-12-03T15:12-08:00 | FIF scrub joins the epic (card F1); on004078, on007523, on007353 corrected in every version in the open, public meanwhile | owner |  |
| 2026-12-03T15:12-08:00 | OpenNeuro message waits for the FIF scrub outcome; one combined message, owner sends | owner |  |
| 2026-12-03T15:13-08:00 | dev took ADR 0152 (line noise); the epic's ADRs (P1, P2, P3, F1) are renumbered in one commit at the epic-to-dev PR to the next free numbers; migrations 0177-0179 still free | lead |  |
| 2026-12-03T15:25-08:00 | R3 session_name: name reading only (identifier); codes, BIDS-shaped values and the directory name fire nothing; keeps the FP gate | lead |  |
| 2026-12-03T15:30-08:00 | Load average about 40: P5a held back until a worker slot frees; P2 and P3 dispatched | lead |  |
| 2026-12-03T15:36-08:00 | ds003483 constant last-name word: implementer classifies it privately; a generic non-name token joins the placeholder list (tested with a different word), else it stays held and a dataset-level constant-value rule is filed | lead |  |
| 2026-12-03T15:39-08:00 | MNE anonymize marks = experimenter mne_anonymize AND description MNE_ANONYMIZED_DESCRIPTION in the FIFFB_MEAS info block (both, as MNE always writes them since 2019); applies the owner's birthday ruling precisely | lead |  |
| 2026-12-03T15:48-08:00 | P5a: per-day trend recomputed from source accepted; no admin drill-down (P5b's admin list covers it); schema.ts and dashboard edits accepted | lead |  |
| 2026-12-03T15:49-08:00 | Owner: the manager merges nemarOrg/docs#159 after its own review and green checks (MEF3 anchors added first) | owner |  |
| 2026-12-03T16:04-08:00 | R3 session_name: split on _ , ; space; sub- values and unprefixed parts get the name reading (except the path's own subject label); other BIDS entity values skipped; directory exemption removed | lead |  |
| 2026-12-03T17:43-08:00 | Owner raised today's agent budget to 60 (2026-12-03) | owner |  |
| 2026-12-03T17:43-08:00 | R3: unkeyed session_name parts fire only when capitalized or caseless (accepted; both real fixtures and 640 public sessions silent) | lead |  |
| 2026-12-03T17:47-08:00 | Program (triage session) now owns epic-to-dev and dev-to-main merges, ADR/migration numbers and patch milestones; release plan sent: A = epic (P1-P4, S1, R1-R3, #2724 seam), P5b via website flow, B = F1 follow-on | lead |  |
| 2026-12-03T17:48-08:00 | P2: mirrors are credited by the import's own SourceDatasets entry, so recording dates qualify (owner decision Q4); ADR 0157 states it; no-rule split into release-gate plus held_detail | lead |  |
| 2026-12-03T17:48-08:00 | Program: ADR numbers P1 0156, P2 0157, P3 0158, F1 0159 (renumber at epic-to-dev); Release A in 0.10.72 after G1a and MeSH; Release B (F1) in 0.10.74; epic-to-dev PR goes to the program lead | lead |  |
| 2026-12-03T17:48-08:00 | P3 acceptance adds #2161, #1320 (orphan annex-uuid marker) and #1993 (tag-read denial); #1370, #1904, #2693 reconciled by cause in the first-24h watch after Release A | lead |  |
| 2026-12-03T17:49-08:00 | P3: release order is a code gate (one dispatch until the org workflow readback shows the per-dataset group); headroom counts in-flight jobs; manual multi-id imports fan out per id; retry dispatches claim their row | lead |  |
| 2026-12-03T18:09-08:00 | P3 judgment calls accepted: org-copy gate also limits the daily sweep; a refused claimed retry keeps its claim; separate import_retry_dispatch reservation. P3 merges after P2 (ADR index gap) | lead |  |
| 2026-12-03T18:15-08:00 | A reader joins ACK_DATE_READERS only if no credited incomplete reason can hide a person field: FIF gets person-field-unread; MEF3 encrypted and NIfTI DICOM patient elements never credited | lead |  |
| 2026-12-03T18:24-08:00 | P3: --force past headroom accepted (operator act, help text says so); CLI lease-write tests must use an HTTP stand-in, not an injected function; docs for the new endpoint and --force at release | lead |  |
| 2026-12-03T18:41-08:00 | P2 scope additions accepted: shared/readers/nifti.ts reports a cut header or deflated DICOM as person-field-unread; local dataset screen gains bids_photo_files | lead |  |
| 2026-12-03T20:31-08:00 | Owner: a private window only for each dataset's correction run is accepted; FIF dates under ADR 0091 filed as #2811 | owner |  |
| 2026-12-03T20:31-08:00 | F1 is held out of the epic and retargets to dev after the epic merges (Release B, ADR 0159) | lead |  |
| 2026-12-03T20:38-08:00 | F1: a FIF read that ends partial is refused at import and re-pull (ADR 0089, nothing unscrubbed is copied); structural bounds deterministic, the time bound retryable; implementer reports the partial rate on R1's corpus, stop above 2% | lead |  |
| 2026-12-03T20:38-08:00 | F1: the three corrections run only after a release with this importer is deployed, replacing the runbook's re-pull hold | lead |  |
| 2026-12-03T20:44-08:00 | P5b: a failed stats read hides the decorative card for one landing cache period (accepted); share definitions accepted if they match the dashboard's | lead |  |
| 2026-12-03T20:48-08:00 | Availability share is complete / (mirrors - unknown) with coverage shown, on the website and the dashboard alike (ADR 0054); same rounding on both | lead |  |
| 2026-12-03T20:58-08:00 | Owner: merge nemarDatasets/.github#174 now (per-dataset concurrency group; released Worker unaffected, more imports run in parallel) | owner |  |
| 2026-12-03T21:03-08:00 | A time shortfall is never credited by the mirror acknowledgment (it can hide a person field of any reader); re-screen once, then held with its cause | lead |  |
| 2026-12-03T21:06-08:00 | recordings-unread is not credited either (a readable-format file not read); a mirror short only on time or recordings-unread gets P2's single re-screen, then is held (no-rule, screen_incomplete) | lead |  |
| 2026-12-03T21:15-08:00 | Five credited paths that hide a person field (SNIRF, NIRx, BrainVision, FIF before meas info, NIfTI-2) are fixed in the epic before Release A (card S3), not deferred: the epic makes the acknowledgment automatic | lead |  |
| 2026-12-03T21:17-08:00 | Program rule: a change to a deployed dataset workflow (nemarDatasets/.github) lands with its nemar-cli authoring-copy PR to dev, merged by the program lead in one window; tell the program lead before any .github merge | program-lead |  |
| 2026-12-03T21:19-08:00 | A paced batch screen spends the request's single re-screen; a mirror still held after it is batched again later, then goes to the held-imports agent | lead |  |
| 2026-12-03T21:36-08:00 | S3 deviations accepted (ANALYZE patient_id unread, four more audit fixes, SNIRF time left to #2820); unread NIfTI unknown extensions and EDF+ annotations filed as issues (all datasets, outside the epic) | lead |  |
| 2026-12-03T21:37-08:00 | docs#165 (acknowledgment paragraph) merges when Release A deploys, not before: it describes behavior production does not have yet | lead |  |
| 2026-12-03T21:39-08:00 | Merge order: S2 (#2820) before S3 (#2825); S3 merges the epic in after S2, which closes S3's time finding. F1 resolves the fif.ts finish() conflict at its dev retarget (fif-person-field-unread in its two tests and runbook) | lead |  |
| 2026-12-03T21:41-08:00 | S3 fixes credited-path and person-field gaps in touched readers (unplaced files, NIfTI text extensions closing #2826, NIRx continuation lines, FIF duplicates and experimenter); unread unknown keys (#2828) and FIF blocks after meas info (#2829) are coverage issues for all datasets, filed | lead |  |
| 2026-12-03T21:43-08:00 | anonymized_name takes the subject-ID rule (a code is allowed, a name is not); already_in_flight is in-flight (code fix, test unchanged) | lead |  |
| 2026-12-03T21:56-08:00 | Docs: one regenerated identifier-screening block from the final epic head (S2 mef3-subject-name, S3 person-field-unread copy) plus docs#165, merged when Release A deploys | lead |  |
| 2026-12-03T22:08-08:00 | website#643's contract drift test is strict in CI per the website convention; it merges after Release A reaches dev | lead |  |
| 2026-12-03T22:15-08:00 | Owner: merge and deploy nemar-observability#129 now | owner |  |
| 2026-12-03T22:30-08:00 | Program lead: the dev test-user re-seed is deliberate (#1057); the epic merges origin/dev; never re-seed test-user-gh. The epic's ADRs take the program numbers now (P1 0156, P2 0157, P3 0158, F1 0159) | program-lead |  |
| 2026-12-03T22:39-08:00 | M1/S2 cycle: S2 merges M1's branch and lands in the epic with a merge commit, never a squash (a squash would drop dev's parentage); the mesh-mirror log entry keeps its dated number | lead |  |
| 2026-12-03T22:46-08:00 | The held-import release sweep runs in its own production-only cron offset from the import tick (budget tables list it); the org workflow's ADR 0154 comment changes to 0158 in the program lead's release window | lead |  |
| 2026-12-03T22:46-08:00 | Program lead: release sweep trigger "15,45 * * * *" (production-only), recorded on #2832; ADR 0154->0158 workflow comment in both repos at the release window | program-lead |  |
| 2026-12-04T00:05-08:00 | Seam fixes: migrations become 0181-0183; a finalize killed before its data check goes to failed and is retried; enrichment runs before the publication request; P3 docs filed as #2839 | lead |  |
| 2026-12-04T00:36-08:00 | A retried import whose finalize reuses an earlier open request stays protected (audit row after the request); a legacy job without an attempt stamp gets no gate label | lead |  |

## Log

| Time | Event |
|---|---|
| 2026-12-03T08:56-08:00 | pack review dispatched: executability (Opus medium), design (Opus xhigh) |
| 2026-12-03T09:03-08:00 | executability review: 29 findings fixed in the pack |
| 2026-12-03T09:06-08:00 | held-import release: all 8 published (on009147 by the lead with a recorded acknowledgment); findings folded into P1, P3 and new card S1 |
| 2026-12-03T09:13-08:00 | design review: 22 findings accepted; P1-P4 designs rewritten, readers updated |
| 2026-12-03T09:14-08:00 | tick 1: dispatched P1, P4, R1 |
| 2026-12-03T09:22-08:00 | impl-P1 stopped on two stop conditions; card amended; continued |
| 2026-12-03T09:47-08:00 | P4 PR 2722 verified (typecheck, 42 acceptance tests on head); r1 panel started; R2 dispatched |
| 2026-12-03T09:51-08:00 | PR 2722 r1 errors+types: 0 Critical, 5 Important, 7 Suggestion; waiting for code+tests reviewer |
| 2026-12-03T09:54-08:00 | PR 2722 r1: 0 Critical, 8 Important, 11 Suggestion (2 overlap), all accepted; fix round sent to impl-P4 |
| 2026-12-03T09:57-08:00 | P1 PR 2723 verified scope; r1 panel started; R3 dispatched |
| 2026-12-03T10:03-08:00 | PR 2723 r1 errors+auth: 0 Critical, 2 Important, 4 Moderate, 3 Suggestion; waiting for the concurrency reviewer |
| 2026-12-03T10:06-08:00 | PR 2723 r1: 1 Critical, 6 Important, rest moderate/suggestion; fix round sent to impl-P1 |
| 2026-12-03T10:16-08:00 | PR 2722 r1 fixes pushed (acd1f12a); one small commit requested (purity scan test, admin.ts stage union) before r2 delta |
| 2026-12-03T14:28-08:00 | tick: P4 post-r2 fixes, R1 r1 fixes, P1 r2 delta, R2/R3/S1 r1 reviews, exposure verification dispatched |
| 2026-12-03T14:44-08:00 | reviews in: 2723 r2 (2 Imp), 2727 r1 (2 Imp), 2728 r1 (2 Imp), 2726 r1 clean; fix rounds sent; P4 fixes pushed 5fd7fae3 |
| 2026-12-03T14:46-08:00 | S1 nits fixed 94495b0f; lead verified 314 tests; CI queued |
| 2026-12-03T14:49-08:00 | PR 2722 CI: one diff failure (unit-pure timings table missing 4 new files); fix 1 of 2 sent |
| 2026-12-03T14:53-08:00 | P1 post-r2 fixes verified by lead at 8528b11b |
| 2026-12-03T15:12-08:00 | P4 merged (9812751d); S1 shard rerun (locale apt flake); P1 CI fix sent; org PR #173 opened; card F1 added |
| 2026-12-03T15:13-08:00 | triage (0.10.69 release) informed: no conflict with #2586; ADR renumber at epic-to-dev |
| 2026-12-03T15:14-08:00 | org PR nemarDatasets/.github#173 merged on the owner's instruction |
| 2026-12-03T15:25-08:00 | R3 r1 fixes pushed 6b74896a; session_name narrowed by lead |
| 2026-12-03T15:29-08:00 | P1 merged (cb2faa4d); S1 shard 6 flaked again on #2751, rerun; P2 and P3 now ready |
| 2026-12-03T15:30-08:00 | P2, P3 dispatched; R2 r1 fixes 713e3e3c, r2 delta started; S1 rerun after flake #2751 |
| 2026-12-03T15:33-08:00 | PR 2727 r2: 1 Medium, 1 Low, 1 nit; fix round sent |
| 2026-12-03T15:36-08:00 | R1 r1 fixes f38c59c1 (FP: review 2.12/100, holds 13 of 49); r2 delta started |
| 2026-12-03T15:37-08:00 | ds003483 word is class (b), stays held; dataset-level constant-name rule filed as #2753 |
| 2026-12-03T15:38-08:00 | S1 merged (75e20a5b) |
| 2026-12-03T15:38-08:00 | P5a dispatched (nemar-observability) |
| 2026-12-03T15:39-08:00 | PR 2725 r2: 1 Important (single mark too weak), 2 minor; fix round sent |
| 2026-12-03T15:48-08:00 | docs PR nemarOrg/docs#159 opened (FIF, NIfTI anchors; MEF3 to follow); R1, R2 verified; P5a PR observability#128 in review |
| 2026-12-03T15:49-08:00 | owner authorized merging docs#159 after review and checks |
| 2026-12-03T15:50-08:00 | observability#128 r1: 0 Critical, 2 Important, 4 Suggestion; fix round sent |
| 2026-12-03T16:03-08:00 | docs#159 now has MEF3 (fe5d58ac); docs review and R3 r2 delta started |
| 2026-12-03T16:04-08:00 | PR 2728 r2: 2 Important (session_name), fix round sent |
| 2026-12-03T17:43-08:00 | docs#159 review: 3 Important (merge order, truncated block, stale prose) fixed by lead at 5df5875, blocks verified against generator; P2 and P3 r1 panels started |
| 2026-12-03T17:45-08:00 | docs#159 merged (owner-authorized); observability#128 merged on owner instruction; P5a done |
| 2026-12-03T17:47-08:00 | docs#159 live; reader CI reruns; triage informed of release plan; T1 dispatched; P2 r1 errors-lens report in (3 Important), awaiting code lens |
| 2026-12-03T17:47-08:00 | PR 2758 r1 errors+seams: 0 Critical, 4 Important (incomplete-scan verdict, release-order storm, queued-only bound, stale coverage text), 5 Suggestion, stale-text list; awaiting code lens |
| 2026-12-03T17:48-08:00 | PR 2759 r1: 1 Critical, 7 Important, rest moderate; fix round sent |
| 2026-12-03T17:48-08:00 | program lead: numbers, milestones and hot files exchanged |
| 2026-12-03T17:49-08:00 | PR 2758 r1: 0 Critical, 7 Important across two lenses; fix round sent with #2161, #1320, #1993 |
| 2026-12-03T17:51-08:00 | T1 PR 2783 (G1 patch, sandbox-proven loopback); review started |
| 2026-12-03T17:55-08:00 | PR 2783 r1 clean + 1 suggestion; env-reader hardening filed #2786 |
| 2026-12-03T18:01-08:00 | R1 merged (de777740); F1 dispatched; R2 and R3 merging the epic in |
| 2026-12-03T18:09-08:00 | P3 r1 fixes 869587a9; r2 delta started; R3 merged epic (9bd3e30b) |
| 2026-12-03T18:11-08:00 | P2 r1 fixes ff308ec7; r2 delta started; runbook: post-deploy re-screen of held mirrors |
| 2026-12-03T18:12-08:00 | PR 2758 r2: 1 High (CLI fan-out without org-copy check or cap), 1 Medium, 2 Low; fix round sent |
| 2026-12-03T18:15-08:00 | PR 2759 r2: 2 Important, 3 minor; fix round sent; release must run a screen batch over held mirrors (confirmed by review) |
| 2026-12-03T18:15-08:00 | program lead: 0.10.69 live in production 2026-12-04 02:15:45 UTC (no epic content) |
| 2026-12-03T18:21-08:00 | PR 2783 CI: marker read count assertion too strict on the runner; fix attempt 1 sent |
| 2026-12-03T18:24-08:00 | P3 r2 fixes verified at 5b42411f; one test-seam change requested |
| 2026-12-03T18:28-08:00 | P3 lease tests use an HTTP stand-in (e1f8c415); waits on P2 |
| 2026-12-03T18:31-08:00 | R2 merged |
| 2026-12-03T18:41-08:00 | P2 r2 fixes verified at 64787939 |
| 2026-12-03T18:48-08:00 | PR 2783 CI: runner git-annex 10.20251029 makes 0 marker reads; fix attempt 2 sent; unit-pure shard 1 unrelated (rerun with the next push) |
| 2026-12-03T18:55-08:00 | R3 merged; all three readers in the epic; T1 attempt 2 pushed 857b22f3 (proven on git-annex 10.20251029 offline in Docker and 10.20261113 sandboxed) |
| 2026-12-03T19:04-08:00 | P2 CI: only docs-anchors (incomplete-person-field-unread); docs#160 opened from a 3-way merge against the epic's page |
| 2026-12-03T19:15-08:00 | docs#160 review clean; merge when checks green (owner authority); T1 finalize test green on runner, compute-derivatives flake filed #2797 and rerun; docs ahead of production until Release A (noted for release) |
| 2026-12-03T19:20-08:00 | docs#160 merged (8d83c598, Pages retry built); anchor live; P2 CI rerun |
| 2026-12-03T20:31-08:00 | P2 and T1 merged; #2724 closed; P3 merging the epic in; F1 reviews next; P5b ready |
| 2026-12-03T20:32-08:00 | P5b dispatched; F1 r1 panel started; F1 renaming its ADR to 0159 and held for dev |
| 2026-12-03T20:33-08:00 | F1 ADR back to 0159, private-window rule in runbook and ADR (874fe657); held for dev |
| 2026-12-03T20:34-08:00 | P3 merged the epic in (f185afc4); CI watched |
| 2026-12-03T20:37-08:00 | PR 2799 r1 code+integrity: 0 Critical, 2 Important (one key two new keys at import; untested stops), 7 Suggestion; awaiting runbook lens |
| 2026-12-03T20:38-08:00 | PR 2799 r1 runbook+seams: 0 Critical, 5 Important, 6 Suggestion; merged with lens A into one fix round |
| 2026-12-03T20:44-08:00 | P5b website#643 reported (gates green); r1 review started |
| 2026-12-03T20:48-08:00 | website#643 r1: 0 Critical, 2 Important, 7 Suggestion; all sent; dashboard alignment PR requested |
| 2026-12-03T20:52-08:00 | P3 CI: 2 own failures (fix sent), parity needs nemarDatasets/.github PR, MEF3 date test red on the epic itself (S2 dispatched); api-test live flake |
| 2026-12-03T20:58-08:00 | org PR nemarDatasets/.github#174 merged with owner authority |
| 2026-12-03T21:03-08:00 | S2 PR 2820 green; time-credit gap found (registry time outcome) and ruled |
| 2026-12-03T21:06-08:00 | S2 7c1d95d7: time uncredited; recordings-unread gap and no re-screen found; ruled |
| 2026-12-03T21:11-08:00 | S2 ead18adb: recordings-unread uncredited, transient re-screen once; r1 panel started |
| 2026-12-03T21:15-08:00 | PR 2820 r1 lens A: 0 Critical; 5 pre-existing credited person-field paths -> S3 dispatched; 6 suggestions + 3 test gaps to S2 with lens B |
| 2026-12-03T21:17-08:00 | org #174 broke parity on every dev-based PR; program lead synced dev via #2824; my miss acknowledged |
| 2026-12-03T21:19-08:00 | PR 2820 r1 lens B: 0 Critical, 2 Important, 2 Moderate, 3 Suggestion; combined fix round sent |
| 2026-12-03T21:33-08:00 | F1 r1 fixes at f01e0c70; FIF partial rate 1/471 (0.21%); r2 delta started |
| 2026-12-03T21:36-08:00 | S3 PR 2825 reported; r1 panel started |
| 2026-12-03T21:36-08:00 | PR 2799 r2 delta: dead FIF time bound (Important) + 4 suggestions sent; no third round |
| 2026-12-03T21:37-08:00 | S2 r1 fixes 854c8fc4; MEF3 FP gate unchanged (210 files, 640 sessions); r2 delta started |
| 2026-12-03T21:39-08:00 | PR 2825 r1 lens B: 0 Critical, 4 Important (time via S2; person_field_unread copy; ADR 0086 note; F1 conflict at retarget), 3 Suggestion; awaiting lens A |
| 2026-12-03T21:41-08:00 | PR 2825 r1 lens A: 0 Critical, 3 Important, 4 Suggestion; combined fix round sent; issues 2828 2829 filed |
| 2026-12-03T21:43-08:00 | PR 2820 r2: non-date-reader time gaps lost their re-screen; in-flight two names; fixes sent, last round |
| 2026-12-03T21:49-08:00 | S2 verified at 711ce99c; CI watched |
| 2026-12-03T21:56-08:00 | S3 r1 fixes ready (349d4997), pushing; generated docs change deferred to the release docs PR |
| 2026-12-03T22:03-08:00 | S2 CI: parity (needs P3's workflow; synced in S2) + live check-github flake (issue 2831) |
| 2026-12-03T22:04-08:00 | P5b r1 fixes 18b8993; observability#129 opened; review started |
| 2026-12-03T22:07-08:00 | F1 verified at 1f8ce25c; held for dev |
| 2026-12-03T22:08-08:00 | P5b reviews in; last fix round sent |
| 2026-12-03T22:15-08:00 | nemar-observability#129 merged with owner authority; website#643 verified-ready, red by design until dev |
| 2026-12-03T22:28-08:00 | S2 CI: only live api-test red; dev D1 lost test-user-gh's link (probe), #2831 updated; program lead asked |
| 2026-12-03T22:30-08:00 | M1 dispatched: merge dev into the epic, 3 conflicts, ADR renumber |
| 2026-12-03T22:39-08:00 | M1 PR 2832: 3 conflicts resolved, ADRs 0156/0157, 125 citations; review started |
| 2026-12-03T22:46-08:00 | PR 2832 review: invocation-budget test fails (1,000 subrequests); release sweep missing from budget tables; fixes sent; program lead told |
| 2026-12-03T22:46-08:00 | budget evidence posted on #2776; cron string sent to M1 |
| 2026-12-03T22:53-08:00 | M1 fixes b7ef49fb (own cron, budget rows, citations); entry-point test requested |
| 2026-12-03T22:59-08:00 | M1 verified at f4f53614; S2 merging it |
| 2026-12-03T23:01-08:00 | S2 merged M1 (6497dcbd), 943 tests; CI watched |
| 2026-12-03T23:25-08:00 | S2 merged with M1 (dev in the epic); flake #2837 filed; S3 and P3 merging the epic in |
| 2026-12-03T23:30-08:00 | S3 merged the epic in; r2 delta started |
| 2026-12-03T23:30-08:00 | P3 at 7dce48b4; CI watched |
| 2026-12-03T23:34-08:00 | PR 2825 r2: NIRx quote-parity gap; last round sent; CIFTI mirrors now held (owner to know) |
| 2026-12-03T23:38-08:00 | S3 verified at 7d9c3025; CI watched |
| 2026-12-03T23:41-08:00 | P3 merged |
| 2026-12-03T23:51-08:00 | S3 merged; every Release A step is in the epic; seam review next |
| 2026-12-03T23:54-08:00 | dev merged into the epic again (481be94e, README union, stale gaps 0156-0158 dropped); epic-to-dev PR #2838 opened; seam review started |
| 2026-12-04T00:05-08:00 | seam review: not-ready (migration numbers); fix round dispatched; #2839 filed |
| 2026-12-04T00:05-08:00 | epic PR 2838 full CI on 481be94e: 53 pass, only lint red (migration numbers, in the seam fix round) |
| 2026-12-04T00:09-08:00 | budget reset (daily): Agents today was 56 |
| 2026-12-04T00:32-08:00 | seam fixes PR 2844 reported (799 tests); delta review started |
| 2026-12-04T00:36-08:00 | PR 2844 delta: no production row touched; retry protection and legacy labels fixed in the last round |
| 2026-12-04T00:51-08:00 | seam fixes verified at 44361cda; reindex reads main and S3, not git-annex (deviation 4 accepted) |
| 2026-12-04T01:01-08:00 | seam fixes #2844 merged into the epic |
| 2026-12-04T01:16-08:00 | epic PR 2838 full CI green on 61a949c6 (run 47302698491); a [skip ci] board commit left the head without required checks; pushing a board commit without the marker; no more epic-branch board pushes until the merge |
