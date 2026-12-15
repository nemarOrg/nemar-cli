# 0.10.76 (epic #3153)

Milestone 0.10.76 carries the contributor pull requests held over from 0.10.75 (#3074 to #3096), the robustness follow-ups filed from them (#3100 to #3105) and from the 0.10.75 review and seam (#3112, #3116, #3123, #3128, #3138, #3139, #3149), the mirror acknowledgment redesign deferred from 0.10.75 (M4b), test-harness flakes, and carried owner steps.
It ships as one release at the end of the milestone, through `feature/epic-0.10.76`.

## 0. How the manager uses this plan

Start prompt (Claude Code: prefix with `/loop ` and give no interval):

```text
You are the manager of nemar-cli 0.10.76 (epic #3153).
Run one tick of the runbook at /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-0.10.76/.context/plans/release-0.10.76/runbook.md, exactly as written, using the project:manager-loop skill.
The state is the board beside it: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-0.10.76/.context/plans/release-0.10.76/board.md.
Your manager id is mba-claude-opus, the same on every tick.
Do not write product code.
Do not change the plan, a card, a gate, the parity, or a budget limit.
When the runbook says to stop or to ask, or does not cover what you see, record it on the board, ask the owner with a structured question, and stop that thread of work.
```

Precedence: the owner's later instructions override this plan; AGENTS.md overrides the plan.
No question class takes a default at its deadline.
Routing: no frontier trigger; the frontier tier only when the owner asks.

## Routing (owner, 2026-12-07 and 2026-12-12, unchanged)

Implementers run on Codex (`gpt-6.2-sol`, medium for `implement`, high for `hard`).
Planning, rulings, card writing and every `pr-review-toolkit` review stay on Claude (Opus; medium for reviews).
A Claude implementer (Opus) only when a card needs computer use or Codex is unavailable.
Manager: Opus medium. Lead: Opus xhigh (this session's driver).

## Goal

Each open 0.10.76 item below is merged into `dev` through `feature/epic-0.10.76` (or into its other repository), closed with evidence, moved with a stated reason, or waiting on a named owner step.
Then the epic merges into `dev` after a seam review and the full CI, and the release PR `dev` to `main` is opened, reviewed and handed to the owner.

## Owner decisions of 2026-12-14

- Plan approved as written, with the merge authority below.
- Q1 EEGDash: (a) now, (b) decided later, never (c). K13 closes #3083-#3086 with a thank-you and pointers (records.json enrichment, Neurobagel for subjects and cohorts, the MeSH path for taxonomy).
- Q2 `upstream_source`: derived from `SourceDatasets` at publish request; no new command. K12 closes #3091 with a thank-you and a pointer to N1, which implements it (#3061).
- Q3 figshare (#3082): yes to both, as an ADR 0139 amendment and resolver `license-lineage/9`.
- Q4 M4b: yes; the key set must match exactly; a re-pull carries it forward only for unchanged keys.
- Q5 #2292: 24 h silent bound.
- Q6 and Q7: approved (C2 ruleset move is the owner's post-release step; P1 recipe and registry together; P2 drop after the owner's row-parity read).
- Q8: R1 gets a full card; #3013 closes as not applicable until per-version withdrawal is designed (W1 becomes part of CLOSE).
- The #3071 mirrors on004284 and on004330 were approved and published on 2026-12-14 Pacific (2026-12-15 02:26 UTC; 0.10.75 board closed).
- OQ1 (B3b): the Worker's automatic re-pull merge may proceed when the screen's only gap is the exact attested set of unread FIF recordings; ADR 0111's decision 7 is amended for that case in B3's ADR. The re-pull planner carries ADR 0183's README note and provenance `import_unchecked` key into N.0.0 (card B3c), and B3b's server acknowledgment and machine-clean rule refuse unless that carry is stated.
- OQ2 (N1): a corrected `SourceDatasets` replaces `upstream_source` automatically, even when it names a different record; the depositor's previous value is kept in the attestation JSON (not only `audit_log`) and shown to the reviewers.
- Q9 (R1): the reconcile route may delete the private archive too, under the same checks, with the facts re-read immediately before each delete.
- Q10 (P1): the engine move only (`RECIPE_ENGINE` to `4e98308...`, no `RECIPE_VERSION` bump, CI back on `ref: dev`); the owner releases a nemar-process image first (O9).
- #3151 (R1) is in effect with the 0.10.76 release: its nemarDatasets/.github PR is approved during the epic and merged at REL, right after the production deploy is confirmed (`/health` shows 0.10.76); the owner's reconcile follows right after REL, and #3151 closes when it is done.

## Lead rulings (this plan)

- Contributor PRs (K steps) are retargeted to `feature/epic-0.10.76`, reviewed, and merged as in 0.10.75: fixes are asked of the contributor on the PR; after two days without a reply an implementer carries the fix on a new branch that keeps the contributor's commits, and the original PR is closed with a pointer.
  Owner rule of 2026-12-12 holds: be responsive, no deep changes to PRs that do not fit, take robustness lessons.
- The four reworked PRs (#3080, #3090, #3093, #3095) carry the same stale "sync deployed onboarding workflow" commit; one comment per PR asks the contributor to drop it and merge the epic. After two silent days an implementer carries the PR on a new branch keeping the contributor's commits (merge, never rebase); the manager never pushes to a contributor's fork.
- The ADR amendments the lead writes for contributor PRs (ADR 0153 for #3106, ADR 0139 for #3082) reach the epic as small docs PRs the manager opens from the lead's text, one reviewer each, merged before the contributor's last merge of the epic; the manager never pushes to the epic.
- #3087 closes #3102 (add "Fixes #3102" to the body); it reuses the GH013 pattern of `src/lib/repull/execute/push.ts`.
- #3076 (one JSON writer) merges after the small `dataset.ts` PRs; every `--json` path added after it uses `writeJson`. A1 (admin.ts stderr sweep) starts after #3076 merges, because #3076 rewrites admin.ts output sites.
- #3090's migration takes the next free number when it merges (dev has `0204`); the lead edits its ADR 0026 amendment wording in review. H1 merges before it, and #3090 adds `min_requirements_head` to H1's withheld column list; N1 starts after it (the same request route).
- #3092 merges before E1 (#3101), which builds on its `getTreeAtRef` change.
- E1 (#3101): `getTreeAtRef` walks the truncated subtrees (bounded number of calls); past the bound it returns an unchecked result, never a partial list as complete (ADR 0067's tri-state). Every caller reads unchecked as no verdict. `update_readme` reads the root only; the walk stops early when the bound is out of reach; enrichment and reindex withhold the tree-derived fields of an unchecked tree and go on (never a hard failure mid-publication); the lead measures the fleet's tree sizes read-only before E1 merges, recorded on the PR.
- F1 (#3062 and the marker part of #3069): never delete an S3 `annex-uuid` marker from code. A resume or prepare adopts the bucket's existing uuid when origin records no `nemar-s3` (no git-annex branch, whatever commits it holds); every remaining refusal gives the manual `initremote ... uuid=` adoption procedure; if adopting is not possible with git-annex, the card stops and reports.
  #3069's CI path is done (PR #3108, nemarDatasets/.github#180); it closes with F1.
- B1 (#3112) is the "reader parity fix" the 0.10.75 advisor named: scrub and screen judge the 4,096-character cut the same way. B3 (M4b) is #3152; it depends on B1 and B2.
- G1 takes #3128, #2332 and #3056 together (one Miniflare template D1 per process, per-file disposal); G2 (#3103) follows G1. #1885 closes into G1 and G4 at start.
- Z2 (#2980) reformats `scripts/zarr`; H2 (#3125) and G4's `test_generate_zarr.py` change follow it. Z1 (#2292) and Z2 reach Hallu only through an owner-signed deploy tag (ADR 0154).
- A new cron job (Z1) is production-only by default and gets a heartbeat registry entry (AGENTS.md).
- Close with evidence at start (manager, CLOSE step): #2822 (fixed by #2830, deny step green), #1885 (into #2377, #2332), #2713 (on004284 and on004330 published 2026-12-15 UTC, 2026-12-14 Pacific), #3063 (FIF reader landed in #2725).
- Moved to 0.10.79 with a comment, in the same tick as the closes (0.10.77 and 0.10.78 are skipped numbers): #1316 (zod 4, contract-wide, needs the full suite; it moves whatever H7 finds, because the zod 3 path is reached only behind authentication and H8 moves the Worker's zod 4 to 4.6.7); #2666 (mutation audit, no production effect); #1533 part (c) (branded ids) as a new issue.
- B4 is not in GATE: if the lead has not rewritten it when GATE starts, it moves to 0.10.79. P1 waits for owner step O9; if O9 is not done when GATE starts, P1 moves to 0.10.79.
- Board timeboxes are authoritative; a K step's 3 d includes the two-day contributor wait. G1's and G4's soaks run only while no other implementer runs gates (the load generator uses half the cores).
- Cards that change the heartbeat registry's pinned counts (C1, K10, Z1) state them as the base at merge plus their own jobs, never as absolute numbers. #1533 part (b) (`checksum` required) is rejected: older manifests must still validate.
- ADR numbers are not pre-assigned: each new ADR takes the next free number when its PR opens; a collision at merge renumbers the later one, together with every header line and index row that names it. ADR 0111's header gets lines from B3, F1 and C2: on a conflict keep every line.
- Appends to `test/unit-pure-timings.json` conflict at the file's end; the manager resolves them at merge by keeping both rows.

## Steps

| ID | Issue | Repo | Tier | Depends on | Hot files |
|---|---|---|---|---|---|
| K1 | PR #3087 GH013 push (fixes #3102) | nemar-cli | review only | | src/commands/dataset.ts |
| K2 | PR #3092 truncated tree subject_count | nemar-cli | review only | | backend/src/services/github/contents.ts |
| K3 | PR #3077 denial codes, and PR #3106 (429 split, ADR 0153 line) | nemar-cli | review only | | src/commands/dataset.ts |
| K4 | PR #3075 recordings by stem | nemar-cli | review only | | publication-review evidence |
| K5 | PR #3078 `dataset get --all` (#3070) | nemar-cli | review only | | dataset.ts, transfer.ts, identifier-screen-copy.ts |
| K6 | PR #3076 one JSON writer | nemar-cli | review only | K1, K3, K5 | 35 files, every --json path |
| K7 | PR #3080 partial clones | nemar-cli | review only | K5, K6 | identifier-screen-copy.ts, dataset-screen.ts |
| K8 | PR #3093 availability on version change | nemar-cli | review only | | sweep selection |
| K9 | PR #3090 minimums on changed head | nemar-cli | review only | H1 | publication-sweep.ts, migration, H1's withheld list |
| K10 | PR #3095 CI-pending retry on the tick | nemar-cli | review only | K9 | publication-sweep.ts, backend/src/index.ts, heartbeat counts |
| K11 | PR #3082 figshare lineage (ADR 0139 amendment by the lead) | nemar-cli | review only | | shared/license-lineage.ts, ADR 0139 |
| K12 | PR #3091: close with a pointer to N1 | nemar-cli | manager | | |
| N1 | #3061 upstream_source derived from SourceDatasets at publish request | nemar-cli | hard | K9 | publish request route, attestation, review detail |
| K13 | PRs #3083-#3086: close with thanks and pointers (Q1) | nemar-cli | manager | | |
| A1 | #3138 + #3123 admin.ts help and stderr | nemar-cli | implement | K6, C2, B3 | src/commands/admin.ts |
| B1 | #3112 FIF person-field cut parity | nemar-cli | hard | | shared/readers/fif.ts, shared/scrub/fif-patch.ts |
| B2 | #3116 listAnnexedKeys NUL-separated | nemar-cli | implement | K5 | src/lib/git-annex/transfer.ts |
| B3 | #3152 (M4b) mirror ack by attested key set | nemar-cli | hard | B1, B2 | import-scrub-unchecked.ts, import-held, migration, ADR |
| B3b | #3152 re-pull screen ack by attested key set (OQ1) | nemar-cli | hard | B3 | upstream-repull-screen.ts, repull-machine-clean.ts |
| B3c | #3152 re-pull planner carries the attestation note and key | nemar-cli | hard | B3b | src/lib/repull/overlay.ts, edits.ts, planner version |
| B4 | #3104 unchecked coverage report and first reader gap | nemar-cli | hard (outline) | B1, OS read | not in GATE; moves to 0.10.79 if not rewritten when GATE starts |
| C1 | #3139 re-dispatch stuck checks on PR heads | nemar-cli | hard | | publication-sweep.ts, central-check-dispatch.ts |
| C2 | #3105 retire LEGACY_INLINE_BIDS_REPOS | nemar-cli | hard | C1 | shared/dataset-checks.ts, branch-protection.ts |
| C3 | #3100 validator arguments declared once | nemar-cli + .github | implement | | src/lib/bids-validator.ts, run-bids-validation.yml |
| E1 | #3101 truncated tree is never complete | nemar-cli | hard | K2 | contents.ts and 7 callers |
| F1 | #3062 + #3069 adopt the orphan annex-uuid | nemar-cli | hard | | s3-remote.ts, upload/transfer.ts, import-openneuro.ts |
| G1 | #3128 + #2332 + #3056 Miniflare template D1 | nemar-cli | hard | | backend/test/helpers/miniflare-d1.ts |
| G2 | #3103 test schemas from migrations | nemar-cli | implement | G1 | backend/test/* CREATE TABLE files |
| G3 | #3015 outbound network guard for tests | nemar-cli | hard | | bunfig.toml, backend/bunfig.toml, new preload |
| G4 | #2377 re-pull CLI budgets and zarr clock | nemar-cli | implement | Z2 | test/helpers/repull-pr-world.ts, test_generate_zarr.py |
| Z1 | #2292 stale conversion sweep (24 h), Hallu callback --fail | nemar-cli | hard | Z2, C1 | zarr-ready.ts, new sweep, index.ts, hallu-zarr.sh |
| Z2 | #2980 scripts/zarr ruff clean, in CI | nemar-cli | implement | | scripts/zarr/*.py, test.yml |
| H1 | #3149 publish list withholds previous_request_id | nemar-cli | implement | | backend/src/routes/admin/publish.ts |
| H2 | #3125 drift scanner non-UTF-8 | nemar-cli | implement | Z2 | scripts/zarr/find_source_drift.py |
| H3 | #3044 git-annex install flake | nemar-cli | implement | | .github/actions/install-git-annex |
| H4 | #1056 review test gaps | nemar-cli | implement | | three new test files |
| H5 | #308 download STS GetObject live check | nemar-cli | implement | G3 | test/iam-removal.test.ts |
| H6 | #1533 (a) ArchiveSkipDecision union | nemar-cli | implement | | backend/src/services/archive-policy.ts |
| H7 | #2129 bun audit triage | nemar-cli | implement | | package.json (read) |
| H8 | Worker runtime advisories: MCP SDK, zod 4, hono | nemar-cli | hard | | backend/package.json, mcp.ts, server.ts |
| P1 | #3146 floor engine move (Q10) | nemar-cli | hard | O9 | shared/compute-recipes.ts, test.yml pin |
| P2 | #3038 drop the three merged stamp tables | nemar-cli | hard | (merge after OS read) | migration |
| R1 | #3151 no tag before first publication; reconcile route | nemar-cli + .github | hard | K6 | run-pr-merge.yml, admin routes; .github PR merges at REL |
| CLOSE | close with evidence: #2822 #1885 #2713 #3063; #3013 not applicable (Q8); move #1316 #2666 #1533(c) | | manager | | |
| OS | owner session (below) | | owner | | |
| O9 | release a nemar-process image with eegprep 4e98308 (for P1) | nemar-process | owner | | |
| GATE | seam review, epic to dev | nemar-cli | lead | all code steps | |
| REL | release PR dev to main | nemar-cli | lead | GATE | |
| POST | close milestone issues; carry-overs | all | lead | REL | |

Slots run the steps; shared files serialize through Depends on; no named waves.

## Owner steps

Carried from 0.10.75:
- O2: after the `CENTRAL_CHECK_DISPATCH` flip and canary, run the D3 shim sweep at 30 an hour for 100 repositories, then 60 an hour (Q19 of 0.10.75).
- O3 (#1379): push the signed deploy tag and paste `hallu-zarr.sh --verify-deploy` from Hallu.
- O4 (#1122): confirm the on007808 recording store is present; then #1122 closes as superseded by ADR 0154.
- O5 (#1545): confirm biosigio on Hallu, requeue nm000110, run the collapsed-store sweep.
- O6: delete the Hallu webhook token backup (`/mnt/local/zarr-state/.zarr-secrets.env.bak-20261211`).
- O7: review and send the OpenNeuro message draft.
- O9 (new, for P1, Q10): release a nemar-process image built from `dev` at or after `5e3d027` and post its `nemar-recipe version` output on #3146.
- O10, right after REL: R1's reconcile of the already-affected private datasets (the candidates read, then `nemar admin dataset delete-version-tag` per dataset; it removes the tag, its release and the private archive, Q9); #3151 closes when it is done.
- X1: decide the EEGDash direction (Q1 here).

New (OS, one sitting where possible): read-only production reads for #2975 (Analytics Engine `d1-overloaded`, week after the 0.10.75 deploy), #1806 (R1, datasets with no fidelity verdict, by reason), #3104 (unchecked files by reason), P2 (stamp row parity before the drop); #1515 (anonymity sweep report for nm000284); #2292 (nm000411's driver log); #1977 (a dev data-host clone, or close on the git-annex end-to-end evidence); after the release: C2's ruleset move on nm000103/105/106/107 and the signed deploy tag for Z1 and Z2.
- O8: approve the epic-to-dev merge and the release PR.

## Questions (all answered 2026-12-14; see Owner decisions)

- Q1 EEGDash direction (#3083-#3086, brief X1): (a) no new API, enrich `records.json`; (b) later, one fleet recordings index file; (c) a public query API over D1. Recommended: (a) now, (b) decided later, never (c); close #3083-#3086 with a thank-you and pointers.
- Q2 `upstream_source` correction (#3061, #3091): (a) derive from `SourceDatasets` at publish request, no new command; (b) the command, with the PUT keeping `identifier_preflight`. Recommended (a).
- Q3 figshare lineage (#3082): read all collection pages up to 100 members, above that `unresolved`; DataCite `rightsList` fallback only when figshare gives no license and the entry maps to a recognized license (never InC/1.0 alone); ADR 0139 amendment, resolver `license-lineage/9`. Recommended yes.
- Q4 M4b rule: the server acknowledges a held mirror only when every unread recording's annex key is in the import's attested key set (`fif-person-field-unread` and `fif-corrupt`); a re-pull carries the set forward only for unchanged keys. Recommended yes.
- Q5 #2292 silent-conversion bound: 24 h, then failed and retryable. Recommended 24 h.
- Q6 #3105: after the release, move nm000103/105/106/107 from classic protection to the published ruleset (owner runs it). Recommended yes.
- Q7 compute: P1 bump the recipe (nemar-process) and the registry (nemar-cli) together for the new eegprep; P2 drop the three merged stamp tables after a production row-parity read. Recommended yes to both.
- Q8 R1 (#3151): skip tag and release on a Version-bump merge while a dataset was never published (the orchestrator tags); affected private versions are reconciled by an admin route that deletes a tag and release only after checking no published version and no DOI. W1 (#3013): no per-version withdrawal exists today; recommended close #3013 as not applicable until one is designed.
- Q9 R1: may the reconcile route also delete the private archive the early tag produced? Answered: yes, same checks, facts re-read before each delete.
- Q10 P1: engine move only, or bump the floor to b7? Answered: engine move only; the owner releases an image first (O9).
- OQ1 B3b: may the Worker's automatic merge take a re-pull whose only screen gap is the attested FIF set? Answered: yes, with the attestation carried into N.0.0 (B3c).
- OQ2 N1: replace a cross-record `upstream_source` automatically? Answered: yes, the previous value kept in the attestation JSON and shown to reviewers.

## Checkpoints

- C1: when B1, C1, E1 and G1 are merged (the hard cards): advisor pass on the epic head.
- C2: GATE.

## Gates

Per card: typecheck, lint, the card's named tests, and the revert check.
`scripts/zarr`: `uvx ruff@0.17.7 check` and `uvx ruff@0.17.7 format --check` on the files touched, and the named pytest selection through uv. A gate list that changes directory runs it in a subshell (`(cd backend && ...)`), so the whole list runs in one shell.

## Merge authority

The manager merges, after the merge gate, every step PR into `feature/epic-0.10.76`, and the nemarDatasets/.github `main` PRs that a card names (C3 in the epic; R1's at REL, after the lead confirms the production deploy). The manager never pushes a commit itself.
The manager never merges the epic into `dev` or anything into `main` of nemar-cli: GATE and REL are the owner's asks.
The owner may instead choose per-step plan approval or another merge rule; the choice is recorded here.
