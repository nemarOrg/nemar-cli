# ADR 0162: The default data host derives from the API host

**Status:** accepted
**Date:** 2026-12-04
**Accepted:** 2026-12-04
**Owner:** Seyed Yahya Shirazi

Issue #2822, epic #2813.

Partially supersedes [ADR 0114](0114-an-authenticated-data-host-is-read-through-the-clis-own-remote-and-credential-helper.md):
the clause that makes the build's default (`https://private.nemar.org`, or `https://private-test.nemar.org` in a dev build) the default of the CLI's data host list.
The rest of ADR 0114 stands: the list is still the only place a key may go besides the API, nothing a repository holds can add to it, and the special remote and the credential helper are unchanged.

## Context

ADR 0114 took the default data host from the build.
A run from source is a production build, so it offered its key to `https://private.nemar.org` whatever API that key belonged to.
On 2026-12-04 at 04:59:27 UTC a CI run aimed at the staging Worker did exactly that: one live suite stored the seeded test-admin key in the test process's shared configuration directory, a clone test in another file then ran signed in with it, the staging API answered 404, the clone fell back to the data hosts, and the production data host accepted the key against production accounts (run 47269931160).
The production copies of the seeded keys were revoked; the path that sent them was still open, from CI and from any developer's source run aimed at staging.

## Decision

1. **The default data host is the API host's.**
   `dataHostForApi(url)` in `src/lib/data-hosts.ts` reads the API URL the key is sent to, which is `getApiUrl()` (the override, then a dev build's own API, then the stored account, then the default).
   `api.nemar.org` and `nemar-api.sccn-org.workers.dev` give `https://private.nemar.org`; `api-test.nemar.org` and `nemar-api-dev.sccn-org.workers.dev` give `https://private-test.nemar.org`; every other host gives no default.
   Only the host decides: the path (the `/nemar` mount, a trailing slash) is ignored, the host is lower-cased and one trailing dot is removed, and a URL that does not parse, is not `https`, carries credentials or names a port other than 443 gives none, as does an unreadable configuration.
   `nemar dataset clone`, `nemar auth git-credential` and `git-annex-remote-nemar` all reach the list through this one function; `IS_DEV_BUILD` no longer appears in `src/lib/data-hosts.ts`.
2. **`NEMAR_DATA_HOSTS` cannot add a production host under any other API.**
   An entry whose host is on the production list is refused, and reported with the malformed entries, unless the API's own data host is the production one.
3. **One production host list.**
   `src/lib/production-hosts.ts` lists `api`, `data`, `zarr`, `mcp` and `private` on `nemar.org`, `nemar-api.sccn-org.workers.dev` and `api.osc.earth`.
   The derivation, the live test fence (`test/live-target.ts`, `test/setup.ts`) and the CI deny step read it; the deny script keeps a copy, and a test fails when the two differ.
4. **In CI, production is unreachable from every job that holds a test key.**
   `scripts/ci/deny-production-hosts.sh` points every listed host at `127.0.0.1` and `::1` in `/etc/hosts` and proves, on every run, that libc, Bun and Python resolve each to loopback only, that curl, git, Bun and Python fail to connect, and that the staging API host still resolves elsewhere.
   Each job that references a `secrets.TEST_*` value runs it after checkout and Setup Bun and before anything that sees the key; `test/production-hosts-deny.unit.test.ts` fails a job that does not, a job whose API URL override is not a literal non-production host, and a job that holds a `secrets.PROD_*` value as well.
5. **The test process's shared configuration directory holds no API key.**
   The preload that makes it (`test/helpers/config-dir-preload.ts`) fails any test that leaves a key there, and removes the key, so no later file runs signed in by accident.

## Consequences

- A run whose effective API (the override, a dev build's own, or the stored account's) is not production never offers its key to the production data host; a production user's behavior is unchanged.
- A known limit: a login made from source under the override stores the default API URL (`upsertAccount` writes it by design), so a later run of that configuration without the override is a production run and derives `https://private.nemar.org`. The API client already sends that key to `api.nemar.org` in that run, so the data host adds no new path.
- A self-hosted or loopback API has no default data host; such a setup lists its host in `NEMAR_DATA_HOSTS`, as tests already do.
- The Zarr engine maps the staging Worker's own name to the staging Zarr host, so a run aimed at it reads staging and works under the CI deny.
- A new production host has to be added to the list and to the deny script's copy, in one change; the list test makes the second step impossible to forget.
- A CI job that needs a production host cannot also hold a test key; `check-summary-drift.yml`, which needs production by design, holds no test key.
- The passwordless suite (a `workflow_run` workflow, read from `main`) and `e2e-upload` (release pull requests and `main` only) first run the deny step after the release that carries it.

## Alternatives considered

- **Keep the build default and fence only the tests:** refused. A developer's source run aimed at staging would still offer a staging key to production, and nothing in CI would catch the next path.
- **Derive from the override variable only, not the stored account:** refused. An account signed in to staging through its stored API URL would still be offered the production host.
- **Point the denied hosts at `0.0.0.0` or a reserved TEST-NET address:** refused. On Linux `0.0.0.0` connects to the local machine, and a TEST-NET address hangs until a timeout instead of failing at once.
- **Run the live jobs in a loopback-only network namespace (`scripts/ci/loopback-only.sh`):** refused for these jobs. They must reach the staging Worker, which a namespace with only `lo` cannot.

## Receipts

- Issue #2822 (the measured cause chain); runs 47269931160 (integration-dev shard 3/6), 47269665995, 47269820822.
- `src/lib/data-hosts.ts`, `src/lib/production-hosts.ts`, `src/lib/zarr-engine/http.ts`, `scripts/ci/deny-production-hosts.sh`, `test/helpers/config-dir-preload.ts`.
- `test/data-hosts.unit.test.ts`, `test/git-credential.test.ts`, `test/git-annex-remote-nemar.test.ts`, `test/data-host-packaging.test.ts`, `test/config-dir-preload-guard.unit.test.ts`, `test/production-hosts-deny.unit.test.ts`.
