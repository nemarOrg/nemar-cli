# CP2 note (lead-CP2, 2026-12-02, origin/dev aa474490)

## What F1 to F7 cover

All 16 lane-F issues are still open; each was re-read and checked on origin/dev.
Every card passes `manager_board.py card` ("ready to dispatch", quoted in the final report).

| Card | Tier | Issues | Kind | Note |
| --- | --- | --- | --- | --- |
| F1 | worker | #2094, #2095, #2096 | PR | log tail from the records copy (with a "copy was cut" header), result links as attachments, `results_expires_at`; #2079 moved out (QF1) |
| F2 | worker-hard | #2085, #2086, #2088 | PR | admin access count, oldest-request order, last decision and standing, single-account read; admin-only |
| F3 | worker-hard | #2080, #2090 | PR, owner-gated (QF3) | one helper for "requests / submissions open", on `/compute/me` and a public `GET /compute/open`; adds one named reader to the source-scan pin, never touches a switch; #2091 moved out (QF3b) |
| F4 | worker | #2078, #2131 | PR | `group=pool` from the ledger's own pool; partial index `compute_jobs_orphan`; migration after 0173 (D10) |
| F5 | worker | #2065 | evidence only | traces exits 3, 4 and 7 through both repositories; the fix is a launcher-contract choice (QF5) |
| F6 | worker | #2092, #2093 | verify only | #2092 was acted on by PR #2113 (34549876, in main, before the 11-15 triage); #2093 deferred by the owner's ruling of 2026-11-09 (QF6) |
| F7 | worker-hard | #2098 | PR, owner-gated (QF7) | ORCID row blocks compute access; the request's partial gap call would otherwise refuse everyone (trap named in the card) |

Order inside the lane (file overlap): C6 then F1 then F4 then F3 (`compute-user-reads.ts`, `shared/contract/compute-user.ts`, `src/lib/api/compute.ts`, which C6's scope `src/lib/api/` covers); F2 then F7 (`services/compute-access.ts`). F5 and F6 run any time.
The board rows need updating by the manager: F2, F3 and F7 are worker-hard; F3 drops #2091; F5 and F6 have no PR; F1 drops #2079.

## Collisions with the 10 PRs in review

None of #2645 (A5), #2646 (C4), #2643 (C5), #2642 (D7), #2644 (D9c), #2649 (D10), #2648 (D11), #2650 (D18), #2647 (B13), #2653 (E4) edits a file in an F card's Scope, except `test/unit-pure-timings.json` (the preamble's merge rule covers it).
Two indirect ones: #2649 takes migration 0173, so F4 takes the next free number and rechecks before its push; and #2646 changes root-option hoisting in `src/index.ts`, which F1's and F3's CLI entry-point tests run through (merge #2646 first, or F1 takes dev in before its final gates).
Outside the ten: PR #2640 (cost epic #2634) edits `backend/src/index.ts`, which F1 touches for the CORS expose list; the second to merge takes dev in.

## Owner questions

- **QF1, #2079 (job name on the job view).** The name exists only in `records/<id>/spec.json`; D1 rows hold fixed words by design (migration 0115). Options: close as not wanted, jobs stay identified by id and app (Recommended) / a nullable, length-bounded `job_name` column written at submit (migration) and served as untrusted text.
- **QF3, #2080 and #2090 (is compute open).** Options: Yes, both reads: `submissions_open` on `/compute/me` and a public cacheable `GET /compute/open` with two booleans (Recommended; the state is already observable as a `compute_disabled` refusal) / signed-in read only / neither, close both.
- **QF3b, #2091 (eligibility on the public dataset read).** The submit path deliberately never says which term failed (anonymous, withdrawn, private). Options: a boolean only, no reason word, second run (Recommended) / boolean plus reason word / close.
- **QF5, #2065.** Asked with F5's evidence; tentative recommendation: option 1 (the launcher passes the exit number; 3 and 7 terminal, 4 a failure), because option 2 lets the job's own record decide a retry.
- **QF6, #2093.** Close as not planned under your 2026-11-09 ruling ("do not expose include yet"), to reopen when `include` is exposed (Recommended) / keep open.
- **QF7, #2098.** Options: add compute access to the ORCID row of the gap matrix, request unchanged (Recommended) / relax the compute request / leave both. Residual either way: the request proves ORCID by an `oauth_identities` row while the matrix reads the `users.orcid_verified` flag; an account with the flag and no identity row would still be told nothing is missing and then be refused. A read-only count of such accounts (yours to run) decides whether that matters.
- **Budget.** Advisor consults are 5 of 6; F2, F3 and F7 are authorization or identity work where the plan requires an advisor before fixing such a finding. Raise the limit before dispatching them, or accept that a second such finding waits.

## Things on the board that look wrong

1. Agents table times run ahead of the clock: lead-CP2 "17:22", rev2-D7 "17:05", impl-E9 "16:52", while Now says Last tick 15:34 and the log's last line is 15:39 (it was about 15:40 PST when this was written). One clock (ISO with offset) would keep dispatch order and timeboxes honest.
2. D19 and D22b are `active` with "implementer running", but their PRs are open (#2655 and #2654): both should be `review`.
3. D24 is `owner` but still holds `claude-worker` in Slot, which may count against the slot cap.
4. `queue.md` still says one slot pool "max 3"; Slots says 6.
5. I0 is `done` with "lane I steps to be carded", but no lane I card exists and no checkpoint says who cards them.
6. Pattern behind stale "quick wins": PRs into epic branches say `Closes #N`, which never closes anything (#2331 by PR #2375, #2399 by PR #2400, both in main), and #2092 was done before the 11-15 triage. A sweep of open issues named by merged epic-branch PRs would find more.
7. Plan section 2 still lists D9b as held for Q2; Q2 is answered and D9b is `todo` (plan text only).
8. The plan's "91 issues opened since the triage" is now 102 (eleven more, six filed by this run).
