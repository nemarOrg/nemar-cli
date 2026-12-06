# Card PS: post the pre-screen and keep the issues true

Status: ready
Tier: lead
Timebox: S, 1 hour
Needs: the `neuromechanist` GitHub account active for writes (the `nemarAdmin` account is read-only on this repository)
Depends: none
Hot files: none
Branch: none
Worktree: none
Plan: `plan.md` sections 1 and 5 (O1, O7); program rule 2 (pre-screen first) and rule 21 (closure)

This card is the manager's own; no implementer is dispatched for it and it changes no file.

## Goal

Each of the eight issues carries, as a comment, what was measured on `origin/dev` on 2026-12-05 and what remains, so that nobody builds a fix from a stated cause that the measurement contradicted.

## Scope

- GitHub comments on #2141, #2219, #1934 and #941 in `nemarOrg/nemar-cli`.
- No issue is closed, re-titled or moved by this card; milestone changes are the lead's (O7).

## What to post

- #2141: parts 1 and 2 are on `dev` since 0.10.68 (pull request #2630): `nemar dataset push` copies through `copyAnnexedForPush` with renewal and before the git push (`src/commands/dataset.ts`, tests `test/push-copy-renewal.test.ts`, `test/dataset-push-cli.test.ts`), and a finished upload keeps its tracking stamp (`retainTrackingAfterSuccess`, test `test/upload-retain-tracking.test.ts`).
  Part 3 and `--resume-data-only` remain, and the owner decides their milestone (plan section 4, Q9).
  The identifier preflight runs twice on purpose (ADR 0087).
- #2219: no 30-minute value exists in the deposit path of 0.8.75, 0.10.13, 0.10.25 or `dev`; the lease is 2 hours and is renewed between batches since 0.10.16.
  Ask for the output of `nemar --version` on the machine that saw the cutoff and for the error text.
  Say what remains (one file that outlasts one lease) and that 0.10.77 will name it.
- #1934: the reproduction (a short object passes `git annex copy` and `git annex fsck --fast --from`), that the fix compares a listing of the prefix with the key sizes and sends a short object again, and, if Q2 is yes, the request to report the multipart truncation to git-annex upstream with the 32,752-byte evidence.
- #941: git-annex sends a list with no prefix during `initremote` on a new prefix and never HeadBucket; every other operation NEMAR runs sends no bucket-level request; the design question is now the first setup of a new remote (plan section 4, Q3).

## Acceptance

- `gh issue view 2141 -R nemarOrg/nemar-cli --comments`, and the same for 2219, 1934 and 941, each show the new comment.
- Each comment is one line per paragraph (GitHub renders every newline) and names no person's email address.

## Gates

`gh auth status` shows `neuromechanist` active before posting, and the account is switched back afterward if it was changed.

## Stop conditions

- A comment would state something `research/remeasure-2026-12-05.md` does not support.
- An issue changed since 2026-12-05 in a way that contradicts the measurement: re-measure first.

## Report

A line per issue with the comment's link, on the board's log.
