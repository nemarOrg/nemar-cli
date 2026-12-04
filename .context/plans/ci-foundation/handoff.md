# G1b handoff, 2026-12-04 (Claude manager instance 2 to the Codex manager)

Owner decision via the lead: managers run on Codex for the rest of 2026-12-04, back to Claude at noon 2026-12-05.
Manager id stays `g1-ci-foundation`; the lease is released (`tick --state paused`); take it with `tick --manager g1-ci-foundation --state running`.
PR reviews stay on Claude Opus medium (`project:pr-review-toolkit`): ask the lead for them through the file the lead names.
Board: `board.md`; history: `board-log.md`; cards: `cards/`; this file is the narrative.

## Epic

- Epic #2813, branch `feature/issue-2813-epic-g1b-test-isolation`, milestone 0.10.71; the epic-to-dev merge is the lead's.
- Epic head at handoff: see `git log origin/feature/issue-2813-epic-g1b-test-isolation`; fbf34e85 (after S1) had a green push run (47280932093).
- Merged phases: B1 #2816 (sharded nightly, #1438) as aa842f89; B7 #2817 (tracked quarantine list) as ab65aa9f; S1 #2830 (#2822 no CI key reaches production, ADR 0162) as fbf34e85. B2 #2821 (Miniflare lifecycle helper, #2434) as 0760aa3d; B4 #2840 (no shared SIGINT, #2823) as 098899ac. Epic head after the handoff merges: 098899ac (its push run was still running at handoff: check it first).
- `Fixes #N` does not close issues on an epic merge: #2822, #2823, #1438, #2434 and the others close by hand when the epic reaches `dev`.

## Open PRs

| PR | Card | Head | Review | Next |
| --- | --- | --- | --- | --- |
| #2841 | B5 annex leg and deploy order (#2688, #1798) | e3a8a27a | r1 panel: 1 Critical (annex-gate lacks backend install, CI 49/51), 4 Moderate, 1 Minor, all fixed (commits e1b93be9, 536166d0, 72636216, e3a8a27a; clean-state proof 100 of 100 on 10.20261113; revert checks in the worker's report on the board log) | r1 is substantial (Critical): request one Claude Opus medium delta review of `961f457a..e3a8a27a` from the lead (round-2 instruction: only Critical or Important defects the fixes introduce or fail to resolve); then gate-merge on green with the annex-gate leg reporting 100 of 100 and no skip |
| #2772 | A9 dev allow-list (#1280) | 951e4ccf | r1 panel and r2 delta done (G1a) | base is `dev`: retarget to the epic before merging; waits on owner Q1, default "Proceed, no domain entry" at 2026-12-05T17:00 |
| #2709 | outside PR for #2622 | - | r1 posted, changes requested | author deadline 2026-12-05T17:00; then a maintainer consolidation; the lead merges |

Merge gate (lead ruling): `gh pr checks N` exits 0 and the head's Tests run is completed/success; the only tolerated non-pass is a cancelled or E403 `publish` whose exact version answers 200 on npm. Script: `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g1/gate-merge.sh <pr> [--merge]`. When two PRs add `test/unit-pure-timings.json` rows, the second takes the epic in by update-branch (merge) and retests.

## Cards not yet dispatched

- B3 `cards/B3.md` (#2377, #2207, #2431, #2837 and two quarantine rows): ready now (B2 merged). Planned on Claude.
- B2b `cards/B2b.md` (sync proxy loses step): ready now (B2 merged). Planned on Codex gpt-6.2-sol xhigh.
- B5c `cards/B5c.md` (#2420 release deploys once): ready now (lead confirmed Q1-Q4; B2 merged); the lead reads the diff before it merges into the epic. Planned on Codex gpt-6.2-sol xhigh.
- B2c (outline): write the card now that B2 merged (read the merged helper API first): move the other `miniflareD1()` users (~17) and the ~70 harness callers onto the helper with the recovery budget and the new `setup` hook (covers 2821 F1; compute-jobs seeds in beforeAll).
- After the epic reaches `dev` and a release: refresh `test/nightly-timings.json` after the first green sharded night (the schedule runs main's workflow).

## Routing and Codex

- Owner routing (2026-12-04): implementers about half Claude, half Codex; Opus medium -> `gpt-6.2-sol` medium, Opus high/xhigh -> `gpt-6.2-sol` xhigh; reviews stay Claude Opus medium.
- No Codex worker is running at handoff.
- Codex dispatch helper: `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g1/codex-dispatch.sh <evidence dir> <worktree> <model> <effort> <prompt file>`. Measured: a linked worktree's commit needs writable roots for `<repo>/.git/worktrees/<name>` and `<repo>/.git/objects`, `refs`, `logs`; the recipe's single root fails. Create the worktree first (`git worktree add`), then dispatch with `-C <worktree>`; gh and git push authenticate inside the sandbox.

## Tokens, budgets, worktrees

- `.github/workflows/test.yml`: G1b holds it; currently with B5 (#2841). B5c needs `deploy-backend.yml` only.
- Budget (local day 2026-12-04): Agents today 9 of 50; Security agents S1 5 of 6; Advisor consults 3 of 3 used (ask the lead before a fourth).
- Worktrees: g1b-b5 (#2841), g1a-a9 (#2772); g1b-b1, g1b-b2, g1b-b4, g1b-b7, g1b-s1 are removed. Remove each after its PR merges: delete `<wt>/.git` (a symlink), write `gitdir: /Users/yahya/Documents/git/nemar/nemar-cli/.git/worktrees/<name>`, then `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree remove <wt>` at once, `git branch -D`, `git worktree prune`. `df -h` before each dispatch.

## Open questions and owner items

- Q1 (A9): DEV_EMAIL_ALLOWLIST exact addresses only; default "Proceed, no domain entry" at 2026-12-05T17:00.
- After the release (lead's list): the nightly shards and passwordless-auth first run S1's deny step after epic-to-dev and after the release; e2e-upload first runs it on the release PR; owner cleanup: Docker image `s1-deny-proof` on the laptop.
- Cleanup the workers could not do (permission denied; owner or lead): `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g1/B5/clean` (about 540 MB) and `.../g1/B5/bunprobe`.
- Known limits recorded in #2830: a source-run login under TEST_API_URL stores apiUrl=api.nemar.org; the docs session host does not derive from the API.
