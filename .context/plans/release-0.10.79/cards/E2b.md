# Card E2b: each record carries channel names, its version and its source commit, and the backfill finds the missing records

Status: ready
Tier: implement
Timebox: M, 1 day; escalate at 2 days or two failed approaches
Needs: none
Depends: N1 (neuroschema 0.8.1 merged and tagged `v0.8.1` by the owner)
Branch: feature/issue-3155-records-provenance-fields
Worktree: /Volumes/S1/nemar-work/worktrees/rel79-e2b (a fresh clone of the `nemarDatasets/.github` repository, not a nemar-cli worktree)
Plan: /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md, Steps (E2); cards/README.md "Cards in other repositories"

## Goal

`scripts/emit_records.py` in `nemarDatasets/.github` adds `channel_names`, `version` and `source_commit` to every record it emits, every record validates against neuroschema 0.8.1, to which the workflow's pin moves, and `scripts/backfill_records.py` gains a `--missing` mode that dispatches `generate-records.yml` only for public datasets whose latest version has no `records.json`; the PR is opened to `main` and handed to the owner, who merges it and runs the regeneration.

## Context

- Issue nemarOrg/nemar-cli#3155 (owner decision 2026-12-14, EEGDash option a): records carry no channel names, no `version` and no `source_commit`; `records.json` is absent for 3 of 79 sampled datasets (about 40 in all, an estimate). EEGDash builds its own index from these files. Sizes, checksums and URLs stay in the manifest and `files.json.gz` (ADR 0172 in nemar-cli); no participant row.
- Repository: `nemarDatasets/.github`, branch `main` (read-only copy at `/Users/yahya/Documents/git/nemar/nemarDatasets-dotgithub`, `origin/main` at `a1afa94`). Clone fresh: `gh repo clone nemarDatasets/.github /Volumes/S1/nemar-work/worktrees/rel79-e2b -- --branch main`.
- `scripts/emit_records.py` (463 lines, stdlib only): `build_record` (about line 270) reads `channels.tsv` through `resolve_chain` and `parse_channels_tsv` (about 230; it already reads the `type` column), emits `signal_summary` and `provenance.digested_at`; `build_records` (about 369) walks the tag `v<X.Y.Z>` with `git ls-tree` and `git cat-file` in a `--no-checkout` clone.
- The schema (owner decision 2026-12-18): the fields are core; card N1 adds `signal_summary.channel_names`, `provenance.version` and `provenance.source_commit` to neuroschema as 0.8.1 (optional, nullable; `version` bare semver, `source_commit` 40 lowercase hex). `generate-records.yml` pins `NEUROSCHEMA_VERSION: "0.3.0"` (line 57) and validates against it (step at line 123, install at 151, clone at 157); the header comment (line 7) names v0.3.0.
- `scripts/backfill_records.py` already pages `GET /datasets` and dispatches `generate-records.yml` per dataset (dry run by default, `--apply` to dispatch).
- Tests: `scripts/test_emit_records.py`, `scripts/test_backfill_records.py` (plain `python scripts/test_*.py`; the CI job `test-emit-records.yml` installs `jsonschema`).

## Scope
`scripts/emit_records.py`, `scripts/test_emit_records.py`, `scripts/backfill_records.py`, `scripts/test_backfill_records.py`, `.github/workflows/generate-records.yml` (the `NEUROSCHEMA_VERSION` value to `"0.8.1"`, the step name and header comment naming the version; nothing else in the workflow), and the CI job that tests the emitter if it pins a neuroschema version (the same value).
Not: any other workflow or step, the Tier-2 duration patch, any dataset repository, any dispatch or S3 write.

## Decided design

Settled:
1. **Placement (owner decision 2026-12-18, neuroschema 0.8.1).** `record.provenance.version` (the bare version `X.Y.Z`, the same string as the S3 key's), `record.provenance.source_commit` (the 40-hex commit the tag `v<X.Y.Z>` points to, `git rev-parse v<X.Y.Z>^{commit}`, read once per run), `record.signal_summary.channel_names` (the `name` column of the recording's resolved `channels.tsv`, in file order, as strings; `null` when there is no `channels.tsv`, it has no `name` column, or it has no rows). No other field changes.
2. **The pin.** `NEUROSCHEMA_VERSION` moves from `0.3.0` to `0.8.1`; every record the emitter writes today must validate under 0.8.1 with the new fields. If one does not (a difference between 0.3.0 and 0.8.1 other than the new fields), stop: the lead decides.
3. **One read.** `parse_channels_tsv` returns the names alongside the counts from the same parse (one read of the file); a header-only file gives `null` names as it gives `null` counts today.
4. **Backfill `--missing`.** For each public `nm`/`on` dataset's latest version, an unauthenticated `HEAD https://data.nemar.org/<id>/v<version>/records.json` (the data plane answers only the `v`-prefixed tag or `latest`; a bare version is always 404) (named User-Agent `nemar-records-backfill`, at most 2 requests per second, `--sleep` to change it); a 404 is missing; a 200 is present; any other status is reported as unknown and never dispatched. Dry run lists the three counts and the missing ids; `--apply --missing` dispatches only the missing. `--all --apply` (the fleet regeneration that writes the new fields everywhere) is unchanged and is the owner's command.
The implementer may choose: helper names, the exact test fixtures (a small git repo built in a temp dir, as the existing tests do).

## Acceptance

- `python scripts/test_emit_records.py` passes with new tests: a recording whose `channels.tsv` names `Fz, Cz, Pz` emits `channel_names` `["Fz","Cz","Pz"]`; a header-only `channels.tsv` emits `null`; no `channels.tsv` emits `null`; `version` equals the bare version for both `1.2.0` and `v1.2.0` input; `source_commit` equals `git rev-parse v1.2.0^{commit}` of the fixture repo (an annotated tag included); every emitted record validates against the neuroschema 0.8.1 record root, installed from the `v0.8.1` tag (`uv run --with "neuroschema @ git+https://github.com/nemarOrg/neuroschema@v0.8.1"`), in the gate below.
- `python scripts/test_backfill_records.py` passes with new tests over a local `http.server` stand-in: 200, 404 and 503 answers classify as present, missing and unknown; `--missing` without `--apply` dispatches nothing (the `gh` call is never reached; assert through the script's own dispatch seam, not a mock of business logic).

## Revert checks

One line each, confirm the mutant applied, quote the failing test names, restore: (a) `channel_names` read from the `type` column; (b) `source_commit` from `git rev-parse v<X>` without `^{commit}` (an annotated tag then gives the tag object); (c) a 503 classified as missing.

## Gates

- `cd /Volumes/S1/nemar-work/worktrees/rel79-e2b && uv run --with jsonschema --with "neuroschema @ git+https://github.com/nemarOrg/neuroschema@v0.8.1" python scripts/test_emit_records.py`
- `uv run --with jsonschema python scripts/test_backfill_records.py`
- `uvx ruff check scripts/emit_records.py scripts/backfill_records.py`

## Stop conditions

- `v0.8.1` is not tagged on nemarOrg/neuroschema when you start: stop (N1 waits on the owner).
- A record fails neuroschema 0.8.1 validation: stop (the lead decides).
- The emitter would need an annex download or a network call to read the names: stop.
- The PR would change a workflow step other than the pin's value and its names: stop.

## Report

Per the preamble, plus: the PR is to `main` of `nemarDatasets/.github` and the manager never merges it. The report ends with the owner's two commands, exactly: after merge, `uv run python scripts/backfill_records.py --missing` (dry run, read the counts) then `uv run python scripts/backfill_records.py --missing --apply`; and, for the new fields everywhere, `uv run python scripts/backfill_records.py --all` then `--all --apply`, each run from a clone of `main` with `gh` authenticated for workflow dispatch on `nemarDatasets/.github`.
