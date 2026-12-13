# ADR 0182: A mirror's FIF recording the scrub cannot read is imported unchecked, with an attestation

**Status:** accepted
**Date:** 2026-12-12
**Owner:** Seyed Yahya Shirazi

## Context

The FIF scrub held two OpenNeuro mirrors for unreadable person fields and a corrupt recording (#3071).
On 2026-12-12 the owner decided to publish with an attestation that the recordings were unchecked and unscrubbed, and to aim to check almost every file.
Measuring that coverage is tracked in #3104.

## Decision

A first OpenNeuro import can retain the upstream bytes of a FIF recording that the reader judged `fif-corrupt` or `fif-person-field-unread` with no identifying tags found.
The exception applies throughout preparation of that first import, including retries before release.
An incomplete read that found a tag, an identifier the scrub cannot replace, a reader exception, or conflicting judgments for the same annex key still refuses the import as `scrub-unverified`.
A reader timeout still refuses as `header-unreadable` and can clear on retry.
A re-pull, a correction, and a depositor dataset have no unchecked exception.
This supersedes the fail-closed rule in ADR 0089 and the FIF refusal rule in ADR 0159 for this first-import case.

The dataset README records that these recordings were copied as held upstream and could not be checked or scrubbed.
The tracked provenance file carries the same sentence, and the `import-scrubbed` ledger entry counts unchecked paths by reason without claiming verification.
The public attestation and Prepare diagnostics carry counts and fixed words only.
The workflow reporter accepts a fixed Prepare failure class and sends that class as `last_error` without forwarding raw output.
Operators running with `--local` also see the detailed diagnostics on standard error.

Before Prepare pushes the tree or stages the copy manifest, it records the total and the first 200 paths, annex keys (or null for a Git-held recording), and reason words in the active OpenNeuro job.
The callback writes only that record, which is visible in `nemar admin import status` and cleared when a new attempt starts.
An invalid record refuses as `scrub-unverified` and is parked.
A missing token or a Worker that cannot confirm the write refuses as `scrub-unrecorded`, which is retryable under the normal backoff.

## Consequences

The subsequent identifier screen still runs.
Until the server acknowledgment decision in ADR 0157 is amended to accept the recorded FIF attestation, the mirror's publication can remain held for a person as `person_field_unread`.

## Alternatives considered

Every unread recording could be held until an operator inspects it, which leaves the mirror blocked when no available reader can inspect the file.
The owner chose to retain the bytes with the explicit attestation.

## Receipts

[Issue #3071](https://github.com/nemarOrg/nemar-cli/issues/3071) records the original refusals.
