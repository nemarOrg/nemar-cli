# Card DOC: the documentation says what the CLI now says

Status: ready
Tier: implement
Timebox: S, 3 hours; escalate at 5 hours
Needs: read access to `nemarOrg/docs` (private); if you cannot read it, say so in the report and write the text as a patch file for the manager
Depends: D1, D2, P1, P2, A1, C1, U1, L1, S1
Hot files: `CHANGELOG.md` (the "Unreleased" section only)
Branch: docs/g4a-deposit-path (in `nemarOrg/docs`), and chore/g4a-changelog (in this repository)
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g4a-doc (create: `git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin && git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g4a-doc -b chore/g4a-changelog origin/feature/issue-2911-epic-g4a-deposit-path`)
Plan: `plan.md` section 6 item 10; program rule 18 (other repositories: open the pull request, never merge it)
Problem class: P8 (documentation as a hand-kept copy)

## Goal

One pull request (PR) in `nemarOrg/docs` and one changelog entry in this repository describe, in the CLI's own words, what changed for a depositor and for a script; neither is merged by an agent.

## Context

- `.rules/docs-site.md` (the page map and how to read gated pages) and `.rules/documentation.md`.
- The documentation site is the canonical description of the platform (ADR 0057, "Docs are the canonical surface, and gated content is private at source"); this repository holds no second copy.
- The changelog's shape: `CHANGELOG.md`, the "Unreleased" section and recent entries.
- What changed, from the merged PRs of the epic: the size check and its messages (D1, D2), the push step's failure (P1), `nemar dataset update` stopping before the pull request (P2), exit codes when nobody is signed in (A1), the corrupt-configuration message (C1), the update command (U1), the lease message (L1), and, for administrators, what the copy now asks of S3 (S1).

## Scope

- `nemarOrg/docs`: the pages on installing and updating the CLI, on uploading and resuming an upload, on `nemar dataset push` and `nemar dataset update`, and the troubleshooting page; an administrator page only for S1's request shape.
- This repository: `CHANGELOG.md`, the "Unreleased" section only.
- No source file.

## Decided design

- Quote messages from the merged code, not from the cards.
- The update instruction everywhere is the command `shared/cli-update.ts` declares; search the documentation for `bun update -g` and replace every instance.
- The troubleshooting page gains three entries, each titled by the first line the CLI prints: an object at the wrong size, the git-annex branch that was not pushed, a file that outlasts a credential lease.
  Each says what the CLI did, what the person does next, and when to write to `support@nemar.org`.
- The changelog entry names the three behavior changes a script can observe: a `nemar admin` or sandbox command run while signed out now exits 1; `nemar dataset update` now exits 1 where it warned and opened a pull request; an upload or push can now fail on a size mismatch that earlier versions did not see.
- Semantic line breaks in both repositories' Markdown sources; American English; no abbreviation before its definition.
- The documentation PR's description lists the nemar-cli PRs it documents and says it must merge when 0.10.77 reaches production, not before.

## Acceptance

- `gh pr view --repo nemarOrg/docs` on the new PR shows it open, unmerged, with the description above.
- `git grep -n "bun update -g" -- .` in the documentation checkout prints nothing.
- In this repository: `bun test test/docs-links.unit.test.ts` passes, and `git diff --stat origin/feature/issue-2911-epic-g4a-deposit-path` shows only `CHANGELOG.md`.

## Gates

The documentation repository's own build or lint command, as its README names it; `bunx biome check` is not needed for Markdown here.

## Stop conditions

- A page describes behavior the merged code does not have: stop and report the page and the code line.
- The documentation repository cannot be read or pushed to: write the page changes as a patch file in your scratch folder and report its path.

## Report

Per the preamble: both PR numbers, the pages changed, the changelog entry as written, and "not run, would check" lines.
