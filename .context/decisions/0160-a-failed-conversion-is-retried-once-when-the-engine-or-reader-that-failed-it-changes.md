# ADR 0160: A failed conversion is retried once when the engine or reader that failed it changes

**Status:** accepted
**Date:** 2026-12-03
**Accepted:** 2026-12-03
**Owner:** Seyed Yahya Shirazi
**Supersedes in part:** ADR 0033's sentence "The stamp governs `done` rows only. `failed` and `data_failed` stay terminal for this version (#774)."

Accepted by the lead on 2026-12-03 under the program plan's P6 rule; the owner is informed.

## Context

The Zarr queue revisited a `failed` or `data_failed` row only for a new dataset version or a named rebuild request (#774), so a failure outlived the code that caused it.
nm000411 (14 EDF+D files, measured without gaps) failed on 2026-10-18 and was never looked at again through every biosigIO release since, including 1.2.14, which reads EDF+D (#2292).
ADR 0033 kept failed rows out of the engine stamp on the reasoning that widening discovery does not make an unreadable recording readable.
That holds for discovery, but a reader release is exactly what makes an unreadable recording readable, and the engine now also decides whether a failure is the host's condition or the data's.
The program plan's class guard P6 asks that every stamp record the logic version it was judged under and re-arm on a mismatch.

## Decision

A terminal failure records the engine (`ZARR_ENGINE_VERSION`) and the biosigIO release it failed under (`engine_version`, `failed_biosigio`), and `reconcile` retries it once when either is no longer current, behind the engine-requeue limit and its acknowledgment.

- A row is stale when its engine stamp is NULL or differs from the current engine, or when the current biosigIO release is known and differs from `failed_biosigio` (a NULL stamp included). An unknown current release never makes a row stale on its own.
- A retry writes no stamp, so it happens once per change; the next failure stamps the versions it failed under. A rescheduled infra failure writes neither stamp.
- Stale failed rows are held, all of them, when they and the stamp-only `done` requeues of the same run together exceed `engine_requeue_limit` (25 by default) without the ack; the `done` requeues are still judged on their own count, so what an engine bump requeues is unchanged. At the default, one run retries at most 25 failed rows without an ack for a changed engine or biosigIO, fewer by the stamp-only `done` rows it requeues.
  The bound covers these engine and biosigIO re-arms only: a per-dataset requeue request and a new dataset version requeue a failed row outside the guard by design, as they did before this decision.
- `hallu-zarr.sh` passes the biosigIO release its setup probe read to `reconcile`, to every `fail`, and to `--preview-engine-bump`, which counts the failed rows an ack would release; `stats` groups failed rows by the stamps.

## Consequences

A biosigIO release or an engine change now reaches the failed back catalog without anyone listing datasets by hand, and a failure is never retried more than once for the same code.
The first reconcile after this ships finds every failure recorded before it with NULL stamps, so it holds them all until the owner previews and acknowledges once; every later biosigIO pin bump re-arms all failed rows the same way.
The work stays bounded by the existing host caps: the limit and ack, the drain slots (`ZARR_SLOTS`, default 4), the per-dataset attempts (`--max-attempts`, default 5, with a 1800 s backoff base) and the run limit (`ZARR_LIMIT`, default 0, meaning none).
A failure that is genuinely the data's costs one extra conversion per release.

## Alternatives considered

- **Keep failed rows terminal (ADR 0033 as written):** rejected; it is how nm000411 stayed failed through the release that fixed it.
- **Retry failed rows on every biosigIO patch release with no guard:** rejected; a pin bump would hand the whole failed back catalog to the next unattended tick.
- **Retry on a schedule regardless of code changes:** rejected; a failure that is the data's would cost a conversion every period while nothing that could change the outcome had changed.

## Receipts

- nemarOrg/nemar-cli#2292 (nm000411), PR #2791, epic nemarOrg/nemar-cli#2754
- ADR 0033 (the engine stamp and the requeue guard), #774 (terminal for the same version)
