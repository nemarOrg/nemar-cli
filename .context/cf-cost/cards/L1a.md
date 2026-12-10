# Card L1a: Fit card S2C to ADR 0150 (per-path answer cache, today)

Status: ready
Tier: worker-hard (Opus xhigh, the lead's model; it runs in a worker slot because the lead slot is busy)
Timebox: S, 45 minutes; escalate at 90 minutes
Needs: none
Depends: none (reads ADR 0150 at the head of S2's pull request #2664)
Issues: #2635 (part of #2633)
Base: plan/cf-cost
Branch: plan/cf-cost (you edit files; the manager commits them)
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost
Plan: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/plan.md, sections 2.2 and 4

## Goal

Card S2C states exactly what ADR 0150 decides for the per-path answer cache, with the owner's D2 answer (only manifests of at least 256 KiB), so the manager can dispatch S2C the moment #2664 merges.

## Context

- ADR 0150 at #2664's head: `gh pr view 2664 -R nemarOrg/nemar-cli --json headRefOid -q .headRefOid`, then `git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin docs/issue-2635-path-index-adr` and `git -C /Users/yahya/Documents/git/nemar/nemar-cli show FETCH_HEAD:.context/decisions/0150-a-data-file-path-is-looked-up-in-an-etag-keyed-index-and-the-scan-becomes-the-fallback.md`.
- Owner answers recorded 2026-12-02: Q3 approve ADR 0150; D1 30%; D2 per-path cache only for manifests of at least 256 KiB; Q3' option A.
- Card S2C as it stands (written before the ADR).
- The index part (epic, S3, S5, O4) is not yours: card L1 does it after the D1 gate (O7).

## Scope

- `.context/cf-cost/cards/S2C.md`
- `.context/cf-cost/notes/L1a.md` (new, at most half a page: what changed in S2C and why, and the #2664 head commit you read)
- No git command that writes (no `add`, no `commit`): the manager commits your files.

## Decided design

Settled:

1. Where ADR 0150 differs from S2C's Decided design (key, layer order, what is stored, freshness, the floor, `Server-Timing` naming, when the ADR becomes accepted), the ADR wins; rewrite Scope, Decided design, Acceptance and Gates to match. Keep every test S2C already requires unless the ADR removes the behavior it tests.
2. Write ADR 0150's number into S2C's `Plan:` line.
3. S2C's `Depends:` line reads "S2 merged (#2664)".

The implementer may choose: nothing else.

## Acceptance

- `python3 /Users/yahya/.remi/p/dayjob/claude/plugins/cache/research-skills/project/0.15.1/skills/manager-loop/scripts/manager_board.py card /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/cards/S2C.md` prints "ready to dispatch".
- `test -s /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/notes/L1a.md` succeeds, and the note names the #2664 head commit read.

## Gates

- The two commands in Acceptance, with output quoted.
- `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost diff --stat -- .context/cf-cost/cards/S2C.md` shows your edit (uncommitted; the manager commits it).

## Stop conditions

- ADR 0150 at #2664's head drops the per-path cache, or makes it depend on the D1 gate: stop and report; the manager asks the owner.

## Report

Your final message is the report, at most 15 lines: the #2664 head commit read; the S2C changes in one line each; the note's path.
