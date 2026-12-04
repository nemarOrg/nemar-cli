# ADR 0155: MeSH keywords are checked against a D1 mirror of NLM's descriptors, which is also a public lookup

**Status:** accepted
**Date:** 2026-12-03
**Owner:** Seyed Yahya Shirazi

## Context

Enrichment tags keywords with `subject_scheme: "MeSH"` only after a lookup confirms them, and that lookup was NLM's live API (`id.nlm.nih.gov/mesh/lookup/descriptor`).
On 2026-12-03 NLM reset every connection for more than two hours,
and the validator read every network error, timeout or HTTP error as "no such term",
so each enrichment run stripped valid MeSH tags and logged a verdict nobody made (#2730).
NLM publishes the full descriptor set once a year as `desc<year>.gz` (16.8 MB; 31,110 descriptors and 267,023 terms in 2026, re-published mid-year on 2026-08-12),
and its terms ask users to acknowledge NLM clearly, imply no endorsement, and keep the data current or state the MeSH version.
No maintained standalone MeSH lookup server exists to reuse; EBI OLS4 carries MeSH one release behind.

## Decision

The owner decided on 2026-12-03 (epic #2731):

1. The mirror is a set of D1 tables in nemar-cli's backend, filled from NLM's yearly descriptor XML, with an FTS5 index for contains matching; no new repository or service.
2. It matches entry terms (synonyms); a synonym hit replaces the keyword with the preferred label and is logged `corrected`.
3. NLM's live API stays a secondary check, and EBI OLS4 is an emergency fallback.
4. The mirror is also a public MeSH lookup on api.nemar.org,
   compatible with NLM's `/mesh/lookup/descriptor?label=&match=&limit=` and its `[{resource, label}]` answer,
   and every response carries the NLM acknowledgment and the MeSH version.
5. A monthly check of NLM's yearly file by Last-Modified keeps it current; the cron is production-only, and administrators are alerted when the release falls behind.
6. A lookup is tri-state (found, not found, unavailable); an unavailable answer keeps the keyword as given, with its own log action.

The epic's manager decided the rest under the owner's grant, each recorded on the epic's board:

7. **Generations.** Rows carry a generation;
   a release is served only after a complete load is activated, which needs at least 25,000 descriptors, 200,000 terms and 90% of the served release's descriptors;
   every row a load inserts is guarded on its release still loading, descriptor ids are never reused, and old generations are purged in bounded steps.
8. **One normalization.** NFKC, lowercase, trimmed, whitespace collapsed, in TypeScript only; in 2026 every normalized term maps to exactly one descriptor.
9. **The validator's ladder.** The served release's preferred label (`confirmed`);
   an entry term of exactly one descriptor (`corrected`);
   a label holding the term as whole words, at least 3 characters, shortest label first (`corrected`).
   An entry term of two or more descriptors ends the ladder as `unchecked`.
   A current mirror's miss is the verdict (`scheme_removed`).
   NLM is asked only when the mirror is empty or failing, or is stale and misses (a stale mirror's hit still decides),
   and OLS4 only when NLM is unavailable; OLS4 may confirm or correct but never strips.
   When no source can decide, the keyword is kept exactly as given and logged `unchecked` with each source's reason
   (ADR 0067's word for a check that could not run).
10. **Live sources.** 10-second timeouts and a breaker per enrichment call, so one outage costs one timeout per source.
11. **Freshness.** One function: `empty` (no served release with rows),
    `stale` (the served year is below the UTC year, or a newer file was seen and not loaded), otherwise `current`;
    the validator, the routes and the alert read it.
12. **Sync.** A resumable step does one bounded unit: a chunk of at most 4,000 descriptors, a purge, or a check.
    The check probes the served year, the UTC year and the next, never a year below the served one, and treats a 3xx or 404 as absent.
    A file whose Last-Modified or weak-stripped ETag changes mid-load is abandoned;
    a short read never activates;
    a refused file is not reloaded until it changes or an administrator forces it.
13. **Operations.** `GET /admin/mesh` and `POST /admin/mesh/sync` (one audited step per call) and `nemar admin mesh status|sync [--force]`.
    A daily production-only cron at 05:20 UTC runs the steps in its own invocation
    (a check every 30 days, or at every run while the mirror is not current;
    at most four chunk steps, 60 steps or 10 minutes per run)
    and evaluates an alert before and after its steps (so a run the platform stops still alerts),
    mailing administrators under the `mesh_alerts` category, at most once in 7 days per condition.
    The conditions are:
    `empty`, no served release after a check was attempted, while no load is in progress
    (a load is in progress only with no recorded error, an update within 48 hours and a start within 72 hours);
    `behind_year`, the served year below the UTC year, from 4 January UTC;
    `newer_release_unloaded`, a file other than the served one seen for 3 days;
    `check_failing`, no successful check for 35 days, never before a first successful check;
    and `load_refused`, the refused file being the newest seen.
14. **The public lookup.** `GET /mesh/lookup/descriptor` answers NLM's bare array from preferred labels only,
    with NLM's substring semantics for `contains` and `startswith`;
    `GET /mesh` describes the mirror.
    Every answer the routes build carries `X-MeSH-Attribution`, `X-MeSH-Version`, `X-MeSH-Freshness`, a `Link` to NLM's terms, and a stale notice only when stale.
    No key; the global rate limiter applies;
    `Access-Control-Allow-Origin: *` unless the global middleware reflected a NEMAR origin;
    the lookup answers 503 on an empty or unreadable mirror and `GET /mesh` on an unreadable one, never a proxy of NLM.

## Consequences

- An NLM outage no longer changes what enrichment writes: the mirror answers, and when nothing can answer, the keyword keeps its scheme.
- The mirror is derived data: the D1 backup must skip its rows and the FTS5 shadow tables (handed to the backup change of the reliability epic),
  and a restored database with no mirror rows reads as empty and reloads on the next sync.
- The FTS5 table uses the trigram tokenizer; Miniflare accepts it, and remote D1 is verified by the owner before the first remote apply.
- The validator corrects fewer keywords than NLM's old `contains` did, because a fragment inside a word no longer corrects;
  the public lookup keeps NLM's semantics so clients can switch by base URL.
- A production cron and an admin alert category are new standing obligations.

## Alternatives considered

- **A separate service or repository (nemaring, OLS4 self-hosted):** rejected by the owner; OLS4 is heavy to host and a release behind.
- **NLM live with a cache:** an outage still strips or stalls every uncached term.
- **Asking NLM after every mirror miss:** a current mirror holds the same yearly set, so it adds latency and outage exposure without changing the answer.
- **A second D1 database for the mirror:** isolates the backup and write load, but needs new bindings and owner steps in every environment;
  the owner chose a table in the existing database.

## Receipts

Epic #2731 and its phases #2730 (PR #2750), #2732 (PR #2756), #2733 (PR #2780), #2734 (PR #2779), #2735 (PR #2787) and #2736 (PR #2794);
this ADR in PR #2795;
the plan and board in `.context/plans/mesh-mirror/` on the epic branch;
NLM's terms at https://www.nlm.nih.gov/databases/download/terms_and_conditions_mesh.html.
