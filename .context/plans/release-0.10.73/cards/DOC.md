# DOC: Docs for the 0.10.73 behavior changes (#2839)

Worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/rel73-doc`, branch `docs/0.10.73-closeout (in nemarOrg/docs)`, PR into `feature/issue-2977-epic-0.10.73-closeout` with "Fixes #2839" and "Refs #2977".

## Goal
docs.nemar.org documents `POST /admin/imports/dispatch-lease` and the import headroom behavior (#2839), and every behavior change of D2, D3, D4, D5 and M1, quoting messages word for word from the merged code.

## Context
Read `.context/plans/release-0.10.73/research/carryover-prescreen.md` section #2839 (`--force` is already in the generated reference; dispatch-lease is missing). Clone nemarOrg/docs into `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/rel73-doc` (branch from `main`). Read the merged epic-branch code for every quote.

## Decided design
Settled: a section in an admin-gated operations page for dispatch-lease; the data-plane changes go into the existing data-plane page(s) with a "changed in 0.10.73" note. Semantic line breaks, American English, no em-dashes, abbreviations defined on first use. The PR is opened, never merged by the agent; it merges with the release.

## Scope
nemarOrg/docs only.

## Acceptance
- `bun run build` in the docs repo passes; every quoted message matches the merged code (list each with its source file and line in the PR body).

## Gates
`bun run build` and `bun run test` in the docs repo.

## Stop conditions
A behavior to document is not merged yet (wait; report).

## Timebox
M, 3 h. Tier: implement. Depends on D2, D3, D4, D5, M1.

## Report
Per the preamble: PR number and head commit, each gate's quoted last lines, the revert check for every fix, deviations, questions for the lead, patch notes.
