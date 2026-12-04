# Card B5c: a release deploys production once, gated once (#2420)

Status: draft, waits on the advisor ruling (lead 2026-12-03: advisor before dispatch; merges into the epic only after the lead reads the diff; ships after S1 and B2)
Tier: worker-hard
Timebox: M, 6 hours; escalate at 9 hours or two failed approaches
Needs: none
Depends: S1 (#2822) and B2 (#2821) merged into the epic
Branch: feature/issue-2420-release-deploys-once
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1b-b5c (create when dispatched: `git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin && git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1b-b5c -b feature/issue-2420-release-deploys-once origin/feature/issue-2813-epic-g1b-test-isolation`)
Plan: G1b outline B5 (the #2420 part); epic #2813
Problem class: P5 (the same code tested and deployed twice; a red flake on a redundant gate blocks a release)

## Goal

A release reaches production once, from the tagged commit, behind one test gate that ran on that exact code; anything the workflow cannot prove runs the full gate as today.

## Context

- `deploy-backend.yml` already has "Reuse the previous commit's gate" (lines about 123-152): the strip commit (auto-tag.yml's version-only commit, `scripts/ci/classify-push.sh`) skips `test-gate` when the merge commit's own deploy run passed it; `deploy-production` (line 513) accepts a skipped gate only with `gate_reused == 'true'`.
- What is left (#2420 and its comments): (1) the release merge's push runs the full 18 to 30 minute gate although the release PR's head (same tree except the version fields) just passed the full Tests run; (2) both pushes deploy: on 0.10.41 production ran `0.10.41-dev2` for about ten minutes (runs 45909141065 then 45909168235).
- Tonight (0.10.69): run 47245995667 for the merge commit b6412aa2 failed its gate on the Miniflare flake (B2) and deployed nothing; run 47246092546 for the version commit 74923123 ran its own gate and deployed at 02:15:45 UTC.
- Release rules: `.rules/release-and-repull.md`, ADR "never hand-bump the version" (0016); `auto-tag.yml` makes the strip commit.

## Scope (proposed; final after the ruling)

- `.github/workflows/deploy-backend.yml`, `scripts/ci/classify-push.sh` or a new `scripts/ci/` helper, and their tests (a stand-in-driven script test like the existing classify-push test, plus a workflow fence). At most 8 files.

## Decided design

Pending the advisor ruling. The proposal: (2) the release merge's push deploys nothing and says so in a notice, but only when it is provably a release-PR merge that auto-tag will follow; (1) the strip commit's gate is satisfied by the release PR head's green full Tests run when the tree difference between that head and the strip commit is the version fields only; otherwise, and on any API failure or doubt, the full gate runs on the strip commit (fail open means the gate runs, never a skip on doubt). A hotfix pushed to main without a release PR is unchanged.

## Acceptance (to be completed after the ruling)

- Script tests with a stand-in for the GitHub API cover: the release merge (no deploy), the strip commit with a green PR run (gate reused), with a red, missing or unreadable PR run (full gate), a tree difference beyond the version fields (full gate), and a hotfix push (unchanged). Revert checks, quoted, one per branch of the decision.
- The first real exercise is the next release: say so in the PR body.

## Gates

`bun run typecheck`; `bunx biome check` on touched TypeScript; `bun test` on the new and changed tests; `bash -n` and `shellcheck` on touched scripts; `actionlint` if installed.

## Stop conditions

- A path in which production would deploy without a gate that ran on, or was proven for, the deployed tree: stop.
- The design needs `auto-tag.yml`, `npm-publish.yml` or a secret: stop and report.

## Report

Per the preamble: PR number (base `feature/issue-2813-epic-g1b-test-isolation`, body "Fixes #2420"), head hash, gate lines, the revert checks, deviations, "not run, would check" lines.
