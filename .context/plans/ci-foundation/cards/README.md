# G1 worker preamble

Every G1 card is sent after this preamble.
The manager is `g1-ci-foundation`; it reviews and merges, you never merge.

## How to work

- One card, one branch, one pull request (PR), in the worktree the card names; use absolute paths in every command.
  Create the worktree only under `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/` with the exact command on the card; never edit the primary checkout `/Users/yahya/Documents/git/nemar/nemar-cli`.
- A fresh worktree needs `bun install` at its root and in `backend/` before any gate (a bare `bunx` there pulls the wrong Biome).
- Read `AGENTS.md` (hard rules) and `.rules/testing.md` in the worktree before editing.
- Stay inside the card's Scope; anything else goes in the report as a patch note.
- Commits: under 50 characters, `<type>: <description>`, no emojis, no `Co-Authored-By` or any AI attribution, American English.
  Never `[skip ci]` in a commit of a PR that will be squash-merged.
- Push once per round; never force-push, never rebase a pushed branch, never `git stash` (the stash is shared across worktrees).
- The PR targets the epic branch the card names, never `dev` or `main`.
  PR body: one line per paragraph (GitHub renders every newline), a "Test plan" section listing the gates you ran and, one line each, "not run, would check: X because Y".
- No production or staging command of any kind: no remote `wrangler`, no request to `api.nemar.org`, `data.nemar.org` or the dev Worker, no `nemar admin` command, no SSH to any host.
  A CLI you spawn in a test gets an environment built from nothing (no inherited `NEMAR_*`, `AWS_*`, `GH_TOKEN`).
  Never read, print or pass a secret value.
- No mocks of business logic (`.rules/testing.md`): real code paths, the entry point and not the helper, a Bun.serve stand-in bound to 127.0.0.1 for any external service.
- Every fix gets a revert check: mutate the one production line it guards (in the dangerous direction: widen the bound, drop the check), run the test, see it fail for the expected reason, restore, and confirm `git status --porcelain` is clean.
  Confirm the mutation applied (BSD `sed` can silently match nothing).
- Tests: targeted only (the new and changed test files by path, and their neighbors that share process state), plus the quick gates: `bun run typecheck`, `bunx biome check <touched files>`.
  Never run the full `bun test` (about 80 minutes) and never wait on CI; push and report.
- A new pure test file needs a row in `test/unit-pure-timings.json` (an estimate is fine); `test/ci-tier-routing.unit.test.ts` fails without it.
  The manager holds the token for that file and for `.github/workflows/test.yml`; touch them only when the card says so.
- Scratch files go in your own folder: `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g1/<card id>/`, each named for what it does; check `pwd` before a destructive command.
- Kill only test runs whose working directory is your own worktree (`pgrep -fl "bun test"`, `lsof -a -d cwd -p <pid>`).
- Stop and report on any stop condition, or when the card seems wrong; do not redesign.
- Cite an Architecture Decision Record (ADR) by its title in code, never by a number from a plan.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; the gates you ran with their quoted last lines; evidence paths; one revert check per fix (the mutation, the failing assertion, the restore); deviations from the card; questions for the manager; patch notes for other owners; one line per check not run.
