# Card GATE: seam review and the epic-to-dev pull request

Status: ready
Tier: hard
Timebox: M, 6 hours; escalate at 1 day
Needs: the lead for the merge; the `dev` merge window from the program board
Depends: every merged card of the epic; S2 and S3 only if the owner's answers arrived in time (plan section 3)
Hot files: none of its own; it merges `dev`, so it reads every hot file the epic touched
Branch: chore/g4a-dev-merge-gate
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g4a-gate (create: `git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin && git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g4a-gate -b chore/g4a-dev-merge-gate origin/feature/issue-2911-epic-g4a-deposit-path`)
Plan: `plan.md` section 6 (the twelve checks) and section 7; program rules 13, 15, 16 and 17

## Goal

The epic branch, with current `dev` merged in, passes the twelve checks of the plan's section 6, and a pull request (PR) into `dev` is open with the seam record in its body, ready for the lead's review and merge.

## Context

- `plan.md` section 6 is the checklist; each item names what to read or run.
- The seam lens of `project:pr-review-toolkit` reviews what fell between cards; it gets the full diff of the epic against `dev`, not the cards' conclusions.
- A conflicting PR runs no tests and keeps a stale result (`.memory/conflicting-pr-stops-ci.md`); check `mergeable` first.
- The live tiers and the full suite run on this PR, not on phase PRs; an agent does not wait on them.

## Scope

- Merging `origin/dev` into the gate branch and resolving conflicts in files the epic touched.
- Fix commits for seam findings, each inside the territory of plan section 0.
- The PR into `dev` and its body.
- No new feature and no card's unfinished work.

## Decided design

- Merge `origin/dev` into the gate branch; never rebase.
- Run every check of section 6 and record one line per check in the PR body: what was read or run, and the result.
  A check that cannot be run by an agent (the built bundle against a real backend, owner steps O3 and O5) is recorded as the owner's, with its command.
- Checks 2 and 4 are greps with a stated expected output; quote the output.
- Check 6 uses the built bundle: `bun run build`, then `dist/index.js` with an empty `NEMAR_CONFIG_DIR`, an environment built from nothing and the API address pointed at a local stand-in.
- A seam finding is fixed on this branch when it is small and inside the territory; otherwise it goes back to its card's author through the manager.
- At most two review rounds, as for any PR.
- If S2 and S3 are not in, the PR body says that #941 stays open with S0 and S1 done, and that the upload and download policies are unchanged.

## Acceptance

- `gh pr view --json mergeable,baseRefName` on the new PR shows `MERGEABLE` and `dev`.
- The PR body holds the twelve lines, the list of issues it closes (`Fixes` lines only for issues whose every part is done), the owner steps still open, and the patch notes of plan section 7.
- `bun run typecheck` and `bun run lint` pass on the merged tree, and the targeted test list of every card passes once more on it; the outputs' last lines are quoted.

## Gates

`bun run typecheck`; `bun run lint`; `bun run migrations:d1-check` (the epic adds no migration, so it must report none); `gh pr checks` unpiped, read by the manager, not waited on by the implementer.

## Stop conditions

- `dev` changed a file the epic rewrote (`src/lib/upload/transfer.ts`, `src/commands/dataset.ts`) in a way that is not a clean merge: stop and report the hunks; the manager decides who resolves.
- A check of section 6 fails and its fix is outside the territory.
- A hot file changed on `dev` under another manager's token since the epic touched it.

## Report

Per the preamble: PR number (base `dev`), head hash, the twelve check lines, gate lines, the seam findings and what became of each, and "not run, would check" lines for the live tiers.
