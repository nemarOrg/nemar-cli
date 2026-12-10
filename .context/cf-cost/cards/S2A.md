# Card S2A: Attribute a data-file request's CPU outside the manifest scan

Status: ready
Tier: worker-hard
Timebox: M, 4 hours; escalate at 8 hours or two failed approaches
Needs: none
Depends: none
Issues: #2635 (part of #2633)
Base: none (local measurement; no branch, no pull request)
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost-s2a (detached at origin/dev)
Evidence: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/evidence/S2A-cpu-attribution.md
Plan: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/plan.md, section 2.2, "Measured premise"

## Goal

A measured breakdown says where a data-file 302's CPU goes outside the manifest scan, for the dominant traffic (nm000229, about 17 ms mean in production against a 1 to 2 ms scan), including a fresh isolate's start-up, and gives the owner one query that splits production CPU by dataset.

## Context

Lead S2 measured on 2026-12-02 (local, noisy machine): nm000229's manifest is 526,581 bytes and 1,470 entries, one scan 1.07 to 1.99 ms in workerd (Miniflare); the whole route on an answer-memo hit 0.43 ms CPU under Bun; SigV4 for the HEAD 0.044 ms, the presign 0.099 ms.
S4 measured that ASN 45102 sends 46% of data requests, 98.3% of them to nm000229, with a mean CPU of 17.3 ms. So about 15 ms per request is unexplained locally.
Candidates named so far: a fresh isolate evaluating the whole bundle (`backend/src/index.ts` imports every route), garbage collection, the rate limiter's Cache API calls (`backend/src/middleware/rateLimit.ts`), the D1 visibility gate, the logger lines (removed by S1, PR #2640), and the signed HEAD's crypto.
Read: `backend/test/private-site-rpc-entry.test.ts` and `backend/test/helpers/miniflare-d1.ts` (the real bundle under Miniflare with a real local D1), `backend/test/helpers/s3-manifest-standin.ts`, lead S2's bench `backend/scripts/bench-manifest-index.ts` in `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost-s2` (commit 8cee8a55, unpushed: read it there).

## Scope

- Local runs only, in the worktree: the bundled Worker under Miniflare or `wrangler dev --local`, a local D1 with every migration, the local S3 stand-in.
- One read-only public GET of nm000229's latest manifest from `https://nemar.s3.us-east-2.amazonaws.com/` (User-Agent `nemar-cf-cost-s2a (read-only)`), or a generated manifest of the same entry count and size.
- Temporary files under the worktree's `.tmp-cfcost/`, deleted before the report; the evidence file named above. No commit, no pull request, no request to any NEMAR host.

## Decided design

Settled:

1. Measure CPU with the V8 inspector's `Profiler` domain (start before, stop after), not with timers (workerd coarsens them).
2. Runs, each reported separately: (a) the first request to a freshly started isolate (start-up included); (b) 200 warm requests to distinct nm000229-shaped file paths (answer memo misses); (c) 200 warm requests to one path (memo hits); (d) (b) with the rate limiter's cache absent and present, if the harness allows both. If S1 is merged when you start, also run (b) on its parent commit to show what the logger lines cost.
3. Group self time into: module evaluation and start-up, Hono routing and middleware (`secureHeaders`, `cors`), the rate limiter, the D1 visibility gate and version resolution, the manifest read and scan, the annex HEAD (signing included), the presign, building the response, garbage collection, other. Report per-request means and the share of each group.
4. The owner's query, written exactly for Workers & Pages > nemar-api > Observability: data.nemar.org invocations over 24 hours, CPU time p50, p90, mean and count grouped by the first path segment (the dataset), so the share of billed CPU per dataset can be computed (logs are sampled at 20%, so counts are multiplied by 5; percentiles stand as they are).
5. The evidence file is plain text with sections in this order: `## Breakdown`, `## Start-up`, `## Unexplained remainder`, `## Owner query`, `## Method`. Every number is labeled measured or computed.

The implementer may choose: Miniflare or `wrangler dev --local`, and how the profile is read.

## Acceptance

- `test -s /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/evidence/S2A-cpu-attribution.md` succeeds.
- `grep -c -E '^## (Breakdown|Start-up|Unexplained remainder|Owner query|Method)$' /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost/.context/cf-cost/evidence/S2A-cpu-attribution.md` prints 5.
- `## Breakdown` gives, for runs (a), (b) and (c), per-request CPU by group, labeled measured, and their sum against the 17.3 ms production mean.

## Gates

- The commands in Acceptance, with output quoted.
- `git -C /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/cf-cost-s2a status --porcelain` prints nothing.

## Stop conditions

- No harness runs the bundled Worker locally within 2 hours: report what was tried and stop.
- The breakdown needs a production request or a credential.

## Report

Your final message is the report, at most 25 lines: the evidence path; per-request CPU by group for runs (a), (b) and (c); the start-up cost of a fresh isolate; the unexplained remainder; deviations from this card.
