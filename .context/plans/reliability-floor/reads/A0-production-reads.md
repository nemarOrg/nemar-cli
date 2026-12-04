# A0: production reads for the P1 correlation (run by the lead)

Manager: g2-reliability-floor. Card A0 of G2a (epic #2757).
Every command is read-only. Return the outputs (or a redacted summary) to the manager; none of it goes into a public issue except aggregate counts.

## Facts the reads rest on (measured by the manager, 2026-12-03, GitHub only)

- The error record (`nemar_api_errors`, PR #2668, ADR 0151) reached production with 0.10.68, deployed 2026-12-03 07:28 to 07:38 UTC. It cannot see #2475 (2026-11-27), #2124, #1995 or #2698's first burst (06:18 UTC); for those only Workers Logs can, and Workers Logs keep 7 days.
- **Deadline:** the #2475 windows (2026-11-27 12:10 to 14:14 UTC) leave Workers Logs retention at about 2026-12-04 12:00 UTC. R3 first if time is short.
- Backup runs inside the error record's span (`gh run list --repo nemarOrg/nemar-db-backup`): 2026-12-03 12:13:49 to 12:19:34 (success), 18:10:53 to 18:14:40 (failure: `createMultipartUpload: We encountered an internal error. (10001)` on table `mail_blocklist`, a transient Cloudflare error), then the 2026-12-04 00:xx and 06:xx runs. Each table is a separate `wrangler d1 export --table`, about 4 to 5 s apart, 80 tables.
- The burst at 2026-12-03 08:34 UTC (#2698 comment, `data.nemar.org/<id>/metadata.json`) has no backup run; it is the "second cause" in plan P1.

Environment for R1, R2, R4: `CF_ACCOUNT_ID` (the SCCN account) and `CF_ANALYTICS_TOKEN` (Account Analytics: Read), from wherever the lead keeps them; never print them.

## R1. Failures per minute since the record went live

```bash
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $CF_ANALYTICS_TOKEN" -H "Content-Type: text/plain" \
  --data-binary "SELECT toStartOfInterval(timestamp, INTERVAL '1' MINUTE) AS minute, blob1 AS host, blob7 AS reason, SUM(_sample_interval * (1 + double2)) AS failures FROM nemar_api_errors WHERE timestamp >= toDateTime('2026-12-03 07:30:00') GROUP BY minute, host, reason ORDER BY minute" > r1-minutes.json
jq -r '.data[] | "\(.minute) \(.host) \(.reason) \(.failures)"' r1-minutes.json
```

Expected if P1 holds: `unclassified` and `exception:Error` failures on `api`, `data` and `mcp` cluster inside 12:13 to 12:20 and 18:10 to 18:15 UTC (and inside each later backup run), and are near zero between runs.
Refuted if: the run windows show no more failures than the minutes around them, or the bursts sit outside them.
Counts only; safe to paste.

## R2. What failed in each window (admin-only: paths can name private datasets)

Run three times, with the window bounds `08:25`/`08:50`, `12:10`/`12:25`, `18:05`/`18:20` (2026-12-03):

```bash
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $CF_ANALYTICS_TOKEN" -H "Content-Type: text/plain" \
  --data-binary "SELECT blob1 AS host, blob2 AS method, blob3 AS path, blob7 AS reason, double1 AS status, SUM(_sample_interval * (1 + double2)) AS failures FROM nemar_api_errors WHERE timestamp >= toDateTime('2026-12-03 08:25:00') AND timestamp < toDateTime('2026-12-03 08:50:00') GROUP BY host, method, path, reason, status ORDER BY failures DESC LIMIT 40"
```

Return per window: the top routes as patterns (replace dataset ids with `<id>`), their reason and status, and the total.
Expected: the backup windows show catalog, admin and data-host reads; the 08:34 window names the second cause (a reason other than `unclassified` would name it outright).

## R3. Workers Logs: the export error by minute (7-day retention, so first)

Dashboard: Workers & Pages, `nemar-api`, Observability, Query builder (Events).
Timeframe 2026-11-26 12:00 UTC to now. Filter: message contains `long-running export`. Visualization: count, grouped by 1 minute.
Then the same with the filter `Unhandled error:` and, separately, `Failed to query datasets`.

Expected if P1 holds: every `long-running export` match falls inside a backup run (the runs are listed in `gh run list --repo nemarOrg/nemar-db-backup --limit 60 --json startedAt,updatedAt,conclusion`), including 2026-11-27 12:10 to 12:17, 13:07 to 13:14, 14:07 to 14:13 and 2026-12-03 06:16 to 06:23; none at 08:34 on 2026-12-03.
Note: production logs are sampled at 0.2 from 2026-12-02, so counts after that are about a fifth of the truth; presence is what matters.
Return: the per-minute counts (no message bodies needed), and one example message text for each filter.

## R4. D1 query load by hour (to place the one daily export at the quietest hour)

```bash
curl -sS https://api.cloudflare.com/client/v4/graphql \
  -H "Authorization: Bearer $CF_ANALYTICS_TOKEN" -H "Content-Type: application/json" \
  --data '{"query":"query($a:String!,$db:String!,$from:Date!,$to:Date!){viewer{accounts(filter:{accountTag:$a}){d1AnalyticsAdaptiveGroups(limit:10000,filter:{databaseId:$db,date_geq:$from,date_leq:$to}){sum{readQueries writeQueries}dimensions{datetimeHour}}}}}","variables":{"a":"'"$CF_ACCOUNT_ID"'","db":"009b1a44-a385-4ecf-812d-ec8341587cb5","from":"2026-11-19","to":"2026-12-03"}}' > r4-d1-hourly.json
jq -r '[.data.viewer.accounts[0].d1AnalyticsAdaptiveGroups[] | {h: (.dimensions.datetimeHour[11:13]), q: (.sum.readQueries + .sum.writeQueries)}] | group_by(.h) | map("\(.[0].h) \((map(.q) | add) / length | floor)") | .[]' r4-d1-hourly.json
```

Return: the 24 lines (UTC hour, mean queries in that hour). Counts only; safe to paste.
The export goes in the lowest hour that is not 03 (the daily cron) and not 06 (the nemar-citations nightly starts about 06:18).

## R5. Time Travel is available on the production database

```bash
bunx cfman wrangler --account sccn d1 time-travel info nemar-db
```

Expected: a current bookmark and its timestamp (Time Travel keeps 30 days on Workers Paid). Return: yes or no, and the error text if no.
This is the recovery timeline the ADR 0004 amendment relies on; if it is not available, the amendment changes.
