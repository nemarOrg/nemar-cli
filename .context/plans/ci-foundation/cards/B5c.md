# Card B5c: a release deploys production once, gated once (#2420)

Status: ready (advisor 2026-12-04: SOUND WITH CHANGES, written in; the lead confirmed Q1 to Q4 as recommended); the lead reads the diff before it merges into the epic; ships after S1 and B2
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
- What is left (#2420 and its comments): (1) the release merge's push runs the full 18 to 30 minute gate although the release PR's head (same tree except the version fields) just passed the full Tests run; (2) both pushes deploy: on 0.10.41 production ran `0.10.41-dev2` for about 50 seconds (deploy steps 23:17:22-29 and 23:18:11-19; runs 45909141065 then 45909168235), and on 0.10.40 the merge's run was cancelled by the strip's.
- Tonight (0.10.69): run 47245995667 for the merge commit b6412aa2 failed its gate on the Miniflare flake (B2) and deployed nothing; run 47246092546 for the version commit 74923123 ran its own gate and deployed at 02:15:45 UTC.
- Tonight's 0.10.70 release deployed once, from the merge commit (run 47290396945 on 49025ebb): find out why (Flow 2, or the strip run's reuse) before writing the decision table, and use it as a test case.
- Release rules: `.rules/release-and-repull.md`, ADR "never hand-bump the version" (0016); `auto-tag.yml` makes the strip commit.

## Scope

- `.github/workflows/deploy-backend.yml` (the two decision steps, detect-environment's timeout, stale comments: the concurrency note, the smoke-test "deploys twice" comment, the drift-check warning text), a new `scripts/ci/release-deploy-plan.sh`, its test (a real bare-repository origin plus `gh` and `sleep` stand-ins on PATH, the pattern of `test/npm-publish-idempotent.unit.test.ts`), and a workflow test. No change to `auto-tag.yml`, `auto-bump-dev.yml`, `npm-publish.yml` or `test.yml`; no new permission. At most 8 files.

## Decided design

Advisor ruling (2026-12-04), Q1 to Q4 confirmed by the lead: no strip seen in time means the full gate and deploy M (never red, never a skip on doubt); any push auto-tag strips is covered, hotfixes included; the PR run is tied by e2e-upload success plus ancestry, no PR API; wait 8 minutes, detect timeout 15.
- One script `scripts/ci/release-deploy-plan.sh merge|strip` prints `key=value` lines and always exits 0; any error, missing field or timeout means the full gate and today's deploy. Its steps run only on a push to `main` with `inputs.sha` empty. `deploy-production`'s `if` is unchanged, so `gate_reused` stays the only key that allows a skipped gate. detect-environment's timeout rises to 15 minutes.
- Merge path (classify-push gives `auto_bump=false`): D1 called, dispatched or not a push to main: unchanged. D2 no strip expected (any of: the version at M does not match `-dev[0-9]+$`; package.json did not change from M's first parent to M; M is authored by nemar-bot; tag `v<stripped>` exists): full gate, deploy M. D3 strip expected and a commit S whose parent is M, authored by nemar-bot and version-only by classify-push's rule, is seen on main's recent history (not only its head) within 8 minutes: deploy nothing, the notice names S. D4 strip expected but auto-tag's run for M failed, the wait timed out, or any error: full gate, deploy M as today.
- Strip path (`auto_bump=true`, before = M): D5 M's deploy run passed `test-gate`: reuse (today's step, kept first). D6 all hold: tree(M) equals tree(H) where H is M's second parent; `compare/P1...H` is `ahead` (P1 is M's first parent); every pull_request Tests run for H succeeded on its latest attempt; the chosen run's jobs `lint`, `unit-pure`, `process-tier`, `unit-pure shard k/6` for k=1..6 and `e2e-upload` are each `success` in `jobs?filter=latest` (total_count at most 100); then `gate_reused=true` and `gate_source=pr-run:<id>`. D7 anything else: full gate. No PR API (no new permission).
- Accepted assumption: a -devN build briefly in production returns `cli-unreleased` on the re-pull paths (`upstream-repull-scheduler.ts:508`); today's gate reuse already accepts this.

## Acceptance

- The script test covers D1 to D7 and: `gh` exiting non-zero and malformed JSON; a skipped shard and a renamed job; a second attempt that went green, and two PR runs on H with one red; `e2e-upload` missing; P1 not an ancestor of H; S whose parent is not M, and S that is not version-only; a push on top of S; a clean version, a bot-authored M, and an existing tag; auto-tag failed, and a timeout. One quoted revert check per row D1 to D7.
- The workflow test pins: the `deploy-production` `if`, detect's timeout above the wait limit, the trigger guards, `e2e-upload`'s `base.ref == 'main'` condition in test.yml, and that the caller's permissions cover the callee's.
- The existing reuse step gets its first test.
- The PR body says the next release is the first real exercise and lists the notices to expect.

## Gates

`bun run typecheck`; `bunx biome check` on touched TypeScript; `bun test` on the new and changed tests; `bash -n` and `shellcheck` on touched scripts; `actionlint` if installed.

## Stop conditions

- The merge path deploys nothing without S having been seen.
- An API error can fail detect-environment.
- A new permission is needed that the caller does not grant.
- The work needs test.yml.
- A path in which production would deploy without a gate that ran on, or was proven for, the deployed tree: stop.
- The design needs `auto-tag.yml`, `npm-publish.yml` or a secret: stop and report.

## Report

Per the preamble: PR number (base `feature/issue-2813-epic-g1b-test-isolation`, body "Fixes #2420"), head hash, gate lines, the revert checks, deviations, "not run, would check" lines.
