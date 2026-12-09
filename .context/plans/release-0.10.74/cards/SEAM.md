# SEAM: fixes from the epic seam review

Worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/rel74-seam` (already created, `bun install` already run at the root and in `backend/`), branch `fix/2998-seam-review`, based on `origin/feature/issue-2998-epic-0.10.74-closeout`. The PR targets `feature/issue-2998-epic-0.10.74-closeout` (the head of the final epic PR #3025, which bars direct commits). PR body: "Refs #2998, #3025, #2827, #2804". Do not write "Fixes" in the body.

## Goal
Fix five integration findings from the seam review of the whole epic. Each one is a separate commit.

## Decided design (owner and lead rulings, 2026-12-09)

1. **An EDF+/BDF+ annotation read that stops at the budget is partial, never complete.** In `shared/readers/edf.ts` (around lines 80-179), when the annotation read stops before the last record because of the read or byte budget, the file reads `coverage: "partial"` with an `incomplete` reason instead of `complete` plus a note. Add a reason to the existing incomplete-reason union (for example `annotations-budget`) with copy at its source, `shared/identifier-screen-copy.ts`: the statement says the remaining annotations were not read, so the file could not be cleared. Delete the `annotations-partially-read` note and its `NOTE_COPY` entry, its `annotationsPartiallyRead` field, and every reader of that field. Update the docblock that says "long recordings keep that verdict". Check that `shared/identifier-report-builder.ts` (around line 566, the constant-name grouping) does not count a partial file as fully read. Follow what it already does for other partial files. Update the docs anchor in the generator source if the repo generates it (grep `note-annotations-partially-read`): rename it, keeping the name pattern of the existing incomplete-reason anchors. Name the docs change in the report as a patch note for nemarOrg/docs; do not edit that repo.
2. **Typed note keys.** After item 1, `NOTE_COPY` must be typed `Record<ReaderNote, Copy>` again, so the typecheck proves every note in `READER_NOTES` (`shared/identifier-readers.ts:315`) has copy. If item 1 leaves no extra key, this is just the type change. Check that no other copy map has an extra key outside its union.
3. **Privacy is a property of the registry entry.** Replace `PRIVATE_REPOS` in `backend/src/services/heartbeat-check.ts:36` with a `private: true` field on the registry entry type (`heartbeat-registry.ts`, around line 308). Set it on the db-backup entry. The public tracking issue then hides run links and workflow paths for every entry flagged private. Add a test: a second flagged entry is also hidden. Also amend ADR 0161 (the heartbeat ledger ADR, around line 95, the sentence that the private `nemar-db-backup` workflow "is read only once the owner settles how"). Add a dated amendment line saying how it is now read: through the nemarOrg App installation's Actions read, owner-confirmed on 2026-12-07, with the details hidden from the public issue by the entry's private flag. Do not rewrite the original decision text.
4. **Data-plane 503s readable from other sites.** In `backend/src/routes/data.ts`, every 503 the data plane returns (`manifestUnavailable`, `S3_UNAVAILABLE_HEADERS` on summary, records and page-bundle, and any other 503 there) carries `Access-Control-Allow-Origin: *` and `Access-Control-Expose-Headers` including `Retry-After`. Use the same values and helper the file's 200/302/HEAD answers already use (around lines 1633, 1646 and 2676), so a browser on another origin can read the status and `Retry-After`. Grep for an existing header helper before adding one. Add one Miniflare test per 503 kind that asserts both headers.
5. **A failed availability snapshot can be retried.** In `backend/src/services/publication-orchestrator.ts:1610-1636`, a snapshot failure after the tag exists fails approval at `create_tag`. Do not change that behavior; it is deliberate. Prove with a test that a retry succeeds: the first attempt fails at the snapshot read, and the second attempt (with the tag already there, `createTag` idempotent) passes `create_tag` and writes availability exactly once. Use the existing orchestrator test harness and stand-ins. If the retry does NOT succeed, stop and report; do not redesign.

## Scope
The files named above, their tests, the ADR 0161 amendment, and the generated docs source if item 1 needs it. Nothing else.

## Acceptance
- Item 1: an EDF+ fixture whose annotations exceed the budget (reuse the one from PR #3006, 510 of 3,600 records) reads `partial` with the new reason, and the dataset verdict is not clean. A file read in full stays `complete`.
- Item 2: removing a note's copy fails the typecheck. Show it by mutation.
- Items 3, 4 and 5: the tests described above.
- The existing tests of the touched files pass: identifier screen and readers, report builder, docs anchors, heartbeat check and registry, data routes, CORS preflight, and publication orchestrator.

## Gates
`bun run typecheck`, `bun run lint`, and the targeted root and backend suites above. Mutate each fix back (one line, confirm the mutant applied, show the new test failing, restore).

## Stop conditions
Item 5's retry fails. Or item 1 needs a change to the screen's public API shape beyond removing the note.

## Timebox
M, 4 h. Tier: hard.

## Report
Per the preamble. Open the PR yourself (`gh pr create --base feature/issue-2998-epic-0.10.74-closeout`).
