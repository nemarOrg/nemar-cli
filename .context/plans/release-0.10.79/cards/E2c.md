# Card E2c: docs.nemar.org describes records.json for outside clients

Status: ready
Tier: simple
Timebox: S, half a day; escalate at 1 day
Needs: none
Depends: E2a, E2b (E2b merged by the owner and its regeneration run, so a real record carries the fields)
Branch: docs/issue-3155-records-json
Worktree: /Volumes/S1/nemar-work/worktrees/rel79-e2c (a fresh clone of nemarOrg/docs)
Plan: /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md, Steps (E2)

## Goal

A public page `https://docs.nemar.org/data/records-json/` (source `src/content/docs/data/records-json.md` in nemarOrg/docs) tells an outside client what `records.json` is, where it lives, every field a record carries (including `signal_summary.channel_names`, `provenance.version` and `provenance.source_commit`, neuroschema 0.8.1), its caching and conditional-request behavior, and how to poll the whole public catalog with it.

## Context

- Issue nemarOrg/nemar-cli#3155: "Done when ... the docs page is live, and EEGDash confirms it can build its index from it."
- Docs repository: nemarOrg/docs (local read-only copy `/Users/yahya/Documents/git/nemar/docs`, `origin/main`); the existing data page `src/content/docs/data/ieeg-geometry.md` shows the frontmatter and style. Every page has a Markdown mirror; read that repository's AGENTS.md first (gates, sidebar registration, American English, semantic line breaks).
- What to describe is in E2a's and E2b's merged PRs (the manager gives their numbers): the URL `https://data.nemar.org/<id>/<version>/records.json` and `latest`; the array of neuroschema `record` documents, one per primary signal file; the new neuroschema 0.8.1 fields (`signal_summary.channel_names`, `provenance.version`, `provenance.source_commit`); the strong `ETag` (`"sha256:<hex>"`), `304` on `If-None-Match`, an hour at the edge; a 404 while a new version's records are still being built; sizes and checksums live in the version's `manifest.json`, not here; no participant rows.
- Clone fresh: `gh repo clone nemarOrg/docs /Volumes/S1/nemar-work/worktrees/rel79-e2c -- --branch main`.

## Scope

`src/content/docs/data/records-json.md` (new) and the one sidebar or index entry that lists data pages, if the repository has one.

## Decided design

Settled: one page, sections "What it is", "Where it lives", "A record's fields" (a table: field, type, meaning, example), "Caching and conditional requests", "Polling the catalog" (page `GET https://api.nemar.org/datasets?limit=200&offset=N` until empty, then one conditional GET per dataset's latest records), "What is not in it". Examples use `nm000103` and its real public field values, read from the live file by the implementer with `curl -s https://data.nemar.org/nm000103/latest/records.json` (a public read, allowed).
The implementer may choose: wording, the example record's trimming.

## Acceptance

- The repository's build and link check pass (its AGENTS.md names the commands; quote their last lines).
- The page names every field of one real `nm000103` record (the implementer pastes the `jq 'keys'` output of the record and of its `provenance` and `signal_summary` in the report).

## Gates

- `bun install && bun run build` in the docs clone (or the commands its AGENTS.md names, if they differ; quote them).

## Stop conditions

- E2a or E2b is not merged: stop (the fields and headers must be the merged ones).
- The docs repository's gates fail on files this card did not touch: report and stop.

## Report

Per the preamble; the PR is to `main` of nemarOrg/docs, merged by the manager after review only if the docs repository's AGENTS.md allows a non-owner merge, otherwise handed to the owner.
