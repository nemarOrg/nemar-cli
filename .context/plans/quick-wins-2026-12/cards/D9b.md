# Card D9b: Limiter: non-public forwarded addresses

Status: ready
Tier: worker-hard
Timebox: M, 4 h; escalate at 8 h
Needs: none
Depends: D9c
Branch: fix/qw-d9b-limiter-non-public-forwarded-addresses
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-d9b
Plan: ../plan.md, lane D

## Goal

Limiter: non-public forwarded addresses: a PR into dev that fixes #1717, with a test that fails on origin/dev and passes on the branch for each fix.

## Context

Read each issue in full first: `gh issue view 1717 --json title,body,comments --jq "{title,body,comments:[.comments[].body]}"` (plain `gh issue view --comments` prints nothing in this environment).
Step one is always to reproduce each issue on origin/dev and quote the result: if an issue is already fixed there, change nothing for it and report the fixing commit so the manager can close it.
Hard rules: AGENTS.md in the worktree; read the .rules/ file for the area you touch.
Live facts (dev tip, open PRs touching the same files) are added below by the manager at dispatch.

## Scope

- backend/src/middleware/rateLimit.ts
- its tests
- new test files for these changes

Everything else is out of scope: put it in the report as a patch note.

## Decided design

Settled: Owner decision Q1 2026-12-02 (Q2 on the board): forwarded RFC 1918 (10/8, 172.16/12, 192.168/16), CGNAT 100.64/10, link-local (169.254/16, fe80::/10) and ULA fc00::/7 addresses are unattributed in every environment, like loopback today. TEST-NET ranges (192.0.2/24, 198.51.100/24, 203.0.113/24, 2001:db8::/32) stay public. One test per range boundary, inside and just outside.
The implementer may choose: names, helper placement inside Scope, and test file names (say them in the report).

## Acceptance

- `git diff --name-only origin/dev...HEAD` lists only files inside Scope.
- Each new or changed test file passes with `bun test <file>` (TypeScript) or `uv run --with pytest pytest <file> -q` (Python), last lines quoted.
- Revert check per fix: `git checkout origin/dev -- <changed source files>`, rerun the new test and quote its failure, then `git checkout HEAD -- <changed source files>` (never git stash: the stash is shared across worktrees).
- The PR body says `Fixes #N` for each issue fixed, and `Refs #N` for one only partly fixed, with what remains.

## Gates

`cd /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-d9b && bun install && (cd backend && bun install) && bun run typecheck && bun run lint && (git diff --name-only --diff-filter=d origin/dev...HEAD -- '*.ts' '*.json' | xargs -r bunx biome check --no-errors-on-unmatched)` exits 0.
Targeted tests only; the full `bun test` is not run (report it as "not run, would check: full suite because it is the integration gate").
Never run a command against production or staging, never use a real dataset S3 path or a real dataset repo in a test.
A new or changed live-tier test (api-test, integration-dev) that exercises backend behavior not yet deployed to the dev Worker probes for the behavior and skips with a reason when it is absent, so the PR's checks can be green before the dev deploy.
A D1 migration number is checked against origin/dev again right before the final push; on a collision, renumber.

## Stop conditions

- The fix needs a file outside Scope, a new ADR, a migration not named in the design, or a change to a gate's expectation.
- The issue no longer reproduces and nothing else in the card remains.
- A gate fails twice for a reason that is not mechanical.
- The design above looks wrong once you read the code.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; gates run with their quoted last lines; evidence paths; a revert check per fix; deviations from this card; questions for the lead; patch notes for other owners.
