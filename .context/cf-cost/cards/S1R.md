# Card S1R: Sample production Workers Logs at 0.2

Status: ready
Tier: worker
Timebox: S, 1 hour; escalate at 2 hours
Needs: none
Depends: none (question Q1 answered 0.2 by the owner on 2026-12-02)
Issues: #2634 (part of #2633)
Base: dev
Branch: fix/issue-2634-log-sampling
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost-s1r
Plan: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/plan.md, section 2.1

## Goal

`backend/wrangler-sccn.toml` sets production Workers Logs sampling to 0.2 and staging to 1, and a test pins both, so the next production deploy keeps the 20% the owner set in the dashboard instead of resetting it to 100%.

## Context

Read first:

- #2634: `gh issue view 2634 -R nemarOrg/nemar-cli --json body -q .body`.
- `backend/wrangler-sccn.toml`, the top-level `[observability]` and `[observability.logs]` blocks and their comment (about line 257), and `[env.dev.observability]` (about line 734).
- `backend/test/compute-buckets-config.test.ts`: the precedent for reading this file with `Bun.TOML.parse`.

Facts: the comment's premise ("low QPS ... under the 200k events/day" cap) is wrong now: data.nemar.org serves 1M to 9M requests a day (53.5M on 2026-11-24); November wrote 155.6M log events ($81.60); since 2026-12-01 logs bill by volume (50 GB a cycle included, then $0.25 per GB, plus storage).
The owner set production sampling to 20% in the dashboard on 2026-12-02 (step O0); `wrangler deploy` writes this file's value over it, so this change must be on `dev` before any release.
Sampling is per invocation: a kept request keeps all its lines, a dropped one keeps none.
Step S1E records failures unsampled in the Analytics Engine dataset `nemar_api_errors`; it may land after this card.

## Scope

- `backend/wrangler-sccn.toml`: only the top-level `[observability]` block's `head_sampling_rate` and the comment above `[observability]`
- `backend/test/observability-sampling.test.ts` (new)
- `test/unit-pure-timings.json`

## Decided design

Settled:

1. Top-level `head_sampling_rate = 0.2`.
2. `[env.dev.observability]` keeps `head_sampling_rate = 1`; `enabled = true` and `invocation_logs = true` stay in both blocks.
3. The comment above `[observability]` is replaced. It says: the volume measured on 2026-12-02 (the facts above, with the date); 0.2 was chosen by the owner on 2026-12-02 (#2634, question Q1), and sampling is per invocation; failures are recorded unsampled in `nemar_api_errors` (#2634, step S1E); `wrangler deploy` overwrites a dashboard setting with this value; staging keeps 1 so a deliberate test there is always logged; and the rate changes only in a reviewed change that edits this test.
4. The test parses the file with `Bun.TOML.parse` and asserts: the top-level `observability.head_sampling_rate` is 0.2; `env.dev.observability.head_sampling_rate` is 1; `observability.enabled`, `observability.logs.enabled`, `observability.logs.invocation_logs` and their `env.dev` twins are true. Its header names #2634 and says the value is the owner's.

The implementer may choose: the test's names and layout.

## Acceptance

- `bun test backend/test/observability-sampling.test.ts` passes.
- `git diff origin/dev -- backend/wrangler-sccn.toml` shows only the `[observability]` comment and the one value.
- Revert check: set the top-level value back to `1`; the test fails; restore and confirm `git status --porcelain` is clean.
- `bun test backend/test/compute-buckets-config.test.ts backend/test/compute-switches-flag.test.ts` passes unchanged.

## Gates

From the worktree root:

- `bun run typecheck`
- `cd "$(git rev-parse --show-toplevel)" && git diff --name-only --diff-filter=d origin/dev...HEAD | grep -E '\.(ts|json)$' | xargs -r bunx biome check --no-errors-on-unmatched` (git prints paths from the repository root, so run it there: from `backend/` Biome reports `Checked 0 files` and passes vacuously); when the diff holds a `.ts` or `.json` file, its output must report `Checked` with at least 1 file
- `bun test test/ci-tier-routing.unit.test.ts`
- Not run: the full suite, because it is the integration gate.

## Stop conditions

- Another table in `wrangler-sccn.toml` sets an observability value that would override this one.
- A gate fails twice for a reason that is not mechanical.

## Report

Your final message is the report, at most 25 lines: pull request (PR) number and head commit hash; gates run with their quoted last lines; the revert check; deviations from this card; questions for the lead.
