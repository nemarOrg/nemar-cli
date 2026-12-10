# Runbook: the cf-cost manager

The tick is the skill's tick (`project:manager-loop`, "The tick"), with the rules below.
Where this file and the skill disagree, this file wins for this plan; where this file and `AGENTS.md` disagree, `AGENTS.md` wins.

## Paths and tools

| What | Where or how |
| --- | --- |
| Board helper | `python3 /Users/yahya/.remi/p/dayjob/claude/plugins/cache/research-skills/project/0.15.1/skills/manager-loop/scripts/manager_board.py` (called `B` below) |
| Board | `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/board.md` |
| Plan worktree and branch | `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost`, branch `plan/cf-cost` (draft pull request #2637) |
| Primary checkout (never edit) | `/Users/yahya/Documents/git/nemar/nemar-cli` |
| The other loop's board (read only) | `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/quick-wins-loop/.context/plans/quick-wins-2026-12/board.md` |
| Evidence | `.context/cf-cost/evidence/` in the plan worktree: aggregates only, never raw logs, IP addresses or credentials |
| Dispatch | the Agent tool, `run_in_background: true`, model from Parity for the card's tier, name `impl-<step>` (lead steps `lead-<step>`) |
| Continue a worker | SendMessage to its agent id (board Agents table) |
| Ask the owner | AskUserQuestion (up to four questions, one marked recommended), after `B ask` |
| Notify the owner | PushNotification, at most once per event class per day |
| Wake | ScheduleWakeup: 1800 s while workers run, 3600 s while waiting on people; `stop: true` when the board is `done` or `paused` |
| Wait on CI | Monitor with a limit, or `gh pr checks <n>` run standalone and never piped; never wait in the foreground longer than 10 minutes |

## What to read

Every tick: `B status <board>` and the events it points to.
The first tick of a session: also this runbook, `queue.md`, `checkpoints.md` and `risks.md`, once.
Never the whole log or large evidence files.

## First tick of a session

1. `date`, then `B tick <board> --manager mba-claude-opus-cfcost --state running --next 30m`.
2. Reconcile per the skill (pull requests and worktrees are right; the board is corrected and logged).
3. `grep -q '^### Pack review dispositions' /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/plan.md`; if it fails, stop: ask the owner, dispatch nothing.
4. While S1R is not `done`: notify the owner once, "no release of nemar-cli may ship before S1R is on dev (the deploy would reset the 20% dashboard sampling to 100%)", and keep S1R first in every dispatch.

## Each tick, in order

1. `date`; `B tick <board> --manager mba-claude-opus-cfcost`.
2. `B status <board>`.
3. **Cross-loop check.** `grep -E '^\| B1[12] ' <the other loop's board>`.
   While B11 or B12 is `active` or `review`, dispatch nothing new from this plan and log it once per tick; in-flight workers continue.
   When B11 or B12 merges, every open pull request of this plan merges `origin/dev` (S3 and S5 through the epic branch, which merges `origin/dev`) and reruns its gates before its next merge.
4. Collect events: worker reports, this plan's pull requests and their checks, owner answers (board and session), read dates due.
5. Handle events in the skill's order, with the handlers below.
6. Fill free slots from `status`'s dispatch plan, with the dispatch recipe below.
7. Contribute (the skill's closed checklist).
8. Ask the owner if an event needs it.
9. `B log` one line per event; commit the board and log on `plan/cf-cost` with a message under 50 characters (`docs: cf-cost board, <what>`), never `[skip ci]` (the plan's pull request is squash-merged at the end, and the marker would land on `dev`); push only at checkpoints; `B tick <board> --next 30m` or `--next 60m`; ScheduleWakeup.
   While L1, L1a or L2 is `active`, run no git command in the plan worktree: write the board through the helper only, and commit their files and the board after they report (L1a and L2 do not commit their own files).

## Dispatch recipe

1. `df -h ~`: under 30 GiB free, dispatch nothing and ask.
2. `git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin`.
3. The card's worktree:
   - a step with Base `dev` and a new branch (S1, S1R, S1E, S2, S2C): `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <Worktree> -b <Branch> origin/dev`;
   - a phase step (S3, S5): `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <Worktree> -b <Branch> origin/feature/issue-2635-epic-path-index`, with the branch name L1 wrote on the card;
   - S6: no new worktree or branch; it works in `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost-epic`, which L1 created;
   - a read-only step (S4, S7, S8): `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add --detach <Worktree> origin/dev`;
   - a step on the plan (L1, L1a, L2): no new worktree (L1 creates the epic's); first commit the board, the log and any evidence in the plan worktree. L1a and L2 run in `claude-worker` slots as worker-hard (the same Opus xhigh model as the lead slot).
4. `B card <card>`; it must pass.
5. Spend: `B spend <board> "Agents today"` for this agent. Every other agent spends too: each reviewer, the delta reviewer, each fix dispatch, each lead and advisor (advisors also `B spend <board> "Advisor consults"`). At the limit, stop dispatching and ask.
6. Send: `cards/README.md`, then the card verbatim, then live facts copied from the board and the world now: the `origin/dev` tip (and the epic branch tip for S3 and S5); open pull requests whose files overlap the card's Scope (`gh pr list -R nemarOrg/nemar-cli --state open --json number,files`); for L1, Q3's answer; for L2, the path of S4's findings; for S2, the path of S4's findings; for S7, S6's merge commit.
7. `B set <board> Steps <ID> State=active Slot=<slot> Started=<now>`, and add the Agents row.

## Event handlers

### A report arrives

Verify by observation (the skill's five checks, in order), then start the review while CI runs.
Read-only steps (S4, S7, S8) have no pull request: check that the evidence file exists, that every number in it is labeled measured or computed, that the request counts stayed inside the card's budget, and that it holds no IP address and no credential (`grep -E '\b([0-9]{1,3}\.){3}[0-9]{1,3}\b' <file>` and `grep -n -i -E 'authorization|bearer|cookie|x-amz-signature|x-amz-credential' <file>` both print nothing); then commit it on `plan/cf-cost` and set the step `done` (no Review for a step with no PR).

### Review

`project:pr-review-toolkit` with Sonnet xhigh reviewers; lenses per its "Select Lenses" (`code` always, plus `tests`, `errors`, `comments` or `types` when the diff touches them); one reviewer for docs-only or under 50 changed lines, a panel of two otherwise; at most two rounds.
Fixes go to the same implementer with SendMessage when it is alive.
Before fixing any finding on the visibility gate, a cache key's scope, ETag freshness, or a secret in a logged path: one advisor consult, per `references/escalation.md`.
Record the review where it survives: the findings and their outcomes as one comment on the pull request (`.rules/git.md`).

### S1R merged

`B decide "S1R on dev: a release is now safe for the sampling rate" --by manager`; notify the owner that a release may ship and that O1 is theirs.

### S2 converges (ADR)

1. One advisor consult: a design review of the ADR against plan section 2.2 (I1 to I16, the alternatives, the receipts, the S2C rule), read-only, in the escalation brief format.
2. Every advisor finding goes to the S2 worker in one fix round, except those the advisor grades `note`. A finding the S2 worker contests is not fixed; it is listed in Q3's text for the owner.
3. Then ask Q3: "Accept ADR (number, path-index design) as written? Contested findings: (list or none)." Options: "Accept (Recommended) / Accept with the changes I name / Reject and keep the scan". Default none.
4. Q3 is asked in one batch with D1, D2 and Q3' (plan section 4, exact text). "Approve": the S2 worker records the approval and the D1, D2 answers in the ADR, keeps Status `proposed`, pushes, and the manager merges after checks are green.
   "Approve with changes": the S2 worker applies exactly the changes named, in one more round, then as above.
   The ADR becomes `accepted` later, in S6, S2C or S11 (card S2, decision 1).

### L1 reports (after O7)

Gate passed: set S11 `dropped` (dropped-dependency rule). Gate failed: set S3, S5, S6, S7 and O4 `dropped`; S11 is dispatched if S2C has merged (with O7's numbers and L1's note as live facts), else S2C's item 11 applies and S11 is dropped.
   "Reject": set S2C, S3, S5, S6, S7, O4 and O5 `dropped` (dropped-dependency rule below), log it, and ask the lead for a closing note on #2635.

### A step is dropped

For every step whose Depends lists it, `B set <board> Steps <ID> Depends=<the list without it>` (`-` when empty), and log each change.

### Owner steps

When an owner step's dependencies are all `done`, move it from `blocked` to `owner`, notify the owner with the card's path and first line, and keep working on other steps.
O1 and O4: the notification says the release also carries every other change on `dev` since the last release.
O0 is `done` (2026-12-02). Had it been skipped, it would be set `dropped`.

### Releases and read dates (O1, O2, O4, O5)

1. When the owner reports a release (O1 or O4): `B decide "<version> deployed <UTC time>" --by owner`; set the step `done`.
2. O2's read date: the release that carries both S1 and S1E (check with `git -C /Users/yahya/Documents/git/nemar/nemar-cli merge-base --is-ancestor <S1E merge commit> origin/main`; if O1 did not carry them, the next release that does) has a deploy date D; the read date is D plus 3 days at 06:00 UTC. O5's read date: O4's deploy date plus 3 days at 06:00 UTC.
3. Set the reading step's Next to `read on <date>`, and ask Q5 (O2) or Q6 (O5) only on or after that date, with the card's exact list.
4. Record the answer with `decide`; compute the gate from the recorded numbers and log pass or fail with the arithmetic.
   Pass: post the closing comment on the issue (#2634 for O2, #2635 for O5) quoting the numbers and the PRs, and close it.
   Fail: advisor consult with the numbers; nothing is closed.
5. O2's revisit trigger (risk R7): compute the bytes billed per kept invocation (after-days GB divided by requests times 0.2) and project a 53.5M-request day at 0.2; above 25 GB, ask Q8: "Logs would take (projection) GB on a 53.5M-request day. Keep 0.2, lower the rate, or turn invocation logs off with one compact line per request?" Options: "Lower to 0.1 (Recommended) / Turn invocation logs off with a compact line / Keep 0.2". Default none.

### S4 done

Post `evidence/S4-findings.md` verbatim as one comment on #2636 (`gh issue comment 2636 -R nemarOrg/nemar-cli --body-file <file>`).
L2 and S2 become ready.
If S4 proposed an issue for a code fix, L2 decides.

### S8 done

Post `evidence/S8-workers-ai.md` verbatim as one comment on #2638; O6 becomes `owner`; ask Q7 with its "Owner reads" list.

### S6 ready (checks green and seam review converged)

Run `project:pr-review-toolkit` with lens `seam` over the epic before asking.
Then ask Q4: "Approve merging the path-index epic into dev? Full CI is green on (head); the seam review is in the PR." Options: "Approve (Recommended) / Hold". Default none.
On approve: `gh pr merge <n> --merge` (a merge commit, never `--admin`), confirm by state (`gh pr view <n> --json state,mergeCommit`), set S6 `done`, and give S7 the merge commit as a live fact.

### Timeboxes, silence, failures, conflicts

As the skill says: two fix attempts then the advisor; CI failing without the diff: one `gh run rerun <id> --failed`, then an issue with the log; a conflict: the worker merges the base in (never rebase, never force-push); a silent implementer at 45 minutes: one nudge, then redispatch with an inventory.
A conflict in `test/unit-pure-timings.json`: keep both entries in sorted order.

### Merge

The skill's merge gate, plus: `gh pr checks <n>` lists the Tests jobs (`lint`, the `unit-pure` shards, `integration-dev`) as pass; a list with only `changes` or `publish` is pending, not green.
Step and phase pull requests: `gh pr merge <n> --squash`, as `neuromechanist`; S6: `--merge`. Confirm by state.
Before merging into `dev`: `gh run list -R nemarOrg/nemar-cli --workflow auto-bump-dev.yml --branch dev --limit 1 --json status -q '.[0].status'` prints `completed` (either loop's last merge has finished bumping and deploying), and at least 10 minutes have passed since this plan's last merge into `dev`.
After a merge: `B set ... State=done`, remove the worktree (`git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree remove --force <path>`, `git worktree prune`), and delete the local branch.
Pull request bodies say `Refs #N`, never `Fixes #N`: an issue closes only when its production gate passes.

### Checkpoints

As `checkpoints.md` says.
Push `plan/cf-cost` at each checkpoint (no `[skip ci]`).

## Never

Everything in the skill's "Never" list, and:

- Set, change or propose to set a Cloudflare spend limit.
- Change anything in the Cloudflare dashboard, a zone, a WAF or rate-limit rule, or a Worker setting; run `wrangler deploy`, `wrangler secret`, remote D1, or `wrangler tail` (S4's card is the only `tail`, by its worker, bounded).
- Merge a release pull request, the plan's own pull request, or the epic into `dev` without Q4.
- Post anywhere except what plan section 0 authorizes.
- Commit raw logs, IP addresses, or credentials.
- Dispatch a step of this plan that edits `backend/src/middleware/rateLimit.ts` or `backend/src/services/manifest.ts` (the quick-wins loop's D9c, D9b and E9 own them; `queue.md`).
