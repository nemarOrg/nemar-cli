# Card PS1: Pre-screen remaining issues against origin/dev

Status: ready
Tier: worker
Timebox: M, 2 h; escalate at 4 h
Needs: none
Depends: none
Branch: none (read-only; no PR)
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-ps1 (detached at origin/dev)
Plan: ../plan.md, owner decision of 2026-12-02 (accepted proposal P2)

## Goal

A verdict per issue (#1427, #1318, #1094, #1275, #1756, #2143, #1840, #1299, #1300, #1322, #1220, #1259, #921, #1744, #1449, #2150, #2132, #1479, #1303, #1530, #1561, #1555, #1052, #1018, #308, #629, #1716, #1717, #1712): still reproduces, fixed, partly fixed, or superseded on origin/dev, each backed by one piece of observed evidence, so the manager can close fixed issues before their steps dispatch.

## Context

The 2026-11-15 triage is stale: 12 of the first 16 issues checked were already fixed on dev, by commits that did not close them.
Read each issue with `gh issue view N --json title,body,comments --jq '{title,body,comments:[.comments[].body]}'` (plain `--comments` prints nothing here).
Look for the fix the issue asks for in the code it names (grep, read), then for a commit: `git log origin/dev --oneline -S '<distinctive string>'` or `git log origin/dev --oneline --grep '#N'`.
An issue's own claim and a PR that mentions it are hypotheses, not evidence; the code on origin/dev is the evidence.
Be quick: about 4 minutes per issue. Default to "still reproduces" when the code still shows the defect; do not try to fix anything.

## Scope

Read-only. Write only `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/evidence/PS1.md`. No commits, no PR, no GitHub writes, no production or staging commands.

## Decided design

Settled: one section per issue headed `## #N`, a line `Verdict: <reproduces|fixed|partly fixed|superseded>`, then at most five lines of evidence: file:line or commit, and for `fixed` the command that proves it (a grep or a `bun test <file>` with its last line).
The worker may choose: the order and the commands.

## Acceptance

- `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-ps1 rev-parse HEAD` equals `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-ps1 rev-parse origin/dev`, quoted at the top of the evidence file.
- Every `fixed` verdict names a commit on origin/dev and a command whose output shows the fix.

## Gates

`for n in 1427 1318 1094 1275 1756 2143 1840 1299 1300 1322 1220 1259 921 1744 1449 2150 2132 1479 1303 1530 1561 1555 1052 1018 308 629 1716 1717 1712; do grep -q "^## #$n$" /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/evidence/PS1.md || exit 1; done && grep -c -E '^Verdict: (reproduces|fixed|partly fixed|superseded)$' /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/evidence/PS1.md` prints 29.

## Stop conditions

A check needs credentials, a production command, or a write anywhere: give the verdict `reproduces` with a note, and move on.

## Report

Final message, at most 25 lines: the counts per verdict, the list of `fixed` and `superseded` issues with their commit, and the evidence file path.
