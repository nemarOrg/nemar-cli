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
| 2026-12-03T14:44-08:00 | P2 adds fif-meas-date, nifti-dicom-date, mef3-start-date to ACK_CREDITED_KINDS and fif, nifti, mef3 to ACK_DATE_READERS under ADR 0153 | owner |  |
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
| 2026-12-03T17:48-08:00 | P2: mirrors are credited by the import's own SourceDatasets entry, so recording dates qualify (owner decision Q4); ADR 0153 states it; no-rule split into release-gate plus held_detail | lead |  |
| 2026-12-03T17:48-08:00 | Program: ADR numbers P1 0156, P2 0157, P3 0158, F1 0159 (renumber at epic-to-dev); Release A in 0.10.72 after G1a and MeSH; Release B (F1) in 0.10.74; epic-to-dev PR goes to the program lead | lead |  |
| 2026-12-03T17:48-08:00 | P3 acceptance adds #2161, #1320 (orphan annex-uuid marker) and #1993 (tag-read denial); #1370, #1904, #2693 reconciled by cause in the first-24h watch after Release A | lead |  |
| 2026-12-03T17:49-08:00 | P3: release order is a code gate (one dispatch until the org workflow readback shows the per-dataset group); headroom counts in-flight jobs; manual multi-id imports fan out per id; retry dispatches claim their row | lead |  |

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
