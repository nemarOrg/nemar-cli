# Card PS: verify-and-close pre-screen of the 34 likely fixed issues

Status: ready
Tier: worker
Timebox: M, 2 hours; stop and report at 3 hours
Needs: none
Depends: none
Branch: none (read-only; no worktree, no commit, no PR)
Worktree: none; read `origin/dev` with `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1-plan` (a clean checkout of `origin/dev` at 1ccc01e8; do not edit it)
Plan: `.context/plans/program-2026-12/plan.md` section 2 (the "Verify and close" rows) and section 0 ("a verdict is a lead, not a closure"), read with `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/program-2026-12 show HEAD:.context/plans/program-2026-12/plan.md`

## Goal

For each issue in your batch, a verdict proven by a check you ran today on `origin/dev`, so the manager can close the fixed ones with evidence and move the rest.

## Context

- The advisor's plan marks these issues "likely fixed or stale" from a `git grep` and issue comments; its own pre-screen found about 1 in 10 such leads only partly fixed, so every verdict is re-measured, not copied.
- Batch A: #283, #448, #520, #627, #817, #921, #993, #998, #1058, #1068, #1249, #1280, #1322, #1371, #1396, #1483, #1491.
- Batch B: #1494, #1513, #1515, #1516, #1518, #1543, #1656, #1679, #1750, #1751, #1752, #1764, #1977, #2125, #2221, #2651, #2677.
- The manager tells you which batch is yours.
- Allowed reads: `gh issue view`, `gh pr view`, `gh pr diff`, `gh api` on GitHub (repositories `nemarOrg/*` and `sccn/*`), `git log`, `git grep`, `git show` on `origin/dev`, and reading files in the worktree above.
- Not allowed: any request to `api.nemar.org`, `data.nemar.org`, the dev Worker or a NEMAR host, any `nemar` CLI command, any `wrangler` command, any SSH, any write to GitHub (no comment, label, close or edit).
  When the decisive check needs one of those, write the exact command and its expected output instead (verdict `PROD-READ`).

## Scope

Read-only.
The only file you write is your verdict table: `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g1/PS-<batch>/verdicts.md`.

## Decided design

Settled: one row per issue with columns `Issue | Verdict | Evidence | Closing comment | Remainder`.
Verdicts, exactly one per issue:
- `CLOSE`: the issue's own acceptance (its checklist, or its stated expected behavior) holds on `origin/dev`; Evidence names the PR number, the merge commit on `dev` and a `file:line` you read; Closing comment is one paragraph in the quick-wins wording ("Fixed on dev in PR #X (commit abc1234): [what holds, with file:line]. Ships in the next release." or, for one already released, "Fixed in PR #X, released in [version]: ..."; for a question answered or superseded, say which ADR title or issue answers it).
- `CLOSE-DUP`: the issue is a duplicate or superseded; Evidence names the issue or ADR title that holds the remainder and shows it is open or decided.
- `PARTIAL`: part holds; Remainder lists exactly what is still missing, and the group milestone it belongs to (from plan section 2's bucket for that issue).
- `OPEN`: the stated cause still holds on `origin/dev`; Evidence shows it.
- `PROD-READ`: the decisive check needs a production or staging read; Evidence gives the exact command and its expected output for the lead to run, and what each outcome means.
- `CODE`: closing needs a small code or file change (for example a script to delete); Remainder names the file and the change.
The implementer may choose: the order of work and the depth of reading beyond the decisive check.

## Acceptance

- `test -s /private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g1/PS-<batch>/verdicts.md` succeeds and the table has 17 rows.
- Every `CLOSE` row names a PR whose merge commit is an ancestor of `origin/dev`: `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1-plan merge-base --is-ancestor <commit> origin/dev` exits 0 for each.

## Gates

`git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g1-plan status --porcelain` prints nothing at the end (you changed no file in the worktree).

## Stop conditions

- A check would need a write anywhere, or a production or staging request: record `PROD-READ` or `CODE` and move on.
- An issue turns out to be a live defect that harms users now (data loss, a security exposure): stop that issue, mark it `OPEN` with "URGENT" in Remainder, and finish the batch.

## Report

At most 25 lines: the path of `verdicts.md`; counts per verdict; the issue numbers in each verdict; any URGENT row; the ancestor check's output line per `CLOSE` row condensed to "N of N ancestors".
