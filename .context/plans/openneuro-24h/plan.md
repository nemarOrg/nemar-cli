# Plan: every OpenNeuro dataset public within 24 hours

Epic: nemarOrg/nemar-cli#2713.
Epic branch: `feature/issue-2713-epic-openneuro-24h` (from `dev`), worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-openneuro-24h`.
Owner: Yahya. Lead and manager: one Claude Code session (Opus xhigh), by the owner's instruction of 2026-12-03; it records every judgment call with `decide`.
The owner asked for `/project:epic-dev` and `/project:manager-loop` together: epic-dev's issues, branches and phase PRs, run by this manager loop. The epic-dev state file is `.claude/epic-2713-openneuro-24h.local.md` in the primary checkout (never `.claude/epic.local.md`, which belongs to another epic); the manager updates it whenever a step changes state.

## 0. How the manager uses this plan

1. Start prompt:
   ```text
   You are the manager of nemar-cli, track openneuro-24h.
   Run one tick of the runbook at /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-openneuro-24h/.context/plans/openneuro-24h/runbook.md, exactly as written, using the project:manager-loop skill.
   The state is the board beside it: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-openneuro-24h/.context/plans/openneuro-24h/board.md.
   Your manager id is mcm-claude-opus, the same on every tick.
   Do not write product code.
   Do not change the plan, a card, a gate, the parity, or a budget limit.
   When the runbook says to stop or to ask, or does not cover what you see, record it on the board, ask the owner with a structured question, and stop that thread of work.
   ```
   Pacing: 30 minutes while workers run, 60 while waiting on the owner.
2. The tick: `runbook.md`.
3. Precedence: the owner's later instructions override this plan and are logged with `decide`; `AGENTS.md` overrides the plan everywhere (hard rules: live datasets, dev D1 shares production users, worktrees, Bun/Biome, never hand-bump the version, re-pull and compute switches are the owner's).
4. Merge authority: the manager merges every phase PR into the epic branch after the merge gate (squash), and website PRs into `staging`. It never merges: the epic into `dev`, `dev` into `main`, a nemar-observability PR (main deploys production), or a nemarDatasets/.github PR (org workflows are live for every dataset). Those are the owner's, asked with the exact command.
5. Question classes that may take a default at their deadline: none.
6. Routing: no frontier trigger; the frontier tier only when the owner asks.
7. Production: implementers run no production or staging commands. The manager runs read-only production reads only (`nemar admin import coverage`, `import status`, `dataset publish list --json`). Production writes in this epic are the owner's, or the held-import release agent's under its own brief (2026-12-03).

## 1. Goal and decisions

Every in-scope OpenNeuro dataset (eeg, meg, ieeg, emg, nirs, motion; 646 of 1,969 on 2026-12-03) is public on NEMAR within 24 hours of its OpenNeuro snapshot, with no person in the default path and no pace cap.

Owner decisions, 2026-12-03:
- Scope: the current modalities first; all of OpenNeuro (MRI, defacing) is follow-on #2720.
- Unread formats, and image or document files, on an OpenNeuro mirror are acknowledged by the server with a recorded reason: the identical bytes are public upstream, naming the upstream id and snapshot tag. Direct identifiers never pass.
- Findings with a scrub rule are fixed, re-screened and published; findings without one go to an admin queue with a named cause and count as a miss on the 24-hour metric.
- No pace cap; back off only on upstream or GitHub rate signals.
- Metrics: availability (data keys present in S3) is quality metric 1; time to publish (snapshot `created` to public) is the 24-hour metric. Both are on dashboard.nemar.org/observability and on the website.
- FIF, NIfTI and MEF3 readers are pure TypeScript like the other readers (the screen keeps no package-registry code next to the S3 credentials, decision of 2026-11-25); biosigio is the reference oracle in their tests.

Out of the goal while the re-pull switches are off (ADR 0111, the owner's): new versions of a dataset already mirrored. They are counted and reported, not measured against 24 hours.

Measured 2026-12-03 (production, read-only): 598 `on` datasets published, 586 of them within about six minutes of their request; 8 held 66 to 1,017 hours; 77 import jobs quarantined (15 not_found_dataset, 12 reached_complete, 23 unambiguous_orphan of which 13 at finalize, about 12 S3 403 copy failures, 4 upstream inaccessible or mirror lag, 7 with no failure line).

Root cause of the holds (origin/dev 22bf51cb): finalize waits at most 45 minutes (`src/lib/import-publication.ts:104`) while the screen watchdog's deadline is 50 minutes (`backend/src/services/identifier-screen-stored.ts:41`; the comment at `src/lib/import-publication.ts:103` gives the screen's own expected duration as 35); nothing on the server approves a verdict that arrives later (`backend/src/routes/callbacks/identifier-screen.ts`, `sweepIdentifierScreens` at `backend/src/services/identifier-screen.ts:822` only times out and mails); `decideImportRecovery` (`backend/src/services/import-recovery.ts:97-107`) never checks an open `requested` publication, so the daily stuck sweep (`backend/src/index.ts:823-862`) quarantines the job as `unambiguous_orphan`.

## 2. Steps

| ID | Issue | Goal | Tier | Depends | Card |
| --- | --- | --- | --- | --- | --- |
| P1 | #2714 | The server publishes a held mirror import when its verdict arrives, and recovery never quarantines one | hard | none | cards/P1.md |
| P4 | #2717 | Time to publish and fleet availability are stored, reported weekly and served | implement | none | cards/P4.md |
| R1 | #2721 | FIF header reader | hard | none | cards/R1.md |
| R2 | #2721 | NIfTI header reader | implement | none | cards/R2.md |
| R3 | #2721 | MEF3 header reader | hard | none | cards/R3.md |
| S1 | #2715 | Redaction markers are not names (on009147 false positive) | implement | none | cards/S1.md |
| P2 | #2715 | Fix then publish, and the server acknowledges mirrors' unread formats | hard | P1 | cards/P2.md |
| P3 | #2716 | No pace cap, and quarantined imports recover by cause | hard | P1 | cards/P3.md |
| P5a | #2718 | Observability section for time to publish and availability | implement | P4 | cards/P5a.md |
| P5b | #2718 | Website status card and admin held-import list | implement | P4, P2 | cards/P5b.md |
| F1 | #2713 | FIF header scrub for imports and corrections; on004078, on007523, on007353 corrected (owner, 2026-12-03) | hard | R1 | cards/F1.md |
| REL | #2719 | Seam review, epic to dev, dev to main, deploy, start importing | owner | all | runbook.md, "Release" |

## 3. Numbers reserved for this epic

ADR 0156 (P1), 0157 (P2), 0158 (P3), 0159 (F1), as the program assigned them after `dev` took 0152, 0153 and 0155. Migrations 0181 (P1: the release claim and `data_verified_at`), 0182 (P2), 0183 (P4).
They were 0177 to 0179 until `dev` took 0180 (the MeSH mirror); the seam review renumbered them in order.
If `dev` takes one first, the PR that collides renumbers and records it in its body.

## Appendix: pack review

Findings and their dispositions are added here before the first tick.

### Executability review (Opus medium, 2026-12-03): 29 findings, all fixed in the pack
Critical: P3 concurrency group read `inputs` on a `repository_dispatch` (now `client_payload` first); the live workflow parity test (the org PR now merges before the epic PR); P1 acknowledged release needs the acknowledging admin as approver (`screenStateGate`); the production toml pins the pace at 25 (now in P3 Scope, 0 means none).
Important and nits: P4 stores snapshot times in their own table (no job row at dispatch); P5b depends on P2; four collision pairs added; readers keep `OTHER_RECORDING_EXTENSIONS`, name every kind table, use `tsconfig.test.json` and the ratchet, the remote FP script, a 4 MB fixture cap; scratch out of worktrees; REL starts as outline; owner runs the merge commands; epic-dev state file named; ADR 0154 supersedes none; automated-ack column; P1 sweep production-only; plan tiers aligned; `Needs: network` dropped; repository sections for P5a and P5b; P5b pages named; `runPublicationApproval` cited; migration test names; biosigio version check; preamble merge exception; deadline wording; P4 keeps discovery id-only.

### Design review (Opus xhigh, 2026-12-03): 22 findings, all accepted
Critical: P1 releases through the approve-dispatch path (Object Lock pages after publish_doi), the existing lease is the only claim and the job must be `complete`, recovery is limited to this attempt's finalize-stage orphans and keeps `last_error`; P2 sends already-pushed scrub cases to the admin correction tooling; P3 uses the `client_payload` group and a per-dataset dispatch lease.
Important and nits: finalize never approves a mirror (ADR 0156 supersedes the wait); one re-screen for stale or unreported screens; BIDS-pending re-checked on the tick, `bids-failed` a cause; P2 reuses `shared/upstream-ack.ts` eligibility, photographs and faces stay held for a person (lead ruling within the amendment), lineage derives the mirror's OpenNeuro DOI; fast first retry on the */30 tick; safe per-cause quarantine recovery with ADR 0051 append; back-off on queued runs; org PR before the epic PR; snapshot times keyed with `first_seen_at`, first imports only, re-pulls and backlog separate; reader FP per dataset and partial-read classification; FIF birthday goes to the owner with a measurement; reader spec nits; every trigger production-only; the ack recorded under the clicker; the admin mail line; availability staleness stated.
