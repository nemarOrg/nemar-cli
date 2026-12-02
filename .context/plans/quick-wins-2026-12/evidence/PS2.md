# PS2: pre-screen of 28 issues against origin/dev

HEAD = origin/dev = bc2bd984f7072ca275def1c5ead9bb56f3da9083 (`git rev-parse HEAD` and `git rev-parse origin/dev` in /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-ps2 print the same hash).
No issue was found fully fixed; three are partly fixed. All checks are reads of origin/dev (grep, sed, git log); no tests were run.

## #1441
Verdict: reproduces
backend/src/routes/admin/exemplar.ts:47-48 `exemplarSource` still returns `source: "nemar-exemplar"` and line 185-198 inserts it into `datasets.source`.
shared/contract/dataset.ts:31 `datasetSourceSchema` is still `["openneuro","nemar","gin","other"]`; shared/facets.ts:93 builds SOURCE_VALUES from it.
`git log origin/dev --grep '#1441'` is empty.

## #1473
Verdict: reproduces
backend/test/mcp-schema-parity.test.ts:98-101 "every optional filter" case still lists only query, modality, task, has_hed, has_zarr (the original four filters).
No key-set comparison for the 33 filters in that file.

## #1436
Verdict: partly fixed
The claim "no test invokes searchDatasetsTool" is stale: backend/test/filter-count-matches-clauses.unit.test.ts:294-370 calls `searchDatasetsTool` directly, with set-equality on result ids (lines 21 and 35 of the block, e.g. `toEqual(["nm000001"])` after narrowing `subjects`); catalog-sort-published, modality-exact-token and search-vector-filter tests also import it.
Still missing: one equal-set case per bag filter; backend/test/mcp-route.test.ts:614 describe still holds only modality, task, has_hed (plus has_zarr at :263), and no `has_zarr_verified` / `include_unknown` NULL-row case outside the cap-counting tests.
`git log origin/dev --grep '#1436'` is empty.

## #1662
Verdict: reproduces
Stale 12.8 MB figure still at backend/src/mcp/server.ts:188 (runtime tool description), backend/src/mcp/tools/describe-dataset.ts:8, shared/contract/mcp.ts:740, backend/src/mcp/index-reader.ts:108-118 (comment) with `MAX_INDEX_BYTES = 24 * 1024 * 1024` at :121 unchanged.
`grep -n "12.8" backend/src/mcp/server.ts` matches; no cap change or nm000229 handling.

## #1298
Verdict: reproduces
src/commands/admin.ts:8295-8301 prints `account absent` in yellow and counts `mismatches.length + absent.length` as findings, closing with the "Fix a mismatch" sentence.

## #1324
Verdict: reproduces
backend/src/index.ts:488, :493, :525 still `export const NON_PROD_SANDBOX_CLEANUP_QUERY`, `PROD_SANDBOX_CLEANUP_QUERY`, `DEV_CRON_ALLOWLIST` (plus `export function __workerRouteTable` :461 and `dispatchQueueBatch` :1015).
backend/src/services/cron-safety.ts does not exist.

## #1569
Verdict: reproduces
No drop or flag of an unresolved identity DOI: backend/src/services/llm-enrich.ts:595-598 states IsIdenticalTo (importer-written) "must survive re-enrichment untouched"; LLM_RELATION_TYPES excludes it.
`grep -rn IsIdenticalTo backend/src` finds no resolution-based handling; `git log origin/dev --grep '#1569'` is empty.

## #530
Verdict: reproduces
backend/src/services/enrich-dataset.ts:536-542 still has the inline ORCID recovery with `before.match(/"([^"]+)":\s*\{[^{}]*$/)`; no `recoverOrcidsFromCorruptJson` function exists.

## #1472
Verdict: reproduces
backend/src/services/publication-orchestrator.ts:2299 `.catch(() => null)` in `hadAnonymousRequest` with no log; :2581-2584 `catch { // The returned warning is then the only record ... }` still silent.

## #1474
Verdict: reproduces
No CLI-side warning for fixture ids: `grep -rn "nm099998\|DEV_OWNED_FIXTURE_IDS" src` finds only an example line in src/commands/dataset.ts:760.

## #1754
Verdict: partly fixed
shared/readme-candidates.ts:17 `README_CANDIDATES` exists and is used by submission-gate.ts:132, anonymity-sweep.ts:439, license-lineage.ts, publication-review-inputs.ts, decision-card-inputs.ts, license-evidence.ts.
Still own lists: backend/src/services/enrich-dataset.ts:437 (`README.md`, `README`, `readme.md`), backend/src/services/dataset-reindex.ts:148 (`README`, `README.md`), backend/src/routes/webhooks/github.ts:70 (`README.md` only).

## #1918
Verdict: reproduces
backend/src/services/github/contents.ts:877-879 and src/lib/upload/finalize.ts:56-64 still carry the inline `includes` / `trimEnd()` rule; `withBidsignoreEntry` is used only under src/lib/repull and shared/standard-edits.

## #1869
Verdict: reproduces
shared/pr-review.ts:1372-1389 `factSource` has cases for description_*, title_*, name_* only; `original_text_altered`, `original_field_altered`, `recording_replaced` still fall to the default "found from the files, not by the reviewer".

## #1573
Verdict: reproduces
backend/src/services/citation-counts-sync.ts:56 `(await res.json())` with no content-length check, streamed cap or row cap (`grep -n "content-length\|MAX_" ` finds nothing).

## #633
Verdict: reproduces
Private `function s3OptionsFromEnv` still in backend/src/routes/data.ts:106, backend/src/services/page-bundle.ts:126 and backend/src/services/manifest-coverage.ts:89; backend/src/services/s3.ts exports no such helper.

## #631
Verdict: reproduces
`grep -c corrupt backend/src/services/manifest-coverage.ts` prints 0; no `kind: "corrupt"` state.

## #627
Verdict: reproduces
`grep -rn "backfill-needed" backend/src` prints nothing.

## #626
Verdict: reproduces
backend/src/services/github/dispatch.ts (central manifest dispatch, :110-190) treats only `!response.ok` as failure (:82 area); no `actions/runs` poll or dispatch ledger anywhere in backend/src/services/github.

## #1566
Verdict: reproduces
scripts/zarr/generate_zarr.py v7.3 reader (around :4267-4270, inside the function that opens h5py) reads `np.asarray(eeg["nbchan"][()]).ravel()` first and checks `value.size == 1` only after the full read; no `.shape` / `.size` check before the read.

## #1812
Verdict: reproduces
scripts/zarr/generate_zarr.py: `AnnexObjectMissing` is raised only in the remote fetch path (:6699-6730); the local path (:7375-7386, :7686 `FdtDeclarationRefused ... run git annex get`) has no pre-check and no local wording.

## #1809
Verdict: reproduces
scripts/zarr/find_collapsed_channel_stores.py:573 `["git", "-C", repo_dir, "ls-tree", "-r", "--name-only", commit]` has no `-z` (generate_zarr.py:6010 already uses `-z`).

## #1838
Verdict: partly fixed
Code comment already says five: scripts/scrub/s3/zarr-json.ts:82-84 lists `brainvision_dropped_bytes` among five flags.
ADR 0085 still says four: .context/decisions/0085-a-privacy-correction-scrubs-every-version-in-place.md:221 and :399 (owner-decision item per the issue); runbook not checked.

## #1919
Verdict: reproduces
scripts/scrub/git/git-lib.ts:1701 `locationLogs` still uses `examinekey --batch --format=${hashdirlower}${key}.log\n`; the escaped read exists only in `readLocationLogsAt` (:1844, via `annexKeyFile` at :1753).

## #1866
Verdict: reproduces
`grep -rn "run-bids-validation" .github test scripts/validator` finds no sparse-checkout entry in .github/workflows/test.yml and no test asserting the central filter; scripts/validator/compare-gating.sh:189-193 still carries the hand copy.

## #1883
Verdict: reproduces
scripts/ci/pr-review-original.ts:1025-1050 `markupHides` checks only `<`-based markup; `hidesText` (:1075) adds `opensLinkDefinition`; no `![` open-image handling and no fence-marker (backtick or tilde) rule.

## #1973
Verdict: reproduces
The claim "each with a test that fails when its line is changed" is still in the headers of the listed files (e.g. backend/test/openneuro-snapshots.test.ts:9, upstream-backfill-route.test.ts:7, upstream-repull-advance.test.ts:15, test/admin-pr-reviews-repull.test.ts:9); no audit commit (`git log --grep '#1973'` is empty).

## #2125
Verdict: reproduces
No parity test pins backend/test/fixtures/annex-key-vectors.json to the central repository: `grep -rn "annex-key-vectors\|annex_key_vectors" .github test backend/test` finds only the self-reference in backend/test/manifest-checksum-key.test.ts:185-192; test.yml has no sparse checkout for it; the `git annex calckey` loop (:141-155) still has no explicit per-backend expected lengths.

## #955
Verdict: reproduces
src/lib/exemplar-clone.ts:601 still `Exemplar ${xxId} already exists, continuing...`; :777 still advises "Re-run finalize to retry" and :453 "Re-run to resume"; no finalize-only entry point and no handling of the existing git-annex branch or remote UUID in the file (`grep -n "initremote\|non-fast" src/lib/exemplar-clone.ts` finds no recovery).
