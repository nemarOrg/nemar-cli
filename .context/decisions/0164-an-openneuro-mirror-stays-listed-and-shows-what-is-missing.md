# ADR 0164: An OpenNeuro mirror stays listed and shows what is missing

**Status:** accepted
**Date:** 2026-12-04
**Owner:** Seyed Yahya Shirazi

Partially supersedes [ADR 0064](0064-a-dataset-missing-more-than-a-tenth-of-its-data-is-withdrawn.md) for OpenNeuro mirrors.
ADR 0064 still governs every other dataset.

## Context

ADR 0064 withdraws a dataset when more than a tenth of its distinct annexed data keys cannot be served, after recovery has been tried and a notice period has passed.
NEMAR now mirrors every OpenNeuro dataset (epic #2713), and a reader expects to find on NEMAR every dataset OpenNeuro lists.
Some of those datasets are incomplete upstream, not on our side: for ds006159 1.0.0 (on006159) the snapshot's annex keys describe about 122.9 GB, `s3://openneuro.org/ds006159/` holds 37.0 GB, and the content-recovery report of 2026-12-04 found 0 of 222 missing keys recoverable (#1396).
Withdrawing such a mirror hides a dataset that still has usable content and tells the reader nothing about why.

## Decision

**An OpenNeuro mirror (`source = 'openneuro'`) stays listed whatever share of its data keys is available, and its availability is shown up front.**
Availability is the share of distinct annexed data keys present in `s3://nemar` at their declared size, computed exactly as ADR 0064 defines it, and it is NEMAR's first data-quality metric.

- The dataset page, the API record and the catalog show a dataset's availability whenever it is below 100%, before the reader reaches the file list: the share of data present and what is missing.
- A missing file is listed as missing, never hidden and never faked (ADR 0005).
- Recovery is still attempted first (ADR 0064, ADR 0063), and the upstream source is told what is missing; restored content is re-copied.
- Withdrawal of a mirror is reserved for reasons that are not availability: a legal, privacy or identifier problem.

ADR 0064's 90% threshold, its notice period and its withdrawal remain the rule for every dataset that is not an OpenNeuro mirror.

## Consequences

- on006159 (29% of its data present) stays public; #1396 closes on this ADR.
- The availability display is a requirement on the website and the API that does not exist yet as an up-front statement; it is tracked in nemarOrg/website#646.
- A reader can find a mirror that is mostly missing; the up-front availability figure is what keeps that honest.
- The fleet availability sweep and the publish metrics (epic #2713) become the source of the shown figure; a stale figure must say when it was measured.

## Alternatives considered

- **Keep ADR 0064 for mirrors:** withdraw below 90% after the notice period. It lost because it hides usable content and breaks the expectation that NEMAR lists every OpenNeuro dataset.
- **List mirrors but hide the gap:** show only what is present. It lost because it misstates the dataset; ADR 0005 already forbids faking content.

## Receipts

- #1396 (on006159, on008465), the read-only `nemar admin rework annex content-recovery` report of 2026-12-04: on006159 222 keys missing (80.9 GiB), on008465 24 keys (3.8 GiB), none recoverable.
- The owner's decision of 2026-12-04: every OpenNeuro entry stays listed, with what is not available made obvious up front; availability is the first data-quality metric.
- The note to OpenNeuro about ds006159 of 2026-12-04 (support desk ticket).
