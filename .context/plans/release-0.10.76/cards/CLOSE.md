# CLOSE: close #2822, #1885, #2713, #3063 and #3013 with evidence, and move #1316, #2666 and #1533 (c) with a stated reason

Worktree: none (no code). Branch: none. The manager posts comments, closes, moves and files on GitHub only.

## Goal
Each issue below carries the comment given here and ends in the state given here: #2822, #1885, #2713 and #3063 closed as completed, #3013 closed as not planned, #2666 and (after H7) #1316 moved out of 0.10.76, #1533 commented with part (c) filed as a new issue.

## Context
Every fact below was verified by the lead on 2026-12-14 (Pacific) against GitHub and `origin/dev` (`f5272796b`).
- **#2822** (CI sent a seeded admin key to production). Fixed by #2830, merged 2026-12-04 as `fbf34e853` (into the G1b epic; on `dev` and `main`, first released in v0.10.71).
  `src/lib/data-hosts.ts:17-24` derives the default data host from the API host, so a run against a non-production API never offers its key to the production data host.
  `scripts/ci/deny-production-hosts.sh` runs as "Deny production hosts" in every `test.yml` job that holds a `TEST_*` secret (`integration-dev-shard`, `api-test`, `e2e-sandbox`, `e2e-upload`, `zenodo-sandbox-test`; steps at lines 1799, 1977, 2043, 2153, 2237), and in `nightly-tests.yml:97` and `passwordless-auth.yml:161`; `test/production-hosts-deny.unit.test.ts` pins it.
  In the `dev` push run 49365753059 (2026-12-14, `b43d5aca9`) every deny step that ran succeeded: `api-test`, the six `integration-dev` shards and `zenodo-sandbox-test`.
- **#1885** (unit-pure 5 s timeouts when the shared test process is slow). #2599 (2026-12-02, `13d7e3792`, first in v0.10.68) gave the two named tests 10 s budgets; `unit-pure` is sharded (`unit-pure-shard`, `test.yml:905`); #2821 (2026-12-04, `0760aa3de`) stopped a timed-out test from taking its file's Miniflare down, and `.context/flake-quarantine.md` marks the `compute-derivatives` and `publication-review-d1` row that names #1885 "fixed (#2821)"; #2871 (G1b, 2026-12-04, `fee905e65`) isolated the tests.
  The two quarantine rows still open are "unit-pure shard hang ... Miniflare D1" (#2332, with #3128 and #3056) and "`test/repull-*-cli.test.ts` world setup" (#2377), both worked in this release (the second closes as fixed by #2410; G4 fixes the zarr row).
- **#2713** (epic: every OpenNeuro dataset public within 24 hours). Its seven sub-issues (#2714 to #2719, #2721) are closed. The last open item was #3071's two mirrors: after the onboarding run 49444995218 (`nemarDatasets/.github`, workflow_dispatch, success, 2026-12-15 02:13 to 02:21 UTC), `nemarDatasets/on004284` and `nemarDatasets/on004330` are public with release `v1.0.0` (published 2026-12-15 02:25:52 and 02:26:36 UTC, which is 2026-12-14 18:25 and 18:26 Pacific), DOIs `10.82901/nemar.on004284` and `10.82901/nemar.on004330`, each with the ADR 0183 attestation ("A mirror's unreadable FIF recording is imported with an attestation"); the owner approved both on 2026-12-14. #3071 closed 2026-12-14.
- **#3063** (add a FIF header reader to the identifier screen). The reader landed in #2725 (merged 2026-12-04 as `de777740b`, first released in v0.10.71): `shared/readers/fif.ts` (`FIF_READER`, `.fif` and `.fif.gz`, version 3 at 1699-1705), registered in `shared/identifier-readers.ts` (import at 29, `"fif"` at 57). The issue (2026-12-11) lists the readers of an older CLI.
- **#3013** (data plane serves files of a withdrawn version). Withdrawal is per dataset (`backend/src/db/migrations/0060_withdrawal_columns.sql`: `datasets.withdrawn_at`, `withdrawn_reason`); per version there is only `dataset_versions.ezid_status`. Owner decision Q8 (2026-12-14): close as not applicable until a per-version withdrawal is designed.
- **#1316** (zod 4 bump blocked by zod-to-openapi). Contract-wide, needs the full suite; lead ruling: it moves unless H7 (#2129 triage, this release) finds that GHSA-mrhx-c7xc-m3w5 (zod below 4.6.6 can exhaust memory validating a large array against an array schema without a length bound) applies to a parsing path the CLI or the Worker ships.
- **#2666** (prove or narrow the mutation claims in eight re-pull test headers). No production effect; lead ruling: move.
- **#1533** (type and test follow-ups from the 0.10.8 review). (a) the `ArchiveSkipDecision` union is H6 in this release; (b) making `checksum` and `checksum_algorithm` required (`shared/contract/data-plane.ts:52-53`) is rejected by the lead: older manifests must still validate; (c) branding the stringly-typed identifiers (XL, open-ended) moves to its own issue; the witness item names `isDatasetExcludedFromPublicRead`, which no longer exists in `backend/src` (no match on dev); the two cache doubles now import `backend/test/helpers/cache.ts` (`mcp-route.test.ts` has none, `zarr-data-cache.test.ts:63` imports it); `bun run lint` covers `backend/src/` (`package.json:16`). The HTTP download path checks sizes, not checksums (`src/lib/http-download.ts:485-486`).
- **The milestone for the moves.** The plan says "Moved to 0.10.77", but GitHub's milestone 0.10.77 is closed ("Folded into 0.10.73 (owner, 2026-12-07); this number is skipped"). Open milestones: 0.10.74, 0.10.76, 0.10.79, 0.10.80, 0.11.0.
- Comments name no person with an `@`.

## Decided design
1. **First tick, in this order:** #2822, #1885, #2713, #3063, #3013 (each: the comment below, then `gh issue close N -R nemarOrg/nemar-cli --reason completed`, except #3013 with `--reason "not planned"`).
2. **The moves wait for one answer.** Before any move, the manager asks the lead which milestone receives #2666, #1316 and the new #1533 (c) issue (the plan's 0.10.77 is closed as skipped; the lead names an open milestone or reopens 0.10.77). The comments do not name a milestone, so they need no change.
3. **#2666** moves (comment, then `gh issue edit 2666 -R nemarOrg/nemar-cli --milestone` with the lead's answer) as soon as the lead answers.
4. **#1316** moves only after H7 reports that the advisory does not apply to a shipped parsing path; if H7 finds it applies, #1316 stays in 0.10.76 and the manager asks the lead.
5. **#1533:** file the part (c) issue (text below) with the lead's milestone, then post the #1533 comment (naming the new issue: `#BRANDED` is the one substitution). #1533 stays open; H6's merge closes it.

The comment on #2822:

```text
Closing as fixed. The fix is #2830 (merged 2026-12-04 as fbf34e853, released in v0.10.71): the CLI derives the default data host from the API host it sends its key to (`src/lib/data-hosts.ts`), so a run against the dev API never offers a key to the production data host, and every CI job that holds a `TEST_*` secret runs "Deny production hosts" (`scripts/ci/deny-production-hosts.sh`, pinned by `test/production-hosts-deny.unit.test.ts`): in `test.yml` (integration-dev shards, api-test, e2e-sandbox, e2e-upload, zenodo-sandbox-test), the nightly suite and the passwordless-auth workflow. In the dev run 49365753059 of 2026-12-14, every deny step that ran (api-test, the six integration-dev shards, zenodo-sandbox-test) succeeded.
```

The comment on #1885:

```text
Closing: nothing specific is left here. The two named tests have 10 s budgets (#2599), unit-pure runs in shards, a timed-out test no longer takes its file's Miniflare down (#2821; the compute-derivatives and publication-review-d1 row of `.context/flake-quarantine.md` is marked fixed), and the tests were isolated in #2871. The two flakes still open are tracked where they are being fixed in 0.10.76: the Miniflare D1 shard hang in #2332 (with #3128 and #3056), and the remaining zarr wall-clock flake in #2377 (its re-pull CLI part was fixed by #2410).
```

The comment on #2713:

```text
Closing the epic: all seven sub-issues are closed, and the last open item, #3071's two mirrors, is done. After the onboarding run 49444995218 (nemarDatasets/.github, 2026-12-15 02:13 to 02:21 UTC), on004284 and on004330 are public at v1.0.0 (published 2026-12-14 18:25 and 18:26 Pacific; DOIs 10.82901/nemar.on004284 and 10.82901/nemar.on004330), each with the attestation of ADR 0183 for the recordings the scrub could not read, approved by the owner. The 24-hour metric and the availability metric stay in the weekly report.
```

The comment on #3063:

```text
Closing as done: the identifier screen has had a FIF reader since v0.10.71 (#2725, merged 2026-12-04). It reads Neuromag/Elekta/MEGIN headers in `.fif` and `.fif.gz` (`shared/readers/fif.ts`, registered in `shared/identifier-readers.ts`) without reading the signal, including the measurement date and the subject tags this issue lists. The format list in the report matches an older CLI; with v0.10.71 or later, `nemar dataset screen --committed --json` reports `.fif` as screened. If a current CLI still reports `.fif` as unscreened, please reopen with the version and the output.
```

The comment on #3013:

```text
Closing as not applicable for now (owner decision, 2026-12-14). NEMAR has no per-version withdrawal: withdrawal is per dataset (`datasets.withdrawn_at` and `withdrawn_reason`, migration 0060), and the only per-version state is `dataset_versions.ezid_status`. So there is no withdrawn version, with its dataset still public, for the data plane to refuse. When a per-version withdrawal is designed, the design has to include the data plane's answer for it (a 410 without a D1 statement per file GET); this issue is the record of that requirement.
```

The comment on #2666 (and its milestone change):

```text
Moving this out of 0.10.76. The audit (eight re-pull test headers, about 5,400 lines) has no production effect and is test-documentation work that does not fit this release's capacity. The claim stays the same: each header claim maps to a test that fails when its line is mutated, or the header stops making it.
```

The comment on #1316 (after H7's verdict; and its milestone change):

```text
Moving this out of 0.10.76. The zod 4 bump is contract-wide (`shared/contract/*`, the OpenAPI generator, both packages) and needs the full test suite, and the triage in #2129 found that GHSA-mrhx-c7xc-m3w5 does not apply to a parsing path the CLI or the Worker ships, so nothing forces it into this release.
```

The new issue for #1533 (c):

```text
Title: Brand the stringly-typed identifiers (dataset ids, versions, S3 and manifest keys)

Split from #1533 (c), from the 0.10.8 release review (#1532). Dataset ids, S3 keys, version strings (bare `1.0.0` against the tag `v1.0.0`) and `ManifestFile.key` (`backend/src/services/manifest.ts:11-15`, a `git:<sha>` or an annex key) are all plain `string`, told apart by regular expressions and prefix checks spread across `backend/src/services/data-router.ts` and `backend/src/services/git-file-cache.ts`. Branded types (one constructor each, validating once) would stop the next hand-written copy of those checks. Open-ended: start with the version (bare against tag), which has had the most copies, and measure the call sites before committing to the rest.
```

The comment on #1533:

```text
Where each item stands: (a) the `ArchiveSkipDecision` union is being done in 0.10.76, and its merge will close this issue. (b) is declined: making `checksum` and `checksum_algorithm` required in `shared/contract/data-plane.ts` would make manifests written before both fields existed, and other producers', fail to validate, and the HTTP download path checks sizes, not checksums, so requiring them would refuse downloads without verifying any. (c) branding the identifiers is open-ended and now has its own issue, #BRANDED. The witness item is obsolete: `isDatasetExcludedFromPublicRead` no longer exists. The test and lint items are done: both cache doubles use `backend/test/helpers/cache.ts`, and `bun run lint` covers `backend/src/`.
```

## Scope
GitHub only: the comments, closes, milestone edits and the one new issue above, in nemarOrg/nemar-cli. No file changes.

## Acceptance
- `for n in 2822 1885 2713 3063 3013; do gh issue view $n -R nemarOrg/nemar-cli --json state,stateReason --jq '"\(.state) \(.stateReason)"'; done` prints `CLOSED COMPLETED` four times and `CLOSED NOT_PLANNED` for #3013.
- `gh issue view 2666 -R nemarOrg/nemar-cli --json milestone --jq .milestone.title` prints the lead's milestone; the same for #1316 after H7, or #1316 still on 0.10.76 with the lead asked.
- The #1533 (c) issue exists (`gh issue list -R nemarOrg/nemar-cli --search "Brand the stringly-typed identifiers in:title"`), and #1533's last comment names it.

## Gates
Before posting: `for n in 2822 1885 2713 3063 3013 1316 2666 1533; do gh issue view $n -R nemarOrg/nemar-cli --json state --jq .state; done` prints `OPEN` for each; one already closed is skipped and recorded.
For #2822, the evidence is re-read once: `gh run view 49365753059 -R nemarOrg/nemar-cli --json conclusion --jq .conclusion` prints `success`.

## Stop conditions
- A fact above no longer holds when the comment is posted (a reopened sub-issue of #2713, a failed deny step in the latest dev run): post nothing for that issue and report it.
- H7 finds the advisory applies: #1316 does not move; ask the lead.
- The lead has not named the target milestone: the moves wait; the closes go ahead.

## Timebox and Tier
S, 45 min (the closes at the first tick; the moves when answered). Tier: manager.

## Report
On the board: each issue's final state with its comment URL, the milestone used for the moves, the new issue's number, and anything skipped with the reason.

## Lead ruling (2026-12-14, overrides the open point above)
The moves go to milestone 0.10.79 (0.10.77 and 0.10.78 are skipped numbers): #2666, #1316 and the new #1533 (c) issue. Do the moves in the same tick as the closes.
