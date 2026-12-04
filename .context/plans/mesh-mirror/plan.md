# Plan: local MeSH mirror in D1 (epic #2731, bug #2730)

Epic branch: `feature/issue-2731-epic-mesh-mirror` (from `origin/dev`), worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-mesh-mirror`.
Board: `board.md` beside this file; history in `board-log.md`.
Cards: `cards/`; shared worker preamble: `cards/README.md`.

## 0. How the manager uses this plan

Manager id: `mesh-mirror-manager` (one manager, also the lead for this epic by the owner's grant of 2026-12-03: it decides open design questions inside the settled decisions and records each with `decide`). The owner's brief of 2026-12-03 named both `/project:manager-loop` (plan pack, board, cards, ticks) and `/project:epic-dev` (epic branch, phase issues and PRs, `.claude/epic.local.md`), which is how this epic satisfies AGENTS.md's epic-dev rule.

Start prompt:

```text
You are the manager of nemar-cli epic #2731 (local MeSH mirror in D1).
Run one tick of the runbook in section 0 of /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-mesh-mirror/.context/plans/mesh-mirror/plan.md, using the project:manager-loop skill.
The state is the board beside it. Your manager id is mesh-mirror-manager.
Do not write product code. Do not change a gate, the parity, or a budget limit.
When the runbook says to stop or ask, or does not cover what you see, record it on the board as an owner question and stop that thread of work.
```

Pacing: event-driven. A worker's or reviewer's completion wakes the manager; CI waits use a Monitor with a 30-minute limit on standalone `gh pr checks <n>` (never piped), re-armed at most twice before the step is marked `blocked` with the reason.

Precedence: the owner's later instructions override this plan (logged with `decide --by owner`); `AGENTS.md` and `.rules/` override this plan everywhere.

Merge authority: the manager squash-merges a phase PR into the epic branch once the merge gate passes (its own `project:pr-review-toolkit` review recorded in the step's Review cell AND posted as a PR comment with every finding's outcome, per `.rules/git.md`; every finding fixed or rejected with a reason; at most two rounds; and standalone `gh pr checks <n>` green on the final head).
It never merges the epic branch into `dev`, never touches `dev` or `main` directly, and never touches the 0.10.69 release PRs (#2711, #2712, #2729 and the dev-to-main PR).
The epic-to-dev PR is opened and reviewed (lens `seam`), then the manager stops and reports.

Question classes that may take a default: none.
Routing: implementers on Opus `medium` (cards marked tier `worker`) or Opus `high` (tier `worker-hard`); reviewers on Opus `medium`; never Sonnet; no frontier tier.
Fleet: at most 3 agents running at once, implementers and reviewers counted together.

### The tick (runbook)

1. `date`; `manager_board.py tick board.md --manager mesh-mirror-manager`; `status`.
2. Handle, in order: owner answers; worker reports (verify by observation, then start the review); review reports (outcome per finding; fixes go back to the same worker by SendMessage, or to a fresh worker with the continuation line); CI results; conflicts (the branch's worker merges the epic branch in, never rebases); silent workers (nudge at 45 minutes, then redispatch with an inventory).
3. Merge a phase PR when the merge gate passes; then `set` the step `done`, update `.claude/epic.local.md`, remove the phase worktree (annex repair first, see `.memory`-style note in the epic state file), close the agents.
4. Dispatch ready steps into free slots: create the phase worktree from `origin/feature/issue-2731-epic-mesh-mirror`, run `bun install` at the root and in `backend/`, `spend "Agents today"`, send `cards/README.md` + the card verbatim + live facts (epic tip SHA, open PRs that touch the same files, the migration number rule result).
5. Log, commit the board locally (`docs: board, <what>` with `[skip ci]`), push the board only at milestones, and never while the epic-to-dev PR is open or about to open: that PR's head must be a commit CI runs on.

## 1. Goal

NEMAR's MeSH keyword validation stops depending on NLM's live API: a mirror of NLM's yearly descriptor release lives in D1, is the first source the enrichment validator asks, and is also offered as a public, NLM-compatible lookup on api.nemar.org.
An NLM outage never again strips a valid MeSH tag (#2730).

## 2. Settled by the owner (2026-12-03, not reopened)

- The mirror is a D1 table inside nemar-cli's backend (no new repository or service), filled from NLM's yearly descriptor XML (`https://nlmpubs.nlm.nih.gov/projects/mesh/MESH_FILES/xmlmesh/desc<year>.gz`), with an FTS5 index for contains matching.
- It matches entry terms (synonyms); a synonym hit replaces the keyword with the preferred label and is logged `corrected`.
- NLM's live API stays a secondary check; EBI OLS4 (`https://www.ebi.ac.uk/ols4/api/search?q=...&ontology=mesh&exact=true`) is an emergency fallback.
- The mirror is also a public MeSH lookup service on api.nemar.org, preferably NLM-compatible (`/mesh/lookup/descriptor?label=&match=&limit=` answering `[{resource, label}]`), and every response carries the NLM acknowledgment and the MeSH version.
- Sync: a monthly check of NLM's yearly file by Last-Modified; any cron is production-only; staleness alerting when the release year falls behind.
- #2730: NLM failure is tri-state (found, not found, unavailable); unavailable keeps the keyword's scheme unchanged, with a distinct log action.

## 3. Measured on 2026-12-03 (lead, against NLM's public files)

- `desc2026.gz`: 16,812,612 bytes, `Last-Modified: Wed, 12 Aug 2026 18:33:47 GMT` (re-published mid-year), `ETag: "1008a44-658ddd3fe86cb"`, and NLM sends `Content-Encoding: x-gzip`, so a runtime may or may not decode it: always sniff the gzip magic bytes.
- `desc2027.gz` answers `302 Found` (not published yet); an absent year is a redirect, not a 404.
- Uncompressed 312,952,703 bytes; 31,110 descriptors (classes 1: 30,512, 2: 194, 3: 2, 4: 402); 267,023 terms, 267,012 distinct (descriptor, normalized term) pairs; average term 21.4 characters, longest 250; at most 128 terms per descriptor; 212 non-ASCII terms; the only entity in term strings is `&amp;`.
- Normalized (NFKC, lowercase, trimmed, whitespace collapsed), every term maps to exactly one descriptor and no two labels collide.
- A streaming parse (DecompressionStream, record-at-a-time regex extraction) takes 0.36 s in Bun.
- NLM's descriptor lookup matches preferred labels only, case-insensitively: `label=EEG&match=exact` answers `[]`; `label=electroencephalography&match=exact` answers `[{"resource":"http://id.nlm.nih.gov/mesh/D004569","label":"Electroencephalography"}]`. Its `match=contains` reset the connection during the outage.
- OLS4 `search?q=EEG&ontology=mesh&exact=true` answers Electroencephalography with `iri` `http://id.nlm.nih.gov/mesh/D004569` (it matches synonyms); a nonsense term answers `numFound: 0`.
- Miniflare D1 (workerd) accepts `fts5(..., tokenize='trigram')`, substring MATCH and LIKE on it, `contentless_delete`, and a 20,000-element `json_each(?)` bound parameter. Remote D1 trigram support is unverified (risk R2).
- The hourly backup (`nemarOrg/nemar-db-backup`, `scripts/lib.sh`) enumerates every table except `sqlite_%`, `_cf_%` and `datasets_fts%`, so a new FTS5 table and its shadow tables would break it, and its `data.sql` is already 43.5 MB toward GitHub's 100 MB file limit (risk R1).

## 4. Lead decisions (each recorded with `decide`)

- D1. Tables in `nemar-db` keyed by `generation`; a release is served only once fully loaded and activated; old generations are purged afterwards.
- D2. FTS5 with the trigram tokenizer over normalized preferred labels only (31,110 rows), a regular content-storing FTS5 table whose rowid is `mesh_descriptors.id`; exact label and entry-term matching use B-tree indexes; `contains` and `startswith` need at least 3 characters. Reason: NLM's descriptor lookup is label-only, trigram gives substring parity, and avoiding `contentless_delete` avoids a SQLite 3.43 dependency on remote D1.
- D3. One normalization, `normalizeMeshTerm` (NFKC, `toLowerCase`, trim, collapse whitespace), applied in TypeScript only, never by SQL `lower()`. An entry term that maps to more than one descriptor never corrects anything.
- D4. Validator ladder: mirror exact label (`confirmed`), mirror unambiguous entry term (`corrected`; an entry term of two or more descriptors ends the ladder as `unchecked`, amended 2026-12-03 after P4's review), mirror label containing the term as whole words, at least 3 characters, shortest label first then normalized label then UI (`corrected`; whole words amended 2026-12-03 after P4's review measured `eep` correcting to Sleep; the public route keeps NLM's substring semantics). A current mirror's miss is the verdict (`scheme_removed`, source `mirror`). NLM is asked only when the mirror is empty, failing or stale; OLS4 only when NLM is unavailable; OLS4 may confirm or correct but never strips. Nothing decisive: `unchecked`, keyword kept exactly as given. Reason: a current mirror holds the same yearly descriptor set NLM's API serves, so asking NLM after a current mirror's miss adds latency and outage exposure without changing the answer.
- D5. Tri-state vocabulary `found | not_found | unavailable`; the log action for "no source could decide" is `unchecked` (ADR 0067's word for a check that could not run). Live requests time out after 10 s; a network error, timeout, 5xx, 429 or unreadable body trips a per-call breaker so one outage costs at most one timeout per source per enrichment.
- D6. Output shapes unchanged: `value_uri` is NLM's resource form `http://id.nlm.nih.gov/mesh/<UI>`; `confirmed` keeps `{...kw, term: label, value_uri}` and `corrected` writes `{term: label, subject_scheme: "MeSH", scheme_uri: "https://id.nlm.nih.gov/mesh/", value_uri}` as today.
- D7. Sync is a resumable step machine (load a chunk of at most 4,000 descriptors, or purge, or check), each step one bounded unit, so the admin route can run one step per request and the cron loops steps; gzip is sniffed; a stream that ends before `</DescriptorRecordSet>` is truncated and never activates; activation needs at least 25,000 descriptors, 200,000 terms and 90% of the active release's descriptors; an ETag (weak prefix stripped) or Last-Modified change mid-load abandons the generation; a refused file's fingerprint is recorded and not reloaded until it changes or `force` is given; every store write is guarded on the release still `loading`; descriptor ids never repeat (AUTOINCREMENT).
- D8. A dedicated production-only daily cron `20 5 * * *` runs the steps in its own invocation (not the shared daily or 30-minute ticks, whose subrequest budgets other jobs depend on); a check is due when the last successful one is 30 or more days old; a load or purge in progress continues; a failed check retries the next day. The cron passes the event's scheduled time as `now` and runs at most 4 chunk steps per invocation. The check probes the years {active release's year, UTC year, UTC year + 1} (amended 2026-12-03 in P3's review so a January before NLM publishes still finds the active file) and targets the highest present with `HEAD` and `redirect: "manual"`: 200 present, 3xx or 404 absent, anything else unknown (the check fails).
- D9. One freshness function: `empty` (no active release), `stale` (active year below the UTC year, or a newer file seen and not active), else `current`. The validator, the status route, the public route and the alert all read it.
- D10. Public route: `GET /mesh/lookup/descriptor` answers NLM's bare array from preferred labels (`match` exact, contains or startswith, default exact; `limit` default 10, 1 to 50; `year` absent, `current` or the loaded year, otherwise 400); the acknowledgment and version travel in headers on every response (errors included), and `GET /mesh` carries them in its body; no key, the global unauthenticated rate-limit bucket, `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=3600`; an empty mirror answers 503 with `Retry-After`; the route never proxies NLM.
- D11. Admin: `GET /admin/mesh` (state and freshness) and `POST /admin/mesh/sync` (one step, optional `force`, audit-logged); CLI `nemar admin mesh status` and `nemar admin mesh sync [--force]`, which loops steps until idle or failed.
- D12. Alerting: a new admin alert category `mesh_alerts`, opted in by default; evaluated after each cron run's steps; conditions `empty`, `behind_year` (from 4 January UTC), `newer_release_unloaded` (once the newer file has been seen for 3 days), `check_failing` (no successful check for 35 days) and `load_refused`; each mailed at most once per 7 days; a log line on every cron run.
- D13. The mirror is derived data: the hourly backup must skip its rows and its FTS shadow tables. That change is in `nemarOrg/nemar-db-backup`, outside this epic, and must land before the migration reaches production (owner item Q1).
- D14. The ADR is written at finalization, numbered then (ADR numbers race: 0152 is taken by #2723); code cites the decisions by content, never by plan number.
- D15. OpenAPI entries ship with the public route; the docs.nemar.org page lives in `nemarOrg/docs`, outside this workspace (owner item Q2).
- D16. Migration number chosen right before each push: the lowest prefix above every one on `origin/dev`, every open PR and every `origin/feature/issue-*-epic-*` branch (0180 on 2026-12-03, since 0177 and 0179 are claimed by #2723 and #2722).

## 5. Steps

| ID | Issue | Goal | Tier | Depends | Owns |
| --- | --- | --- | --- | --- | --- |
| P1 | #2730 | NLM and OLS4 lookups are tri-state; unavailable keeps the keyword as given and logs `unchecked` | worker | none | `backend/src/services/mesh/live-sources.ts`, `validateMeshTerms` in `llm-enrich.ts`, Stage 2b counts in `enrich-dataset.ts`, two optional bindings |
| P2 | #2732 | Schema, normalization, streaming parser and generation store, proven on Miniflare D1 with the committed fixture | worker-hard | none | migration, `backend/src/services/mesh/{constants,normalize,descriptor-xml,store}.ts`, `backend/test/fixtures/mesh/` |
| P3 | #2733 | The resumable sync step, admin routes and `nemar admin mesh` | worker-hard | P2 | `backend/src/services/mesh/sync.ts`, `backend/src/routes/admin/mesh.ts`, admin router, `src/commands/admin-mesh.ts`, `src/lib/api/admin.ts` |
| P4 | #2734 | The validator asks the mirror first per D4 | worker | P1, P2 | `backend/src/services/mesh/lookup.ts`, `validateMeshTerms`, Stage 2b wiring |
| P5 | #2735 | The public NLM-compatible lookup and `GET /mesh` | worker | P4 | `backend/src/routes/mesh.ts`, `backend/src/services/mesh/attribution.ts`, mount in `index.ts`, `openapi.ts` |
| P6 | #2736 | Production-only daily cron and the staleness alert | worker | P3 | `scheduled()` branch, `wrangler-sccn.toml` prod crons, `backend/src/services/mesh/alert.ts`, `mesh_alerts` category and its CLI lists |

Acceptance gates are literal in each card.
Collisions: P3, P5 and P6 each touch `backend/src/index.ts` or the admin router; P1 and P4 both edit `validateMeshTerms` (P4 after P1 merges, encoded as a dependency); P5 and P6 may run together and the second to merge merges the epic branch in and reruns its gates; P1 and P3 both add bindings to `backend/src/types/bindings.ts` (P3 starts after P1 merges).

## 6. Risks

- R1 (backup): the migration breaks the hourly production backup and bloats `data.sql` unless `nemarOrg/nemar-db-backup` excludes the mirror first. Read: before the epic-to-dev PR is opened. If unresolved, the epic PR says so in its first line and the owner decides the release order. Owner decides.
- R2 (remote trigram): remote D1 may refuse `tokenize='trigram'`, and then the migration itself fails at the first dev deploy. Read: before the epic merges into `dev`, by the owner on a scratch remote D1 (owner item Q3). If refused: edit the still-unapplied migration to drop the FTS table and answer contains with an `instr` scan over the 31,110 labels (unicode61 prefix queries cannot match inside a word). Lead decides.
- R3 (Worker limits): a sync step or a cron invocation exceeds CPU or memory on the Worker. Read: the owner's first production sync. Mitigation built in: steps are bounded (4,000 descriptors), the stream is never held whole, the cron runs at most 4 chunk steps per invocation and logs a start line.
- R4 (live NLM test): #2729's `test/datacite.integration.test.ts` says every NLM failure reads as "no match", which P1 makes false, and allows 120 s per test because NLM once took 25 s, while P1's lookups stop after 10 s, so a slow NLM now yields `unchecked` and fails its `confirmed` and `scheme_removed` assertions (that tier is required on `main`). Read: at finalization after `dev` is merged into the epic branch; fixed there (pass `{ timeoutMs: 60_000 }` and correct the comment).

## 7. Checkpoints

- After P2 merges: the lead re-reads P3 to P5 against the merged store API and amends the cards if the API moved.
- Before the epic-to-dev PR: merge `origin/dev` into the epic branch, re-check the migration and ADR numbers against `origin/dev`, open PRs and every `origin/feature/issue-*-epic-*` branch (renumber if taken), fix #2729's live-test assumptions (R4), write the ADR, run the seam review.

## 8. Owner items

- Q1: the backup exclusion (D13, R1), with the drafted change.
- Q2: the docs.nemar.org page for the public lookup (D15).
- Q3: verify the trigram tokenizer on a scratch remote D1 before the epic merges into `dev` (R2).
- After release: the first production sync runs by itself at the first 05:20 UTC cron; `nemar admin mesh sync` runs it at once; `nemar admin mesh status` shows the release, counts and freshness.
