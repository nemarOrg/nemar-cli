# G5a worker preamble

Every G5a card is sent after this preamble.
The manager is `g5a-accounts-access`; it reviews and merges, you never merge.

Abbreviations: Architecture Decision Record (ADR), pull request (PR), command-line interface (CLI), continuous integration (CI), Identity and Access Management (IAM), Open Researcher and Contributor ID (ORCID).

## Tokens the manager fills in at dispatch

- `feature/issue-2910-epic-g5a-accounts-access`: the epic branch for milestone 0.10.78, created with `/project:epic-dev`.
- `NNNN` in a migration file name or an ADR file name: a placeholder; the manager assigns the number at the gate (migrations) or from the program board (ADRs).
- `SCRATCH`: your own scratch folder, given by the manager; one folder per card.

## How to work

- One card, one branch, one PR, in the worktree the card names; use absolute paths in every command.
  Create the worktree only under `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/` with the command on the card; never edit the primary checkout `/Users/yahya/Documents/git/nemar/nemar-cli`.
- A fresh worktree needs `bun install` at its root and in `backend/` before any gate.
- Read `AGENTS.md` (hard rules), `.rules/testing.md`, `.rules/revocation.md` and `.rules/environments.md` in the worktree before editing.
- Stay inside the card's Scope; anything else goes in the report as a patch note.
- Commits: under 50 characters, no emojis, no `Co-Authored-By` or any AI attribution, American English.
  Never `[skip ci]` in a commit of a PR that will be squash-merged.
- Push once per round; never force-push, never rebase a pushed branch, never `git stash` (the stash is shared across worktrees).
- The PR targets `feature/issue-2910-epic-g5a-accounts-access`, never `dev` or `main`.
  PR body: one line per paragraph, a "Test plan" section listing the gates you ran and, one line each, "not run, would check: X because Y".
- No production or staging command of any kind: no remote `wrangler`, no request to `api.nemar.org`, `data.nemar.org`, the dev Worker or `api.github.com`, no `nemar` command against a real backend, no SSH.
  A CLI you spawn in a test gets an environment built from nothing (no inherited `NEMAR_*`, `AWS_*`, `GH_TOKEN`).
  Never read, print or pass a secret value.
- People: dev D1 holds about 609 real addresses and shares the `nemarDatasets` organization with production.
  No statement you write selects users by a generic predicate and then mails or changes them; a new scheduled job is production-only and is not added to `DEV_CRON_ALLOWLIST`.
  Never write a real person's name, address, GitHub login or ORCID iD into code, tests, fixtures or the PR; fixtures use `@nemar.test` addresses, GitHub logins that GitHub can never issue (see `backend/test/seed-github-logins.test.ts`) and dataset ids from `backend/test/helpers/fixture-ids.ts`.
- No mocks of business logic (`.rules/testing.md`): real routes through the real app, a real local D1 with the real migrations, and a Bun.serve stand-in bound to 127.0.0.1 for an external service.
  GitHub is reached through the `NEMAR_GITHUB_API_URL` override (`backend/src/services/github/shared.ts`); ORCID through `ORCID_API_BASE` and `backend/test/helpers/orcid-mock.ts`.
  A stand-in never names a real repository.
- Every user-facing sentence about an account comes from `shared/contract/account-copy.ts` (card K1 adds the keys you need) or, for an identity refusal, from `IDENTITY_CONFLICT_MESSAGES` in `shared/contract/identity.ts`; never write one at a call site.
- An external read has three answers: present, absent, unavailable.
  Unavailable never writes a state, a zero or "clean".
- Time: write SQLite's format (`datetime('now')`, `datetime('now', '+10 minutes')`) into any column SQL compares with `datetime('now')`; never bind a JavaScript ISO string there.
- Revocation: if you touch a path that ends a credential, keep the cascade in its one batch and keep the caller counts in the docblocks of `services/docs-auth.ts` and `services/private-auth.ts` true.
- Every fix gets a revert check: apply the card's named mutation to the one production line it guards, run the test, see it fail for the expected reason, restore, and confirm `git status --porcelain` is clean.
  Confirm the mutation applied (BSD `sed` can silently match nothing).
- Tests: targeted only (the new and changed test files by path, and neighbors that share process state), plus the quick gates `bun run typecheck` and `bunx biome check` on the touched files.
  Never run the full `bun test` and never wait on CI; push and report.
- A new pure test file needs a row in `test/unit-pure-timings.json` at its key-sorted position (an estimate is fine); touch no other row.
- A migration is additive, is named `NNNN_name.sql`, and is proved with `bun run scripts/d1-migration-check.ts` (local D1 only).
- Stop and report on any stop condition, or when the card seems wrong; do not redesign.
- Cite an ADR by its title in code, never by a number from a plan.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; the gates you ran with their quoted last lines; one revert check per fix (the mutation, the failing assertion, the restore); deviations from the card; questions for the manager; patch notes for other owners; one line per check not run.
