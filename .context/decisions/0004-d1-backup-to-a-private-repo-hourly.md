# ADR 0004: Back up production D1 hourly to a private git repo, in plaintext

**Status:** accepted
**Date:** 2026-06-18
**Amended:** 2026-12-03 (see the amendment at the end; the text above it stands as written)
**Owner:** Seyed Yahya Shirazi

## Context

D1 (`nemar-db`) is the only stateful Cloudflare resource that cannot be rebuilt from something else: Vectorize is derived and rebuildable via reindex, Analytics Engine is telemetry. It holds user accounts and the dataset catalog, and Cloudflare offers no point-in-time recovery we control.

## Decision

Back up production D1 hourly to the **private** repo `nemarOrg/nemar-db-backup` via GitHub Actions cron. Store plaintext `.sql` and rely on git history for point-in-time recovery, committing only when content changed. Ship a run-local harness that loads a real snapshot into a local miniflare D1. Production only; dev is disposable.

## Consequences

- Git delta-compresses hourly snapshots well, and `git log` is the recovery timeline — no bespoke retention system.
- Dumps contain real user emails and argon2 password hashes, so the backup repo **must** stay private. `nemar-cli` itself is public, which is precisely why the backup cannot live here.
- No encryption at rest beyond repo privacy. Accepted knowingly: an encryption layer would add key management to a disaster-recovery path where simplicity is the point.
- The fts5 table from ADR 0003 breaks whole-database export, so the job exports per-table and recreates the index on restore. Do not expect a plain export to work.
- Restores are guarded (`scripts/restore-remote.sh`): sha256 + row-count verification, and it refuses production without `--force-prod`.

## Alternatives considered

- **Encrypted dumps:** better at rest, but adds key custody to the one path that must work under pressure, and repo privacy already bounds access. Rejected for now.
- **Back up dev too:** dev is reconstructible fixtures by policy (ADR 0009). Rejected as noise.

## Receipts

- `https://docs.nemar.org/admin/disaster-recovery/d1-backup-research/` — decisions locked with user 2026-06-18
- #655, epic #794; `nemarOrg/nemar-db-backup`

## Amendment of 2026-12-03: Time Travel is the recovery timeline, and one export a day is the offline copy

Owner decision of 2026-12-03, epic #2757, issues #1508 and #1734.

### Why

Each backup run is a burst of exports from the serving database.
It runs `wrangler d1 export --table` for about 80 tables, one at a time, about 4 to 5 seconds apart, for 6 to 8 minutes, every 6 hours since 2026-11-30 (hourly before that; `nemarOrg/nemar-db-backup` PR #5).
Bursts of HTTP 500 on the API, data and MCP hosts lined up with those runs to the minute (#2475, #2698), and an export can hold off other queries to the database while it runs (#1508).
The export was also fragile on its own terms:
47 runs failed in a row from 2026-11-27 22:06 to 2026-11-29 20:07 UTC,
and the 2026-12-03 18:10 UTC run failed on a single table with `createMultipartUpload: We encountered an internal error. Please try again. (10001)`, which one retry of that table would have ridden out.
The original Context also no longer holds: D1 now offers point-in-time recovery, Time Travel.

### Decision

**1. D1 Time Travel is the recovery timeline.**
Time Travel restores a D1 database to any minute of the last 30 days on the Workers Paid plan (7 on Workers Free),
with `wrangler d1 time-travel restore <db> --timestamp=<Unix seconds or RFC 3339>` or `--bookmark=<bookmark>`;
`wrangler d1 time-travel info <db>` prints the current bookmark, and a restore prints the bookmark that undoes it.
It overwrites the database in place and cancels queries in flight; it cannot restore into another database
(Cloudflare, [Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/), read 2026-12-03).
It needs nothing from us to run: no job, no load on the serving database.
Verified on nemar-db on 2026-12-03: `time-travel info` returned a current bookmark (G2 board, read R5).

**2. One export a day to `nemarOrg/nemar-db-backup` is the offline copy.**
The workflow runs once a day at 04:40 UTC (cron `40 4 * * *`, off the top of the hour).
The hour is provisional: it is a default until the database load by hour has been read, and may move to a quieter hour.
Everything else in the Decision above stands: plaintext SQL in a private repository, committed only when the content changed, kept indefinitely, with the self-verifying restore and the run-local harness.
The existing git history, every hourly and 6-hourly snapshot in it, is kept.
It is the copy for a point older than 30 days, and for a failure that takes Cloudflare's own history with it.

**3. Each export call retries.**
Every `wrangler` call the backup makes (each table export, each row count, the schema query) is attempted up to 4 times, waiting 5, 15 and 45 seconds between attempts, and logs one `WARN` line per failed attempt with the first line of the error.
A run fails only when one call fails all 4, and then publishes nothing, so the previous good snapshot stays in place.
A failed run still opens or comments on the repository's `backup-failure` issue.

**4. Each dump names its point on the Time Travel timeline.**
Right before the first table export, the run reads the current Time Travel bookmark and writes it to `manifest.json` as `time_travel_bookmark`, with the time it was read as `time_travel_at`.
If the lookup fails, both are `null` (unknown, never an empty string) and the backup still runs: the bookmark is a cross-reference, not the backup.

### What can be recovered, before and after

| | Before (to 2026-12-03) | After |
|---|---|---|
| Last 30 days | a snapshot every 6 hours (hourly before 2026-11-30) | any minute (Time Travel), and one snapshot a day |
| Older than 30 days | a snapshot every 6 hours (hourly before 2026-11-30), back to the first backup | one snapshot a day, plus every hourly and 6-hourly snapshot already in the history, back to the first backup |
| Kept for | indefinitely | indefinitely (Time Travel: 30 days, rolling) |

Within the last 30 days recovery is finer than before: a minute instead of 6 hours.
Beyond 30 days a day replaces 6 hours as the finest point for snapshots taken from now on.
The depth is unchanged: nothing already in the history is removed, and the first backup is still the oldest point.

### Retention and the retired password hashes (#1734)

**Pending the owner's answer (G2 board, Q1).**
Recommended:
scrub the retired password hashes from the backup history once, in an owner-run procedure that ends by verifying that no dump in the history holds a non-null `password_hash`;
and keep every daily snapshot indefinitely, so retention does not shorten what can be recovered.
Restoring an old snapshot would then yield users with no password, which is the state the live database has been in since the hashes were retired.
The account-deletion gap is stated here, not closed:
a deleted account leaves the live database, and leaves Time Travel after 30 days, but stays in every earlier dump in the git history.
The scrub procedure is not part of this amendment.

### Consequences of the amendment

- The serving database sees one export burst a day instead of four, at an hour chosen for low load.
- A point-in-time restore in the last 30 days is one `wrangler` command on `nemar-db` itself; restoring a dump stays the path for anything older, and for a copy beside production (`scripts/restore-remote.sh`, which now prints the Time Travel alternative).
- A Time Travel restore is in place and cancels queries in flight, so it is an outage-time action, not an inspection tool; inspecting an old state still means loading a dump into a scratch database or a local SQLite file.
- The Consequences bullet "`git log` is the recovery timeline" above is superseded by Decision 1 of this amendment; the rest stand.

### Alternatives considered

- **Keep exporting every 6 hours, with retries:** fixes the fragility, not the load on the serving database. Rejected.
- **Build the dump from ordinary batched `SELECT` reads instead of the export API (#1508):** avoids the export, but rebuilds what the export already does and still reads every row of every table. Not needed once one export a day is the only one.
- **Time Travel only, no export:** 30 days and in-place only, held by the same provider as the database. Rejected: the offline copy is the point of this ADR.

### Receipts

- Cloudflare, [D1 Time Travel and backups](https://developers.cloudflare.com/d1/reference/time-travel/), read 2026-12-03.
- #1508 (the backup blocks production queries), #1734 (retention and the retired hashes), #2475 and #2698 (500 bursts aligned with backup runs), epic #2757.
- `nemarOrg/nemar-db-backup` PR #5 (every 6 hours, 2026-11-30), issue #4 (failure alerting), and the pull request that implements this amendment.
