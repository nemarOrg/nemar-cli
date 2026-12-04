# Card P5b: website status card and admin held-import list

Status: ready
Tier: implement
Timebox: M, 1 day; escalate at 2 days or two failed approaches
Needs: none
Depends: P4, P2
Branch: feature/issue-2718-openneuro-mirror-status
Worktree: /Users/yahya/Documents/git/nemar/website-worktrees/openneuro-mirror-status
Plan: .context/plans/openneuro-24h/plan.md (in nemarOrg/nemar-cli), step P5b

## Goal

nemar.org shows a public "OpenNeuro mirror" status card (share published within 24 hours over 30 days, median hours, availability, a link to dashboard.nemar.org/observability), and the admin portal lists held imports with cause and hours held.

## Context

Repository: nemarOrg/website, local checkout `/Users/yahya/Documents/git/nemar/website` (Astro; integration branch `staging`, which is not the default branch, so PRs there do not auto-close issues; production is `main` via the prepare-release workflow, the owner's). Read its `AGENTS.md` or `CLAUDE.md` and find the existing admin portal pages and the API client (`git grep -n "api.nemar.org" src`). Data: P4's public `GET /stats/openneuro-mirror` (aggregates, cached 300 s) and P2's admin `GET /admin/imports/held`; read their merged code on the nemar-cli epic branch for the exact response shapes. Before the nemar-cli release both routes 404 in production: the card shows nothing (hidden), the admin list says "not yet available".

## Scope

One component for the card, placed on the site's statistics or about page (the page that already shows archive totals; name it in the PR), the held list as a section of `src/pages/admin/imports.astro`, the API client additions, tests (`vitest`), no copy anywhere else.

## Decided design

Settled: unknown renders as "unknown", never 0; the card never names a dataset; the admin list uses the existing admin auth; 404 from either route hides the card and shows "not yet available" in admin.
The implementer may choose: placement within that page, styling within the site's components.

## Acceptance

- `bun run test` passes with new tests for the card (values, unknown, 404 hidden) and the admin list.
- `bun run typecheck` and `bun run lint` exit 0; `bun run build` succeeds.
- Revert check: rendering a 404 as zeros fails a test.

## Gates

`bun run typecheck && bun run lint && bun run test && bun run build` exit 0 in `/Users/yahya/Documents/git/nemar/website-worktrees/openneuro-mirror-status`.

## Repository (overrides the preamble's worktree, base and install lines)

Create the worktree with `git -C /Users/yahya/Documents/git/nemar/website worktree add /Users/yahya/Documents/git/nemar/website-worktrees/openneuro-mirror-status -b feature/issue-2718-openneuro-mirror-status origin/staging`, run `bun install` at its root, PR base `staging`, do not deploy.

## Stop conditions

The site has no admin auth for the held list; the change needs a file outside Scope.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; gates run with their quoted last lines; evidence paths; a revert check per fix; deviations from this card; questions for the lead; patch notes for other owners.
