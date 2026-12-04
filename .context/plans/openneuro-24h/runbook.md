# Runbook: openneuro-24h manager

Board helper: `python3 /Users/yahya/.claude/plugins/cache/research-skills/project/0.15.2/skills/manager-loop/scripts/manager_board.py` (below: `mb`).
Board: `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-openneuro-24h/.context/plans/openneuro-24h/board.md`.
Repo: nemarOrg/nemar-cli; gh account `neuromechanist` (switch back if it flips to nemarAdmin, which is read-only).

## What to read
Every tick: `mb status <board>` and the events it points to. First tick of a session: this runbook, `queue.md`, `checkpoints.md`, `risks.md`, once. Never the whole log.

## The tick
The skill's tick (project:manager-loop, "The tick"), with these project rules:

1. Dispatch: the Agent tool, `run_in_background: true`, model from the Parity tier (implement = Opus medium, hard = Opus high), the card file's full text verbatim after `cards/README.md`, plus live facts: epic branch head (`git -C /Users/yahya/Documents/git/nemar/nemar-cli rev-parse origin/feature/issue-2713-epic-openneuro-24h`), merged steps and their PRs, open PRs touching the same files (from queue.md Collisions). Name agents `impl-<ID>`.
2. Reviews: `project:pr-review-toolkit` with Opus medium reviewers; lenses `code` always, `tests` when tests change, `errors` for P1, P2, P3, `types` when exported types change; a panel of 2 for diffs over 50 lines, one otherwise. Round 2 only on the fix diff, only if round 1 was substantial. Findings outcomes: fixed, rejected with reason, or an issue for code the PR did not touch.
3. CI on phase PRs: phase PRs into the epic branch are judged on local gates (typecheck, Biome on touched files, the pure tier, the card's targeted tests) run by the manager on the PR head in a scratch worktree, plus `gh pr checks N` for whatever CI does run; the live tier runs only at epic to dev (memory: CI gate for epic phase PRs).
4. Merge: squash, `gh pr merge N --squash` (the repository deletes the head branch on merge). Then remove the step's worktree: if `.git` is an annex symlink, replace it with a gitdir file first, then `git worktree remove --force <literal absolute path>`, delete the local branch, `git worktree prune`.
5. Before merging P1, P2, P3 or P4: check the reserved ADR and migration numbers are still free on `origin/dev`; if not, the worker renumbers.
6. Website PRs (P5b) merge into `staging` by the manager; issues there do not auto-close, so close #2718 by hand only after P5a is also merged. nemar-observability PRs (P5a) are the owner's merge: ask with the exact command.

## Events
- Report: verify by observation (skill), then review.
- Owner answer: act, `decide --by owner`, close the question.
- Silent worker: implementer at 45 minutes without commits or messages, reviewer at 20: nudge once, then redispatch with an inventory.
- Two failed fix attempts or twice the timebox: advisor consult (Opus xhigh, read-only brief per the skill's escalation reference).
- A finding that touches data integrity, approval exactly-once, authorization or identifier policy: the lead decides, recorded with `decide`.

## Release (step REL, the owner's)
When every other step is done:
1. Seam review of the epic branch against dev (`project:pr-review-toolkit`, lens `seam`, mode `epic`), two rounds at most.
1b. Renumber the epic's ADRs to the program's numbers (P1 0156, P2 0157, P3 0158, F1 0159; program lead, 2026-12-03) in one commit on the epic branch, updating every citation and the index, and rerun `test/adr-index.unit.test.ts`; recheck migration numbers the same way.
2. [x] Done: nemarDatasets/.github#174 (the per-dataset concurrency group) is merged and the live org copy was verified against the authoring copy. As it was: open the nemarDatasets/.github PR that carries P3's `onboard-openneuro.yml` and ask the owner to merge it FIRST: it is safe with the current Worker, and the live parity test (`test/dataset-workflow-parity.test.ts`) fails the epic PR until the org copy matches. Then open the epic PR into `dev` (regular merge, not squash) and ask the owner to run `gh pr merge <N> --merge -R nemarOrg/nemar-cli` after CI is green.
2b. Since 2026-12-03 the program lead (the triage session) merges the epic into dev and runs the release (0.10.72 for Release A): send it the epic-to-dev PR when it is open, seam-reviewed and green, and the nemarDatasets/.github PR number.
3. After it merges and dev CI is green: the release PR `dev` to `main` gets its own full-diff review (memory: release PR needs its own review). Ask the owner for the go; the owner merges.
4. The pace brake: confirm `AUTO_IMPORT_MIN_INTERVAL_MIN` is absent from the deployed `[vars]` (P3 removes it).
4b. After deploy, mirrors screened before P2 carry no BIDS photograph count and stay held as `photo-or-face`: ask the owner to run a paced re-screen of the held OpenNeuro mirrors (`nemar admin dataset publish screen-batch` on the held list), then watch them release.
   A batch's screen is the request's one re-screen (ADR 0157): a mirror it leaves short on time or on unread recordings is held at once as `no-rule` (`screen_incomplete: time, re-screened` or similar in `nemar admin import held`), with no further re-screen. For those, ask the owner to run the paced batch again later for just those ids; anything still held after that goes to the held-imports agent.
5. After deploy, read-only checks: `/health` version, `nemar admin import coverage --json`, `nemar admin import metrics`, the observability section.
   Then ask the owner to run the availability sweep over every mirror, which fills the new `dataset_availability` table from each committed report (the daily cron does one pass of 50 a day, about two weeks for the fleet): `nemar admin fleet sweep availability --all --summaries`.
   Each call runs 8 passes of 50 in one Worker invocation (bounded by its D1 allowance, `AVAILABILITY_SUMMARY_PASSES_MAX`), and the command calls again until none is left: about 650 mirrors take 2 calls, the whole stamped fleet 2 to 3; it writes D1 only and exits 1 if any report could not be read (run it again later for those).
   Then ask the owner to set any pace brake off and watch the first 24 hours (a tick every 60 minutes reads coverage, held and metrics, and posts one summary to #2713 at the end).

## Never
The skill's Never list, plus: run production writes (the owner's, or the held-import release agent's under its own brief); touch the re-pull, compute or vector visibility switches; change `package.json` version; merge dev or main; merge nemar-observability or nemarDatasets/.github.

## Deployed dataset workflows (program rule, 2026-12-04)

A change to a workflow deployed in nemarDatasets/.github never merges alone: `test/dataset-workflow-parity.test.ts` compares every nemar-cli PR's authoring copy with the live org copy, so an org merge turns every PR whose base lacks the change red.
Tell the program lead before any nemarDatasets/.github merge; the program lead merges it together with the nemar-cli authoring-copy PR into `dev`, in one window.
