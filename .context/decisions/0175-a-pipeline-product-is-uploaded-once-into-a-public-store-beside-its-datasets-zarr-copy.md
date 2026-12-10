# ADR 0175: A pipeline product is uploaded once, straight into a public store beside its dataset's Zarr copy

**Status:** proposed
**Date:** 2026-12-10
**Owner:** Seyed Yahya Shirazi

Plan derivative-store-direct, card D0.
This Architecture Decision Record (ADR) partially supersedes [ADR 0123](0123-derivatives-live-in-a-keyed-store-named-by-what-they-read.md), for a product uploaded under decision 1 below: decision 1's location (a private Cloudflare R2 bucket, objects under `d/` and the key) and the amendment of 2026-11-17's "no address into the derivatives bucket is ever signed".
The rest of ADR 0123 stands, its key above all (decisions 2 to 4 and 7, with their amendments), and so does the ADR "In production a stored derivative is kept" (nemar-cli #3037), which keeps every stored derivative in production.
It refines, by a pointer in each, [ADR 0118](0118-the-compute-gateway-records-every-tenant-job-and-keeps-the-ledger-in-expanse-service-units.md) decision 7 and its pipeline stamp text, [ADR 0137](0137-quality-views-are-declared-data-drawn-in-the-browser-and-no-figure-image-is-stored.md) decision 7, [ADR 0145](0145-the-public-by-default-bucket-policy-compacts-its-private-carve-outs.md), and [ADR 0148](0148-a-recipe-may-start-from-a-stored-derivative-of-the-same-dataset-version.md) decisions 3 and 9.

## Context

ADR 0123 puts derivatives in a private R2 bucket that is filled by copying: the launcher uploads a job's product to the results bucket, the store keys the run, and the Worker copies every object into `d/{key}/`, at most 50 objects a storing tick, so every byte is written twice and a large product takes hours.
NEMAR now wants its derivatives permanent, public and advertised, served the way the Zarr serving copy is: a plain read is redirected to the public Amazon Simple Storage Service (S3) bucket `nemar`, and the bucket policy of ADR 0145 is the enforcement.
Three facts make that a small change.
The launcher PUTs each output to whatever `https` address the Worker hands it and never reads that address's host, bucket or key, so S3 addresses need no launcher change.
The Worker already signs S3 PUTs into `nemar` with its own key (`generatePresignedPutUrls`, for a dataset's `{id}/objects/`).
And the policy's carve-out `nemar/{id}/*` covers every prefix under a dataset, so a new prefix there is kept off for a private dataset with no policy change.
A public bucket brings two constraints: some product files carry facts about the runner's hardware, which must not be public, and a dataset whose license forbids derivatives, or whose license is unknown, must have no public derivative.

## Decision

1. **A pipeline job's product goes once, straight into the store.**
   At the job's first accepted outputs request the Worker decides once whether the job is direct: the switch `COMPUTE_PRODUCT_DIRECT` is exactly "1", a pipeline stamp names the job, its dataset passes the pipeline eligibility predicate at that moment, and the dataset's license tier is neither `noderiv` nor `unknown`.
   The switch is a secret that only the owner sets, and a flag test keeps it out of every table of `backend/wrangler-sccn.toml`.
   Any other job uploads its product to the results bucket, and today's copy moves it into the R2 derivative bucket, which is never public.
2. **Where.**
   A direct job's public files are at `s3://nemar/{dataset}/nemar-derivatives/{folder}/{path}` (staging: `nemar-dev`), a sibling of the dataset's `zarr/`, `objects/`, `qa/` and `version/` prefixes and never inside the serving copy.
   The files that carry runner hardware facts, named by file name in the public-view contract (plan card D6), go in full to the private R2 records bucket at `derivative-records/{dataset}/{folder}/{path}`, where administrators read them; the Worker writes their redacted copies beside the public files.
   `derivative.json` names the source dataset's license and carries an attribution sentence; its public form is in S3 and its full form in the records bucket.
   The folder is `{recipe}_{recipe_version}_v{version}_{input}_{job_id}`, derived from the stamp's columns and the job id, never stored and never reused: a rerun is a new folder.
   A job id in a public folder name grants nothing: it opens no route and signs nothing.
   The key (ADR 0123 decisions 2 to 4 and 7, with their amendments) stays the derivative's identity, its deduplication and the name in every quality URL.
3. **Addresses.**
   The store is two prefixes: `{dataset}/nemar-derivatives/` in S3 and `derivative-records/` in the records bucket.
   The only addresses signed into them are presigned PUTs of a job's own product files, at its own folder under either prefix, each valid one hour and issued until that job's `complete`, by signer functions that accept no other key.
   Before any address of an outputs request is signed, the stamp's `product_signed_until` is raised to that address's expiry when it is later, so it always covers the last address issued.
   No read address into either prefix is signed; the Worker's own reads are requests it signs and sends itself, and the records bucket's other prefixes keep the signed addresses that ADR 0118 and ADR 0148 give them.
   This supersedes, for direct products, ADR 0123 decision 1's location (`d/` and the key) and the amendment of 2026-11-17's "no address into the derivatives bucket is ever signed", both of which still hold for the R2 derivative bucket.
4. **Keying waits, and storing verifies by hash, then publishes.**
   A direct job is keyed only after `product_signed_until` plus 15 minutes, when no address it was given can still write.
   Its row is stored only when every file, read back, has the manifest's size and Secure Hash Algorithm 256 (SHA-256) digest, its folder and its records prefix hold nothing else, and the Worker has written the redacted copies and both descriptions.
   A difference fails the row `upload_mismatch`, and its objects are left to decision 6.
5. **Copies and legacy rows.**
   A job that uploaded to the results bucket is copied, as today, into the R2 derivative bucket at `d/{key}/`.
   An administrator's relocation moves a stored `d/` row into S3: each object is copied and checked, the files that carry hardware facts are redacted on the way, and the old objects are deleted.
   A relocation moves only a row whose dataset passes the eligibility predicate and whose license tier is neither `noderiv` nor `unknown`, as decision 1 asks of a direct job.
   A row whose objects are still under `d/` is never promoted and never public; a relocation is the only way it reaches S3.
6. **Orphans.**
   A direct product that never becomes a stored derivative is deleted from S3 and from the records bucket by the daily pass, 7 days after its job ended.
   A product that no sync has examined is never deleted, only counted and warned about.
7. **Public, as the Zarr serving copy.**
   The bucket policy makes a folder public with its dataset and keeps it off while the dataset is private: ADR 0145's carve-out covers `nemar/{id}/*`, so no policy code changes.
   Between upload and storing, a job's non-private files sit at a folder that nothing lists or advertises.
   The public host, decided in its own ADR (plan card D5), redirects plain reads to S3 as the Zarr host does and lists stored rows only.
   A `canary` derivative is public, labeled unreviewed.
   In production nothing expires a stored derivative (the ADR "In production a stored derivative is kept").
8. **A derivative of a dataset that is not public is never public.**
   Five checks hold this: the eligibility predicate at dispatch; the predicate and the license tier again at the outputs request; the predicate again at the row's insert; the predicate and the license tier at a relocation (decision 5); and the bucket policy's carve-out, added on every transition away from public.
   A private-tier or embargoed dataset is private, fails the predicate and is never dispatched.
   A dataset's deletion deletes its derivatives' objects except the folders of `published` rows, and keeps the dataset's carve-out while such a row remains.
9. **References.**
   No product byte changes, except the removal of hardware facts from the files the public-view contract names.
   Every reference inside a product is relative to its folder.
10. **Derivative signals are reserved now and decided later.**
    A derivative signal is one object per recording, beside the recording's other product files, named `{recording stem}_desc-{label}_{suffix}.bzx`.
    It is a ZIP archive holding exactly one biosig-zarr store, every entry stored uncompressed, so a reader reaches any chunk with HTTP `Range` requests after reading the archive's central directory.
    Everything else about signals is decided in their own ADR (plan card SIG0), and multipart upload, which a large signal needs, comes with that ADR; until then one PUT carries at most 5,000,000,000 bytes.

## Consequences

- The results quota claim still counts a direct product's bytes, though they never sit in the results bucket: the claim is unchanged, so a person's share and the platform total count a product as before.
- From a job's end to `stored` is about 75 minutes: keying waits out the last address's hour and the 15-minute margin, then the next sync verifies and publishes the product, with no copy; while the storing crons are off, that sync is an administrator's.
- S3 storage, requests and egress are the Open Data bucket's, at list prices $0.023 per GB-month stored, $0.005 per 1,000 PUTs, $0.0004 per 1,000 GETs and $0.09 per GB of egress, the same exposure the Zarr serving copy has; the Open Data program's sponsorship may cover them.
- The R2 derivative bucket keeps only legacy `d/` rows, until each is relocated or taken down, and rows copied from the results bucket; the copy code stays as the rollback path.
- The Worker's Amazon Web Services key, which already signs dataset uploads, now also signs derivative PUTs: each address names one key and lives one hour, and a leak of that key is a derivatives event too.
- A failed direct product's non-private files stay readable at their unlisted folder for up to 7 days while the dataset is public (decision 6).
- A derivative's public bytes are reachable without NEMAR's host, so the host's labels and listings are discovery, not access control: what is public in S3 is public by the policy already.
- A dataset's size statistics and its import checks list only `{id}/objects/`, so derivative bytes count toward neither.
- The `nemar` bucket is versioned, with no rule that expires a derivative object's noncurrent versions (ADR 0012), so a plain delete (an orphan, a failed product, a deleted dataset's derivatives) only adds a delete marker: the old bytes are no longer public, since the policy grants only `s3:GetObject`, but they stay stored and billed until a deletion by version or a lifecycle rule removes them.

## Alternatives considered

- **The R2 store behind a gated host:** every public byte would pass through the Worker, where the Zarr host redirects plain reads to S3 because Cloudflare's terms restrict proxying large files at scale on a non-Enterprise plan; the S3 mirror serves derivatives exactly as the Zarr copy is served.
- **A public R2 bucket:** R2 has no bucket policy, so it cannot keep a private or later-private dataset's derivatives off.
- **A folder named by the key:** the key is known only once the run's record is read, after the upload, so the upload would have to happen in two phases.
- **Upload, then rename:** neither store renames an object, and a rename is a copy, which this decision removes.
- **Keep the copy:** every byte written twice and hours of copying for a large product, for nothing the direct path lacks; the copy stays only as the rollback path.
- **Decide signals now:** decision 10 reserves their form so the first direct uploads need not wait; the rest needs measurements and multipart upload, which belong to their own ADR.

## Receipts

- Read on nemar-cli `dev` at `c5d314af`: `backend/src/services/s3.ts` (`s3OptionsFromEnv`, `generatePresignedPutUrls` and its one-hour default, `deleteDatasetObjects`, which deletes the whole `{id}/` prefix); `services/bucket-policy.ts` (the `NotResource` carve-out of `staging/*` and `nemar/{id}/*`); `routes/zarr-data.ts` (its header: the 302 to S3 before any database read, and why the bucket policy is the enforcement); `services/compute-outputs.ts` (its header: the quota claim, one-hour addresses, none after `complete`); `services/compute-s3.ts` (`COMPUTE_UPLOAD_SECONDS`, 3600); `services/compute-derivatives.ts` (its header, `derivativeSql`, the eligibility predicate in the row's insert); `services/compute-pipeline-eligibility.ts`; `shared/compute-recipes.ts` (`RECIPE_PRODUCT_OUTPUT_PREFIX`, `product/`); `shared/license-tiers.ts`; `backend/wrangler-sccn.toml` (the compute buckets and `S3_BUCKET`).
- ADR 0118 decision 7, ADR 0121 (a workstation holds no storage credential, so an upload address stays one file of one job), ADR 0123 with its amendments, ADR 0137 decision 7, ADR 0145, ADR 0148 decisions 3 and 9, and the ADR "In production a stored derivative is kept" (nemar-cli #3037).
- Plan derivative-store-direct, cards D1, D2, D5 and D6, for what is built; the launcher's indifference to an address's host is the plan design note's reading of nemar-process.
- Measured: staging's `nm099996` floor `1.0.0-b5` product, 41 objects and 572,600 bytes.
  Nothing else here was measured: the prices are list prices as the plan states them, and the 75 minutes is computed from the one-hour addresses and the 15-minute margin.
