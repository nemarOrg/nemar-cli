# Program board, December 2026

Owner: the lead (manager id `program-lead`).
Managers read this board at every tick and write to it only through the lead (SendMessage to the lead session, `triage`).
Plan: [plan.md](plan.md) (advisor plan with the owner's answers in section 7.0); milestones: [milestones.json](milestones.json).

## Owner decisions of 2026-12-03

- Nemar private is 0.11.0 (nemarOrg/nemar-private#143, tracking #2737); everything else ships as 0.10.x patches; #2349 waits for the next minor after 0.11.0.
- One GitHub milestone per patch release; 0.10.70 to 0.10.80 created (milestones 2 to 12, 112 issues); 0.10.81 to 0.10.95 stay provisional in milestones.json.
- The ten program defaults in plan section 6 are accepted.
- Replace the export-based D1 backup with Time Travel plus a daily export with retries; amend ADR 0004 and decide #1734 there.
- Managers may apply a stated default past a posted deadline, except for switches, DOIs, visibility and production writes.
- Managers review (pr-review-toolkit, at most two rounds, every finding fixed or rejected with a reason) and squash-merge phase PRs into their own epic branch on that PR's green Tests run; the epic-to-dev merge and every dev-to-main release belong to the lead.
- Workers and reviewers on Opus medium (hard cards Opus high, mechanical cards Haiku max); never Sonnet.

## Streams

| Stream | Manager | Milestones | Epic branch | State | Last tick |
| --- | --- | --- | --- | --- | --- |
| 0.10.69 release | lead | release PR #2748 | dev -> main | CI | 2026-12-03 |
| R0 close-out sweep (34 likely fixed) | g1-ci-foundation (pre-screen wave) | 0.10.70 (part) | G1 epic | starting | |
| G1 CI and test foundation | g1-ci-foundation | 0.10.70, 0.10.71, 0.10.76 | feature/issue-2755-epic-g1a-ci-guards (epic #2755) | running | 2026-12-03 |
| G2 runtime reliability floor | g2-reliability-floor | 0.10.72, 0.10.74 | feature/issue-2757-epic-reliability-floor (epic #2757) | running | 2026-12-03 |
| G8 wave 1 Zarr failure truth | g8-zarr-truth | 0.10.75 | (manager creates) | starting | |
| MeSH mirror #2731 | mesh-mirror-manager | (own epic) | (manager creates) | running | |
| OpenNeuro 24 h #2713 | other session | (own epic) | feature/issue-2713-epic-openneuro-24h | running | |
| Compute program | compute driver | (own) | various | running | |
| Cost loop #2633, publication queue | paused, owned | | | paused | |

At most six streams and ten implementer slots in total; never more than four of the twelve groups at once.

## Hot-file tokens

A hot file needs the token before a card edits it; ask the lead, who records holder and expiry here.
Hot files: `src/commands/admin.ts`, `backend/src/index.ts`, `backend/wrangler-sccn.toml`, `shared/openapi.json`, `shared/contract/account-copy.ts`, `test/unit-pure-timings.json` and the other shard timings, `.context/decisions/README.md`, `.github/workflows/test.yml`.

| File | Holder | Since | Expires |
| --- | --- | --- | --- |
| `.github/workflows/test.yml` | g1-ci-foundation (G1a, epic #2755) | 2026-12-03 | G1a epic-to-dev merge |
| `backend/src/index.ts` | g2-reliability-floor (card A2, entry and default-export wrap only) | 2026-12-03 | G2a epic-to-dev merge |
| `test/unit-pure-timings.json` | shared, append-only (one row per new pure test; no edits to others' rows) | 2026-12-03 | standing |

## Counters

- ADR numbers: 0153 assigned to g2-reliability-floor (transient condition answers 503 with Retry-After); next free is 0154; the OpenNeuro epic holds its own on its branch and renumbers at its epic-to-dev merge. Ask the lead for a number; cite ADRs by title in code and cards.
- D1 migrations: dev's highest is 0176; the OpenNeuro epic holds 0177 to 0179; number at the gate, above the highest on dev and on any open epic branch.

## Owner queue

| Item | From | Ask | Decide by |
| --- | --- | --- | --- |
| Repin production `COMPUTE_RUNTIME_IMAGE` to nemar-process v0.1.6 right after the 0.10.69 deploy, before 03:00 UTC | release #2748 | owner step | at deploy |
| G2 A0 reads R3 (Workers Logs, dashboard; before 2026-12-04 12:00 UTC) and R1, R2, R4 (Analytics Engine and D1 analytics, need an Analytics-read token); commands in G2's reads/A0-production-reads.md | g2 | owner read | 2026-12-04 12:00 UTC (R3) |
| nemar-infisical PR #5 merge and H1 checklist | infisical | owner merge | open |

## Closed-on-dev ledger

Managers append `issue | PR | commit` here through the lead; the release review reads it.

| Issue | PR | Commit |
| --- | --- | --- |

## Log

- 2026-12-03: program set up; milestones 0.10.70 to 0.10.80 created; G1, G2, G8 wave 1 managers started.
- 2026-12-03: G1 started epic #2755; dev D1 read for #1057 run by the lead (nemarAdmin unused; test-user is id 3).
- 2026-12-03: G2 started epic #2757; lead ran R5 (Time Travel available on nemar-db); R1-R4 queued for the owner.
