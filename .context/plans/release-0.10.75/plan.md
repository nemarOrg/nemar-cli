# 0.10.75 (epic #3099)

Milestone 0.10.75 carries the follow-ons of the Zarr truth wave (#2754) and the OpenNeuro 24-hour epic (#2713), the data-host cache (#2975), the end of Actions minutes in private dataset repositories (#3073), and the compute work in nemar-cli and nemar-process.
It ships as one release at the end of the milestone; it carries #3072 and #3097, already on `dev`.

## 0. How the manager uses this plan

Start prompt (Claude Code: prefix with `/loop ` and give no interval):

```text
You are the manager of nemar-cli 0.10.75 (epic #3099).
Run one tick of the runbook at /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-0.10.75/.context/plans/release-0.10.75/runbook.md, exactly as written, using the project:manager-loop skill.
The state is the board beside it: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/plan-0.10.75/.context/plans/release-0.10.75/board.md.
Your manager id is mba-claude-opus, the same on every tick.
Do not write product code.
Do not change the plan, a card, a gate, the parity, or a budget limit.
When the runbook says to stop or to ask, or does not cover what you see, record it on the board, ask the owner with a structured question, and stop that thread of work.
```

The tick, events and tools are in `runbook.md`.
Precedence: the owner's later instructions override this plan; AGENTS.md overrides the plan.
Merge authority: see "Merge authority" below and in the runbook.
No question class takes a default at its deadline.
Routing: no frontier trigger; the frontier tier only when the owner asks.

## Routing (owner, 2026-12-07 and 2026-12-12)

Implementers run on Codex: `gpt-6.2-sol`, medium effort for `implement` cards and high for `hard` cards.
Planning, design rulings and every `pr-review-toolkit` review stay on Claude (Opus, medium for reviews).
A Claude implementer (Opus) only when a card needs computer use or Codex is unavailable.
The manager is Opus medium; the lead (this session's driver) is Opus xhigh.

## Goal

Each open 0.10.75 issue, and each compute item below, is merged into `dev` through `feature/epic-0.10.75` (nemar-cli) or into nemar-process `dev`, closed with evidence, or waiting on a named owner step.
Then the epic merges into `dev` after a seam review and the full CI, and the release PR `dev` to `main` is opened, reviewed and handed to the owner.

## Owner decisions of 2026-12-12

- Billing (#3073): the owner sets a stopgap Actions budget (about $50 a month) on nemarDatasets today.
  The sustainable fix is card D1: the nemar-bot App webhook the Worker already receives dispatches the central checks, and the per-repository shims are removed (owner step O2).
  No self-hosted runner on Hallu.
- Release: 0.10.75 ships at the end of the milestone, not early.
- Compute in scope: the nemar-process B6 chain (#188 carrying #182 and #186), the eegprep pin #178, nemar-cli compute debt (#3066, #2775, #3038), and the nemar-process CI flakes and duration.
- The external PRs #3074 to #3096 are milestone 0.10.76.
  A strategy review of them runs beside this plan; its result goes to the owner, not into these steps.
- The App private key is not rotated now (owner: minimal risk); not a step here.
- Plan approved 2026-12-12 as written, with the merge authority below.
- Q1 (#3098), answered 2026-12-12: "We onboard the mirror, but the next iterations should pass BIDS; that exception for importing non-compliant BIDS is only for the mirror." A published mirror gets the full branch ruleset (both checks required) whatever its check shows; the BIDS exemption covers the import only. Card M1 is written for it. Open: whether an upstream re-pull of a still non-compliant upstream is "the import" or "a later change" (Q2).
- Contributor PRs #3074 (#2952), #3081 (#3060) and #3096 (#2920) come into 0.10.75, with one ADR 0139 amendment: InC/1.0 beside a recognized license is a statement, not a license; an OSF ProjectComponent resolves like a Project. The other contributor PRs stay 0.10.76.
- EEGDash query backend (#1886, #1888, #1889, #1904): decided later. The owner first reads a brief of what it takes, the cost, and what changes (step X1).

## Lead rulings (this plan)

- D1 (#3073): the Worker's GitHub webhook (`backend/src/routes/webhooks/github.ts`) fires `repository_dispatch` at `nemarDatasets/.github` for `run-bids-validation` (push to main and pull_request opened, synchronize, reopened), `run-version-check` (pull_request), and `run-pr-merge` (pull_request closed and merged).
  Staging cleanup moves into the central `run-pr-merge` path (a new central job on close, merged or not), so no dataset-repository workflow needs an AWS secret.
  The dispatch payloads are the ones the shims send today, byte for byte in field names; the validator version comes from nemar-cli's validator pin, not a literal.
  The webhook dispatch is guarded by a `[vars]` switch `CENTRAL_CHECK_DISPATCH` that the card adds as off; the owner turns it on in production after the release, then O2 removes the shims.
  Until the shims are gone both may dispatch: the central workflows must treat a second dispatch for the same head as a no-op or a harmless repeat (card checks the concurrency group).
  The rule gets an ADR: "Dataset repositories run no Actions jobs; the App webhook dispatches every check".
  Required checks are unchanged: the published ruleset requires `Run BIDS Validation` and `version-check`, which the central workflows post.
- D2 (nemarDatasets/.github): the central workflows accept the Worker's dispatch unchanged, gain per-head and per-PR concurrency groups (a repeated dispatch must not race on the release tag), and gain the staging cleanup job, narrowed to the one dataset.
- Correction from card writing: the shims are installed by nemar-cli itself (`deployWorkflows`, `ensureWorkflowsDeployed`, and `ensureRepoToSpec`), not by a template in `.github`. D1 stops installing them when the switch is on.
- Correction from card writing: the publication BIDS gate (publish request, approval `ci_check`, the blocked sweep, both `ci/status` routes) reads the shim's own run, which only says the dispatch worked. With the switch on, D1 makes it read the central `Run BIDS Validation` check run. This makes the gate stricter (it now reads the validator's verdict); the owner is told at release.
- D1 and M1 both change `ensureRepoToSpec` and its five callers: D1 first, then M1.
- H1: PR #3035 is retargeted from `dev` to the epic before it merges. Before the release PR, the lead runs the staging check of ADR 0173's purge (warm the gate key on the staging data host, unpublish, expect 404); if it fails, the TTL is cut before production.
- C2 closes by verification: the `compute_jobs` column guard (#3045, `FROZEN = 83`) and the stamp-table merge (migration 0197, ADR 0177) are already on `dev`. C3 (dropping the merged tables, #3038 part 2) moves to 0.10.76.
- #2975: PR #3035 (the owner's, already open) is the step; it gets its own review and merges into the epic.
- #3038: an outline step for the lead. The column-count guard test on `compute_jobs` is a card now; merging the stamp tables and dropping the Tapis tables wait for a lead ruling written into the card at checkpoint C1.
- #2292: diagnosis first (a read of the public catalog and the conversion host's log the owner pastes); the fix card follows only if the cause is in code.
- #1379, #1122, #1545: owner steps on the processing host (O3, O4, O5); no code.
- nemar-process #178 merges after #188, as the first release chain after b5 asks; both by `gh pr merge --squash`.
- Duplicates: nemar-process #31 and #168 are one flake (Docker OOM recorded as exit 13); #27 and #39 are one flake (grandchild pid file). One card each closes both.

## Steps

| ID | Issue | Repo | Tier | Depends on | Hot files |
|---|---|---|---|---|---|
| D1 | #3073 webhook dispatches the central checks | nemar-cli | hard | H1 | backend/src/routes/webhooks/github.ts, backend/src/services/github.ts, wrangler-sccn.toml [vars], ADR |
| D2 | #3073 central side: concurrency groups, staging cleanup | nemarDatasets/.github | implement | D1 | .github/workflows/run-pr-merge.yml, sync scripts |
| H1 | #2975 data-plane gate cache (PR #3035) | nemar-cli | review only | | data route |
| H2 | #3049 410 too_large_in_git | nemar-cli | implement | H1 | data route |
| Z1 | #1803 requeue on source-commit drift | nemar-cli | implement | | scripts/zarr/zarr_queue.py |
| Z2 | #2292 nm000411 diagnosis | nemar-cli | lead | | none (read) |
| M1 | #3098 mirror ruleset with a red BIDS check | nemar-cli | implement | D1, H1 | backend/src/services/publication-orchestrator.ts, ensureRepoToSpec |
| M2 | #3094 finalize blames prepare for keys upstream never published | nemar-cli | hard | | import finalize, content-recovery |
| M3 | #3079 identifier screen: lowercase run-together names | nemar-cli | hard | | shared identifier rules, EEGLAB reader |
| M4 | #3071 unverifiable mirror FIF: publish with an unchecked attestation | nemar-cli | hard | M2, H1 | import prepare refusal, import status |
| M5 | #3069 scrub bound input on onboard-openneuro | nemar-cli + .github | implement | | onboard-openneuro.yml, import CLI |
| M6 | #3068 held queue: mirror license is upstream's | nemar-cli | implement | | import held listing, license lineage |
| M7 | #3067 quarantine recovery re-checks not_found_dataset | nemar-cli | hard | | backend/src/services/auto-import.ts, openneuro-discovery.ts |
| M8 | #3029 annotations-budget refusal copy | nemar-cli | implement | M6 | shared/upstream-ack.ts |
| S1 | #3030 reader version bumps | nemar-cli | implement | M3 | shared/readers/* version lines |
| S2 | #3031 content-recovery error to stderr | nemar-cli | implement | | src/commands/admin.ts |
| S3 | #3048 heartbeats late between daily pulls | nemar-cli | implement | | backend/src/services/heartbeat-check.ts |
| F1 | #3007 identifier-screen concurrency flake | nemar-cli | implement | M3 | test/identifier-screen-ci.test.ts |
| F2 | #3019 publication-review D1 timeout flake | nemar-cli | implement | | backend/test (that file) |
| F3 | #3032 scrub verify 240 s budget flake | nemar-cli | implement | | test/scrub/s3/* |
| F4 | #3066 derivative-relocate lease flake | nemar-cli | implement | | backend/test/compute-derivative-relocate.test.ts |
| C1 | #2775 observer settle pass under 1,000 D1 queries | nemar-cli | hard | | compute observer, compute-tenant-sweep.ts |
| C2 | #3038 compute_jobs column guard: closed by verification | nemar-cli | done | | backend/test only |
| C3 | #3038 part 2, drop merged tables (0.10.76) | nemar-cli | dropped | | |
| P1 | nemar-process #188 (with #182, #186) review and merge | nemar-process | review only | | |
| P2 | nemar-process #178 eegprep pin | nemar-process | review only | P1 | |
| P3 | nemar-process #187 recipes job duration | nemar-process | implement | P1 | .github/workflows/ci.yml, test split |
| P4 | nemar-process #31 and #168 Docker OOM exit 13 | nemar-process | hard | | launcher docker backend, e2e test |
| P5 | nemar-process #27, #39, #157 pid-file races | nemar-process | implement | | tests/runner/* |
| P6 | nemar-process #120 floor SIGTERM timeout | nemar-process | implement | | tests/recipes/test_cli.py, floor signal handling |
| P7 | docs#178 and website#657, derivative store pages | docs, website | review only | P1 | |
| K1 | contributor PR #3074 (#2952) review, fixes, merge | nemar-cli | review only | | src validate |
| K2 | contributor PR #3096 (#2920) review, merge | nemar-cli | review only | A1 | shared/license-lineage.ts |
| K3 | contributor PR #3081 (#3060) review, fixes, merge | nemar-cli | review only | K2 | shared/license-lineage.ts |
| A1 | ADR 0139 amendment (InC/1.0, OSF ProjectComponent) | nemar-cli | lead | | .context/decisions |
| X1 | brief for the owner: NEMAR as EEGDash's query backend, cost and changes | none | lead | | |
| GATE | seam review, epic to dev | nemar-cli | lead | all nemar-cli code steps | |
| REL | release PR dev to main | nemar-cli | lead | GATE | |
| POST | close milestone issues after release; carry-overs | all | lead | REL | |

Carry-overs from the 0.10.74 board, owned by the lead under POST: #2776 (three clear daily ticks), #2869 (PR #3065 review and merge), the website events follow-ups (nemar-observability#130, nemar-umami#9).

Slots run the steps; shared files serialize through Depends on; no named waves.
ADR numbers are not pre-assigned (lead ruling of 2026-12-12, superseding the earlier list): each new ADR takes the next free number on the epic when its PR opens and renumbers if another lands first; `test/adr-index.unit.test.ts` forbids gaps. Existing ADRs edited in place (ADR 0139 by A1, ADR 0159 and ADR 0157 parts by M4's new ADR) keep theirs.
Appends to `test/unit-pure-timings.json` from several cards conflict at the file's end; the manager resolves them at merge.

## Owner steps

- O1: set the nemarDatasets Actions budget (stopgap, today), then rerun the blocked validations of #3073 (nm001442, nm000994, nm001130, nm001287, nm000610).
- O2: after 0.10.75 is live and `CENTRAL_CHECK_DISPATCH` is on in production, approve the sweep that removes the three shims from every dataset repository (dry run listed first).
- O3: #1379, run the owner-signed Hallu self-deploy once on the node.
- O4: #1122, the remaining Hallu cutover follow-ons.
- O5: #1545, confirm biosigio on the host, then requeue nm000110 and run the collapsed-store sweep.
- O6: delete the old webhook token backup on Hallu (`/mnt/local/zarr-state/.zarr-secrets.env.bak-20261211`).
- O7: review and send the OpenNeuro message draft (`/Volumes/S1/nemar-work/openneuro-communique/draft.md`).
- O8: approve the epic-to-dev merge and the release PR.

## Questions

- Q1 (#3098): answered 2026-12-12 (see Owner decisions).
- Q2: answered 2026-12-12: an upstream re-pull is the import, exempt from BIDS; the NEMAR App's ruleset bypass carries it (M1 adds a guard).
- Q3 (#3071, card M4): answered 2026-12-12: "We publish with the attestation that it is not checked or scrubbed; we need to be able to check almost every file." M4 becomes an outline the lead rewrites (amends ADR 0159 for mirrors); a coverage issue measures unchecked files by reason.
- Q4: answered 2026-12-12: post the replies. #3083 to #3086 get a hold note, not a closure, until the owner decides the EEGDash direction after brief X1.

## Checkpoints

- C1: when D1, M2, M7 and C1 are merged (the hard cards): advisor pass on the epic head.
- C2: GATE.

## Gates

Per card: typecheck, lint, the card's named tests, and the revert check; nemar-process: ruff, ty and the named pytest selection.
A new pure test file needs a row in `test/unit-pure-timings.json` (shared, append only).
At GATE: the full CI on the epic PR, and a `pr-review-toolkit` seam review.

## Budget

Agents today 60 (owner raised it to 60 on 2026-12-08; the approval of this plan keeps it); advisor consults 4.

## Merge authority

The manager merges every step PR into `feature/epic-0.10.75` (or nemar-process `dev`, docs `main`, website `staging`) once its own review gate passes.
The owner approves the epic merge into `dev` and the release PR into `main`.
