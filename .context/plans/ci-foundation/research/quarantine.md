# G1 quarantine list

Program rule 16: a flaky check gets one rerun, then an entry here.
An entry is a known flake with its evidence and the G1 step that fixes its class; it is not a skip.
Managers report new entries through the lead; G1 appends them.

| Test or job | Signature | Evidence | Reported by | Class fix |
| --- | --- | --- | --- | --- |
| `test/repull-pipeline-run.test.ts` "the package itself > writes the label track's sidecar ..." | timeout at 5000 ms under load, then the abandoned attempt surfaces later | unit-pure shard 6 on #2770, #2772, #2774 (2026-12-03), 7 earlier since 2026-11-20 | G1 | A12 (#2751) |
| German locale action (unit-pure, every shard) | `timeout 60` kills apt mid-install, dpkg left interrupted | 5 shards 2026-11-18 to 2026-12-03 | G1 | A10 (#2771) |
| npm preview `publish` job | GitHub marks it cancelled after a successful publish; a rerun fails E403 | 12 of 40 publish runs on 2026-12-03 | G1 | A11; lead ruling on the merge gate |
| `backend/test/zarr-source-check.test.ts` | Miniflare ECONNRESET after the 5 s stall test | 13 since 2026-11-25 | B0 | G1b B2 (#2434, #2207, #2377) |
| `backend/test/compute-derivatives.test.ts`, `backend/test/publication-review-d1.test.ts` | timeout near 5 s, then Miniflare refuses the rest of the file | 4 and 3 since 2026-11-27 | B0 | G1b B2 (#2434, #1885) |
| unit-pure shard hang to the job limit (mostly shard 1) | Miniflare D1 | 8 since 2026-11-22 | B0 | G1b B2 (#2332) |
| `test/repull-*-cli.test.ts` world setup | CLI-spawn setup past 5 s under load | 14 files, 2026-11-25/26 burst | B0 | G1b B3 (#2377) |
| `scripts/zarr/test_generate_zarr.py` TestDrainAdmitsAgainstScratch.test_what_in_flight_recordings_hold_is_counted_in_the_pool_path | wall-clock ordering assertion `assertLess(starts[2], first_end)` fails under load (local load 34-41; also on the epic base); green on CI so far | G8 report via lead, 2026-12-03 | G8 | G1b B3 (injected clock); owner of the file is G8 |
| unit-pure "the import window boundary is inclusive > a dataset at exactly the window edge is counted" | failed once, passed on rerun | PR #2764 run 47236939976 shard 1/6 (Python-only diff) | G8 | G1b B3 (time through one helper; check for a wall-clock window edge) |
| unit-pure shard exits 1 with 0 failed tests | "Unhandled error" lines between tests (s3-manifest-standin upstream reset, tapis-client "the server went away") from abandoned attempts | PR #2766 run 47240473526 shard 2/6, passed on rerun | G8 | G1b B6 (abandoned attempts) and B2 |
| `test/datacite.integration.test.ts` | ECONNRESET from the live NLM MeSH API | 12 since 2026-11-26 | B0 | external; skipped when unreachable by #2729 |
| nightly SIGINT exit 130 after `test/compute-wait.unit.test.ts` | `process.emit("SIGINT")` reaches listeners other files leave in the shared process | nightly 2026-11-27, 2026-12-01 | B0 | G1b B4 |
| compute ledger suite "two holds for the last SU > exactly one is written ..." | timeout at 5000 ms on the first test, then Miniflare fails every later test in the file | deploy-backend run 47245995667 test-gate shard 1/6 (0.10.69 production deploy gate); #2729 unit-pure shard 1 | lead | G1b B2, first |
| `getGitHubToken under --verbose > the real gh auth token result is not written to the verbose log` | timeout at 5000 ms under load | PR #2784 run 47248060501 shard 6/6 (2026-12-03), diff unrelated | G1 | G1b B3 (explicit budgets for spawning tests) |
| `backend/test/auto-import-tag.integration.test.ts` "the dispatch payload and the audit row carry the tag OpenNeuro reports as latest" | expected 1 dispatch, got 3: reads live OpenNeuro GraphQL, count depends on live data | integration-dev shard 1/6, run 47285807943 (PR #2820), passed on rerun | OpenNeuro session via lead | G1b B3 (#2837) |
