# CP2: S4's findings into owner steps (L2, 2026-12-02)

Read: `evidence/S4-findings.md` (posted on #2636), the 24-hour owner query in `evidence/S2A-cpu-attribution.md`, #2656, cards O3 and S9, risks R8 and R9.

## Decision: O3 is dropped

S4 recommends no Cloudflare rule (its `## Owner steps`: "No Cloudflare rule is recommended"), and its numbers leave no rule that cuts the bulk traffic without cutting a real downloader.

- The largest sampled client, ASN 45102 (Alibaba Cloud, SIN), is spread over 44 addresses, and the busiest peaked at 25 requests a minute (measured). It sends `curl` with `Range`, and 93.9% of its requests answer 302 (measured): a bulk download of nm000229, not abuse.
- A per-IP rule must sit above 133 requests a minute, the single-address downloader from ASN 4538, which answers 302 normally (measured). Such a rule would cut none of the sampled ASN 45102 traffic (computed from the two peaks).
- No ASN block (decided design 3): ASN 45102 also sent 22 sampled requests with browser user agents (measured).
- Its cost is small. At the sampled rate, about 12.1M requests a month (computed) cost $3.63 in requests and $4.18 in CPU at its 17.3 ms mean, or $1.21 in CPU at the 5 ms target after S5 (computed; $0.30 per million requests, $0.02 per million CPU ms).
- The five-minute sample overstates it. Over 24 hours, nm000229 (98.3% of that client's requests) is 44,551 of 949,550 data.nemar.org events and 1.0% of their CPU (measured). The counts mix 100% and 20% sampling, so the event share is 4.7%, and at most 23.5% if every nm000229 event fell in the 20% hours (computed); CPU at most 5.0% on the same bound (computed).
- The issue's own client (ASN 63150 through Chicago, 83% of the 995k baseline) sent nothing in S4's sample: ORD carried 0 of 3,169 sampled invocations (measured). Nothing measured sizes a rule for it; R13 now watches for its return.

The manager sets O3 `dropped` on the board.

## The 503s (#2656)

Filed as #2656 (owner, Q9) and carded as S9 (diagnostics); L2 files no issue.
They cost failed downloads now: 89 of 2,722 sampled data requests, 3.3% (measured), plus 3.5% retries (measured).

Cause hypothesis (L2; from memory of Cloudflare's documentation, not checked here because this card allows no outside reads).
A Worker's `fetch` reads through its own zone's cache even for a host outside Cloudflare such as S3, and the zone's default cache rules cache by file extension: `.gz` and `.jpg` are on that list, `.set`, `.vhdr`, `.con` and `.tsv` are not.
A cacheable HEAD that misses can reach S3 as a GET, and a SigV4 signature made for HEAD then fails, so S3 answers 403.
This fits S4's pattern (measured): 63 of 66 `.gz` and 0 of 35 `.set`/`.vhdr` in nm000254, `.jpg` on on003825 both 503 and 302 within minutes, 25 colos, anonymous HEADs 200.
It does not yet explain the 302s on cacheable paths; a cache hit in that colo could.

Patch note for S9 (outside L2's scope; S9 is still `todo`): add two values to `detail`, the refused HEAD's `cf-cache-status` header (or `none`) and the diagnostic GET's status.
A HEAD 403 that carries a cache status while the same signer's GET answers 206 confirms the hypothesis; `SignatureDoesNotMatch` on the GET as well points elsewhere (key, clock or credential).

Code-fix proposal, not carded: if S9's first production reading (or the owner's step 1 on #2656) confirms it, `fetchS3Object` in `backend/src/services/s3.ts` sends every signed request with Cloudflare's cache bypassed (`cache: "no-store"`; the implementer checks it against the backend's compatibility date, 2024-12-01).
It belongs under #2656 after S9, as one change with a test; S9's own stop condition keeps `s3.ts` out of S9.

## What changed

- `cards/O3.md`: status `dropped`, with a pointer here; nothing else.
- `risks.md`: R8 and R9 record S4's reading; new R13 (the Chicago client returns while no rule exists), read at O2 and CP4 from S4's 24-hour queries 1 and 2.
- Patch note for O2's card (manager): add S4's "Owner steps" queries 1 and 2 to O2's reading, for R13.
- No new card, no issue filed, no owner question.
