# G2b handoff: Claude manager to Codex manager (2026-12-04)

Owner decision relayed by the lead on 2026-12-04:
managers run on Codex for the rest of 2026-12-04 and return to Claude at noon 2026-12-05.
The board (`board.md` beside this file) is the state; this file is the narrative a new manager needs on top of it.
Manager id stays `g2-reliability-floor`; the lease was released with `tick --state paused`, so take it with `tick --manager g2-reliability-floor --state running`.
Claude PR reviews: ask the lead through a file (the lead's instruction); reviews never run on Codex.

## Epic

- Epic issue #2804, "Epic: G2b heartbeat ledger (0.10.74)", milestone 0.10.74.
- Epic branch `feature/issue-2804-epic-heartbeat-ledger`, head 92b4a82f ("Merge dev into the G2b epic"; dev at a6eb0432, 0.10.71-dev0: release 0.10.70, MeSH mirror, G8, G1a; a81ee200 was already in).
  The only conflict was the ADR index (kept both sides) and `test/adr-index.unit.test.ts` (took dev's tolerated gaps: 146, 156 to 159).
- Epic worktree: `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/epic-g2b-heartbeat` (clean, at 92b4a82f).
- Board worktree: `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g2-reliability-floor`, branch `chore/g2-reliability-floor-board` (pushed at handoff).
- Plan: `plan-g2b.md`; cards `cards/B1.md` to `cards/B9.md`; preamble `cards/README.md`.
- Known red on the epic head: `test/heartbeat-registry.unit.test.ts` fails 2 tests (MeSH's production trigger `20 5 * * *` has no registry entry).
  G2b merged dev second, so G2b owns it; B2 fixes it (manager decision in the log).
  Every phase PR's CI stays red on those 2 tests until B2 merges and the PR branch is updated by merge (`gh pr update-branch`, never rebase).

## Steps

| Step | State | PR, head | Review | Notes |
|---|---|---|---|---|
| B1 ledger core | merged f464366e | #2806 | r1 panel, r2 delta | migration 0181, ADR 0161 (proposed) |
| B3 #632 error kinds | merged 9b7f4430 | #2815 | r1, r2 delta | QB5 (a) |
| B8 #1967 ticket counts | merged 236f679c | #2814 | r1, r2 delta | QB6 (a); amends ADR 0112 (index row at the seam) |
| B2 wire scheduled() | blocked on the lead (stop condition) | #2843 DRAFT, f9e6b492 | not started | 5 local-green commits; 47 failures in 5 existing tests; see "B2 stop" |
| B5 push endpoint | review (none run yet) | #2842, 2fdc664b | not started | scope inside the card; CI red expected on B2's 2 registry tests and `ci-tier-routing` (timings line); merges after B2 |
| B4 daily check | todo, needs B2 merged | | | worker-hard; index.ts token for B4 NOT yet asked of the lead (one import plus one block after the `runOidcLogoutRetryTick` block); QB1 (a); QB2 open: `backup` stays `wired: false` |
| B6 #2160 credentials | todo, needs B4 and B5 | | | worker-hard; QB3 (a) |
| B7 weekly sections | todo, needs B4 and B8 | | | worker; QB7 (owner queue, no default) must be answered before merge |
| B9 scheduled-watch | todo, needs B5 | | | worker (the board said B4; the card says B5, corrected) |

## Workers at handoff

Both Claude workers finished and reported; none is running (no Codex worker was ever dispatched for G2b, so there is no thread id or evidence directory).

- B2, Claude Opus high, finished. Worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g2-b2-wire-scheduled`, branch `feature/g2b-b2-wire-scheduled`, draft PR #2843 at f9e6b492 (7e215c9b registry, 2114cb8c index.ts, 630d172c guard test, 8490fd92 entry test, f9e6b492 AGENTS.md).
- B5, Claude Opus high, finished. Worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/g2-b5-heartbeat-push`, branch `feature/g2b-b5-heartbeat-push`, PR #2842 at 2fdc664b (3 commits).
- A fix round for either is a new worker in the same worktree with the continuation line ("This card was started earlier. Continue from the worktree: run `git status` and `git log --oneline -10` first."), the PR number and the decided findings.

## B2 stop (needs the lead)

B2 stopped on its card's stop condition ("an existing wiring or safety test fails because of the new text: stop; do not edit that test") and edited none of them.
Failing on #2843, none failing on the base (checked by reverting the diff):
- `backend/test/cron-sweep-wiring.test.ts` (39): the regex `ctx\.waitUntil\(\s*${name}\(env[),]` and `waitUntilBody` want the job as the direct argument of `waitUntil`;
- `backend/test/oidc-logout-tick.test.ts:270`: the same regex;
- `backend/test/neurobagel-source-scan.test.ts:929` and `:943`: the 40 characters before the call must end in `ctx.waitUntil(`;
- `backend/test/server-errors.test.ts:600`: pins the default export's text `export default guardD1Handlers(workerHandlers);`;
- `backend/test/mesh-cron-d1.test.ts:181` and `:210`: count `waitUntil` calls; `heartbeatHandlers` adds one per tick (`finishTick`), so production has 2, not 1, and other environments 1, not 0 (the tick row is written on every environment, which the plan calls harmless).
Manager's recommendation to the lead: grant the leave. The four text tests accept an optional `beat("<id>", () =>` before the job call (their intent, the job reaches `waitUntil`, is unchanged, and the new guard checks the id); `mesh-cron-d1` asserts the MeSH job's own `waitUntil` separately from the ledger's one `finishTick` per tick, by ADR 0161's design.

Hot-file token needed for `test/unit-pure-timings.json` (two entries): `test/scheduled-heartbeat-wiring.unit.test.ts` (B2) and `"backend/test/heartbeat-push.test.ts": 600` (B5, about 0.45 s measured); `ci-tier-routing` "no pure file is missing from the table" fails on both PRs until then.

B2 deviations to accept or send back in review: the entry cases are in a new `backend/test/heartbeat-entry.test.ts` (importing `src/index` from `heartbeat.test.ts` pulled 4 TS errors through `backend/tsconfig.test.json`); `test/heartbeat-registry.unit.test.ts` also changed two pinned counts (44 to 45 Worker jobs, 13 to 14 cadences); `worker()` and `heartbeat.ts` needed no edit.
Patch notes for review: B1's `heartbeatHandlers` calls `ctx.waitUntil(finishTick)` before rethrowing, so a `ctx` whose `waitUntil` throws replaces the handler's own error with a RangeError (`server-errors` case g passes only because the class matches; the docblock promises the handler's throw unchanged), a real B1 defect to fix in the epic; `heartbeat-entry.test.ts` and `heartbeat-push.test.ts` are not in the typecheck ratchet lists; the comment "Production's two" in the registry test is stale.

## B5 report highlights

Gates: typecheck clean, lint 156 warnings (same as the base), shellcheck clean, card tests 29 pass; 30 importing files 1,533 pass, 3 fail (B2's 2 and the timings line).
Revert checks quoted in its report: source-to-job check, `finished_at` window, exit status from curl, plus label check, 32-character secret floor, constant-time compare, header-file mode, 124 mapped.
Deviations: no nemaring line in the registry (QB4 open), so the cross-host case runs `host:nemaring` posting for `hallu-zarr` (400); a secret under 32 characters counts as unset (503); the wrapper exits 78 on a refused header file and 2 on usage; an `ok` with `error`, or `started_at` after `finished_at`, is refused; `UPSERT_CREDENTIAL_STATE_SQL` is exported from the route (B6 may move it); the minter's terminal refusal is untested (no portable pty).
Owner steps it wrote (no values): `openssl rand -hex 32 | bunx cfman wrangler --account sccn secret put HEARTBEAT_PUSH_SECRET` from `backend/`; `HEARTBEAT_PUSH_SECRET=<secret> bun scripts/ops/mint-heartbeat-token.ts ci:nemar-cli --format token | gh secret set HEARTBEAT_TOKEN -R nemarOrg/nemar-cli`; per host `umask 077; ... mint-heartbeat-token.ts host:hallu > heartbeat.header`, copied to `~/.config/nemar/heartbeat.header` mode 600; wrap each crontab line with `scripts/ops/heartbeat-run.sh <job> -- <command>`, then flip `wired` in a PR.

## Next actions for the new manager, in order

1. Ask the lead: the B2 test leave (above), the timings token (two lines), B4's `index.ts` token.
2. Ask the lead for Claude round-1 reviews (Opus medium, `project:pr-review-toolkit`): #2842 (panel: code+errors+comments, tests+types; it adds an unauthenticated-by-session webhook and a secret) and #2843 once its tests are fixed.
3. On the leave: a B2 fix round edits the five tests, adds the timings lines, fixes the RangeError in `heartbeat.ts` if the lead puts it in B2, and marks #2843 ready; merge B2 first, then `gh pr update-branch 2842` (merge) and merge B5 on green.
4. Then B4 (needs B2), B9 (needs B5), then B6 and B7.

## Hot files, numbers, tokens

- `backend/src/index.ts` token for B2 (granted by the lead): one import, `guardD1Handlers(heartbeatHandlers(workerHandlers))`, and the `beat` wrap at every `ctx.waitUntil(` site in `scheduled()`.
  At 92b4a82f that is 45 sites: 1 MeSH (line 992), 17 on the 30-minute branch, 27 daily, plus the neurobagel callback's inner `ctx.waitUntil(work)` at 1959, which is exempt.
- `AGENTS.md`: B2 adds one sentence under "A new daily cron job is production-only BY DEFAULT".
- B2's scope was extended by the manager for MeSH: `WorkerTick` gains `"mesh"`, trigger entry `tick-mesh` (`20 5 * * *`, daily, production), job `mesh-sync`, and B1's trigger-table test updated (decision in the log).
- B4's `index.ts` token: ask the lead before dispatching B4.
- `.context/decisions/README.md` (hot): the manager adds the ADR 0112 amendment row (B8) at the seam; ADR 0161's row is already in.
- Migration 0181 (`0181_job_heartbeats.sql`, B1) and ADR 0161 ("Every scheduled job reports to one heartbeat ledger", proposed) are G2b's.
  Dev holds migrations to 0180 (MeSH) and ADRs to 0160 (0156 to 0159 held by the OpenNeuro epic); renumber at the gate only if dev takes 0181 or 0161 first.

## At the epic gate (epic to dev; the merge is the lead's)

- Merge dev into the epic (never rebase) and wrap every `scheduled()` site present then.
  The OpenNeuro 24-hour epic adds a production trigger `15,45 * * * *` for a held-import release sweep (about 2026-12-05): it needs a `WorkerTick`, a trigger entry, a job entry and a `beat` wrap, through a small card if B2 is already merged.
- Seam review (lens `seam`, one Claude reviewer), the ADR 0112 index row, the docs PR on `nemarOrg/docs` (admin operations page; owner step O5).
- #2776 evidence: the OpenNeuro session measured 1,101 D1 queries in one auto-import invocation on dev (its comment on #2776); the ledger's per-tick statement count is how production confirms it.
- Merge gate for phase PRs: every Tests check passes and `gh run list --commit <sha> --workflow Tests` shows completed/success; the only tolerated non-pass is a cancelled or E403 `publish` whose exact version answers 200 on registry.npmjs.org.
  Merge with `gh pr checks N >/dev/null; [ $? = 0 ] && gh api -X PUT repos/nemarOrg/nemar-cli/pulls/N/merge -f merge_method=squash -f sha=<head>`.

## Questions

- Answered by the owner (2026-12-04): QB1 (a), QB3 (a), QB5 (a), QB6 (a).
- Open: QB2 (what reads nemar-db-backup's private run list; B4 leaves `backup` unwired), QB4 (host crons; default (a) applies after 2026-12-08T17:00: entries stay "not wired"), QB7 (credential names in the public report; blocks B7's merge).
- G2a's Q1 and Q2 (ADR 0004 amendment) remain with the owner; A0 (production reads) is blocked with the lead, R3 deadline 2026-12-04 12:00 UTC.

## Budget and routing

- Agents today (Claude): 2 of 50 used on 2026-12-04 (B2 and B5 implementers).
- Routing amendment (owner, 2026-12-04): implementers about half Claude and half Codex (Opus medium to `gpt-6.2-sol` medium, Opus high or xhigh to `gpt-6.2-sol` xhigh); reviews stay Claude Opus medium.
  Codex recipe: manager-loop `references/platforms.md` "Codex worker" with FOUR writable roots (the worktree's gitdir, `.git/objects`, `.git/refs`, `.git/logs`); helper `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g2/codex-dispatch.sh` (G1b's, with the exit code recorded).
- Slots on the board: `claude-worker` 1 and `codex` 1 (owner amendment); B2 and B5 both run on `claude-worker`, dispatched before it.

## Owner steps after release (from the plan)

O1 set `HEARTBEAT_PUSH_SECRET` on the production Worker; O2 mint tokens with `scripts/ops/mint-heartbeat-token.ts` into the repository secret `HEARTBEAT_TOKEN` and the host token files; O3 wrap the host crontab lines and flip `wired`; O4 check the nemarOrg App installation (QB2); O5 merge the docs PR.
