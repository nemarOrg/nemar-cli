# CP4 note: closing the plan (2026-12-10)

Readings taken on 2026-12-10 against production 0.10.73 (the plan's changes shipped in 0.10.68 on 2026-12-03),
through the Cloudflare API instead of the dashboard:
GraphQL `workersInvocationsAdaptive` and `aiInferenceAdaptiveGroups`, the Workers Observability query API, and Analytics Engine SQL on `nemar_api_errors`.
Billing's per-product lines were not read; the numbers below are measured from those sources or computed from them, as marked.

## Outcomes by issue

- #2634 (logs): closed, gate passed.
  Stored log events per request fell from 3 to about 0.22 (measured: 2026-12-09, about 466k stored events for 2,084,879 requests).
  Bytes per request fell by about 80% (computed from the 4,348-byte invocation event), above the two-thirds gate.
  A 5xx is findable by ray id in `nemar_api_errors` (measured).
  Q8 (risk R7): the owner keeps 0.2 (2026-12-09).
- #2635 (data-file CPU): closed by the owner (2026-12-09), gate not met.
  Baseline 2026-11-29 to 12-02: 62.9 ms CPU per request, P99 about 670 ms (computed).
  Comparable days after the release: 46.7 ms (74% of baseline, target 50%), P99 377 to 942 ms (target about 200 ms).
  The swing follows bulk downloaders and D1 overload bursts; remaining work is in #2687 and #2975.
- #2636 and #2656 (bulk client, 503s): closed.
  Re-probe: nm000254 100 of 100 paths answered 302 (63 `.gz`, which failed 63 of 66 on 2026-12-02), on003825 40 of 40.
  The fix was #2678 (signed S3 requests bypass the zone cache).
- #2638 (Workers AI): closed, owner chose C0 (accept).
  Reranker about 26.7k neurons a day (measured, 2026-11-29 to 12-09), about $5.5 a month past the allowance (computed).

## Found at this checkpoint

`nemar_api_errors` shows about 750k `d1-overloaded` 503s from 2026-12-03 to 12-09 (estimated by sample interval),
nearly all in parallel-download bursts on nm000362 (2026-12-04) and on006110 (2026-12-08).
Tracked in #2975; the owner chose (O7, 2026-12-09) to release 0.10.74 (#3012, one D1 statement per file GET) and re-measure before choosing a cap.

## Not done

The list of the account's other Workers still logging at rate 1 was not compiled.
