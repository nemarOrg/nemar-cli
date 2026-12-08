# 0.10.74 close-out (epic #2998)

Milestone 0.10.74 was planned for G2b, the heartbeat ledger (epic #2804).
G2b shipped in 0.10.71.
This plan carries the rest of the milestone to a release.

## Routing (owner, 2026-12-07)

Implementers run on Codex: `gpt-6.2-sol`, medium effort for implement cards and high for hard cards.
Planning, design rulings and every `pr-review-toolkit` review stay on Claude (Opus, medium for reviews).
No Claude implementer unless a card needs computer use.

## Goal

Each open 0.10.74 issue is either merged into dev through epic #2998, or closed with evidence, or waiting on a named owner step.
Then the release PR dev to main is opened, seam-reviewed and handed to the owner.

## Owner decisions of 2026-12-07

- #2902 (storing pass every minute) is closed unmerged, and with it #2903 and #2904.
  The derivative backlog is gone: 37 of 37 stored, 29,223 of 29,223 objects copied (production read).
- QB2 of #2804 is (a): the nemarOrg App installation reads the private nemar-db-backup run list, with no new credential.
- website#646 (dataset availability up front, ADR 0164) is a Codex card in this milestone, so #2869 can follow it.
- #2720: the owner asked whether it shipped in 0.10.71.
  The FIF and NIfTI readers shipped there as #2721.
  The defacing check and the move to all 1,969 OpenNeuro datasets did not.
  Waiting on the owner (step O6).

## Lead rulings (this plan)

- #2987: data-plane preflights allow `Range` and `If-Range` and answer `Access-Control-Allow-Origin: *`; other routes keep the global CORS policy.
- #2991: the queue-limit refusal names only flags the calling command accepts; `rework recover --apply` says to recover in smaller groups. No `--force` is added.
- #2993: the IAM simulation of 2026-12-07 is enough evidence.
  A 403 that survives the signed retry is `unavailable` (503 with Retry-After, ADR 0153), never absence.
  The lead checks staging once after the dev deploy.
- #2975: measure first; fix the per-path resolution so repeated or parallel GETs of one version do not each read D1.
  A per-client 429 bound is out of scope here.
- #2792: the server refuses a second `publish start` or `publish screen` while one is in flight for the same dataset (409 naming the run in flight).
  The CLI treats that 409, after a lost response, as the earlier request having landed.
- #2976: the 502 for a large file kept in git stays; the fix is a dataset repair (owner write, step O4).
- #2160 and #2776 close on production ledger reads that the lead takes after the release; card H1 gives the lead a CLI read for that.

## Steps

| ID | Issue | Tier | Depends on | Hot files |
|---|---|---|---|---|
| K1 | #2997 doi enrich -y | implement | | src/commands/admin.ts |
| K2 | #2987 preflight Range/If-Range | implement | | backend/src/index.ts |
| K3 | #2990 Miniflare starts | implement | | backend/test/* only |
| K4 | #2996 integration-dev shards | implement | | .github/workflows/test.yml, test/integration-timings.json |
| K5 | #2776 daily tick summary | hard | | backend/src/services/heartbeat.ts, backend/src/index.ts scheduled() |
| K6 | #2991 recover message | implement | K1 | src/commands/admin.ts |
| K7 | #2993 403 is a refusal | hard | | backend/src/services/s3.ts, ADRs |
| K8 | #2975 data-host D1 per GET | hard | K7 | data route, s3.ts |
| K9 | #2792 publish start/screen repeat | hard | K6 | backend/src/routes/admin/publish*.ts, src/commands/admin.ts |
| R1 | #2827 EDF+ annotations | implement | | the EDF reader |
| R2 | #2828 NIRx/BrainVision unknown keys | implement | | shared/readers/nirx.ts, brainvision.ts |
| R3 | #2829 FIF blocks after meas info | hard | | shared/readers/fif.ts |
| R4 | #2753 name constant across subjects | implement | R1, R2, R3 | screen aggregation |
| R5 | #2811 FIF dates to 1 January | hard | R3 | FIF date shift, ADR 0091 |
| H1 | heartbeat ledger CLI read | implement | K9 | src/commands/admin.ts (new file plus registration) |
| H2 | db-backup heartbeat source wired | implement | O5 | backend/src/services/heartbeat-registry.ts |
| WEB | website#646 availability up front | implement | | nemarOrg/website (staging) |
| GATE | seam review, epic to dev | lead | all code steps | |

Slots run the steps (shared files serialize through Depends on); no named waves.

## Owner steps

- O1: #2900 canary against real S3 (script in PR #2901), then #2719 the uncapped import.
- O2: #2869 restore the cohort after website#646 is live.
- O3: release PR dev to main, and the epic-to-dev merge approval.
- O4: #2976 nm000228 repair: annex the sourcedata/BRIS `.eeg` files in a new version.
- O5: confirm the nemarOrg App installation has Actions: read on nemarOrg/nemar-db-backup (QB2 (a)); H2 waits on it.
- O6: #2720 placement.
- QB4 of #2804 (host cron inventory) is still open; its default (entries stay "not wired") applies after 2026-12-08.

## Gates

Per card: typecheck, lint, the card's named tests, and the revert check.
A new pure test file needs a row in `test/unit-pure-timings.json` (shared, append-only).
At GATE: the full CI on the epic PR, and a `pr-review-toolkit` seam review.
