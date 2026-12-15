# ADR 0186: A repository tree read is complete or unchecked, never a partial list

**Status:** proposed
**Date:** 2026-12-14
**Owner:** NEMAR maintainers

## Context

GitHub caps a recursive tree listing at 100,000 entries or 7 MB.
A truncated listing can omit raw subject directories and prioritized files.
The Worker has a 10,000-subrequest budget per invocation, and sweeps share the GitHub installation's hourly REST budget.

## Decision

`getTreeAtRef` uses one recursive request when GitHub returns a complete listing.
On truncation, it discards that payload and lists the root without recursion.
It requests each subtree recursively, queues truncated subtrees for a non-recursive listing, and preserves full paths for every blob.
A truncated non-recursive listing produces `listing-truncated`.
The walk budgets 200 Git Trees listing requests, including the first recursive request and excluding ref resolution.
It returns `walk-bound` as soon as the requests already made plus the listings it knows it still owes exceed the budget.

The draft implementation counts listing calls to the GitHub transport.
A transport retry can make the HTTP request count exceed the budget until retries are counted.

Following [Anonymity is verified on a schedule, and reported, never repaired](0067-anonymity-is-verified-on-a-schedule-and-reported-never-repaired.md),
an unchecked read carries evidence without claiming completeness.
`requireCompleteTree` throws `TreeUncheckedError` on an unchecked read.
`findTreeBlob` can confirm a blob already read, returns unknown for an unread path in an unchecked tree, and confirms absence only on a complete tree.
An unknown higher-priority path stops a fallback lookup.

## Consequences

- Manifest generation refuses unchecked trees. Admin and doctor paths report the failed read, and version DOI callbacks report the DOI alongside the manifest failure. Approval also returns HTTP 200 after minting the DOI and reports the manifest failure explicitly. It keeps `version_doi` incomplete and saves the failure on the active request so a resume can regenerate the manifest for the existing version DOI.
- The anonymity sweep records `deposit_files` as unchecked. The admin file-list route returns its existing failed-read response.
- The DOI refresh returns 503 for unknown source metadata. The per-version refresh skips affected versions with a warning. Publication fails the affected step when a required description or its DOI enrichment is unknown.
- Repository metadata reads report their existing fallback warnings. Enrichment commits leave `.bidsignore` alone when its path is unknown and report the read error.
- The README badge step lists only the root and refuses a truncated root listing.
- Reindex and enrichment continue when a tree is unchecked. Independent BIDS statistics and a real participants file can still supply values. Missing measurements for subject count, modalities and tasks preserve their stored values. Enrichment skips participant generation and reads exact source paths when a lookup is unknown.

The lead's read-only measurement of published and pending datasets is pending.
Before merge, record the counts for truncated and completed trees and the IDs still unchecked, as posted on the PR.

## Alternatives considered

- Use the truncated recursive response. This can silently drop files from a manifest or certify an anonymous deposit with files omitted.
- Walk every subtree without a bound. This can exhaust the Worker's subrequests or the installation's shared rate limit.
- Fail every caller on truncation. This discards confirmed file lookups and stops metadata writes that can proceed from independent evidence.

## Receipts

- [Issue #3101](https://github.com/nemarOrg/nemar-cli/issues/3101)
