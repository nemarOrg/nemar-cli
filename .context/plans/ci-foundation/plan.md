# G1 CI and test foundation: plan

Manager: `g1-ci-foundation`.
Program plan: `.context/plans/program-2026-12/plan.md` on branch `chore/program-2026-12` (section 3, G1; section 5, the 22 rules; section 7.5, milestones 0.10.70, 0.10.71, 0.10.76).
Goal: a red check means a defect and a green one means the code ran, for every manager that follows.
State lives on `board.md`; history in `board-log.md`; cards in `cards/` (preamble `cards/README.md`).

## 0. How the manager uses this plan

- One epic per milestone: G1a (#2755, branch `feature/issue-2755-epic-g1a-ci-guards`) first; G1b and G1c open only after G1a's guards are on `dev`.
- Merge authority: the manager squash-merges a phase PR into its epic branch after its own `project:pr-review-toolkit` review converged (at most two rounds) and `gh pr checks` exits 0 on the final head. The epic-to-`dev` merge, every release, and outside PR #2709 belong to the lead.
- Pre-authorized defaults: a question posted with a stated default and a deadline of at least 48 hours takes the default at the deadline, except switches, DOIs, visibility and production writes.
- Production and staging reads and writes go to the lead as exact commands (`1057-lead-steps.md`, `prod-reads-for-lead.md` in the session scratchpad; repeated in the final report).
- Hot files: G1 holds `.github/workflows/test.yml` until the G1a epic merges; `test/unit-pure-timings.json` is shared append-only (rows at their key-sorted position).

## 1. G1a (0.10.70): guards and the verify-and-close sweep

| Step | Issue | Card | State on 2026-12-03 |
| --- | --- | --- | --- |
| PS-A, PS-B | the 34 likely fixed | `PS.md` | done: 18 closed with evidence, 7 moved out with a re-measure comment, 7 wait on production reads, 2 became cards (A8, A9) |
| A1 | #2128 migration numbers | `A1.md` | merged (#2760) |
| A2 | #2724 loopback-only unit tier | `A2.md` | merged (#2763); the fixture half goes to the OpenNeuro stream (lead ruling), #2724 stays open for it |
| A3 | #1349 home sentinel | `A3.md` | PR #2790 (directory at 0700, manager decision after review) |
| A4 | #1057 seeded logins | `A4.md` | merged (#2765); the lead seeds dev after the epic merges |
| A5 | #2424 fixture ids | `A5.md` | merged (#2762) |
| A6 | #2679 MD5 shim | `A6.md` | merged (#2770) |
| A8 | #1764 retire QA sync | `A8.md` | merged (#2767) |
| A9 | #1280 allow-list domains | `A9.md` | PR #2772; merge waits on Q1 (default 2026-12-05 17:00), else moves to G1b |
| A10 | #2771 German locale | `A10.md` | merged (#2774) |
| A11 | npm publish rerun (E403) | `A11.md` | merged (#2782) |
| A12 | #2751 pipeline-run budget | `A12.md` | merged (#2784) |
| R2709 | #2622 (outside PR) | review posted | author deadline 2026-12-05 17:00; the lead merges to `dev` |

## 2. G1b (0.10.71): outline, cards written after G1a merges

Input: `research/flakes-2026-12-03.md` (B0, measured 2026-12-03).
- G1b state 2026-12-03 21:30 (manager instance 2): S1 security card first (#2822, ADR 0162, advisor ruled, implementer running); B1 #2816 and B7 #2817 red only on outside drift until #2824 lands on dev; B2 #2821 r1 contract in, verification at the budget reset; cards B2b, B3, B4, B5 ready; B2c after B2; B5c (#2420) waits on a lead ruling; #2823 filed for B4.
- B2 FIRST (lead priority, 2026-12-03): the Miniflare isolation fix below; evidence adds the 0.10.69 production deploy gate failure (deploy-backend run 47245995667, test-gate shard 1/6: the compute ledger suite "two holds for the last SU > exactly one is written ..." timed out at 5000 ms on its first test, then every later test in the file failed) and #2729 unit-pure shard 1. Acceptance: a first failure does not cascade, and the suite has a first-connection budget.
- B1 #1438 sharded nightly that alerts on cancel: the serial nightly needs about 100 minutes and is cut at 50 (24 of 31 nights cancelled); shard it like unit-pure, and make a cancel a failure that alerts.
- B2 #2434, #2332, #1885: one mechanism, a test passes its 5-second budget, Bun abandons it mid-request, and the shared Miniflare proxy then resets every later call in the file (top flake `backend/test/zarr-source-check.test.ts`, 13 failures); a Miniflare instance per file or a reset on timeout.
- B3 #2377, #2207, #2431: CLI-spawn world setup and timing tests under load; injected clocks, explicit setup budgets.
- B4 the nightly SIGINT exit 130 after `test/compute-wait.unit.test.ts` (new cause, no issue yet).
- B5 #1798 live jobs ordered after the dev deploy; #2420 no duplicate deploy gate; #2688 the second git-annex leg.
- B6 an abandoned first attempt asserting after `--retry` passed (exit 143), new pattern.
- External-drift tests (nemar-process recipes, dataset workflow parity, NLM) get a quarantine list per program rule 16.

## 3. G1c (0.10.76): outline

#2666, #1056, #1533, #308 (test debt and mutation claims), then the dependency card alone and last (#2129 zod advisory, #1316 zod 4).
