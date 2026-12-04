# S8 findings: where the Workers AI spend comes from (#2638, part of #2633)

Read-only: code and history at origin/dev `aa474490` (0.10.68-dev30), the two issues, and the plan.
Nothing here was measured on production; every number is quoted from the billing read, read from code, or computed, and says which.
Prices and token rates for Workers AI are recalled from Cloudflare's pricing page and were not re-fetched (this card allows no outside request); the owner reads below replace them wherever they disagree.

Result in four lines.
The Worker calls Workers AI from three code sites that run two models: `@cf/baai/bge-reranker-base` (one call per phrase search, up to 90 documents) and `@cf/baai/bge-small-en-v1.5` (one query embedding per search, one document embedding per dataset change).
`nemar_llm_metrics` meters neither: it records Claude enrichment runs (Claude Platform on AWS, billed outside Cloudflare) and has no model field, so a "by model" query on it does not exist; the per-model split must come from the Workers AI dashboard (Read 1).
By size, the reranker is the only caller that can explain November (computed, see Method), and it shipped in 0.10.27 on 2026-10-29, the first day of the cycle; Reads 1 to 3 confirm or refute that.
About 30 of the 31 days were at or above the 10,000-neuron daily allowance (computed from the rounded totals), so this is a steady load around the clock, not a one-day burst.

## Call sites

`git grep -n -E '@cf/|\.AI\b|env\.AI|ANALYTICS_LLM' -- backend/src` finds exactly two model strings, `@cf/baai/bge-small-en-v1.5` (`EMBEDDING_MODEL`, `dataset-search.ts:34`) and `@cf/baai/bge-reranker-base` (`RERANK_MODEL`, `search-rerank.ts:61`), and three `ai.run` calls (`dataset-search.ts:164`, `dataset-search.ts:425`, `search-rerank.ts:207`).
The only Workers AI binding is `[ai] binding = "AI"` in `backend/wrangler-sccn.toml` (production, line 147; staging `[env.dev.ai]`, line 643); the repository has one Worker config, so no other Worker in it binds `AI`.

| ID | Where | Model | Trigger | Inputs per call | How often it can fire | Cache in front | Metered by `recordLlmUsage` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| W1 | `dataset-search.ts:425` `embedAndQuery`, from `semanticSearchHydrated` (`:539`); reached from `searchByRelevance` (`:952`) and the fused path (`:1322`) | `@cf/baai/bge-small-en-v1.5` | Every `GET /datasets/search` (`routes/datasets/catalog.ts:1316`) and every MCP `search_datasets` call that has a `query` (`mcp/tools/search-datasets.ts:359`), unless the query is a dataset id (`nm/on/ds` + 6 digits) or the index is unbound | 1 text: the caller's query (about 10 to 20 tokens, assumed) | Once per request and once per page: `offset` and `limit` do not change the work, so a client walking pages repeats it. Twice in a request whose rerank failed or is suspended, because the fused path embeds again (`semanticFailed` only guards an embedding failure). Bounded only by the rate limiter: 1,000 a minute per address and data center (anonymous or token), 2,000 a minute per forwarded website visitor | None: the route sends `Cache-Control: no-store` on every response (`catalog.ts` search handler), there is no Cache API use and no per-isolate memo | No |
| W2 | `search-rerank.ts:190` `rerankScores` (the `ai.run` is at `:207`), called from `searchByRelevance` (`dataset-search.ts:988`) | `@cf/baai/bge-reranker-base` | A phrase (two or more distinct content words after stopword removal; `analysis.isPhrase`) with `AI` and `VECTORIZE` bound, unless the reranker is suspended (30 s in that isolate after a failure). Same two callers as W1 (the HTTP route and MCP `search_datasets`) | 1 query plus up to 90 documents (30 from each of the lexical, semantic and literal legs, at most `RERANK_POOL_MAX` 60 fused plus the literal extras), each up to 1,800 characters of name, abstract, keywords, modalities and tasks (`SUMMARY_TEXT_MAX_CHARS`). ADR 0116 estimates about 20,000 input tokens typically and 40,000 at worst | Once per phrase request and once per page, same ceiling as W1 (ADR 0116 computes about $0.12 a minute per address at worst). A call slower than 4 s is abandoned but billed anyway | None, same as W1; the filters are applied after the rerank, so a filtered phrase costs the same as an unfiltered one | No |
| W3 | `dataset-search.ts:164` `reembedDatasetVector`, from `drainEmbeddingDirty` (`:206`), called by `scheduled()` (`index.ts:1407`) | `@cf/baai/bge-small-en-v1.5` | The daily cron (production `0 3 * * *`, staging `0 4 * * *`; the 30-minute cron does not drain). Picks rows with `embedding_dirty >= 1`, set by a trigger on `name`, `description`, `modalities`, `tasks`, `authors`, `readme` (migration 0071), by a visibility or status change (0145), and by the admin save of an enrichment (`routes/admin/doi.ts:1189`) | 1 document text per dataset, up to 1,800 characters (about 450 tokens, computed from the ADR's 512 tokens for about 2,000 characters) | At most 50 a day per environment (`limit = 50`) | A non-public row is skipped unless `VECTORIZE_VISIBILITY_FILTER` is `1` (it is, in production since 2026-11-18); no content hash, so an unchanged text is embedded again | No |
| W4 | `dataset-search.ts:164` `reembedDatasetVector`, from `enrichDataset` (`services/enrich-dataset.ts:1349`) | `@cf/baai/bge-small-en-v1.5` | After each enrichment run that writes the catalog columns: the `llm-enrich` callback (`routes/callbacks/llm-enrich.ts:94`), `POST /admin/datasets/:id/reindex` and `/admin/datasets/reindex/bulk` (via `runEnrichmentForDataset`, `dataset-reindex.ts:514`), and the publication orchestrator (`publication-orchestrator.ts:810`, `:962`) | 1 document text, as W3 | Once per enrichment run | Same as W3 | No (`recordLlmUsage` at `enrich-dataset.ts:1442` and `:1495` records the Claude calls of that run, not this embedding) |
| W5 | `dataset-search.ts:164` `reembedDatasetVector`, from `refreshDatasetMetadata` (`services/dataset-reindex.ts:327`) | `@cf/baai/bge-small-en-v1.5` | After each version-DOI callback and manifest callback (`refreshMetadataAfterVersionDoi`, `routes/callbacks/version-doi.ts:783`, `:1036`, `routes/callbacks/manifest.ts:261`), and the admin reindex routes of W4 (a bulk reindex embeds each dataset twice, once per path) | 1 document text, as W3 | Once per publication event or reindex | Same as W3 | No |
| W6 | `dataset-search.ts:164` `reembedDatasetVector`, from `POST /admin/vectorize/reindex-all` (`routes/admin/datasets-lifecycle.ts:2055`, call at `:2099`) | `@cf/baai/bge-small-en-v1.5` | An administrator's manual call; the 0.10.27 notes and the 2026-11-18 flag switch each asked for a full pass | 1 document text per scanned dataset, 1 to 500 datasets a call (`limit`) | Manual only; a full pass over the roughly 1,000 datasets is about 1,000 embeddings | Same as W3 | No |

Notes on the table.

- **Not Workers AI.** LLM enrichment calls Claude through `ANTHROPIC_BASE_URL = "https://aws-external-anthropic.us-east-2.api.aws"` (Claude Platform on AWS, `wrangler-sccn.toml:369`), and `recordLlmUsage` (`llm-metrics.ts`) writes that spend to `nemar_llm_metrics`. No other file in `backend/src` runs a model.
- **Staging uses the same account.** `[env.dev.ai]` binds the same Workers AI, with its own Vectorize index (`nemar-dataset-index-dev`) and the same search code, so staging traffic is billed to the same Neurons line. The CI live suites that reach staging call `q=eeg` (`test/contract-live.test.ts:129`), a single word that skips the reranker, so staging is a small W1 share.
- **Vectorize is a separate product** ($1.29 in November, quoted). Every W1 call is followed by one or two `vectorize.query` calls (a signed-in viewer with private datasets gets two scopes; a filtered query that returns nothing is retried unfiltered), so Vectorize's query count is a ceiling on W1 and W2 (Read 3).
- **What the models are sent (flag for the owner, not a blocker).** W1 and W2 send the caller's free-text query, which can hold a person's name (author searches are supported) but carries no account, address or token. W2 and W3 to W6 send dataset text: name, abstract, keywords, modalities, tasks, and for an abstract under 200 characters a 600-character cleaned README excerpt; authors are not in it. Since the owner turned `VECTORIZE_VISIBILITY_FILTER` on (2026-11-18) the texts of private datasets are embedded too. Nothing here is personal data by construction, but free text and README excerpts are not screened, so the owner should decide that this is acceptable; the card's stop condition asks for it to be reported.
- **Website behavior is not visible from this repository.** The website's Discover page makes one search call per page view when `q` is set (ADR 0098), and whether it searches as the visitor types or debounces is a website question (patch note for the website owner).

## Owner reads

These are read-only and need the owner's dashboard login or the Analytics token (`CF_ANALYTICS_TOKEN`, Account Analytics Read). Write each result into the answer to Q7 with its window.

**Read 1: Workers AI usage per model and per day** (the one that settles it).
In the Cloudflare dashboard, account SCCN, open AI > Workers AI and its usage view (neurons over time, with the per-model split).
Set the range to 2026-10-29 through 2026-11-28 and record neurons per model per day, then set it to the last 7 days and record the same.
If the page shows only a total, use Billing > Billable usage, Workers AI, with the daily breakdown, plus the model table on the Workers AI page.
Also read the previous cycle (2026-09-29 through 2026-10-28), one total per model: the reranker did not exist before 2026-10-29, so a near-zero October with a large November is the fingerprint of W2.
Reads as: the model names that appear. Only the two names in the table are this repository's. Any other model name, or neurons with no model split, belongs to another caller on the SCCN account (the website's Pages project or another Worker; check each project's Bindings for an AI binding or an AI Gateway) and not to nemar-api.
Optional, if the dashboard hides the daily split: the GraphQL Analytics API dataset `aiInferenceAdaptiveGroups` (dimensions `modelId` and `date`, sum `totalNeurons`) gives the same table; I recalled that schema and did not verify it, so use the GraphQL explorer's schema list if it errors.

**Read 2: the shape of each day** (burst or steady).
Billing > Billable usage, Workers AI, per day, for 2026-10-29 through 2026-12-02.
Record neurons per day. Computed from the rounded totals, the 310,000 neurons of allowance were used up (1.59M total minus 1.28M billable), which means about 30 of 31 days were at or above 10,000; the daily chart confirms it and shows whether weekdays differ from weekends and where the 83,000 of the current cycle sit.

**Read 3: Vectorize queries** (a ceiling on search volume).
Dashboard > Storage & databases > Vectorize > `nemar-dataset-index` > Metrics.
Record queries per day and queried dimensions per day for 2026-10-29 through 2026-11-28.
Reads as: every search that embeds a query makes at least one Vectorize query, so phrase searches are at most this count (a signed-in viewer's search counts twice). If November shows fewer than about 10,000 queries in total, search cannot account for 1.59M neurons (at the typical 5.7 neurons per phrase search, computed, 1.59M neurons need about 280,000) and the neurons come from somewhere else.

**Read 4: reranker calls and pool sizes in the Worker's own logs.**
Workers & Pages > nemar-api > Observability > Events (or the Query Builder), free-text search `[search] relevance: pool=`, visualize Count by day for the longest range still kept; do the same for `[search] rerank unavailable` (failed or slow calls, billed anyway). Open five lines and read `pool=N kept=K rerank_ms=M`: N is documents per call (ceiling 90) and decides tokens per call.
Caveats: the line is written only after a successful rerank; logs are kept only for a limited time (recalled: 7 days on the Paid plan), so November's days may be gone; and the owner set head sampling to 20% on 2026-12-02, so counts from that day on are about one fifth of the calls (multiply by 5, computed; before it, 100%).
Reads as: reranker calls per day times N times about 450 tokens times 283 neurons per million tokens (recalled) should land near the day's neurons in Read 2.

**Read 5: who calls `/datasets/search` through the zone.**
Zone analytics GraphQL (token `CF_ZONE_ANALYTICS_TOKEN`, Zone Analytics Read on nemar.org, one UTC day per request because `httpRequestsAdaptiveGroups` rejects wider windows, and the edge keeps about 30 days, so only 2026-11-02 onward is available). For each day:

```graphql
query ($zone: string!, $start: Time!, $end: Time!) {
  viewer {
    zones(filter: {zoneTag: $zone}) {
      httpRequestsAdaptiveGroups(
        limit: 20, orderBy: [count_DESC],
        filter: {datetime_geq: $start, datetime_lt: $end,
                 clientRequestHTTPHost: "api.nemar.org", clientRequestPath: "/datasets/search"}
      ) { count dimensions { clientAsn userAgent } }
    }
  }
}
```

If the free plan refuses `userAgent` or `clientAsn`, drop that dimension and keep the count.
Reads as: requests from outside Cloudflare. The website reaches the Worker through a service binding that never crosses the zone (ADR 0098), so (Worker invocations of `/datasets/search` in Read 4) minus (this count) is the website's share, and one ASN or user agent at the top is a crawler or an agent loop (the S4 pattern). The query strings, if you open a few invocation log lines in Read 4, show whether the same phrases repeat (that decides candidate C1).

In Reads 6 and 7, `$HEADER_FILE` is a file holding the one token header line that the owner already uses for the Analytics Engine SQL API (the same header as in `cards/O2.md`).

**Read 6: MCP search calls** (Analytics Engine, `nemar_mcp_metrics`; blob1 tool, blob2 dataset id or `-`, blob3 cache status, blob4 outcome, double1 elapsed ms, double2 upstream bytes).

```bash
curl -s -X POST "https://api.cloudflare.com/client/v4/accounts/da8d7a2a8680dab01592bbbc6f67f12c/analytics_engine/sql" \
  -H @"$HEADER_FILE" \
  --data "SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, blob1 AS tool, blob4 AS outcome, SUM(_sample_interval) AS calls, SUM(_sample_interval * double1) / SUM(_sample_interval) AS mean_ms FROM nemar_mcp_metrics WHERE blob1 = 'search_datasets' AND timestamp > NOW() - INTERVAL '35' DAY GROUP BY day, tool, outcome ORDER BY day"
```

Reads as: an upper bound on MCP-origin searches per day (the point does not say whether the call had a `query`, so it also counts the filter-only listing that uses no model). A mean near 1,000 to 4,000 ms with a high count means agents are driving phrase searches.

**Read 7: `nemar_llm_metrics`, to rule it out.** This dataset has no model field (indexes[0] and blob1 dataset id, blob2 the constant `enrichment`, blob3 outcome `ok` or `failed`, double1 calls, double2 input tokens, double3 output tokens, double4 estimated USD), and it meters Claude, not Workers AI, so it cannot attribute neurons. It still gives the daily count of enrichment runs, each of which causes one W4 embedding (about 0.8 neurons, computed), which bounds W4.

```bash
curl -s -X POST "https://api.cloudflare.com/client/v4/accounts/da8d7a2a8680dab01592bbbc6f67f12c/analytics_engine/sql" \
  -H @"$HEADER_FILE" \
  --data "SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day, blob2 AS stream, blob3 AS outcome, SUM(_sample_interval) AS runs, SUM(_sample_interval * double1) AS llm_calls, SUM(_sample_interval * double2) AS input_tokens, SUM(_sample_interval * double3) AS output_tokens, SUM(_sample_interval * double4) AS est_cost_usd FROM nemar_llm_metrics WHERE timestamp > NOW() - INTERVAL '35' DAY GROUP BY day, stream, outcome ORDER BY day"
```

**Read 8 (optional): the cron's embeddings from the audit log.** Read-only, through the usual `wrangler d1 execute nemar-db --remote` path:

```sql
SELECT date(timestamp) AS day, COUNT(*) AS runs, SUM(json_extract(details, '$.scanned')) AS scanned, SUM(json_extract(details, '$.embedded')) AS embedded, SUM(json_extract(details, '$.failed')) AS failed FROM audit_log WHERE action = 'embed_drain' AND timestamp >= '2026-10-29' GROUP BY day ORDER BY day
```

Reads as: W3 per day; the code caps it at 50.

How to read the results together.

- Read 1 shows `bge-reranker-base` at 90% or more of the neurons: W2 is the cause. Reads 4 to 6 say who sends the phrase searches, and the candidate cuts below apply.
- Read 1 shows `bge-small-en-v1.5` as the larger part: look for a loop, not traffic. Neurons from embeddings need about 1.9 million document embeddings in the month (computed), far above the catalog size, so check Read 8, Read 7 and the audit log for a repeated `reindex-all` or a dirty-flag storm.
- Read 1 shows a model that is not in the table, or no per-model split: the spend is another caller on the account; stop attributing to nemar-api and hand the question to whoever owns that project.
- Read 3 shows far fewer Vectorize queries than Read 1 implies (see Method): the same conclusion, the neurons are not from this Worker's search.

## Candidate cuts

For the lead's decision at CP4; no change is made here. Savings are computed from the Method numbers and are ceilings unless said otherwise; they assume the reranker is all of the neurons, which Read 1 must confirm first.

| ID | Change | What it saves (computed) | What it costs a user |
| --- | --- | --- | --- |
| C0 | Accept it | Nothing. The line is $14.14 of $274.44 (5.15%). The first 10,000 neurons a day are free, so at the current cycle's rate (83,000 in four days: about 20,750 a day, or 27,700 if the last day is only partly counted) the line is about $3.55 to $5.83 a month if it holds | Nothing |
| C1 | Cache the answers to anonymous searches at the Worker for 5 minutes (Workers Cache API, keyed on the full URL: `q`, `limit`, `offset`, filters; signed-in callers stay uncached because their answers can hold private rows). It also removes the page-walk multiplier: at the default `limit` of 20 and at most 90 candidates a client walking pages pays up to 5 reranker calls for one phrase | The share of anonymous phrase searches that repeat inside 5 minutes in one data center; 0% to nearly 100%, not measured (Read 5 and the repeated phrases in Read 4 size it). A header alone saves nothing: `rateLimit.ts` already notes that `Cache-Control` does not make the Worker skip the work, and Worker responses are not edge-cached | A dataset published or edited shows in anonymous search up to 5 minutes late, the staleness the list route already has (`s-maxage` 300); the cache is per data center, so the hit rate is below the repeat rate. Needs a code change, a test and an amendment to ADR 0126, whose Consequences say responses to `/datasets/search` are `no-store` for every caller (the handler keeps it because a signed-in answer can carry a private row; an anonymous answer cannot) |
| C2 | Halve the candidate pool: `LEG_SIZE` 30 to 15, so `RERANK_POOL_MAX` 30 and at most 45 documents | At most 50% of reranker tokens. At November's rate (51,290 neurons a day) the line would be about $5.34 instead of $14.08, a saving of about $8.7; at the current rate about $3.4 to $4.6 a month. The real saving is smaller by the share of calls whose pool is under 45, which the `pool=` values in Read 4 give | Recall on phrase search: the calibration table in `search-rerank.ts` was measured at 30 and the plateau scan behind it was not kept; rerun `scripts/search-eval/calibrate.py` (it needs the open model weights) before and after |
| C3 | Send the reranker a shorter text: cap it at 900 characters, built name, then keywords, modalities and tasks, then the abstract. A separate string from the embedding text, whose cap of 1,800 stays | At most 50% of reranker tokens for long abstracts; same dollar figures as C2 at that ceiling, and less because many abstracts are under 900 characters | The cross-encoder reads less of the abstract, the evidence ADR 0116 found most useful; changing the order is needed because today a cut at the end drops keywords, modalities and tasks first. Needs recalibration |
| C4 | A stricter rate bucket for `GET /datasets/search` (for example 60 a minute per address or per forwarded visitor) | Only the traffic of the few addresses above the cap; if Read 5 shows one or two dominate, nearly all of their share | A heavy legitimate user (CI, a script, the CLI in a loop) is refused with 429. ADR 0116 declined this because the website proxy shared one identity; since ADR 0098 the website is keyed per visitor, so it is possible now. The file is `backend/src/middleware/rateLimit.ts`, owned by another loop: a patch note for its owner, not a change here |
| C5 | Challenge or block one dominant crawler or agent at the zone (owner step, as S4's O3) if Read 5 shows one | That client's whole share | A real user behind the same ASN or user agent; no code change |
| C6 | Drop the reranker and serve the fused list again | About all of the reranker's neurons, so nearly the whole $14.14 | Reverts ADR 0116: a phrase returned 250 to 880 of 906 datasets, precision 0.20 to 0.27 against 0.89 with the reranker (the table in `search-rerank.ts`). Not recommended |
| C7 | Cache query embeddings, skip the second query embedding after a rerank failure, or skip re-embedding an unchanged dataset text | Under 1%: a query embedding is about 0.03 neurons against about 5.7 for the reranker, and the whole W3 to W6 set is about 1,000 neurons on a day with a full reindex (computed). The idea in the issue (cache embeddings) targets the cheap call | None, but not worth the code |

The order of effort and payoff, if Read 1 confirms the reranker: look at Read 5 first (if one client dominates, C5 or C4 removes most of it with no change to relevance), then C1 (the only cut that costs no relevance and also removes the page-walk), then C2 or C3 only if the line must go to zero, because they spend relevance.
To reach $0 the average day must stay at or under 10,000 neurons: a cut of about 81% from November's 51,290 a day, and about 52% to 64% from the current cycle's rate (computed).

## Method

- **Code read.** At origin/dev `aa474490`: `git grep -n -E '@cf/|\.AI\b|env\.AI|ANALYTICS_LLM' -- backend/src` plus `git grep` for `ai.run`, `reembedDatasetVector`, `drainEmbeddingDirty`, `executeDatasetSearch`, `rerankScores`, `recordLlmUsage` and `runEnrichmentForDataset`; a repository-wide grep for `@cf/`, `[ai]` and `binding = "AI"` found no other Worker config and no other model. I read `dataset-search.ts`, `search-rerank.ts`, `dataset-summary-text.ts`, `search-query.ts`, `llm-metrics.ts`, `mcp-metrics.ts`, `routes/datasets/catalog.ts` (the search handler), the cron in `index.ts` and `wrangler-sccn.toml`, ADRs 0116 and 0126, the 0.10.27 changelog and the rate-limit comments.
- **Release date of the reranker.** Commit `5c5f8c75` (2026-10-29, "Search: answer a phrase by relevance", #1999), tag `v0.10.27`, CHANGELOG "0.10.27 - 2026-10-29", the first day of the cycle (2026-10-29 through 2026-11-28 is 31 days, computed). That the production deploy landed the same day is inferred from the tag, not read from the deploy log.
- **Quoted inputs.** From the issues and the manager's billing read of 2026-12-02: 1.59M total neurons, 1.28M billable, $14.14, $274.44 total, Vectorize $1.29, 83,000 neurons since 2026-11-29.
- **Recalled prices (unverified here).** $0.011 per 1,000 neurons and 10,000 free neurons a day (they reproduce the quoted bill: 1.28M x $0.011 per 1,000 = $14.08 against $14.14, and 1.59M minus 1.28M = 310,000 = 31 x 10,000, both computed). bge-reranker-base $0.0031 per million input tokens (ADR 0116 uses $0.00311), which is about 282 neurons per million tokens (computed: $0.00311 / $0.011 x 1,000). bge-small-en-v1.5 $0.020 per million input tokens, about 1,818 neurons per million (computed).
- **Per-call neurons (computed).** Reranker: 20,000 tokens (ADR typical) x 282.7 per million = 5.65 neurons; 40,000 tokens (ADR worst) = 11.3. Query embedding: 15 tokens x 1,818 per million = 0.03. Document embedding: 450 tokens = 0.82. A full reindex of about 1,000 datasets is about 820 neurons.
- **What November implies (computed).** 1.59M / 31 = 51,290 neurons a day. If the reranker were all of it: 51,290 / 5.65 = about 9,100 phrase searches a day, or 51,290 / 11.3 = about 4,500, that is 3 to 6 a minute around the clock, or 140,000 to 280,000 in the cycle. The 10,000-neuron allowance covers about 1,770 typical phrase searches a day (885 at the worst pool). If the embeddings were all of it: 1.59M / 0.82 = about 1.9 million document embeddings, or 1.59M / 0.03 = about 50 million query embeddings, against a catalog of about 1,000 datasets and about 995,000 Worker invocations a day (the plan's baseline); so the embeddings cannot be the main cause.
- **Why I did not convert the Vectorize $1.29 into a query count.** It depends on how Vectorize meters queried dimensions: per stored vector scanned (about 1,000 vectors x 384 dimensions per query, which would mean only a few hundred queries) or per query. The two readings differ by the size of the index. I did not verify which is true; Read 3 gives the query count directly and settles it. If it is the first reading and November shows only hundreds of queries, search is not the cause and Read 1 will show another model or caller.
- **Limits.** No request was made to any NEMAR host, Cloudflare API or the website repository; the website's query behavior, the share of repeated phrases, the real pool sizes and the mean text length are unknown until Reads 1 to 5. The `[search] relevance:` and `[search] rerank unavailable` strings are the log lines in `dataset-search.ts` (`:1009`, `:995`); the dashboard menu names in Reads 1 to 4 and the GraphQL fields in Read 5 and Read 1 are from memory and may differ.
