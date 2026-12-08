# WEB: the dataset page states availability up front (website#646)

Repository nemarOrg/website. Worktree `/Users/yahya/Documents/git/nemar/website-worktrees/web646`, branch `feat/issue-646-availability`, from `origin/staging`; the PR targets `staging` with "Refs #646" (staging PRs do not auto-close; the manager closes it). Refs nemarOrg/nemar-cli#2869, ADR 0164.

## Goal
When a dataset's availability is below 100%, its page says so before the file list: the share of data keys present, what is missing, and when it was measured. Missing files are marked in the file list, never hidden. A mirror with no data present says no data is available from the source.

## Context
Read website#646, the website's AGENTS.md (branch map, gates), and nemar-cli ADR "an openneuro mirror stays listed and shows what is missing". The API record now carries `availability: { keys_present_share, keys_missing, measured_at, source }` (nemar-cli card K10, on the nemar-cli dev branch after the 0.10.74 epic merges; read its contract in `nemar-cli/shared/contract/` on branch `feature/issue-2998-epic-0.10.74-closeout`). Absent means not measured: show nothing, never "100%". The dataset page is under `src/pages/dataset/`.

## Decided design
One availability panel component above the file list, rendered server-side from the record; wording in one place; the share as a percentage rounded down (29%, never rounded up to 30%), the missing count, and "measured" followed by the date. The file list marks a missing file with a text label, not color alone. Catalog cards show a small "N% available" badge under the same rule.

## Scope
The dataset page, a new component, the catalog card, the API client types, tests (Vitest and one Playwright spec against a stand-in record).

## Acceptance
- `bun run test` passes with new tests: 29% record renders "29% of data available" and the date above the file list; 0% renders the no-data sentence; an absent field renders nothing; each fails with the component reverted.
- A Playwright spec against a stand-in API (as other e2e specs do) shows the panel before the file list.

## Gates
`bun run typecheck` (0 errors), `bun run lint`, `bun run test`, `bun run build`, the new Playwright spec.

## Stop conditions
The record lacks the field on the nemar-cli epic branch; the file list has no per-file presence data (then show only the panel, list it as a patch note).

## Timebox
L, 1 d. Tier: implement.

## Report
Per the preamble (read "nemar-cli" for the repository-specific lines only where they apply; your PR targets website `staging`).
