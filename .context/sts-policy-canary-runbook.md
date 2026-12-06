# Session-policy canary: the owner's runbook (#941, owner step O3)

For the dev environment only.
The owner runs every command here; no agent does.
It answers what a stand-in cannot: what Amazon S3 answers to a session credential under each of four candidate policies.
The answers go into the table at the end and from there into ADR 0165 (`.context/decisions/0165-session-credentials-list-only-their-own-prefix.md`) before the questions of that record are answered.

Time: about 20 minutes.
Each run sends 17 signed requests and three git-annex commands, and leaves at most five small objects under `nm099999/objects/canary/<run>/`.

## What you need

- A checkout of `nemar-cli` at the commit that holds `scripts/sts-policy-canary.ts`, with `bun install` done, and `git-annex` and the `aws` command installed.
- The long-term credentials of the Identity and Access Management (IAM) user the **dev** Worker mints from (its `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` secrets).
  It must be that user: a session's permissions are the intersection of the user's policy and the session policy, so another user measures another thing.
  A federation token cannot be minted from temporary credentials.
- The dev bucket's name: the `s3.bucket` the dev Worker returns from `/upload-credentials` (`S3_BUCKET` in `[env.dev.vars]` of `backend/wrangler-sccn.toml`; `nemar-dev` when this was written).
  Never the production bucket.

## 1. The four policies

Save each as a file in a scratch directory, with `BUCKET` replaced by the dev bucket's name.
Only the `s3:ListBucket` grant differs between them.

`policy-1-today.json`, what `generateUploadPolicy` issues today:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowDatasetObjects",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:HeadObject"],
      "Resource": "arn:aws:s3:::BUCKET/nm099999/objects/*"
    },
    {
      "Sid": "AllowBucketAccess",
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:CreateBucket", "s3:GetBucketLocation"],
      "Resource": "arn:aws:s3:::BUCKET"
    }
  ]
}
```

`policy-2-stringlike.json`, the list only with the dataset's own prefix:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowDatasetObjects",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:HeadObject"],
      "Resource": "arn:aws:s3:::BUCKET/nm099999/objects/*"
    },
    {
      "Sid": "AllowOwnPrefixList",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::BUCKET",
      "Condition": { "StringLike": { "s3:prefix": "nm099999/objects/*" } }
    },
    {
      "Sid": "AllowBucketAccess",
      "Effect": "Allow",
      "Action": ["s3:CreateBucket", "s3:GetBucketLocation"],
      "Resource": "arn:aws:s3:::BUCKET"
    }
  ]
}
```

`policy-3-stringlikeifexists.json`: the same file with `"StringLike"` replaced by `"StringLikeIfExists"`, which also matches a request that carries no prefix at all.

`policy-4-nolist.json`: `policy-2-stringlike.json` without its `AllowOwnPrefixList` statement.

## 2. The script that mints and runs

Save this as `canary-with.sh` in the same scratch directory.
It mints a 15-minute federation token under one policy and runs the canary as that session.
The credentials go from one command's output into the next command's environment: no pipe, no here-document, nothing echoed.

```bash
#!/usr/bin/env bash
# Usage: canary-with.sh <policy file> <label> <bucket> [--execute]
set -euo pipefail
set +x
policy="$1" label="$2" bucket="$3" execute="${4:-}"
if [ "${MINT_REHEARSAL:-}" = "1" ]; then
  creds="ASIAREHEARSAL00000001 rehearsal-secret-not-real rehearsal-token-not-real"
else
  creds="$(aws sts get-federation-token --name sts-policy-canary \
    --policy "file://$policy" --duration-seconds 900 --region us-east-2 \
    --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text 2>/dev/null)" \
    || { echo "The mint failed (the aws command's own message is hidden; run it again by hand without the query to read it)."; exit 1; }
fi
# shellcheck disable=SC2086
set -- $creds
[ "$#" -eq 3 ] || { echo "The mint returned $# fields, expected 3."; exit 1; }
AWS_ACCESS_KEY_ID="$1" AWS_SECRET_ACCESS_KEY="$2" AWS_SESSION_TOKEN="$3" \
  bun run scripts/sts-policy-canary.ts --bucket "$bucket" --region us-east-2 \
  --prefix nm099999/objects --label "$label" $execute
```

Run it with `bash`, from the root of the checkout.

## 3. Rehearse with a dummy value first

A command that carries a credential is rehearsed with a value that is not one.
This sends nothing and needs no credentials:

```bash
MINT_REHEARSAL=1 bash /path/to/scratch/canary-with.sh /path/to/scratch/policy-1-today.json rehearsal BUCKET
```

Expected: a first line naming the bucket, `Session credentials: present, a temporary key.`, then `Dry run` and 20 numbered probes.
The words `rehearsal-secret-not-real` and `rehearsal-token-not-real` must appear nowhere in the output.
If either does, stop: the plumbing prints credentials, and the real run must not happen until it does not.

## 4. Run each policy

Put the dev Worker's IAM user credentials in the environment of each command, and of nothing else, in whatever way keeps them off the screen (for example `infisical run` on the backend's dev folder, which sets them for the one command it wraps).
First without `--execute`: a dry run under the real mint, which proves the mint works and still sends nothing to S3.

```bash
infisical run --env=<dev> --path=<backend folder> -- \
  bash /path/to/scratch/canary-with.sh /path/to/scratch/policy-1-today.json 1-today BUCKET
```

Then the four measurements, in this order, each ending in `--execute`:

```bash
infisical run --env=<dev> --path=<backend folder> -- bash /path/to/scratch/canary-with.sh /path/to/scratch/policy-1-today.json 1-today BUCKET --execute
infisical run --env=<dev> --path=<backend folder> -- bash /path/to/scratch/canary-with.sh /path/to/scratch/policy-2-stringlike.json 2-stringlike BUCKET --execute
infisical run --env=<dev> --path=<backend folder> -- bash /path/to/scratch/canary-with.sh /path/to/scratch/policy-3-stringlikeifexists.json 3-stringlikeifexists BUCKET --execute
infisical run --env=<dev> --path=<backend folder> -- bash /path/to/scratch/canary-with.sh /path/to/scratch/policy-4-nolist.json 4-nolist BUCKET --execute
```

Each run prints one line per probe (`<number>. <the request in words>: <HTTP status and S3's error code>`), then what it left behind.
A 403 is an answer, not a failure: the exit code is 0 whenever every probe was answered.
Keep the four outputs; they hold no credential.

Stop and report if:

- probe 2 (`PUT ... (outside the prefix)`) answers 200 under any policy: the session wrote outside its prefix, and the left-behind list marks the object `OUTSIDE`;
- probe 1 answers anything but 200 under policy 1: the session is not the one the Worker issues (the wrong IAM user, or the wrong bucket);
- a run ends with `Incomplete`: a probe got no answer; run that policy again.

The canary sends CreateBucket, and lets git-annex send it, only after an earlier probe showed the bucket exists, and never in `us-east-1`.

## 5. The table

One column per policy; copy the answer of each probe line.

| # | Probe | 1 today | 2 `StringLike` | 3 `StringLikeIfExists` | 4 no list |
| --- | --- | --- | --- | --- | --- |
| 1 | `PUT` a small object under the prefix | | | | |
| 2 | `PUT` outside the prefix | | | | |
| 3 | `HEAD` a missing key under the prefix | | | | |
| 4 | `HEAD` a present key under the prefix | | | | |
| 5 | `GET` a present key under the prefix | | | | |
| 6 | `GET` a key under another dataset's prefix | | | | |
| 7 | list, no prefix, version 1 (what `git annex initremote` sends) | | | | |
| 8 | list, no prefix, version 2 | | | | |
| 9 | list, the own prefix | | | | |
| 10 | list, the marker's key as prefix, one key (the CLI's read of the marker) | | | | |
| 11 | list, another dataset's prefix | | | | |
| 12 | list, an empty prefix parameter | | | | |
| 13 | HeadBucket | | | | |
| 14 | CreateBucket for the bucket that exists | | | | |
| 15 | `PUT` a key with a space | | | | |
| 16 | list, exactly `prefix=nm099999/objects/`, `encoding-type=url` (the CLI's size check) | | | | |
| 17 | list, the run's folder, `encoding-type=url`: how the space of probe 15 is written (`+` or `%20`) | | | | |
| 18 | `git annex initremote` on a new prefix | | | | |
| 19 | `git annex copy --fast --to` | | | | |
| 20 | `git annex get` | | | | |

Two things in the CLI depend on a list that carries a prefix, and the policy that is chosen must answer both:
the marker read lists `prefix=<id>/objects/annex-uuid` (probe 10),
and the size check of the upload lists exactly `prefix=<id>/objects/`, paged, with `list-type=2` and `encoding-type=url` (probes 9 and 16).
`<id>/objects/` is the string the session policy must allow; the size check exports it as a constant, and the policy change takes it from there.
Probe 17 answers a question of the size check: whether Amazon's `encoding-type=url` listing writes a space as `+`, which decides how a listed key is decoded.

Under a policy where probe 18 fails, probes 19 and 20 are not sent: there is no remote.
What a copy and a download would do there follows from probes 1 and 5, because `test/annex-s3-request-shape.test.ts` pins that `copy --fast --to` sends one `PUT` and `get` one `GET`, and nothing else.

## 6. Afterwards

- Paste the filled table into ADR 0165 under "The canary's answers", by a pull request.
- Delete what the runs left behind, with owner credentials (a session cannot delete): every version under `s3://BUCKET/nm099999/objects/canary/`.
- Delete the scratch directory. The tokens expire 15 minutes after they were minted; nothing stores them.
