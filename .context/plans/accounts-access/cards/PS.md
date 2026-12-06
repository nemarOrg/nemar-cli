# Card PS: pre-screen the six issues and hand the lead its reads

Status: ready
Tier: implement
Timebox: S, 2 hours; stop and report at 3 hours
Needs: none
Depends: none
Branch: none (read-only; no worktree, no commit, no PR)
Worktree: none; read `origin/dev` with `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-g5a-accounts-access` after `git fetch origin` (do not edit it)
Plan: `.context/plans/accounts-access/plan.md` sections 1 and 5
Problem class: program rule 2 (pre-screen first: a stated cause is a hypothesis)
Migrations: none
Hot files: none

## Goal

Each of the six issues has a verdict proven by a check run today on `origin/dev`, #1765 has a closing comment ready for the manager, and the lead has the six read-only commands of plan section 5 with what each outcome means.

## Context

- The plan's section 1 was measured at `4f291079` on 2026-12-05; `dev` moves, so every `file:line` there is re-read before a card is dispatched.
- #1765 is believed fixed by PR #1769 (commit `47d682d2`): the email-change write goes through `applyEmailVerification`, and migration `0096_pending_cannot_have_verified_email.sql` promoted the stuck rows and added a trigger.
  The issue stayed open because nobody closed it.
- Allowed reads: `gh issue view`, `gh pr view`, `gh pr diff` on `nemarOrg/nemar-cli`, `git log`, `git grep`, `git show` on `origin/dev`, and files in the worktree above.
- Not allowed: any request to a NEMAR host, any `nemar` command, any `wrangler` command, any `gh api` call on `nemarDatasets`, any write to GitHub (no comment, label, close or edit).

## Scope

Read-only.
The only file you write is `SCRATCH/verdicts.md`.

## Decided design

Settled: one row per issue with the columns `Issue | Verdict | Evidence | Closing comment | Remainder`.
Verdicts, exactly one per issue: `CLOSE` (the issue's own expected behavior holds on `origin/dev`; Evidence names the PR, the merge commit and a `file:line` you read), `PARTIAL` (Remainder lists exactly what is missing and the card that carries it), `OPEN` (the stated or re-measured cause still holds; Evidence shows it), `PROD-READ` (the decisive check needs a production read; Evidence gives the command from plan section 5 and what each outcome means).
For #1765 the row is `CLOSE` only together with read 1 of plan section 5, so write it as `PROD-READ` with the closing comment drafted: "Fixed in PR #1769 (commit 47d682d2), released since: the email-change route promotes a pending account through the one verification transition, and migration 0096 promoted the rows already stuck and refuses that shape from now on. Card E1 pins the reported sequence."
For each `file:line` in plan section 1 that moved, write the new location in Evidence.
The implementer may choose: the order of work and how much to read beyond the decisive check.

## Acceptance

- `test -s SCRATCH/verdicts.md` succeeds and the table has 6 rows.
- `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-g5a-accounts-access merge-base --is-ancestor 47d682d2 origin/dev` exits 0.

## Gates

`git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-g5a-accounts-access status --porcelain` prints nothing at the end.

## Stop conditions

- A check would need a write anywhere or a request to production, staging or the `nemarDatasets` organization: record `PROD-READ` and move on.
- An issue turns out to be fixed on `dev` since the plan was measured: record `CLOSE` with the evidence and name the card that should be dropped.

## Report

At most 25 lines: the path of `verdicts.md`; the verdict per issue; every `file:line` of plan section 1 that moved; the drafted closing comment for #1765.
