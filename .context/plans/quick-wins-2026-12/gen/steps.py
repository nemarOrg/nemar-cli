# Step table for the quick-wins manager loop (lead-authored).
# kind: fix | verify | pr | outline | held
# Fields: id, kind, title, issues, tier, timebox, depends, scope, tests, design, lane
S = []


def step(id, kind, title, issues, scope=(), tests=(), design="", tier="worker",
         timebox="S, 2 h; escalate at 4 h or two failed approaches", depends=(), lane=""):
    S.append(dict(id=id, kind=kind, title=title, issues=list(issues), scope=list(scope),
                  tests=list(tests), design=design, tier=tier, timebox=timebox,
                  depends=list(depends), lane=lane or id[0]))


# ---------------- Lane A: verify-and-close, outside and owner PRs ----------------
step("A1", "verify", "Verify closure candidates: tests and CI", [1843, 1620, 2127, 1166],
     design="#1620 is the same defect as #1843: if fixed, both close, #1620 pointing at #1843. "
            "#2127: fixed only if .github/workflows/test.yml no longer checks out a nemar-process feature branch; #2136 is its duplicate and closes with it. "
            "#1166: fixed only if all three named sweep services carry a runtime non-production guard and a test.")
step("A2", "verify", "Verify closure candidates: data plane and manifest", [2118, 1419, 1516, 1515, 1977],
     design="Read-only probes of the public data plane are allowed (named User-Agent, never Python-urllib's default). "
            "#2118: fixed if the on003104 v1.0.0 manifest has no checksum carrying a file extension; remaining malformed keys belong to #2123, not this issue. "
            "#1419: fixed if a brokered git file answers with a Content-Length equal to its manifest size. "
            "#1977: code merged in PR #1978; verdict is 'partly' unless a dev-host read was recorded.")
step("A3", "verify", "Verify superseded trackers", [1757, 1585, 522],
     design="#1585 says it is superseded by the compute program epics; #522 by #1764 (QA sync retired). "
            "#1757: fixed if hallu-zarr runs parallel slots on dev (PR #1758, release #1760). "
            "A superseded issue closes as 'not planned' with a pointer to its successor.")
step("A4", "pr", "Bring outside PR #2173 (#2140, #2141) to merge", [2140, 2141],
     scope=["the files PR #2173 already changes, and their tests"],
     tests=["test/upload-steps.unit.test.ts"],
     tier="worker-hard", timebox="M, 1 day; escalate at 2 days or two failed approaches",
     design="The PR is Bru's fork branch fix/adjusted-push-and-data-resume-2140-2141 with maintainer edits allowed. "
            "Merge origin/dev into it (never rebase, never force-push), resolve conflicts, run the gates, and fix review findings the manager sends. "
            "Data-integrity findings (annex present records, credential renewal) go to the advisor before fixing.")
step("A5", "pr", "Bring outside PR #2231 (#2230) to merge", [2230],
     scope=["the files PR #2231 already changes, and their tests"],
     design="Bru's fork branch fix/renew-credentials-retry, maintainer edits allowed. Merge origin/dev in (no rebase, no force-push). "
            "Its CI was red on 2026-11-20 (api-test, integration-dev, unit-pure shard 4): classify each failure as the diff's or the base's before fixing. "
            "Touches the same renewal path as A4: A5 starts after A4 merges.",
     depends=["A4"])
step("A6", "held", "Owner PR #2210 (#2209, remove owner/admin review skip)", [2209],
     design="Owner's own reviewed PR, 13 days behind dev, its ADR 0127 number may now collide. Waits on the owner's answer to Q1.")

# ---------------- Lane B: CI and test reliability ----------------
step("B1", "fix", "Deterministic flaky unit tests (readdir order, base64 kty, scrub timeout)", [2170, 2172, 2174],
     scope=["backend/test/compute-ledger.test.ts", "backend/test/oidc-keys.test.ts", "test/identifier-scrub.test.ts"],
     tests=["backend/test/compute-ledger.test.ts", "backend/test/oidc-keys.test.ts", "test/identifier-scrub.test.ts"],
     design="Test-only changes. #2170: sort the migration list before asserting. #2172: decode the ciphertext and assert on bytes, or assert it does not parse as JSON; never a substring search of base64. "
            "#2174: measure the test's wall time on this machine three times, then give that one test an explicit timeout of at least 3x the slowest run; no file-wide or global timeout change.")
step("B2", "fix", "Unit tier must not reach real network (page bundle S3, OpenNeuro S3)", [1548, 1313],
     scope=["backend/test/anonymity-identifier-withheld.test.ts", "backend/test/helpers/s3-manifest-standin.ts", "test/openneuro.test.ts", ".github/workflows/test.yml"],
     tests=["backend/test/anonymity-identifier-withheld.test.ts", "test/openneuro.test.ts"],
     design="#1548: point the test's env at the existing S3 stand-in helper. #1313: move the OpenNeuro S3 test out of the unit-pure tier into the live tier by the same mechanism other live tests use (read .memory/ci-tier-grep-and-checks-exit-code.md first); do not delete it.")
step("B3", "fix", "Bounded timeouts for slow backend tests in unit-pure", [1885], depends=["B1"],
     scope=["the backend test files named in #1885 and its comments"],
     tests=["the files named in #1885"],
     design="Only per-test timeouts on the tests #1885 names, each set from a measured time (3x the slowest of three local runs), with the measurement quoted in the PR. No global or preload timeout change.")
step("B4", "fix", "Workflow tests must not leak temp directories", [1876],
     scope=["test/pr-review-workflow.test.ts", "test helpers it imports"],
     tests=["test/pr-review-workflow.test.ts"],
     design="Each created temp directory is removed in afterEach/afterAll. Acceptance counts `pr-review-*`, `publication-review-*` and `reporter-*` entries in $TMPDIR before and after one run: the count must not grow.")
step("B5", "fix", "api-test survives the dev Worker deploy window", [1798],
     scope=["test/setup.ts"], tests=["test/api.test.ts"],
     design="Retry only connection-level errors (ECONNRESET, ECONNREFUSED) in testRequest, at most 3 attempts with 2 s backoff; never retry an HTTP status. A unit test drives the retry with a Bun.serve stand-in that closes the first connection.")
step("B6", "fix", "passwordless-auth-test: run on dev PRs and stop exhausting the 5/hour budget", [1427, 1318],
     scope=["test/auth-passwordless.test.ts", ".github/workflows/test.yml"], tests=["test/auth-passwordless.test.ts"],
     tier="worker-hard", timebox="M, 4 h; escalate at 8 h or two failed approaches",
     design="Read .memory/release-pr-reruns-exhaust-email-budget.md first. The rate limit in production code is not changed. Settled: the test signs in with a per-run address (plus-tag of the fixed test address with the run id), so reruns do not share one bucket; "
            "and the job also runs on pull requests into dev when email-related paths change. If the plus-tag address is rejected by the backend's email rules, stop and report.")
step("B7", "fix", "Cache git-annex install in CI", [1094], depends=["B6"],
     scope=[".github/workflows/test.yml"], tests=[],
     design="Replace the three apt installs with one shared mechanism (a cached .deb via actions/cache keyed on the git-annex version, or the standalone tarball). Acceptance is the PR's own CI: the three jobs pass and each install step takes under 60 s (quote the step timings from the run).")
step("B8", "fix", "Tests and CI for the shared archive builder", [1045], depends=["B7"],
     scope=["scripts/emit_manifest.py", "scripts/patch_duration.py", "new tests under scripts/", ".github/workflows/test.yml"],
     tests=[], tier="worker-hard", timebox="M, 1 day; escalate at 2 days or two failed approaches",
     design="Characterization tests first (no behavior change), run with `uv run --with pytest pytest <file> -q`, wired into an existing Python job in test.yml with a path filter. Behavior fixes are out of scope; list defects found as patch notes.")
step("B9", "fix", "Migration check replays against seeded dirty data", [1275],
     scope=["scripts/d1-migration-check.ts", "a new fixture under scripts/ or test/fixtures/"], tests=[],
     design="Seed the dirty rows #1275 lists before the repair migrations run and assert the repaired state after. Acceptance: `bun run migrations:d1-check` passes, and fails when the 0077 repair statement is removed (revert check).")
step("B10", "fix", "Branch base in .rules/git.md is dev", [1756],
     scope=[".rules/git.md"], tests=[], timebox="XS, 30 min; escalate at 1 h",
     design="Docs only: change the branch base and rebase target to origin/dev to match AGENTS.md. Put [skip ci] on the commit only if no workflow reads .rules/ (check the path filters).")
step("B11", "fix", "Biome covers backend/src, shared, scripts/ci and tests in CI", [1890, 936], depends=["B8"],
     scope=["package.json", "backend/package.json", "biome.json", ".github/workflows/test.yml", "files Biome's safe fixes touch"],
     tests=[], tier="worker", timebox="M, 4 h; escalate at 8 h",
     design="Runs alone: no other step may be active while it is (it touches many files). Extend `lint` to the new paths and apply only `biome check --write` safe fixes, as a separate formatting-only commit. "
            "If remaining non-fixable diagnostics exceed 50, stop and report the counts by rule and directory instead of fixing them.")
step("B12", "fix", "Type-check test files", [1444], depends=["B11"],
     scope=["tsconfig files", "package.json typecheck script", "test/ and backend/test/ files with type errors"],
     tests=[], tier="worker", timebox="M, 1 day; escalate at 2 days",
     design="Runs alone (touches many test files). Add the test directories to typecheck through a separate tsconfig. If the first run reports more than 80 errors, stop and report the counts by file.")

# ---------------- Lane C: CLI client ----------------
step("C1", "fix", "Corrupted config.json names the file and the fix", [2143],
     scope=["src/lib/config.ts", "its tests"], tests=["test/config.test.ts"],
     design="On a JSON parse failure print the config path, say it is not valid JSON, and suggest moving it aside; exit non-zero; never overwrite or delete the file. Wording goes through the existing CLI error helpers.")
step("C2", "fix", "Show the first validation issue instead of [object Object]", [1840],
     scope=["src/lib/api/client.ts", "its tests"], tests=["test/api-client.test.ts"],
     design="When `error` is an object with zod issues, the message is the first issue's path and message; any other object is JSON-stringified (bounded to 500 characters).")
step("C3", "fix", "Auth messages: expiry, logout, refresh after sign-in", [1299, 1300, 1322],
     scope=["src/commands/auth.ts", "src/lib/ (auth helpers it calls)", "their tests"], tests=[],
     design="#1299: an expired device code prints only the intended sentence, no bug-report hint. #1300: logout says this machine's key was revoked. "
            "#1322: reproduce first; if it is a race against key propagation, retry the refresh once after 2 s on a 401 only. Copy about tiers or upload access comes only from shared/contract/account-copy.ts.")
step("C4", "fix", "Subcommand -v/--verbose no longer shadowed", [1220], depends=["C3"],
     scope=["src/index.ts", "src/commands/sandbox.ts", "src/commands/dataset.ts", "src/commands/admin.ts", "their tests"], tests=[],
     tier="worker-hard", timebox="M, 4 h; escalate at 8 h",
     design="Settled: root -v stays version; subcommands drop their own -v short flag and read the global --verbose. Acceptance runs `bun run src/index.ts sandbox --help` and `bun run src/index.ts dataset --help` and quotes that no -v short flag remains there, plus a test asserting `--verbose` reaches the subcommand.")
step("C5", "fix", "--debug records failing steps beyond upload", [1259], depends=["C2"],
     scope=["src/lib/debug-log.ts", "src/lib/cli-output.ts", "the call sites #1259 names", "their tests"], tests=[],
     design="Route the named non-upload failures through printStepFailure (or recordStep directly). One test per new call site family asserts the bundle carries the step.")
step("C6", "fix", "Remove dead exports in lib/api and lib/git-annex", [921], depends=["C5"],
     scope=["src/lib/api/", "src/lib/git-annex/", "src/lib/upload-progress.ts"], tests=[],
     design="For each export #921 lists: delete when `grep -rn <name> src test backend shared scripts` finds no consumer; otherwise leave it and say why. The SSH-probe duplication is unified only if both callers keep identical behavior under their existing tests.")
step("C7", "fix", "Empty modality filter shows the vocabulary (CLI and MCP)", [1744],
     scope=["shared/modality-filter.ts", "the CLI search command", "backend/src/mcp/tools/search-datasets.ts", "their tests"], tests=[],
     design="The vocabulary text is generated from the one declared modality list (read .memory/generate-the-prose-not-just-the-names.md); CLI and MCP print the same sentence.")
step("C8", "fix", "Install docs: executable bit after bun install -g", [1449],
     scope=["README.md", "scripts/postinstall-check.mjs", "its tests"], tests=[],
     design="Reproduce first in a temp BUN_INSTALL. If the bit is missing, fix the cause (the build's shebang or the bin entry) and document the workaround in README; if it reproduces nowhere, document it only and say so.")
step("C9", "outline", "Publication review Phase 2 and 3 leftovers", [1766, 1773],
     design="Completed at checkpoint CP1: the lead reads both checklists against dev and splits them into cards or closes ticked items.")
step("C10", "outline", "Release-review test and type gaps (0.9.7, 0.10.8)", [1056, 1533],
     design="Completed at CP1, same way as C9.")

# ---------------- Lane D: backend API ----------------
step("D1", "fix", "zarr data route decodes the path once", [2150],
     scope=["backend/src/routes/zarr-data.ts", "its tests"], tests=[],
     design="Use the path as Hono delivers it (already decodeURI'd) and decode only the component encoding once; a stray % answers 400, not a throw. Tests: %2525 maps to %25, a stray % gives 400.")
step("D2", "fix", "Search accepts correct=0", [2132],
     scope=["backend/src/services/search-query.ts", "the search route", "shared/openapi.json (regenerated)", "their tests"], tests=[],
     design="correct=0 disables correction and omits corrected_query; any other value keeps today's behavior. Regenerate openapi with `bun run generate-openapi`. ADR 0116 stays as is.")
step("D3", "fix", "Trim dataset names at write and in stored rows", [1479],
     scope=["the import and enrichment code that writes datasets.name", "one new D1 migration", "their tests"], tests=[],
     design="Trim at every write site of datasets.name; one migration `UPDATE datasets SET name = trim(name) WHERE name <> trim(name)`, numbered above the highest on origin/dev at dispatch. Check with `bun run migrations:d1-check`.")
step("D4", "fix", "GET /users/me carries city, country, upload_access_requested_at", [1303],
     scope=["backend/src/routes/users.ts", "shared/contract (the users/me schema)", "their tests"], tests=[],
     design="Same values and names as GET /auth/me. Enumerate the live response keys in the test (read .memory/whole-row-select-defeats-field-withholding.md); no SELECT *.")
step("D5", "fix", "Input hardening: S3 key # and ?, notice expiry year", [1530, 1561],
     scope=["backend/src/services/s3.ts (assertValidS3Key only)", "backend/src/routes/admin/news.ts", "their tests"], tests=[],
     design="#1530: reject # and ? raw and decoded. #1561: accept years 0000-9999 only where SQLite datetime() parses the value (test 9999-12-31 and 10000)."
     )
step("D6", "fix", "Bulk reindex per-request dataset cap", [1555],
     scope=["backend/src/routes/admin/datasets-lifecycle.ts", "the CLI command that calls it", "their tests"], tests=[],
     design="Cap 25 datasets per request; a larger match answers with the first 25 done and a cursor for the rest. The CLI loops on the cursor.")
step("D7", "fix", "validateGitHubUsername distinguishes 404 from outage", [1052],
     scope=["backend/src/services/github/repos.ts", "backend/src/routes/auth.ts", "backend/src/routes/auth-web.ts", "backend/src/routes/users.ts", "their tests"], tests=[],
     design="Use the retry transport; 404 means not found; 403/429/5xx after retries means unavailable and callers answer 503 with a retry hint, never 'user does not exist'. Tests use a Bun.serve GitHub stand-in.")
step("D8", "fix", "Route-level and helper tests: upload gate, IAM removal, webhook secret", [1018, 308, 629],
     scope=["new or existing test files only"], tests=["test/iam-removal.test.ts"],
     design="Test-only. Each new test is shown to fail by a one-line mutation of the code under test (quote the mutation and the failure).")
step("D9", "fix", "Limiter: non-public forwarded addresses and a persistence canary", [1717, 1716],
     scope=["backend/src/middleware/rateLimit.ts", "its tests"], tests=[],
     tier="worker-hard", timebox="M, 4 h; escalate at 8 h",
     design="#1717: RFC 1918, CGNAT 100.64/10, link-local, ULA fc00::/7 become unattributed like loopback. #1716: after a counted put, a read-back miss logs once per isolate per window. #1712 is not in scope.")
step("D10", "fix", "Exemplar source value inside the declared enum", [1441],
     scope=["backend/src/routes/admin/exemplar.ts", "shared/contract/dataset.ts", "shared/facets.ts", "scripts/exemplar-fleet.json", "a migration if stored rows need it", "their tests"], tests=[],
     tier="worker-hard", timebox="M, 4 h; escalate at 8 h",
     design="Stop and ask the lead before choosing between adding 'nemar-exemplar' to the enum and writing an existing value: the choice changes the public source facet.")
step("D11", "fix", "search_datasets: tool-level tests and the parity table", [1473, 1436],
     scope=["backend/test/mcp-schema-parity.test.ts", "backend/test/mcp-route.test.ts", "backend/src/mcp/tools/search-datasets.ts (only for the three semantics gaps)"],
     tests=["backend/test/mcp-schema-parity.test.ts", "backend/test/mcp-route.test.ts"],
     design="Parity table covers every filter; one test invokes the tool through the MCP route. The three semantics gaps in #1436 are fixed only if each is a one-line change; otherwise report them as patch notes.", depends=["C7"])
step("D12", "fix", "MCP index-size figures and the nm000229 inline cap", [1662],
     scope=["backend/src/mcp/", "shared/contract/mcp.ts", "their tests"], tests=[],
     design="Measure the current largest index.json from the public data plane (named User-Agent) and quote it; comments and the tool description carry the measured figure and its date. Raising the cap is out of scope unless the issue's own numbers show it fits the Worker memory bound; otherwise report.", depends=["D11"])
step("D13", "fix", "Data-plane metadata.json passes neuroschema conformance", [1247],
     scope=["backend/src/services/data-router.ts", "test/contract-neuroschema.test.ts"], tests=["test/contract-neuroschema.test.ts"],
     design="Fix the three fields at the producer; the vendored schema is not edited.")
step("D14", "fix", "doctor kinds: absent operational account is informational", [1298],
     scope=["the doctor kinds code in src/ and backend/src/", "their tests"], tests=[],
     design="Absent operational accounts print as info and are not counted as findings; exit 0 when they are the only items.")
step("D15", "fix", "wrangler dev --local starts: index.ts exports only handlers", [1324],
     scope=["backend/src/index.ts", "backend/src/services/cron-safety.ts", "tests that import the moved constants"], tests=["backend/test/cron-dev-safety.test.ts"],
     design="Move the non-handler exports to a module and import them where used. Acceptance: `cd backend && bunx cfman wrangler --account sccn dev -c wrangler-sccn.toml --env dev --local` serves GET /health locally, or, if cfman needs credentials it lacks, a test asserting index.ts exports only the default handler.")
step("D16", "fix", "Enrichment: drop unresolvable IsIdenticalTo, keep authors on corrupt ORCID JSON", [1569, 530],
     scope=["backend/src/services/enrich-dataset.ts", "its tests"], tests=[],
     tier="worker-hard", timebox="M, 4 h; escalate at 8 h",
     design="#1569: a related identifier that does not resolve is dropped and logged, decided by DOI prefix validity only (no network in enrichment). #530: the recovery keeps authors it cannot pair with an ORCID instead of dropping them.")
step("D17", "fix", "Publication tail jobs record their swallowed errors", [1472],
     scope=["backend/src/services/publication-orchestrator.ts", "its tests"], tests=[],
     design="Both paths stay non-fatal and log a structured line with the dataset id and error; hadAnonymousRequest's lookup failure is distinguishable from 'no request' in the log.")
step("D18", "fix", "Refuse a named publication of nm099998", [1474],
     scope=["the publish route and service", "backend/src/services/datasetId.ts", "their tests"], tests=[],
     tier="worker-hard", timebox="M, 4 h; escalate at 8 h",
     design="Hard rule and ADR 0065: a non-anonymous publication of nm099998 is refused by the backend with a clear code; the anonymous path is unchanged. Use the exported fixture constant, never a literal (read .memory/declare-sentinels-dont-guess-them.md).")
step("D19", "fix", "One README name list and one .bidsignore rule", [1754, 1918], depends=["D16"],
     scope=["shared/ (one new module or an existing one)", "backend/src/services/submission-gate.ts", "backend/src/services/anonymity-sweep.ts", "backend/src/services/enrich-dataset.ts", "backend/src/services/github/contents.ts", "src/lib/upload/finalize.ts", "their tests"], tests=["test/standard-edits-bidsignore.test.ts"],
     design="One exported list of the four BIDS README forms and one bidsignore function in shared/; every caller imports them. Behavior changes only where a caller's list was narrower than BIDS; list those in the PR.")
step("D20", "fix", "factSource text for three review finding codes", [1869],
     scope=["shared/pr-review.ts", "its tests"], tests=[],
     design="Each code gets its own sentence; a test asserts every FINDING_CODES member has a non-default factSource.")
step("D21", "fix", "citation-counts-sync bounds the manifest body", [1573],
     scope=["backend/src/services/citation-counts-sync.ts", "its tests"], tests=[],
     design="Cap 5 MiB via Content-Length and a streamed byte count; over the cap logs and skips the run. Test with a Bun.serve stand-in serving 6 MiB.")
step("D22", "fix", "Coverage probe: corrupt kind, error_kind, one s3OptionsFromEnv", [631, 632, 633, 627], depends=["D5"],
     scope=["backend/src/services/manifest-coverage.ts", "backend/src/services/page-bundle.ts", "backend/src/routes/data.ts", "backend/src/services/s3.ts", "their tests"], tests=[],
     tier="worker-hard", timebox="M, 1 day; escalate at 2 days",
     design="One exported s3OptionsFromEnv in s3.ts. Coverage results carry kind 'corrupt' for unparseable summary.json and an error_kind discriminator replacing status=0. #627: the page bundle carries a structured backfill_needed flag when summary.ok is false; it stays no-store.")
step("D23", "fix", "Unsigned-first fallback for redirects and presigned GETs", [583], depends=["D22", "D13"],
     scope=["backend/src/services/s3.ts", "backend/src/services/data-router.ts", "their tests"], tests=[],
     tier="worker-hard", timebox="M, 1 day; escalate at 2 days",
     design="Send to the advisor before coding: this is an access-path change on the data plane (private datasets must never get an unsigned URL). Read .memory/s3-403-is-not-absence.md.")
step("D24", "fix", "Manifest dispatch detects zero listeners; sweep heals by dispatch", [626, 1138],
     scope=["backend/src/services/github.ts or services/github/dispatch.ts", "the manifest integrity sweep service", "their tests"], tests=[],
     tier="worker-hard", timebox="M, 1 day; escalate at 2 days",
     design="Read .memory/manifest-healing-dispatch-over-rest.md. After a 204, confirm a workflow run appeared for the dataset repo within 60 s or report zero listeners. The daily sweep heals by repository_dispatch, not REST regeneration; the cron stays production-only.")

# ---------------- Lane E: pipeline and CI scripts ----------------
step("E1", "fix", "Converter bounds the v7.3 EEGLAB nbchan read", [1566],
     scope=["scripts/zarr/generate_zarr.py", "a test under scripts/zarr/"], tests=[],
     design="Same guard as the classic path (a scalar only). Python test run with `cd scripts/zarr && uv run --with pytest --with-requirements requirements.txt pytest <test file> -q`.")
step("E2", "fix", "Local mode emits annex_object_missing", [1812], depends=["E1"],
     scope=["scripts/zarr/generate_zarr.py", "a test under scripts/zarr/"], tests=[],
     design="An unfetched annex pointer (a symlink into .git/annex/objects whose target is missing, or a pointer file) is classified annex_object_missing before any reader runs.")
step("E3", "fix", "Collapsed-channel detector lists trees with -z", [1809],
     scope=["scripts/zarr/find_collapsed_channel_stores.py", "a test under scripts/zarr/"], tests=[],
     design="git ls-tree -z --name-only and split on NUL; test with a non-ASCII recording name.")
step("E4", "fix", "Scrub counts five converter technical flags", [1838],
     scope=["scripts/scrub/s3/zarr-json.ts", "its tests", "docs in this repo that count the flags"], tests=[],
     design="Code and in-repo docs list all five flags from one exported list. ADR 0085 is not edited in place: if its count must change, stop and ask the lead (an ADR is superseded, never rewritten).")
step("E5", "fix", "locationLogs uses the escaped key file name", [1919],
     scope=["scripts/scrub/git/git-lib.ts", "test/scrub/git/location-logs-at.test.ts"], tests=["test/scrub/git/location-logs-at.test.ts"],
     design="Use git-annex's keyFile escaping (via examinekey '${hashdirlower}' plus the escaped name, or git annex's own format var if it exists); test with a key containing & and %.")
step("E6", "fix", "Validation comparison guards its annex filter copy", [1866],
     scope=["scripts/validator/compare-gating.sh", "a test that compares the filter text"], tests=[],
     design="A test fetches the central run-bids-validation.yml filter via authenticated raw (read .memory/github-raw-cdn-vs-rest-budget.md) or a pinned vendored copy, and fails when they differ. Prefer the vendored copy plus a drift check in the live tier.")
step("E7", "fix", "Hiding tripwire: alt text across a paragraph, fence by minor edit", [1883],
     scope=["scripts/ci/pr-review-original.ts", "its tests"], tests=[],
     design="Both gaps get a failing test first, then the fix.")
step("E8", "fix", "Re-pull test headers state only proven mutation kills", [1973],
     scope=["the twelve backend/test/upstream-* and openneuro-snapshots test files #1973 names (headers and tests only)"], tests=[],
     tier="worker", timebox="M, 1 day; escalate at 2 days",
     design="Read .memory/test-entry-point-not-callee.md (BSD sed traps). For each claim: run the mutation, confirm it applied, record kill or survive; a survivor gets a test or the claim is removed.")
step("E9", "fix", "Pin the annex key parser against the central generator", [2125], depends=["D22"],
     scope=["backend/src/services/manifest.ts", "backend/test/fixtures/annex-key-vectors.json", "backend/test/manifest-checksum-key.test.ts", "scripts/fixtures/annex_key_vectors.json", "test/dataset-workflow-parity.test.ts"], tests=["backend/test/manifest-checksum-key.test.ts", "test/dataset-workflow-parity.test.ts"],
     design="One vector file is the source; the other is checked byte-equal by a test.")
step("E10", "fix", "Exemplar create is retry-safe after partial failure", [955], depends=["D10"],
     scope=["the exemplar create command and backend route", "their tests"], tests=[],
     tier="worker-hard", timebox="M, 1 day; escalate at 2 days",
     design="Each stage checks whether it already ran and skips it. Exemplar ids (xx0999NN) are permanent; tests use stand-ins and never a real S3 bucket or GitHub repo (read .memory/standin-backend-must-not-name-real-repo.md).")

# ---------------- Lane F: compute small API (outline) ----------------
for fid, title, iss in [
    ("F1", "Compute user job view: name, log tail, attachment links, deletion time", [2079, 2094, 2095, 2096]),
    ("F2", "Compute admin access: count, order, last decision, single-account read", [2085, 2086, 2088]),
    ("F3", "Compute public reads: accepting jobs, open state, dataset eligibility", [2080, 2090, 2091]),
    ("F4", "Compute usage by pool and the orphan-leg index", [2078, 2131]),
    ("F5", "Compute: a dataset with nothing to process is not a failure", [2065]),
    ("F6", "Compute: job environment docs and include-glob flag", [2092, 2093]),
    ("F7", "Profile gaps list compute access under ORCID proof", [2098]),
]:
    step(fid, "outline", title, iss, design="Completed at CP2 by the lead from .context/compute-program/README.md and implementation-notes.md; compute switches are never touched.")

# ---------------- Held for the owner ----------------
for hid, title, iss, why in [
    ("H1", "Metadata-summary endpoint for the website", [520], "new public API shape the website consumes; needs the owner and website plan"),
    ("H2", "Duplicate detection for publish requests and uploads", [427], "product decision on what counts as a duplicate"),
    ("H3", "Dataset CHANGELOG check in dataset Actions", [1075], "changes nemarDatasets/.github, which runs on every dataset repo"),
    ("H4", "Central manifest workflow: s3_bucket input and authenticated canary", [1451, 1453], "nemarDatasets/.github change, runs fleet-wide"),
    ("H5", "Pages/Workers-Assets hosts refuse Python-urllib", [1357], "Cloudflare zone and website settings, outside this repo"),
    ("H6", "Downgrade the limiter site-caller log", [1712], "needs production keying confirmed first"),
    ("H7", "Weekly support-ticket digest mail", [1967], "new mail and cron: production-only by default, owner chooses recipients"),
    ("H8", "Channel count for MEG/iEEG/EMG", [949], "catalog semantics change visible on the website"),
    ("H9", "Version DOIs carry a DataCurator", [1261], "EZID DOI metadata on minted DOIs; owner decides backfill"),
    ("H10", "Admin dataset list by archive/zarr status", [1032], "website admin portal contract"),
    ("H11", "nemar docs command", [1476], "overlaps nemar admin docs; owner decides the surface"),
]:
    step(hid, "held", title, iss, design="Held: " + why + ".")

# Collision dependencies added by the lead (queue.md)
_extra = {'B6': ['B2'], 'D7': ['D4'], 'D14': ['C4'], 'D6': ['C4'], 'B11': []}
for _s in S:
    if _s['id'] in _extra:
        _s['depends'] = sorted(set(_s['depends']) | set(_extra[_s['id']]))


# ---------------- Pack review dispositions, 2026-12-02 (see plan.md appendix) ----------------
_by = {s["id"]: s for s in S}


def _upd(sid, **kw):
    _by[sid].update(kw)


def _hold(sid, why):
    _by[sid].update(kind="held", design="Held: " + why + ".", depends=[])


def _add(after, **kw):
    step(**kw)
    new = S.pop()
    S.insert([s["id"] for s in S].index(after) + 1, new)
    _by[new["id"]] = new


_by["A1"]["issues"] = [1843, 1620, 2127, 2136, 1166]
_upd("A4", design=_by["A4"]["design"] + " Push with `git push <fork remote> HEAD:fix/adjusted-push-and-data-resume-2140-2141`. Bru's PR body is not rewritten: append a 'Maintainer changes' section.")
_upd("A5", design=_by["A5"]["design"] + " Push with `git push <fork remote> HEAD:fix/renew-credentials-retry`. Append a 'Maintainer changes' section; never rewrite Bru's text.")
_upd("B5", tests=["test/setup-retry.unit.test.ts"],
     design="Create exactly test/setup-retry.unit.test.ts. Retry only ECONNRESET, and only for requests that cannot change state (GET, HEAD); at most 3 attempts with 2 s backoff; never retry an HTTP status and never ECONNREFUSED (setup.ts treats the dead-loopback ECONNREFUSED case deliberately). The unit test drives a Bun.serve stand-in that resets the first connection, and proves a POST is not retried.")
_upd("B6", tests=[], depends=["B2"],
     design="Follow #1427's own proposal: the handle test keeps its stable address (github_username is unique, so a per-run address orphans it and 409s every later run); every other sign-in uses freshEmail(); a 429 fails with a message naming the 5/hour code budget. "
            "The job runs on push to dev (after the dev Worker deploys), not on pull requests into dev (the PR's tests would hit an undeployed Worker). "
            "Acceptance: `grep -n freshEmail test/auth-passwordless.test.ts` shows every sign-in except the handle test, and `grep -n -A8 'passwordless-auth-test:' .github/workflows/test.yml` shows the push-to-dev condition. The live run is not possible locally: say so.")
_hold("B8", "issue #1045 is about the inline JavaScript in nemarDatasets/.github, another repository, and scripts/emit_manifest.py is not in this tree")
_upd("B11", depends=["B7"])
_upd("C1", tests=["test/config-corrupt.test.ts"], design=_by["C1"]["design"] + " Create exactly test/config-corrupt.test.ts.")
_upd("C2", tests=["test/api-client-error-message.test.ts"], design=_by["C2"]["design"] + " Create exactly test/api-client-error-message.test.ts.")
_upd("C3", depends=["C2"], scope=["src/commands/auth.ts", "src/lib/api/client.ts (only if #1322 reproduces)", "their tests"],
     design="#1299: an expired device code prints only the intended sentence, no bug-report hint. #1300: logout says this machine's key was revoked. "
            "#1322: add a retry only with reproduction evidence quoted (a test that shows the failing sequence); otherwise leave the code, say `Refs #1322` and report what you tried. Copy about tiers or upload access comes only from shared/contract/account-copy.ts.")
_upd("C4", scope=["src/index.ts", "src/commands/sandbox.ts", "src/commands/dataset.ts", "src/commands/admin.ts", "their tests"],
     design="Settled (lead): use Commander's enablePositionalOptions() on the root and passThroughOptions() where needed, so root -v stays version and every subcommand keeps its own -v/--verbose; no flag is removed. "
            "dataset validate's collectPassthroughArgs (dataset.ts ~630) and dataset search's workaround (dataset.ts ~2850) keep working; the workaround is removed only if a test shows it is no longer needed. "
            "Acceptance: tests that run `nemar sandbox -v ...` and `nemar dataset validate -v ...` through the CLI entry point and assert verbose took effect, and `nemar -v` prints the version.")
_upd("D3", scope=["the code that writes datasets.name: import, enrichment, backend/src/routes upload (upload.ts ~712), backend/src/routes/admin/exemplar.ts ~185", "one new D1 migration", "their tests"],
     design="Trim at every write site of datasets.name, with JS .trim(). One migration trims stored names numbered above the highest on origin/dev at dispatch; SQLite trim() strips only spaces, so the migration uses trim(name, ' ' || char(9,10,13)). "
            "Duplicate-name detection (upload.ts ~484 matches d.name = ?) compares trimmed values: add a test. The PR says the migration UPDATEs production rows when the owner releases. Check with `bun run migrations:d1-check`.")
_upd("D5", title="S3 key rejects # and ?", issues=[1530],
     scope=["backend/src/services/s3.ts (assertValidS3Key and the inline check in generatePresignedPutUrls)", "their tests"],
     design="Reject # and ? raw and decoded in both places, preferably by making the inline copy call assertValidS3Key.")
_add("D5", id="D5b", kind="fix", title="Notice expires_at year bound", issues=[1561],
     scope=["backend/src/routes/admin/notices.ts", "its tests"],
     design="Bound the year the same way news.ts does (NEWS_PUBLISHED_YEAR_MIN/MAX, 2000 to 2100; reuse the constants). Tests: 2100-12-31 accepted, 2101 and 1999 refused with 400.")
_upd("D6", design="Follow #1555: default limit 5, maximum 10 datasets per request, paginated with after / last_id / has_more exactly like vectorize/reindex-all. The CLI loops on the cursor.", depends=["C4"])
_upd("D9", title="Limiter: persistence canary", issues=[1716],
     design="#1716 only: after a counted put, a read-back miss logs once per isolate per window. #1717 waits on Q2.")
_add("D9", id="D9b", kind="held", title="Limiter: non-public forwarded addresses", issues=[1717],
     design="Held: waits on Q2 (do private ranges from a dev or private-network website deployment stay attributed?). When released: RFC 1918, CGNAT, link-local, ULA unattributed; TEST-NET ranges stay public.")
_add("D9b", id="D9c", kind="fix", title="Downgrade the limiter site-caller log", issues=[1712], depends=["D9"],
     scope=["backend/src/middleware/rateLimit.ts", "its tests"],
     design="Production keying is confirmed in a comment on #1712 (via #1709): quote that comment in the PR. Lower the log to debug level or remove it as #1712 proposes; if ADR 0098 records the verification step, the PR says where.")
_upd("D10", kind="outline", depends=["D3"], design="Outline until the lead decides the enum question at CP1 (add 'nemar-exemplar' to datasetSourceSchema, or write an existing value): the choice changes the public source facet.")
_upd("D12", design="Measure the current largest index.json from the public data plane (named User-Agent) and quote it; comments and the tool description carry the measured figure and its date. The inline-parse cap is not changed: report the numbers for nm000229 instead.")
_hold("D13", "#1247 leaves open whether the producer or the schema changes for each field, and metadata.json is consumed by the website and EEGDash; the lead decides field by field")
_upd("D14", depends=["C4"], scope=["src/commands/admin.ts (doctor kinds)", "src/lib/moved-commands.ts", "the backend doctor kinds route", "their tests"])
_upd("D15", scope=["backend/src/index.ts", "a new backend/src module for the moved constants", "tests that import the moved constants"],
     tests=["backend/test/cron-dev-safety.test.ts"],
     design="Move the non-handler exports to a module and import them where used. The gate is a new test asserting backend/src/index.ts exports only the default handler (enumerate Object.keys of the module); wrangler dev is not run.")
_upd("D16", tier="worker-hard",
     design="#1569: drop an IsIdenticalTo relation only when the existing stage 1d DOI resolution puts it in `unresolved`, never when it is in `failed`, following dropStaleDerivations. #530: the recovery keeps authors it cannot pair with an ORCID. "
            "Enrichment syncs to EZID, so this changes metadata on minted DOIs: the manager consults the advisor on the PR before merging.")
_upd("D18", title="CLI confirmation before approving a fixture's publication",
     scope=["src/commands/admin-publish-approve.ts", "a shared export of the fixture ids if the CLI cannot import DEV_OWNED_FIXTURE_IDS", "their tests"],
     tier="worker", depends=["D17"],
     design="Follow #1474: a warning, not a gate, on the CLI side; there is no server-side guard (ADR 0065). When the approved id is in DEV_OWNED_FIXTURE_IDS (backend/src/services/datasetId.ts) and the release is not anonymous, the CLI names what will be destroyed and asks for confirmation; --yes still proceeds. Tests through the CLI entry point.")
_upd("D19", depends=["D16"],
     scope=["shared/readme-candidates.ts", "shared/standard-edits/bidsignore.ts", "backend/src/services/submission-gate.ts", "backend/src/services/anonymity-sweep.ts", "backend/src/services/enrich-dataset.ts", "backend/src/services/github/contents.ts", "src/lib/upload/finalize.ts", "their tests"],
     design="README_CANDIDATES (shared/readme-candidates.ts) and withBidsignoreEntry (shared/standard-edits/bidsignore.ts) already exist: every caller imports them; no new module. Where enrichment's README list widens, new enrichments and EZID syncs follow: the PR says so.")
_upd("D22", title="One shared s3OptionsFromEnv", issues=[633], tier="worker", timebox="S, 2 h; escalate at 4 h",
     scope=["backend/src/services/s3.ts", "backend/src/routes/data.ts", "backend/src/services/page-bundle.ts", "backend/src/services/manifest-coverage.ts"],
     design="Pure refactor: one exported s3OptionsFromEnv in s3.ts, the three private copies removed; no behavior change, existing tests pass unchanged.")
_add("D22", id="D22b", kind="fix", title="Coverage probe: corrupt kind; page bundle logs backfill", issues=[631, 627], depends=["D22"],
     scope=["backend/src/services/manifest-coverage.ts", "backend/src/services/page-bundle.ts", "the CLI admin summary check table", "their tests"],
     design="#631: unparseable summary.json is kind 'corrupt', shown as such in the CLI table. #627: a structured log line when the bundle ships incomplete; the public page-bundle.json shape does not change.")
_add("D22b", id="D22c", kind="held", title="Coverage probe error_kind and cron escalation", issues=[632],
     design="Held: #632 changes when the cron escalates (majority_errored only on error_permission), an alerting policy the owner sets.")
_hold("D23", "a redirect cannot fall back on the client's 403, and anonymous deposits are public catalog rows over private storage (ADR 0065); not a quick win")
_upd("D24", title="Manifest dispatch detects zero listeners", issues=[626],
     design="Dispatches go to nemarDatasets/.github (services/github/dispatch.ts). After a --fix batch, one runs query on that central repo confirms a run per dispatched dataset, or reports zero listeners; no per-dispatch poll inside a request. Tests use a GitHub stand-in.")
_add("D24", id="D24b", kind="held", title="Manifest sweep heals by dispatch", issues=[1138],
     design="Held: an unattended production cron would fire central workflows in the shared org and write production manifests; overlaps #1136.")
_upd("E9", depends=["D22"])
S[:] = [s for s in S if s["id"] != "H6"]  # #1712 released as D9c
_upd("D4", depends=["D2"])  # shared/openapi.json regeneration

# ---------------- Owner answers, 2026-12-02 (Q1 to Q3) ----------------
_upd("A6", kind="pr", tier="worker", timebox="M, 4 h; escalate at 8 h",
     scope=["the files PR #2210 already changes, and their tests", "its ADR file and .context/decisions/README.md (renumbering only)"],
     tests=["test/adr-index.unit.test.ts"],
     design="Owner's PR, branch feature/review-owner-admin-policy in this repository (no fork). Merge origin/dev into it (no rebase, no force-push) and resolve the conflicts. "
            "If ADR 0127 is taken on dev, renumber this PR's ADR to the next free number, update every reference and the index, and fix the supersession note it adds to ADR 0107. "
            "Behavior is not changed: the two review rounds stand; the manager runs one delta review of the merge and renumbering only. Append a 'Refresh' section to the PR body; do not rewrite it.")
_upd("D9b", kind="fix", tier="worker-hard", timebox="M, 4 h; escalate at 8 h", depends=["D9c"],
     scope=["backend/src/middleware/rateLimit.ts", "its tests"],
     design="Owner decision Q1 2026-12-02 (Q2 on the board): forwarded RFC 1918 (10/8, 172.16/12, 192.168/16), CGNAT 100.64/10, link-local (169.254/16, fe80::/10) and ULA fc00::/7 addresses are unattributed in every environment, like loopback today. TEST-NET ranges (192.0.2/24, 198.51.100/24, 203.0.113/24, 2001:db8::/32) stay public. One test per range boundary, inside and just outside.")
_upd("D10", kind="fix", tier="worker", timebox="S, 2 h; escalate at 4 h",
     scope=["backend/src/routes/admin/exemplar.ts", "one new D1 migration", "scripts/exemplar-fleet.json if it carries the source", "their tests"],
     design="Owner decision Q3 2026-12-02: exemplar rows are written with source 'nemar'; datasetSourceSchema and the facet vocabulary are not changed. One migration sets source = 'nemar' WHERE source = 'nemar-exemplar', numbered above the highest on origin/dev and rechecked before the final push. Check with `bun run migrations:d1-check`.")
