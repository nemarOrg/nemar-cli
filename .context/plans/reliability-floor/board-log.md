# G2 reliability floor: log

<!--
Append-only history for the board beside this file.
Written by `manager_board.py log` and `decide`; never rewrite or delete a row.
The manager reads the newest rows through `status`, never the whole file.
-->

## Decisions

| Time | Decision | By | Reason |
|---|---|---|---|
| 2026-12-03T16:03-08:00 | index.ts hot-file token granted for A2 entry lines only, until the G2a epic-to-dev merge | lead |  |
| 2026-12-03T16:03-08:00 | ADR 0153 assigned to 'a transient backend condition answers 503 with Retry-After'; ADR 0004 and 0151 amended, no number | lead |  |
| 2026-12-03T16:03-08:00 | Parity per program owner decision: hard cards Opus high, workers Opus medium, mechanical Haiku max; 2 implementer slots | owner |  |
| 2026-12-03T16:03-08:00 | Plan pack review folded into the advisor consult on A2 and per-PR reviews (lean pack: board, cards, reads) | manager |  |
| 2026-12-03T16:10-08:00 | Advisor AC: SOUND WITH CHANGES. No write retries (revisit only with Cloudflare's written confirmation, export cause only). Stable guarded DB per isolate + AsyncLocalStorage state; 503 built from allowlisted headers; convert 500 and 401 only; d1 cap kind; allowlist SQL rule; Retry-After 10 (export, reset), 30 (overloaded); fetch retries 250/1000 ms, 1,500 ms budget | advisor |  |
| 2026-12-03T16:10-08:00 | Guard wraps scheduled/queue/email for read retries only (no job or mail change); 'crons untouched' means no new cron or mail | manager |  |

## Log

| Time | Event |
|---|---|
| 2026-12-03T16:03-08:00 | A1 dispatched; advisor consult on A2 dispatched; A0 reads sent to lead; R5 confirmed Time Travel |
| 2026-12-03T16:04-08:00 | A5 dispatched (CLI transient GET retry) |
| 2026-12-03T16:10-08:00 | A1 reported: #2761 (ADR 0004 amendment) and nemar-db-backup#6; verified head/base/scope; R5 message was the manager's |
| 2026-12-03T16:10-08:00 | Advisor ruling received; card A2 revised per ranked changes 1-8 |
| 2026-12-03T16:11-08:00 | A2 dispatched (Opus high); A1 r1 review dispatched (#2761 and nemar-db-backup#6) |
| 2026-12-03T16:15-08:00 | A1 r1 review in; owner questions Q1 and Q2 posted on #2757 (issuecomment-7396565975) |
