# ADR 0165: Session credentials list only their own prefix

**Status:** proposed
**Date:** 2026-12-06
**Owner:** Seyed Yahya Shirazi

## Context

The upload and download credentials NEMAR issues are Security Token Service (STS) federation tokens whose session policy grants `s3:ListBucket` on the whole bucket (`generateUploadPolicy`, `generateDownloadPolicy` in `backend/src/services/sts.ts`).
Anyone who can obtain credentials for one dataset, a sandbox dataset included, can list every key in the Amazon Simple Storage Service (S3) bucket (#941):
every dataset id, private and embargoed ones included, with the number, sizes and extensions of its objects and whatever else is stored beside them.
Reads and writes are already confined to `<dataset id>/objects/*`; only the listing is not.

The grant was justified by a belief that git-annex sends HeadBucket.
It does not.
Measured on git-annex 10.20261113 against the local S3 stand-in, and pinned by `test/annex-s3-request-shape.test.ts`:

| Operation | Requests, in order |
| --- | --- |
| `initremote` on a prefix with no marker | `GET` marker; a version 1 list of the bucket with no prefix and no parameters; when that list is not answered, CreateBucket; `GET` marker; `PUT` marker |
| the same, the list answered | no CreateBucket |
| `enableremote` (a clone, a resumed upload) | none |
| `copy --to`, key not at the remote | `HEAD` key, `PUT` key |
| `copy --fast --to`, key not recorded | `PUT` key |
| `copy --to` of a recorded key, `fsck --fast --from` | `HEAD` key |
| `get` | `GET` key |
| multipart `copy --fast --to` | `POST ?uploads`, `PUT ?partNumber&uploadId` per part, `POST ?uploadId` |

- The one bucket-level request git-annex ever sends is the list of `initremote` on a new prefix.
  It carries no prefix, so no policy condition can tell it from an enumeration of the bucket: a policy that refuses enumeration refuses it.
- With the list refused and CreateBucket answering 409 `BucketAlreadyOwnedByYou` or 403, `initremote` fails and writes no marker.
  `git annex initremote` has no option to choose the remote's uuid, so a marker written in advance cannot be adopted.
- With `HEAD` answering 403 for a key that is not there, `copy --to` fails that file and sends nothing; `copy --fast --to` uploads without asking.
- A remote initialized against another bucket and then pointed at the real one (`git annex enableremote nemar-s3 bucket=<real>`) sends nothing to the real bucket during setup, leaves one `remote.log` line that names the real bucket, and copies and downloads through it.
  Its marker stays in the other bucket.
- The CLI's own bucket-level reads already carry a prefix: the marker read lists `prefix=<id>/objects/annex-uuid` (`readBucketAnnexUuid`), and it is load-bearing, because `verifyExpectedRemotes` refuses to vouch for `nemar-s3` when the marker cannot be read or names another uuid.
  A policy with no `s3:ListBucket` at all would therefore fail that vouching for a resumed upload on git-annex 10.20261113 or later (read from the code, not run), and a new remote's marker must exist in the real bucket.

What a stand-in cannot answer is what Amazon answers under each candidate session policy:
whether `HEAD` of a missing key is 404 or 403 when `s3:ListBucket` carries a prefix condition,
whether a list with no prefix (or an empty one) is refused under `StringLike` and under `StringLikeIfExists`,
and what CreateBucket answers for the bucket that exists in `us-east-2`.
The owner's canary (`scripts/sts-policy-canary.ts`, by `.context/plans/deposit-path/research/sts-policy-canary-runbook.md`) measures exactly that on the dev bucket with the test fixture.

## Decision

Proposed, and the owner's to make once the canary's table is in this record:

1. A session credential lists only under its own dataset's prefix: `s3:ListBucket` carries a condition on `s3:prefix` for `<dataset id>/objects/*`.
   Which operator (`StringLike` or `StringLikeIfExists`) is read off the canary's table: the one under which a list with no prefix and a list of another dataset's prefix are refused, and the marker read (probe 10) is answered.
2. A new dataset's first `initremote`, which cannot run under such a policy, is set up in one of the three ways below.
   The recommendation is (a).
3. The rollout protects installed CLIs, which send `HEAD` before each copy and run a plain `initremote`:
   the download policy changes for everyone at once (git-annex's download sends `GET` only, and `enableremote` sends nothing);
   the upload policy is prefix-only only for a CLI that asks for it;
   an owner switch makes it unconditional on a date, 30 days after the release that carries it, with a notice.
   Until the switch, a caller still obtains today's policy by not asking, so #941 closes at the switch and not at the release.

### The three ways to set up a new remote

| | How | What it leaves open |
| --- | --- | --- |
| (a) | An empty bucket, one per environment, used only for the one `initremote`; the CLI then points the remote at the real bucket with `enableremote bucket=` and writes the real prefix's marker itself. | The owner creates the bucket (private, objects expire after a day) and the Worker names it. The session needs a list and the marker's `GET` and `PUT` on that bucket; its listing shows the ids of datasets initialized in the last day and nothing else. git-annex's own refusal to reuse a prefix that holds another remote's marker no longer runs, so the CLI's marker preflight is the only guard. Not yet seen on Amazon: the re-point itself (measured locally: no request reaches the real bucket during setup). |
| (b) | A second, 15-minute credential that may list, issued only while the dataset has no marker. | The listing stays open for 15 minutes to anyone who can create a dataset, a sandbox dataset included: it narrows #941 and does not close it. If the list is answered, nothing else changes in the CLI. |
| (c) | The Worker writes the marker and the remote's record when it creates the dataset; the CLI only enables the remote. | The Worker becomes a writer of git-annex's internal files (`remote.log` on the `git-annex` branch, the marker's uuid), a format NEMAR does not own, and of a branch the CLI also writes on first push. No credential lists and no extra bucket exists. |

Seen during the measurement and not one of the three: the CLI could serve the "empty bucket" of (a) itself on loopback for the one command.
It works locally (the list answered, no CreateBucket, then `enableremote` with `bucket`, `host` and `port`), needs no bucket and no extra grant, and costs a second S3 imitation inside the product, a relaxed `annex.security.allowed-ip-addresses` for one command, and a `remote.log` line that must be returned to Amazon's host, protocol and request style, which is not measured.
It is recorded so that nobody rediscovers it; it is not proposed.

### The canary's answers

To be filled from the owner's run (owner step O3 of the deposit-path plan) before the questions above are answered.

| # | Probe | 1 today | 2 `StringLike` | 3 `StringLikeIfExists` | 4 no list |
| --- | --- | --- | --- | --- | --- |
| | (the runbook's table) | | | | |

What the table decides:
probe 3 says whether an installed CLI's `copy --to` survives a prefix-only policy (404) or fails every new file (403), which sets how strict the rollout must be;
probes 7, 8 and 12 say which operator closes the enumeration;
probe 10 says whether the CLI's marker read survives;
probes 14 and 15 say whether a plain `initremote` fails under each policy and how;
probes 1, 2, 5 and 6 confirm that reads and writes stay confined.

## Consequences

- A credential for one dataset no longer reveals the names of another's files.
- A new dataset's setup gains a step that today's single `initremote` does not have, and with (a) one more bucket per environment and one more grant in the session policy.
- CLIs older than the release that asks for the prefix-only policy keep today's policy until the switch, then fail at `initremote` on a new dataset and, if probe 3 answers 403, at every `copy --to` of a new file. The notice and the 30 days are for them.
- `test/annex-s3-request-shape.test.ts` becomes the place a git-annex upgrade that adds a bucket-level request fails first.
- The comments in `backend/src/services/sts.ts` that name HeadBucket, and the one that says `initremote` always sends CreateBucket, are wrong and are corrected with the policy change.

## Alternatives considered

- **Keep the bucket-wide list and call the names harmless:** the listing shows that an embargoed dataset exists and how large it is; #941 stands.
- **No `s3:ListBucket` at all:** it refuses the CLI's marker read, which the vouching for `nemar-s3` depends on, and Amazon answers `HEAD` of a missing key with 403 to a caller that may not list.
- **A bucket per dataset:** it closes the listing by construction and replaces one bucket's policy, lifecycle and public URL with thousands.
- **Patch git-annex to skip the list, or wait for an upstream option:** NEMAR does not ship git-annex, and old versions stay in the field.

## Receipts

- #941; the re-measure of 2026-12-05 (`.context/plans/deposit-path/research/remeasure-2026-12-05.md`, section "#941").
- `test/annex-s3-request-shape.test.ts` (the request lists, the failure answers, the re-point), run on git-annex 10.20261113.
- `scripts/sts-policy-canary.ts`, `test/sts-policy-canary.test.ts` and the runbook named above.
- `backend/src/services/sts.ts`; `backend/src/routes/datasets/upload.ts` (`/upload-credentials`, `/download-credentials`).
- `src/lib/git-annex/s3-remote.ts` (`configureS3RemoteArgs`, `readBucketAnnexUuid`); `src/lib/git-annex/remote-verify.ts` (`verifyExpectedRemotes`).
