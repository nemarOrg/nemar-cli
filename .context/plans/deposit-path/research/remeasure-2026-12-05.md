# G4a pre-screen: every issue re-measured against `origin/dev`

Measured 2026-12-05 against `origin/dev` at `4f291079` (0.10.72-dev3; 0.10.71 is the release on npm).
Read-only for the repository; the git-annex measurements ran on this machine against the repository's local S3 stand-in (`test/scrub/helpers/s3-standin.ts`), loopback only, with git-annex 10.20261113.
No command reached production or staging.
An issue's stated cause was treated as a hypothesis.

## Verdicts

| Issue | Verdict | Where on `origin/dev` |
| --- | --- | --- |
| #1934 truncated objects recorded as present | Present, reproduced locally | no size comparison anywhere in `copyAnnexedToRemote` (`src/lib/upload/transfer.ts:1351-1606`); imports and the fleet audit already compare sizes |
| #2600 failed git-annex branch push is a warning | Present | `src/lib/upload/finalize.ts:321-329` |
| #941 session credentials list the whole bucket | Present; the stated mechanism (HeadBucket) is wrong | `backend/src/services/sts.ts:112-116` and `:144-148` |
| #2141 no data-only resume | Parts 1 and 2 fixed by pull request (PR) #2630 (`a797bc69`, released in 0.10.68); part 3 and the optional flag remain | fixed: `src/commands/dataset.ts:5990-6137`, `src/lib/upload/finalize.ts:418`; open: `src/lib/upload/preflight.ts:248`, `src/commands/dataset.ts:854` and `:929` |
| #2219 30-minute token cutoff | Not reproducible as stated; a narrower defect remains | no 30-minute value in the deposit path at `origin/dev`, `v0.8.75`, `v0.10.13` or `v0.10.25` |
| #2212 update banner command | Present, and two more instances found | `src/lib/update-check.ts:183`; `backend/src/middleware/cliVersion.ts:59`, `:72`, `:84`; `backend/src/routes/admin/datasets-lifecycle.ts:2015` |
| #2669 unauthenticated admin commands exit 0 | Present, and two more files found | `src/commands/admin.ts:340-347` (64 call sites); `src/commands/admin-pr-reviews.ts:594`; `src/commands/sandbox.ts:121`, `:471`, `:531` |
| #2607 corrupt config mislabeled | Present | `src/commands/dataset.ts:362-369`, `:1711`, `:2126`; `ConfigCorruptError` is read only in `src/index.ts:444` |

Releases 0.10.70 and 0.10.71 changed none of the eight; what they gave this group is test infrastructure (the `annex-gate` job on git-annex 10.20261113, the loopback-only unit tier).

## #1934: size is never compared in the user's upload or push

- The copy decides from the location log and from git-annex's own presence check.
  `copyAnnexedToRemote` ends on `listAnnexedPathsNotAt` (the log), and the recorded files are asked about with `git annex copy` without `--fast` or with `git annex fsck --fast --from`.
- Measured: both of those send one `HEAD` per key and accept any answer of 200.
  With a 4,096-byte key whose stored object was replaced by 1,000 bytes, `git annex copy --to nemar-s3 .` reported `"success":true`, `git annex fsck --fast --from nemar-s3` reported `"success":true` with exit 0, and `git annex find --in nemar-s3` still listed the file.
- The size rule already exists once: `isKeyPresentAtDeclaredSize` in `shared/annex-key.ts:90` (chunk-aware, ADR 0064).
  It is used by the import finalize gate (`src/lib/import-finalize-gate.ts:62`), the fleet audit (`src/lib/fleet-key-registration.ts:390-401`, which reports `falselyClaimed`) and the normalizer, and not by `src/lib/upload/` or by `nemar dataset push`.
- A second key-size parser lives in the upload module (`annexKeySize`, `src/lib/upload/transfer.ts:2441`), beside `annexKeyFieldSize` and `annexKeyDeclaredSize` in `shared/annex-key.ts`: a hand-kept copy.
- The bucket sweep the issue asks for exists as an administrator's read-only command: `nemar admin rework annex key-registration` lists every dataset's prefix once and reports keys recorded at the remote whose object is absent or at the wrong size.
- Repair through git-annex, measured: after `git annex setpresentkey KEY UUID 0`, `git annex copy --fast --to nemar-s3 .` sent one `PUT` for that key and no `HEAD`, the stored object was 4,096 bytes again (a new version of the same key), and the log recorded it present.
  Without `--fast` the copy sends `HEAD` first, finds the short object, and records it present again without sending: the retraction alone repairs nothing.
- Multipart parts are built from whole 32,752-byte reads: with `partsize=5MiB` an 11 MiB file went up as three parts and the stand-in refused completion with `EntityTooSmall` (160 reads are 5,240,320 bytes, under 5 MiB).
  That matches the issue's finding that every shortfall is a multiple of 32,752 bytes.
  A test that needs a multipart upload uses `partsize=6MiB` or more.

## #941: what git-annex asks of S3 (10.20261113, local stand-in)

| Operation | Requests, in order |
| --- | --- |
| `initremote` on a prefix with no marker | `GET <prefix>/annex-uuid`; `GET /<bucket>/` (a version 1 list with no prefix and no parameters); `PUT /<bucket>/` (CreateBucket, sent because the stand-in does not answer the list); `GET <prefix>/annex-uuid`; `PUT <prefix>/annex-uuid` |
| `enableremote` in a clone | none |
| `copy --to` (no `--fast`), key not at the remote | `HEAD <key>`, `PUT <key>` |
| `copy --fast --to`, key not recorded | `PUT <key>` only |
| `copy --to` again, `fsck --fast --from` | `HEAD <key>` per key |
| `get` | `GET <key>` |
| multipart (`copy --fast`, file over the part size) | `POST <key>?uploads`, `PUT <key>?partNumber=N&uploadId=...` per part, `POST <key>?uploadId=...` |

- git-annex never sends HeadBucket.
  The bucket-level request of `initremote` is a plain list with no prefix, which no policy condition can tell from an enumeration.
- It is sent only by `initremote` on a prefix without a marker.
  `enableremote`, every copy and every download send no bucket-level request.
- With the list unanswered and CreateBucket answering 403, or 409 `BucketAlreadyOwnedByYou`, `initremote` fails.
  A marker written in advance with another uuid fails it too ("Cannot reuse this bucket"), and `git annex initremote` has no option to choose the uuid.
- With `HEAD` answering 403 for a key that is not there (what a session without a usable `s3:ListBucket` may see; Amazon answers 404 only to a caller that may list), `copy --to` without `--fast` fails that file, and `copy --fast --to` succeeds without asking.
- A remote initialized against another, empty bucket and then pointed at the real one works: `git annex initremote nemar-s3 ... bucket=<empty>` followed by `git annex enableremote nemar-s3 bucket=<real>` sent no request to the real bucket, left one `remote.log` line naming the real bucket, and `copy --fast --to` and `get` then used the real bucket.
  The marker stays in the empty bucket, so the CLI would write the real prefix's marker itself.
- The CLI's own bucket-level reads already carry a prefix: `readBucketAnnexUuid` (`src/lib/git-annex/s3-remote.ts:862`) lists `prefix=<id>/objects/annex-uuid`, and `listS3ObjectKeys` (`src/lib/aws-cli.ts`) lists `<id>/objects/`.
- Not measurable here, and the owner's canary on the dev bucket has to answer it: what Amazon answers to `HEAD` of a missing key, to a list with no prefix, and to CreateBucket on the existing bucket in `us-east-2`, under each candidate session policy.

## #2219: which token

- The upload credential is a federation token of 7,200 seconds (`backend/src/routes/datasets/upload.ts:1215`; the route accepts 900 to 7,200).
  The CLI renews it 20 minutes plus the longest batch before expiry (`src/lib/upload/s3-copy-session.ts:20`, `src/lib/upload/transfer.ts:960-966`), since 0.10.16 for uploads and since PR #2630 for `dataset push`.
- No value of 30 minutes exists in the deposit path in any of the four versions read.
- The reporter filed #2212 the day before with a transcript that shows nemar-cli 0.8.75, which has one credential and no renewal, and which the banner's command could not upgrade.
  The likeliest reading is the pre-0.10.16 expiry, seen on an old installation that #2212 kept old.
- What remains true on `origin/dev`: git-annex reads the credential when a batch starts, so one file whose transfer outlasts one lease cannot finish.
  After two fruitless renewals the CLI says "Copy keeps failing with expired credentials and the pending location-log set did not shrink" (`src/lib/upload/transfer.ts:1305-1308`), which names neither the file nor the limit.

## #2600 and its twins

- Every caller of `pushToGitHub` treats its `warning` as fatal except the upload's `pushMetadata` (`src/lib/upload/finalize.ts:321`) and the fleet end-to-end test (`src/lib/e2e-test.ts:249`, which logs it).
- `nemar dataset update` has the same shape three times (`src/commands/dataset.ts:4041-4141`): a credential failure, a failed copy through the one-shot `copyToAnnexRemote` under one credential, and a failed git-annex branch push each print a warning, and the command then opens the pull request.

## #2669 and #2607: the helper that already does it right

- `requireSignedIn` in `src/lib/admin-command.ts:189` sets exit code 1 and marks the exit as reported; the newer admin files use it.
  `requireAuth` in `src/lib/cli-output.ts:25` exits 1.
  The three local copies listed above return without an exit code.
- A corrupt `config.json` reaches the top-level handler only when no command caught it first.
  The root `preAction` hook (`src/index.ts:340`) already runs before every action that is not a moved-command stub.
