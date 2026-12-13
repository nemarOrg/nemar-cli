# Decision brief X1: should NEMAR be EEGDash's query backend?

2026-12-12, by the lead for the owner; nothing here is decided.
Sources: issues #1886, #1888, #1889, #1904, #1810, #2693 and comments; pull requests #3083 to #3086 (descriptions only); the Architecture Decision Records (ADRs) cited, on `origin/dev` (ADR 0173 on pull request #3035); EEGDash `develop` at `892f75ff27`; public NEMAR endpoints today.
"Estimate" marks a computed number.

## 1. What EEGDash needs, and does today

The EEGDash client queries data.eegdash.org, a web service over MongoDB: a MongoDB filter on dataset, subject, session, task, run, modality, sampling frequency or channel count, 1,000 records a page, plus counts, dataset lists and corpora.
A daily continuous integration (CI) job fills that database by cloning each dataset and reading its headers; for NEMAR datasets it already takes signal summaries from `records.json`.
Its experimental `backend="nemar"` discovers datasets only, caps the list at 1,000 (NEMAR has 1,140), and refuses record queries because `records.json` "is not faithful enough for runtime record queries/counts".

#1886 asks for recordings filtered by entities in named datasets and by signal properties across all datasets, counts for both, and per record what the loader needs: channel names, the subject's `participants.tsv` row, companion files, size and checksum, version and commit.
#1888 adds subjects, events, channels and cohorts; #1904, #1810 and #2693 ask NEMAR to hold every dataset EEGDash lists.

Volumes: 1,140 public datasets, about 249,000 recordings, 52,900 subjects.
A record is 500 to 700 bytes: about 174 MB of JSON fleet-wide, about 5 MB gzipped (estimate from a sample).
EEGDash has about 1,500 downloads a month on PyPI; its query traffic is unmeasured, likely low thousands a day (estimate).
235 datasets got a new version in the last 30 days; a daily refresh matches EEGDash's own.

## 2. What NEMAR already covers

- Datasets, fully: `GET /datasets`, `/datasets/search` (ADRs 0116, 0126) and `/datasets/facets`.
- Recordings, per dataset: `data.nemar.org/<id>/<version>/records.json` (entities, signal counts, duration, sampling frequency).
  It is missing for 3 of 79 sampled datasets (roughly 40 in all, estimate), has no channel names, participant row, files or version, no ETag and no edge cache.
  Sizes, checksums and URLs are in each version's manifest and `files.json.gz` (ADR 0172).
- Subjects, as counts: the Neurobagel node answers age, sex and curated diagnosis with counts only (`records_protected: true`); ages 10 to 12 gave 47 datasets and 1,086 subjects today (ADRs 0081 to 0084).
- Events: `events.parquet` in the public bucket for about 700 datasets (October count).
- A fleet-file precedent: `zarr.nemar.org/catalog.json`, rebuilt daily, no D1 read.
- Coverage: 20 of #1904's 34 and 47 of #2693's 67 datasets are now public; on004362 is at v2.0.0.

## 3. Three options

All three start with the same two pull requests: backfill the missing `records.json`, and add channel names, `version` and `source_commit` to the record (neuroschema bump, `emit_records.py`, fleet regeneration).
Files and checksums stay in the manifest, read once per dataset.

**(a) No new application programming interface (API).**
EEGDash builds its own index from `records.json`, refetching datasets whose `latest_version` changed, and uses Neurobagel for cohorts.
NEMAR adds an ETag and a docs page; no ADR, no D1 schema, no route.
EEGDash can swap its MongoDB server for a static file built in its CI.

**(b) One fleet recordings index.**
NEMAR builds one gzipped JSON Lines or Parquet file of all public records, rebuilt on publish (debounced) and nightly, served from `data.nemar.org` with an edge cache purged on rebuild; clients filter it with DuckDB or pandas.
Changes: one ADR (format, triggers, a rebuild hooked onto every transition away from public that proposed ADR 0173 pins, a place in the ADR 0085 scrub); a builder beside `generate-records.yml` or a Worker job on ADR 0172's one-pass gzip pattern; one route; a heartbeat entry (ADR 0161).
No D1 schema, no query route.

**(c) A public query API.**
`GET /recordings` and `/recordings/count`, designed through a Request for Comment (RFC; 21 to 35 days under ADR 0130, none run yet) and an ADR decided through it.
Changes: a `recordings` table loaded from the records callback and emptied when a dataset leaves public, ideally in a separate D1 database (an owner step per environment); a facet table and contract declared once (ADR 0032, `shared/contract/`); its own rate-limit bucket (ADRs 0098, 0099); exclusion from the hourly backup like the Medical Subject Headings (MeSH) mirror (ADRs 0004, 0155); ADR 0126's live-row check per query; a Model Context Protocol (MCP) tool and a `nemar` command.

| | (a) | (b) | (c) |
|---|---|---|---|
| Pull requests after the shared two | 2 | 4 (ADR, builder, route and hooks, docs) | 8 to 10 after a 3 to 5 week RFC; again for each #1888 level |
| Running cost (estimate) | daily crawl: 34,000 requests, 5 GB S3 egress a month, under $1 | builds under $1 a month incremental, about $11 at 24 full rebuilds a day; downloads free from R2 or the edge, $0.09/GB from S3; no D1 per read | about $1 per million queries; a broad filter reads up to 249,000 D1 rows, so the paid plan's 25 billion rows a month covers about 100,000 such queries, one a second costs about $620 a month, the free plan's 5 million a day covers 20 |
| D1 risk | none new | none | high on `nemar-db`, single-threaded: a 267,000-row join reset it on 2026-12-07, one-row reads overloaded it this month (ADR 0173), and the anonymous limit (1,000 a minute per address) allows 16 scans a second |
| Privacy | as today; EEGDash's copy is beyond a NEMAR scrub or withdrawal unless it drops datasets that leave the catalog | as today plus one NEMAR copy; a departed dataset's records (never its bytes) stay listed until the rebuild | highest: cross-dataset subject rows by age, sex, diagnosis, which Neurobagel answers with counts on purpose; needs a field and cell-size policy |
| Maintenance | low; EEGDash owns its index | low to medium: one builder, schedule, format | high: a public contract, a migration per filter, D1 capacity, rate tuning |

List prices: Workers $0.30 per million requests and $0.02 per million CPU ms (November: $274 for about 77 million requests); D1 25 billion rows read included, then $0.001 per million; S3 egress $0.09/GB; R2 egress free.
In every option the participant row would turn records into a cross-dataset phenotype table; I would leave it out and keep subjects on Neurobagel's counts.

## 4. The taxonomy question (#1889)

EEGDash's labels are model output: 385 of 907 pathology labels have confidence below 0.7, and they agree with the Digital Object Identifier (DOI) keywords for about half the datasets.
A pathology label is a claim about the people recorded, and DOI metadata "cannot be recalled, only amended" (ADR 0018), while harvesters keep old copies.
NEMAR's keywords are model output too, but only mirror-confirmed MeSH terms carry a scheme and minting waits for validation (ADRs 0018, 0155); the mirror proves a term exists, not that it fits.
Cognitive Atlas, Hierarchical Event Descriptors and SNOMED codes have no verifier at NEMAR.

- **Never**: safe, but leaves 202 DOIs with only `BIDS` and `neuroscience` (October) and wastes a good review list.
- **Only accepted terms, through the keyword path and the MeSH mirror**: a label reaches a DOI only as a mirror-confirmed MeSH descriptor a curator accepted.
- **Automatically above a threshold**: a confidence score is not an error rate; errors would be minted at scale with nobody accountable, against ADR 0018's reasoning.

Recommendation: the middle option.
Unreviewed labels can be search facets showing confidence and source, but need storage outside `datasets` (84 of 97 budgeted columns used, ADR 0034), which is its own ADR.
The disagreements become the curation queue, and accepted diagnoses can feed Neurobagel's reviewed curation file (ADR 0083).

## 5. Recommendation

Do (a) now: its records work is needed by every option and removes what EEGDash says blocks it.
Decide (b) once the record fields settle and EEGDash confirms it would retire its server against one file; it is the cheapest cross-dataset answer and reuses patterns NEMAR runs.
Do not build (c) now; close the four open pull requests with a pointer to the chosen option.

What would change this:
- toward (c): measured demand a file cannot serve (event or channel search over about 128 million events), an index past about 100 MB, a separate D1 database or query host accepted, or an EEGDash co-maintainer;
- toward (a) alone: EEGDash keeps its own index, or nobody downloads the fleet file;
- against any subject-level step: a privacy review that rejects cross-dataset linkage.
