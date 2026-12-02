# CP2 triage: open issues created since 2026-11-15

Lead: lead-CP2, 2026-12-02.
Source: `gh issue list --repo nemarOrg/nemar-cli --state open --search "created:>=2026-11-15" --limit 200` at origin/dev `aa474490`: 102 open issues (the plan said 91; eleven more were filed since, six of them by this run).
Read: each body and its last comment; for the candidates, a check of origin/dev (`git grep`, `git log --grep`) and of merged PRs that mention the number.

Classes: **QW** quick win (bounded, one PR, under a day); **QW-hard** quick win that needs the worker-hard tier or an advisor (authorization, DOIs, data integrity, anonymity); **close** already fixed on dev, needs a verify-and-close; **run** handled by a step of this run; **not** not a quick win.

## Counts

| Class | Issues |
| --- | --- |
| QW | 24 |
| QW-hard | 6 |
| close (fixed on dev, still open) | 2 |
| run (this run already has a step or PR) | 2 |
| not | 68 |
| total | 102 |

No issue duplicates one this run already closed.
Near-duplicates and follow-ups: #2207 is one test of #2377; #2600, #2607 and #2622 are follow-ups this run filed (A4, C1 and the 11:41 incident); #2219 overlaps the renewal work of #2230 (A5) and #1644 but names a different 30-minute limit, so it is not a duplicate; #2212 repeats closed #372.

## Classification

| # | Title (short) | Class | Reason |
| --- | --- | --- | --- |
| 2182 | Epic: publication readiness | not | epic, seven phases |
| 2183 | Phase 1: naming policy and evidence | not | epic phase with a schema and policy |
| 2192 | Converter passes Infinity into store root | QW | one `math.isfinite` check plus a test; after E2 (same `generate_zarr.py`) |
| 2195 | Index NEMAR on Brainlife | not | cross-organization project |
| 2196 | Expired GitHub invite blocks re-invite (409) | QW-hard | collaborator state on private datasets; code fix only, the 322-dataset repair is an owner production step |
| 2202 | Verify re-publish after unpublish on nm099999 | not | live end-to-end run with credentials |
| 2203 | List and facets hide private rows from owners | not | visibility and per-viewer caching on hot catalog routes; ADR 0126 says the list is not aligned yet: design first |
| 2207 | zarr-source-check stall test is timing-sensitive | QW | test-only; take with the zarr-source-check part of #2377 |
| 2212 | Update banner says `bun update -g` | QW | one string in `src/lib/update-check.ts` (a `nemar update` command is not part of it) |
| 2216 | download --zarr swaps in .bzx | not | feature behind RFC-0001 |
| 2217 | Rename format tag to biosig-zarr | not | RFC program, owner-ruled migration |
| 2219 | 30-minute token cutoff in slow uploads | not | diagnosis first: which token lives 30 minutes; may already be covered by #1644 and A5 |
| 2220 | Recommend an iEEG coordinate system | not | submission policy |
| 2221 | Per-dataset data-qa.json | not | feature |
| 2230 | One HTTP 500 on renewal ends the upload | run | step A5, PR #2645 (mirror of #2231) |
| 2235 | iEEG geometry P3b behind a dark switch | not | feature with a new owner switch |
| 2239 | Epic: RFC program | not | its own manager loop |
| 2240 | RFC V1: measure RFC-0002 | not | RFC program step |
| 2241 | RFC A2: ADR supersedes ADR 0128 | not | RFC program step |
| 2242 | RFC A1: ADR adopts RFCs | not | RFC program step |
| 2243 | RFC S1: back-catalog scan | not | RFC program step |
| 2244 | RFC R1: nemarOrg/rfcs process | not | RFC program step, other repository |
| 2245 | RFC R3: weekly report clock | not | RFC program step |
| 2246 | RFC B1: biosig-zarr initialized | not | RFC program step, other repository |
| 2247 | RFC B2: spec text moves | not | RFC program step, other repository |
| 2248 | RFC R2: docs page | not | RFC program step, other repository |
| 2249 | RFC B3: docs format pointer | not | RFC program step, other repository |
| 2250 | RFC B6: version 3 text | not | RFC program step, other repository |
| 2251 | RFC B4: RFC-0001 draft PR | not | RFC program step, other repository |
| 2252 | RFC B5: schemas and vectors | not | RFC program step, other repository |
| 2253 | RFC N1: announcement drafts | not | RFC program step |
| 2254 | RFC V2: RFC-0002 text | not | RFC program step |
| 2267 | Monthly newsletter | not | blocked on #2306 |
| 2281 | Refuse non-dataset DOI suffixes | QW-hard | small guard before EZID, owner-decided; DOI path, so advisor per the plan |
| 2282 | Public listing of dataset DOIs | QW-hard | new public paginated route; private datasets must never appear |
| 2283 | ADR for the DOI delegation to nemar-doi | QW | docs-only ADR recording owner decisions of 2026-11-20/21 |
| 2292 | nm000411 conversion failed, no requeue | not | production investigation and requeue |
| 2298 | Invalid JSON in coordsystem.json of nm000104/105/107 | not | LIVE datasets (hard rule): owner only |
| 2301 | Compute terms re-acceptance | not | design (refusal code, surfaces, materiality) |
| 2306 | Anthropic federation exchange 401 | not | owner console |
| 2315 | backfill-usernames --apply re-sends mail | QW | after the owner says whether the mail retry stays (as a separate flag) or goes; mail to real people |
| 2328 | Compute terms are published; fix copy | QW | two texts in `account-copy.ts` and a docblock, wording given by the owner |
| 2331 | page-bundle.json lacks pipeline extensions | close | fixed by PR #2375 (e9aff597, `readPipelineExtensions` in `page-bundle.ts`), in main; PR merged into an epic branch, so the issue never auto-closed |
| 2332 | unit-pure shard 1 Miniflare D1 flakes | not | infrastructure diagnosis (see #2434) |
| 2333 | Pipeline coverage history in the snapshot | not | nemar-observability and website |
| 2334 | Page the full recordings table | QW | admin-only paged read of a bounded R2 table, owner-decided |
| 2336 | Progress vectors: problem cases, drift | QW | vectors and one drift-test extension in nemar-cli; nemar-process replays them |
| 2338 | Export the recipe-name pattern | QW | move one regex into `shared/contract/compute-admin.ts` |
| 2343 | Converter writes group content digest | not | converter plus backfill |
| 2344 | Derivative key must change with channel types | not | keying design (ADR 0123), with nemar-process |
| 2349 | Remove moved-command stubs at 0.12.0 | not | time-gated to 0.12.0 |
| 2377 | Flaky unit-pure timeouts (repull CLI, zarr-source-check) | not | several files, cause unknown; overlaps #1885 (left open by B3) |
| 2384 | Quality views: private and admin mounts | not | private-dataset read access, after B3 of epic #2324 |
| 2396 | Quality writer rules: Object.hasOwn | QW | one lookup and a test; website copy stays byte-identical (patch note) |
| 2399 | Quality route ETag not exposed | close | fixed by PR #2400 (311c71fa, "Closes #2399"), in main; merged into an epic branch, so it never auto-closed |
| 2401 | Data-plane file answer's exposed headers overwritten | QW | after-handler middleware as #2400 did for quality |
| 2403 | Run detail carries runs_without_index_after | QW | additive field on two admin answers |
| 2405 | Local MCP server on the Zarr engine | not | feature, needs an ADR |
| 2407 | Stores carry cap model and reference | not | converter plus backfill |
| 2415 | Admin quality mount: processing per recording | QW | third kind on an admin-only mount, existing service |
| 2420 | Skip the production deploy test gate | not | changes the production deploy gate: owner |
| 2422 | Identifier epic leftovers | not | owner actions |
| 2424 | compute-pipeline-input random ids collide | QW | test fixture from a counter inside the fixture band |
| 2431 | tapis-client body cut-off flake | QW | assert the cancel, not a byte count |
| 2434 | Miniflare proxy refuses after a timed-out test | QW | health-check or recreate the proxy in the harness `reset`; test infrastructure only |
| 2461 | Serving indexes built after the version tag | not | partly addressed by #2464; the rest is pipeline design |
| 2468 | pipeline run --json prints text on refusal | QW | print the route's JSON body, keep the exit code |
| 2469 | Refused dispatches use attempt numbers | not | asks a question first (should a refusal count as an attempt) |
| 2470 | Re-copy the ica-views fixture | QW | fixture refresh at the next nemar-process pin |
| 2474 | Lineage osf.io permission ids | not | needs a production read first |
| 2475 | Transient 500s on admin publish under a batch | not | production log investigation |
| 2493 | PR naming rule and glued author-year | not | naming rule would need lineage resolution in PR review |
| 2498 | Outputs entry allowance and JSON escapes | QW | raise one constant with tests; nemar-process pin bump follows (patch note) |
| 2499 | Measure presigning 100,000 outputs | not | measurement on a real Worker |
| 2509 | Reword the launcher's 1 MiB cap | QW | comments, test wording and a dated ADR 0118 amendment note |
| 2524 | Epic: quality axes | not | epic |
| 2527 | Phase 2a: signal axis | not | epic phase, three repositories |
| 2528 | Phase B1: per-recording quality index | not | epic phase |
| 2529 | Phase 7: annotation axis | not | epic phase |
| 2530 | Phase 8: attainments RFC | not | outline |
| 2535 | Empty NEUROSCHEMA_TRANSITION_LINES | not | time-gated: after the 0.7.0 backend reaches production |
| 2544 | Channel-name digest per group | not | converter and index format |
| 2546 | Port nemar.sensor-labels.v1 | not | port of an inference, more than a day |
| 2568 | --sandbox help says Zenodo | QW | help text; after D18 (PR #2650 edits the same file) |
| 2569 | Staging identifier screen 404s | not | staging investigation |
| 2576 | Dry run says live_attempt_exists after failure | not | stamp reconciliation inside dispatch (concurrency) |
| 2584 | nemar-ica from the stored floor result | not | feature, epic-sized |
| 2588 | One transient read leaves a run unkeyed | not | keying policy with nemar-process |
| 2591 | Reconcile 10,000 vs 1,000 limit comments | QW | comments only; the D1 statement count of the tick is a separate measurement |
| 2592 | Use the final BIDS validator result | not | five consumers and publication gates |
| 2593 | False PARTICIPANT_ID_MISMATCH over 1000 rows | not | upstream validator bug |
| 2595 | Normalize Figshare titles in review | QW | normalization before comparison, public fixtures |
| 2600 | Failed git-annex branch push is only a warning | QW-hard | data integrity (clones cannot get data); same fix shape as #2173 in `finalize.ts` |
| 2607 | Broad catches mislabel a corrupt config | QW | rethrow `ConfigCorruptError`; after A5 and C4 (both edit `src/commands/dataset.ts`) |
| 2622 | chmodTreeWritable follows symlinks | QW-hard | test helper that chmodded a system binary on this machine (11:41 incident); lstat walk and a test |
| 2632 | Verify cached git-annex packages | run | step B13, PR #2647 |
| 2633 | Epic: cut nemar-api Cloudflare cost | not | epic |
| 2634 | Stop three log events per request | not | in progress outside this run (PR #2640) |
| 2635 | Data file request rescans the manifest | not | performance design |
| 2636 | Identify the bulk data.nemar.org client | not | operations investigation |
| 2638 | Attribute Workers AI neurons | not | billing investigation |
| 2651 | Redact secret paths regardless of case | QW-hard | log redaction of tokens; after PR #2640 (same `access-log.ts`) |

## Proposed second run

Thirty-two issues in twenty-six steps, about four working days at this run's pace.
Owner-gated items are marked; nothing in a lane depends on another lane.

| Lane | Steps (issues) | Notes |
| --- | --- | --- |
| V. Verify and close | V1 (#2331, #2399) | both fixed in main; the manager reruns the decisive check and closes |
| T. Test reliability | T1 (#2207 with the zarr-source-check part of #2377), T2 (#2424), T3 (#2431), T4 (#2434), T5 (#2622, worker-hard) | T4 may also explain #2332; leave #2377's repull files to after T1 |
| C. CLI | C1 (#2212), C2 (#2468), C3 (#2568, after D18), C4 (#2607, after A5 and C4 of this run), C5 (#2600, worker-hard, advisor on data integrity), C6 (#2315, owner answer first) | |
| D. Backend API | D1 (#2196, worker-hard), D2 (#2281, worker-hard, advisor on DOIs), D3 (#2282, worker-hard), D4 (#2283, ADR text), D5 (#2401), D6 (#2651, after PR #2640), D7 (#2595) | D2, D3 and D4 share the DOI boundary: D4 first, then D2, then D3 |
| P. Pipeline and quality admin | P1 (#2403, #2415), P2 (#2334), P3 (#2338, #2396), P4 (#2336, #2470) | P4 needs the nemar-process pin of the moment |
| K. Compute | K1 (#2328), K2 (#2498, #2509, #2591 comments) | K2 bumps nothing in nemar-process; its pin follows as a patch note |
| Z. Converter | Z1 (#2192, after E2) | |

Also for the second run if the owner says yes at CP2: #2079 (job name, QF1) and #2091 (public eligibility fact, QF3b).
