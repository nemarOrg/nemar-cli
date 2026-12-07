# ADR 0169: Recorded keys are judged by one listing of the dataset's prefix

**Status:** accepted
**Date:** 2026-12-06
**Accepted:** 2026-12-06
**Owner:** Seyed Yahya Shirazi

Issues #941 and #1934, epic #2911 (card S1, pull request #2953).

Partially supersedes [ADR 0094](0094-the-save-step-skips-re-reading-annexed-content-only-on-large-unchanged-trees.md):
its section "The check of recorded files that precedes the save", and its amendment of 2026-10-09 about that check's credentials, no longer describe the S3 step.
The rest of ADR 0094 (the save step's skip) stands.

## Context

ADR 0094 recorded how the upload's S3 step confirmed files the location log already records at the remote: `git annex copy --to` without `--fast` for files whose content is here, and `git annex fsck --fast --from` for those whose content is not, with a six-hour stamp that let a re-run skip it.
Both send one `HEAD` per key and accept any answer of 200, so an object at the wrong size passes (#1934).
A `HEAD` of a missing key answers 403 to a credential that may not list the bucket, which is what a session limited to its own prefix may get, so the check failed files it should have resent (#941).
`fsck --from` also strikes a key from the location log when the remote merely could not be read.
Since #1934 the step takes one listing of the dataset's prefix before it copies and reconciles the location log with it by the one size rule (`isKeyPresentAtDeclaredSize`, chunk-aware), for every annexed key whether or not its content is here.
That listing answers the question the per-file check asked, more strictly (size, not presence) and with one request per 1,000 keys.

## Decision

**After the remote is set up, an upload or a push asks S3 only for object writes and `ListObjectsV2` of the dataset's own prefix (`<id>/objects/`); whether a recorded key is at the remote is decided by that listing alone.**

- A recorded key the listing shows at its declared size stays recorded.
  One the listing does not show, or shows at another size, is withdrawn from the location log, sent again with `--fast` if its content is here, and otherwise ends the run `incomplete`, named as not shown by the listing.
- A listing that cannot be read in full, or that is of another place, settles nothing: the run ends "could not verify" and nothing is withdrawn, recorded or stamped.
  A listing that would withdraw every one of two or more records when some of their content is not here withdraws nothing.
- No `HEAD`, no `git annex copy` without `--fast` and no `fsck --from` is sent against the remote by the copy path.
- The size-check stamp (`isSizeCheckFresh`, six hours, bound to the count and to a fingerprint of the destination and every path and key) is the only skip.
  It spares the listing only for a run with nothing to copy, and such a run says its files are recorded at the remote and not checked again.
  The recorded-check stamp (`remote_checked_*`) is retired; an older progress file's values are ignored.

## Consequences

- A credential that may list only its own prefix is enough for every upload and push after the remote is set up (ADR 0165 covers setting it up).
- An object that goes missing after the listing and before the run ends is not seen by that run; the next run's listing sees it.
  The per-file check could see such a loss within the same run, at one request per file.
- A recorded file whose content is not here and that the listing does not show is reported as lost, with the advice to fetch it from another copy; the advice to run `git annex fsck --fast --from` by hand is gone, because the run no longer strikes keys on a failed read.
- `checkRemoteHolds` and the recorded-check helpers are removed from the CLI.

## Alternatives considered

- **Keep the per-file check beside the listing.** It asks again what the listing answered, less strictly, and fails under a prefix-only credential.
- **Keep it only for files whose content is not here.** `fsck --from` is the request that fails under a prefix-only credential and that strikes keys on an unreadable remote; the listing already covers those keys.

## Receipts

- `src/lib/upload/transfer.ts` - `copyAnnexedToRemote` (the reconcile), `describeRecordedCoverage`, `describeLostAtRemote`, `formatUploadSummary`
- `src/lib/upload/remote-inventory.ts` - `listS3Inventory`, `checkSizes`
- `src/lib/upload-progress.ts` - `isSizeCheckFresh`, `markSizeChecked`
- `test/upload-copy-request-shape.test.ts` - no `HeadObject` and only the dataset's prefix, for an upload and a push, also with `HeadObject` and a prefix-less list answering 403
- `test/upload-size-check-stamp.unit.test.ts` - the stamp
- `test/upload-size-check.test.ts` - the reconcile's verdicts
