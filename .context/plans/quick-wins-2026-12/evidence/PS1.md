# PS1: pre-screen of 29 issues against origin/dev

Checked 2026-12-02 in /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-ps1
HEAD        = bc2bd984f7072ca275def1c5ead9bb56f3da9083
origin/dev  = bc2bd984f7072ca275def1c5ead9bb56f3da9083
Totals: reproduces 26, partly fixed 3 (#1094, #1052, #1018), fixed 0, superseded 0.
Live repros ran locally with an isolated NEMAR_CONFIG_DIR and `env -i`; no API, staging or production contact.

## #1427
Verdict: reproduces
test/auth-passwordless.test.ts:627-635 still signs in as the fixed PROFILE_EMAIL "pl-profile-patch@nemar.test"; its comment still predicts the 429 past 5 runs/hour.
signIn() (line 609) still asserts a bare `expect(req.status).toBe(200)`, no rate-limit message.
No commit mentions #1427 (`git log origin/dev --grep='#1427'` empty); no seed-web-user session minting added.

## #1318
Verdict: reproduces
.github/workflows/test.yml:1826-1828: `passwordless-auth-test` runs only `if email == 'true' && (ref == main || base_ref == main)`.
grep of .github/workflows shows no other workflow (nightly-tests.yml included) runs auth-passwordless.test.ts.

## #1094
Verdict: partly fixed
Commit f2da9664 (#2058) added .github/actions/install-git-annex/action.yml: cached .debs, bounded apt retry; test.yml jobs now call it (lines 593, 886, 1459, 1737).
Still apt (`apt-get update` + install) on a cache miss; no standalone tarball; no audit dropping the install from tiers that never shell out to git-annex.
Check: `grep -n "apt-get\|annex-debs" .github/actions/install-git-annex/action.yml`.

## #1275
Verdict: reproduces
scripts/d1-migration-check.ts has no seed or dirty-fixture mode: `grep -n -i "seed\|dirty\|argv" scripts/d1-migration-check.ts` prints nothing.
Header still says it proves ordering and D1 syntax limits only; `git log origin/dev --grep='1275'` empty.

## #1756
Verdict: reproduces
.rules/git.md:89 "2. Branch from main" and :109 `git rebase origin/main`; AGENTS.md:125 says `git worktree add <path> -b <branch> origin/dev`.
.rules/git.md:23 still spells "behaviour".

## #2143
Verdict: reproduces
Live repro on origin/dev: config.json = `{"activeAccount": "x", "accounts": {`, `NEMAR_CONFIG_DIR=<isolated> bun run src/index.ts auth status` prints "JSON Parse error: Expected '}'" then the "Run again with --debug and attach the log to a new issue" line, exit=1.
src/lib/config.ts uses `conf` with no catch around the read; no "not valid JSON" message exists in src. (Another worker is implementing this.)

## #1840
Verdict: reproduces
Live repro: a local Bun.serve answering 400 `{"error":{"issues":[{"message":"Required"}]}}`, then `request("/x")` from src/lib/api/client.ts gives `message = [object Object]`.
src/lib/api/client.ts:~296-298 `primary = ... (data.error as string) || (data.message as string)`, no object branch; no test mentions it.

## #1299
Verdict: reproduces
src/commands/auth.ts:404-413 `printDeviceOutcomeFailure` prints the sentence and sets process.exitCode only; it never calls markReportedExit.
src/index.ts:151-168 exit hook still prints "Run again with --debug and attach the log..." for exit 1 unless wasReportedExit(). auth.ts only calls markReportedExit at :1569 and :1624.

## #1300
Verdict: reproduces
src/commands/auth.ts:1273-1301 `logoutAction` calls revokeStoredKey then prints only "Logged out successfully"; revokeStoredKey (1233-1263) prints on paste-key kept (1247) and on failure (1260) but nothing after a successful device-key revoke.

## #1322
Verdict: reproduces
src/commands/auth.ts:928-1015: `auth status --refresh` makes one `getCurrentUser()` attempt, no retry for a freshly minted key; the failure path still ends in "unknown (refresh failed; showing cached account)" (line 1015).
Only the reason string on the failure line exists; `git log origin/dev --grep='1322'` empty. The one-off flake itself is not reproducible from code.

## #1220
Verdict: reproduces
Live: `bun run src/index.ts sandbox run -v` prints `0.10.68-dev4` (the version) instead of running the sandbox.
src/index.ts:191 `.version(version, "-v, --version", ...)` plus :193 global `--verbose`; src/commands/sandbox.ts:52 still declares `-v, --verbose`; no enablePositionalOptions/passThroughOptions in src/index.ts.

## #1259
Verdict: reproduces
`recordStep` is fed only by src/lib/cli-output.ts:45 (printStepFailure, 13 callers) and src/commands/auth.ts:566,574; no Ora prototype patch or shared spinner helper.
recordHttpExchange is used only in src/lib/api/client.ts and debug-log.ts; raw fetch() remains at src/lib/update-check.ts:101, src/lib/openneuro.ts:58,185,252,354,374, src/lib/import-openneuro.ts:764.

## #921
Verdict: reproduces
Each name still defined with no non-test consumer: requestUploadUrls (src/lib/api/data.ts:20), checkAWSCredentials (src/lib/git-annex/prereq.ts:168), getDatasetStats (repo-state.ts:17), registerSSHKey/checkSSHKeyStatus (src/lib/api/auth.ts:179,195), second `UploadProgress` (git-annex/transfer.ts:22 vs upload-progress.ts:33).
They survive only in the export-surface tests (test/api-export-surface.unit.test.ts, test/git-annex-export-surface.unit.test.ts). Both `checkGitHubSSH` (prereq.ts:113) and private `testGitHubSsh` (github.ts:21) still exist.

## #1744
Verdict: reproduces
src/commands/dataset.ts:2811 and :2992 print "No datasets match your filters." / "No datasets match your search." with no vocabulary pointer.
shared/modality-filter.ts MODALITY_FILTER_DESCRIPTION (lines 35-39) has no example values and no "read the facets first".

## #1449
Verdict: reproduces
Ran `bun run build` in the worktree: `ls -l dist/index.js` gives `-rw-r--r--` (not executable); the build script's `sed ... > tmp && mv` drops the bit, and .github/workflows/npm-publish.yml has no chmod step (only scripts/bump-version.sh:218 chmods, before publish).
README.md:36-41 install section says nothing about permissions.

## #2150
Verdict: reproduces
backend/src/routes/zarr-data.ts:155 `decodeURIComponent(rawRest ?? "")` and :503-505 `c.req.path.slice(...)` then `decodeURIComponent(rawRest)`; no bidsPathAfterMount/decodeBidsPath use in the file (grep empty).

## #2132
Verdict: reproduces
backend/src/services/search-query.ts:176 `analyzeQuery(db, query)` takes no option; backend/src/services/dataset-search.ts:1253 calls `analyzeQuery(db, trimmed)`; `grep -rn "correct=" backend/src` finds no parameter handling.

## #1479
Verdict: reproduces
backend/src/routes/datasets/catalog.ts:541 `ORDER BY d.name ASC` (no TRIM); no migration under backend/src/db/migrations (latest 0171) matches `TRIM(name)` on datasets; no name trim in src/lib/import-openneuro.ts.

## #1303
Verdict: reproduces
backend/src/routes/users.ts:316-366: the `/users/me` response selects city/country in the query (lines ~243-244) but the returned `user` object has no city, country or upload_access_requested_at (awk over lines 316-420 finds only the type at 410-412).

## #1530
Verdict: reproduces
backend/src/services/s3.ts:70-85 `assertValidS3Key` rejects "..", leading "/", "\\" and NUL only; no "#" or "?" check (same in generatePresignedPutUrls, line ~100).

## #1561
Verdict: reproduces
backend/src/routes/admin/notices.ts:76-81 `expires_at: z.string().datetime({offset:true}).refine(hasRealUtcOffset, ...)` with no year bound; NEWS_PUBLISHED_YEAR_MIN/MAX exist only in backend/src/routes/admin/news.ts:85-90.

## #1555
Verdict: reproduces
backend/src/routes/admin/datasets-lifecycle.ts:~1868-1904 `reindex/bulk` body takes filter/skip_enrichment/skip_sync/older_than_days; no `limit` or `after`, no `dataset_id > ?`. The keyset pattern exists only in vectorize reindex-all (:2051-2077).

## #1052
Verdict: partly fixed
backend/src/services/github/repos.ts:54-85 `validateGitHubUsername` now returns {status: found|not_found|unavailable}; 404 is not_found, other non-OK and transport errors are unavailable; callers map it (routes/auth.ts:131, auth-web.ts:1130 answer 503). Earliest commit with GitHubUserLookup: 47e402d7.
Still a bare `fetch` (repos.ts:60), not githubFetchWithRetry (used elsewhere in the same file, :448).

## #1018
Verdict: partly fixed
Route-level tests exist for two of the three gated routes: backend/test/dataset-create-explicit-id.test.ts:164-167,203-210 (POST /datasets, service_access=0 gives 403 SERVICE_ACCESS_ERROR; commit 7e056d9a) and backend/test/upload-gate-message-route.test.ts (POST /:id/upload-urls, 403 and the allowed case; 47e402d7).
No route-level test for POST /:id/upload-credentials: only backend/test/upload-gate.unit.test.ts (comment) and the live-tier test/iam-removal.test.ts. Check: `grep -rn "upload-credentials" backend/test`.

## #308
Verdict: reproduces
test/iam-removal.test.ts still has the same 12 tests; `grep -n "revoked\|403\|GetObject\|scop" test/iam-removal.test.ts` shows no revoked-user, non-collaborator 403, download-credentials rejection or upload-scope test (only a `[403,404]` accept at :272).
Only two files mention download-credentials (that test and the route inventory).

## #629
Verdict: reproduces
No `resolveWebhookSecret` anywhere; `NEMAR_WEBHOOK_TOKEN ?? GITHUB_WEBHOOK_SECRET` is inlined in 7 places under backend/src/routes/callbacks/ (llm-enrich.ts:50, version-doi.ts:52,188, archive-ready.ts:213, zarr-ready.ts:304, records-ready.ts:39, import-state.ts:79).
No unit test of the truth table or the empty-string case; the fallback is exercised only incidentally (backend/test/webhook-version-doi-anonymous.test.ts:99).

## #1716
Verdict: reproduces
`grep -rn "counter did not persist" backend/src` is empty; backend/src/middleware/rateLimit.ts has no read-back after the site-sourced write.

## #1717
Verdict: reproduces
backend/src/middleware/rateLimit.ts:1166-1171 `__UnattributedReason` is still absent | too-long | first-entry-not-an-ip | unspecified-or-loopback; no `non-public-address`, no RFC 1918/CGNAT/link-local handling.

## #1712
Verdict: reproduces
backend/src/middleware/rateLimit.ts:1324-1327 still `console.log("[rate-limit] counting a request without CF-Connecting-IP by its forwarded visitor", ...)`.
.context/decisions/0098-*.md:220-223 still says "The verification gate has not been run"; the issue's own comment says production keying is confirmed, so the demotion is pending, not done.
