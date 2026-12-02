# Quick-wins manager loop, December 2026

Status: DRAFT, awaiting owner approval.
Source: the read-only triage of 2026-11-15 (`~/Desktop/nemar-cli-issue-triage.md` and `.csv`), refreshed 2026-12-02.
Scope chosen by the owner on 2026-12-02: every still-open "bounded quick-win" (104) and "closure or consolidation" (12) issue, plus the open non-draft PRs #2173, #2231 and #2210.
Out of scope: the triage's other categories (time-sensitive investigation, long horizon, reconcile, Bruno), the 91 issues opened since the triage, and draft PRs.

## 0. How the manager uses this plan

### Start prompt

```text
You are the manager of nemar-cli quick-wins-2026-12.
Run one tick of the runbook in section 0 of /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/plan.md, exactly as written, using the project:manager-loop skill.
The state is the board beside it: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/board.md.
Your manager id is mba-claude-opus, the same on every tick.
Do not write product code.
Do not change the plan, a card, a gate, the parity, or a budget limit.
When the runbook says to stop or to ask, or does not cover what you see, record it on the board, ask the owner with a structured question, and stop that thread of work.
```

Run on Claude Code as `/loop <start prompt>` with no interval.
Pacing: 30 minutes while workers run, 60 while everything waits on people.

### Runbook

The tick is the skill's tick (`project:manager-loop`, "The tick"), with these project rules.

- **Board helper:** `python3 /Users/yahya/.claude/plugins/cache/research-skills/project/0.15.1/skills/manager-loop/scripts/manager_board.py`.
- **Board commits** go on branch `chore/quick-wins-manager-loop` in the worktree above; push only at checkpoints, with `[skip ci]`.
- **Dispatch:** the Agent tool, `run_in_background: true`, model from Parity, name `impl-<step>`.
  Before dispatch the manager runs `git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin` and creates the worktree: `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <card Worktree> -b <card Branch> origin/dev` (verify cards: `worktree add --detach <Worktree> origin/dev`; A4/A5: `worktree add --detach <Worktree> origin/dev`, then inside it `gh pr checkout <n>`, which adds the fork remote; the worker pushes to the PR's head ref as its card says).
  The prompt is `cards/README.md`, then the card verbatim, then live facts: the origin/dev tip, and the open PRs whose files overlap the card's Scope.
  Every brief includes the README's no-production-commands rule.
- **Verify cards (A1 to A3):** no PR. The manager reads the evidence file and, for each `fixed` verdict, reruns the decisive command itself and quotes the result; only then it closes the issue with a comment quoting the evidence (PR, commit, command, result). `superseded` closes as not planned with the successor named; a duplicate (for example #2136 for #2127, #1620 for #1843) closes pointing at the kept issue, which the owner authorized. `partly fixed` and `not fixed` stay open with one comment saying what remains. The step is `done` when its issues are handled (no PR, no Review).
- **A fix report saying an issue is already fixed on dev:** the manager reruns the worker's non-reproduction on origin/dev itself, then closes the issue the same way.
- **Closure wording:** an issue closed by a merged step PR or by verification says "Fixed on dev in PR #X (commit Y); ships to production in the next release." when the fix is not yet in `main`. Every such issue number is appended to `evidence/closed-on-dev.md`, which the CP3 seam review and the owner's release review read.
- **Stop report:** set the step `blocked`, `ask` the owner (or the lead for a design question) with the worker's quoted reason; do not redispatch until answered.
- **Lead notes:** a closed issue found at dispatch, or a scope note, goes in the board log with `log`, never into a card. A step whose issues are all closed is set `dropped`.
- **Checkpoint due:** dispatch the lead tier (Opus xhigh) with the checkpoint's "Lead reads" and "Lead produces" cells; the lead writes the cards in `cards/` (regenerating with `gen/render.py`) and commits them; then the manager sets the completed outline steps `todo`.
- **D16:** after review converges, consult the advisor on the EZID effect before merging.
- **Review:** `project:pr-review-toolkit` with Opus medium reviewers (owner, 2026-12-02; was Sonnet); lenses per its "Select Lenses"; one reviewer for docs-only or under 50 changed lines, a panel of two otherwise. At most two rounds. Fixes go to the same implementer with SendMessage when alive.
- **Advisor (Opus xhigh)** before fixing any finding on authorization, data integrity, S3 access paths, credentials, anonymity, DOIs, or concurrency; and before D23 starts.
- **CI:** `gh pr checks <n>` run standalone (never piped); green on the final head for every check. A live-tier test that fails only because the dev Worker lacks the PR's backend change is a card violation (cards require probe-and-skip): send it back. A PR that reports no checks passes this line only if its diff touches no path any workflow reads (compare with the workflows' path filters) and the manager logs that. Never wait in the foreground longer than 10 minutes; schedule the next tick instead.
- **Budget:** `spend <board> "Agents today"` for every agent: implementer, each reviewer, delta reviewer, fix dispatch, lead and advisor; `spend <board> "Advisor consults"` too for an advisor.
- **Green means the Tests workflow ran:** before merging, `gh pr checks <n>` must list the Tests jobs (lint, unit-pure shards, integration-dev shards) as pass; a list holding only `publish` or `changes` means Tests has not started, which is pending, not green.
- **Merge:** `gh pr merge <n> --squash` as `neuromechanist` (`gh auth switch -u neuromechanist` if another account is active). Before merging, check `mergeable` is MERGEABLE.
- **After merge:** set the step `done`, then `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree remove --force <worktree>`, `git worktree prune`, and `git -C /Users/yahya/Documents/git/nemar/nemar-cli branch -D <Branch>`. If remove fails because `.git` in the worktree became a symlink (git-annex), restore it as a `gitdir:` file first (`.memory/annex-worktree-git-symlink.md`). Close any issue the PR fixed that GitHub did not auto-close (dev is not the default branch, so `Fixes #N` does not close: the manager closes each with a comment naming the PR).
- **Disk:** `df -h ~` before each dispatch; under 30 GiB free, dispatch nothing and ask.
- **First tick:** also run `gh issue view` on every issue of the next three ready steps; a closed issue is dropped from its card's scope by a lead note, and a step whose issues are all closed is set `dropped` with a log line.

### Precedence

The owner's later instructions override this plan and are logged with `decide`.
The repository's `AGENTS.md` overrides this plan; no exceptions are claimed.

### Merge authority

The manager may merge, after the merge gate:

- every step PR from this plan into `dev`;
- the outside PRs #2173 and #2231 (Bru) into `dev`.

The manager never merges #2210 (the owner's, see Q1), `dev` into `main`, any release PR, any PR in another repository, or anything with a deploy step of its own.
It never runs a release, deploy, migration apply, or a production or staging command.

### Questions that may take a default

None.

### Routing

Lead and advisor: Opus xhigh. No frontier trigger: Fable only when the owner asks.

## 1. Goal

Close or fix the 116 still-open quick-win and closure issues of the 2026-11-15 triage, each with observed evidence, in small reviewed PRs into `dev`, without touching the owner's switches, live datasets, or production.

## 2. Lanes and steps

Steps are bundles of related issues, one PR each (after the pack review, unrelated halves were split into their own steps: D5/D5b, D9/D9c, D22/D22b).
The full list, with issues, tier, dependencies and timeboxes, is the board's Steps table; each step's card is `cards/<ID>.md`.

| Lane | Steps | What |
| --- | --- | --- |
| A | A1 to A6 | Verify-and-close (16 issues) and the three open PRs |
| B | B1 to B12 | CI and test reliability (B8 held) |
| C | C1 to C10 | CLI client (19 issues; C9 and C10 are outlines) |
| D | D1 to D24 | Backend API (40 issues) |
| E | E1 to E10 | Pipeline, scrub and CI scripts (10 issues) |
| F | F1 to F7 | Compute small API (16 issues; outlines until CP2) |
| H | H1 to H11, plus A6, B8, D9b, D13, D22c, D23, D24b | Held for the owner or a decision: not dispatched |

The acceptance gate of every fix card is the same shape, set before any result: scope check, a test per fix that fails on `origin/dev` (revert check) and passes on the branch, targeted `bun test` or `uv run pytest`, `bun run typecheck`, `bun run lint`, and Biome on changed files.

### Held steps (why each waits on the owner)

| Step | Issues | Why |
| --- | --- | --- |
| H1 | #520 | new public API shape the website consumes |
| H2 | #427 | product decision on what counts as a duplicate |
| H3 | #1075 | changes nemarDatasets/.github, which runs on every dataset repo |
| H4 | #1451, #1453 | nemarDatasets/.github change, fleet-wide |
| H5 | #1357 | Cloudflare zone and website settings |
| H7 | #1967 | new mail and cron, recipients are the owner's choice |
| H8 | #949 | catalog semantics visible on the website |
| H9 | #1261 | DOI metadata on minted EZID DOIs, backfill decision |
| H10 | #1032 | website admin portal contract |
| H11 | #1476 | overlaps `nemar admin docs` |
| B8 | #1045 | the issue is about inline JavaScript in nemarDatasets/.github |
| D9b | #1717 | Q2: private ranges in dev or private-network deployments |
| D13 | #1247 | producer or schema, per field; metadata.json is a public contract (website, EEGDash) |
| D22c | #632 | changes when the coverage cron escalates (alerting policy) |
| D23 | #583 | not a quick win: redirects cannot fall back, ADR 0065 anonymous deposits |
| D24b | #1138 | an unattended production cron firing central workflows in the shared org |
| D10 | #1441 | outline: the source-facet enum choice (Q3) |

## 3. Budget and capacity

Implementer slots: Opus medium by default, Opus xhigh for worker-hard cards (owner, 2026-12-02; was Sonnet xhigh).
Per step: 1 implementer, 1 or 2 reviewers, 1 delta reviewer when round 1 was substantial, about 1 fix dispatch: 4 to 5 agents.
Agents today: 40, so about 8 steps a day; the 55 dispatchable steps take about 7 working days.
Advisor consults: 6 for the whole plan.

## 4. Checkpoints

See `checkpoints.md`.

## 5. Risks

See `risks.md`.

## Appendix: pack review dispositions

Executability review (Sonnet) and design review (Opus), 2026-12-02. Every finding was accepted; none rejected.

- Biome gate failed on diffs without .ts/.json: now `xargs -r ... --no-errors-on-unmatched` with `--diff-filter=d`.
- B5/B6 passed vacuously (live-tier files skip locally): B5 gets a named unit test file; B6 rewritten to #1427's own design, push-to-dev trigger, literal grep gates.
- B8 targeted a file outside this repository: held; B11 now depends on B7.
- C1/C2 named nonexistent test files: "create exactly" a named file.
- D15 offered a non-terminating server as gate: test-only gate.
- Migration collisions (D3, D10): D10 depends on D3; cards recheck the number before the final push; risk added.
- shared/openapi.json: D4 after D2; queue rule for regeneration conflicts.
- Vague scopes: C3, C4, D3, D14, D15, D18, D19 now name files; C3 after C2, D18 after D17.
- Missing runbook handlers (checkpoint, stop report, lead notes): added; CP1 trigger excludes A6.
- D23 advisor-before-dispatch: D23 held instead.
- Dispatch recipe: fetch first, branch delete command, fork push, annex symlink repair.
- Verify gates: literal greps for `## #N` and `Verdict:` lines.
- Budget: every agent spends.
- Outside PR bodies: append a maintainer section only.
- D18 contradicted #1474 and ADR 0065 (no server guard): now a CLI confirmation.
- D16 decided by prefix validity: now by stage 1d `unresolved`, advisor before merge (EZID).
- D22 bundled four changes and changed the public bundle: split into D22 (refactor) and D22b (#631, #627 as a log line); #632 held.
- D24: wrong repository and per-dispatch poll: batch query on nemarDatasets/.github; #1138 held.
- D13: decision belongs to the lead or owner: held.
- D6 cap: 5 default, 10 max, cursor as in vectorize/reindex-all.
- D5 bundled unrelated halves and named the wrong file: split, notices.ts, 2000 to 2100.
- C4 removed user-visible flags: positional options keep every flag.
- D9: #1717 needs Q2; TEST-NET stays public; #1712 released as D9c (keying confirmed in its comments).
- `gh issue view --comments` prints nothing here (measured): cards use `--json`.
- Merge gate deadlock on live-tier tests: cards require probe-and-skip; "no checks" case defined.
- Closures: manager reruns the decisive command; wording says "ships in the next release"; `evidence/closed-on-dev.md`.
- D19 names the existing helpers; D3 names all write sites and SQLite trim semantics; D12 and C3 #1322 report-only without evidence.
