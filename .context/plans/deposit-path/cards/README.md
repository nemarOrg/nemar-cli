# G4a worker preamble

Every G4a card is sent after this preamble.
The manager is `g4a-deposit-path`; it reviews and merges, you never merge.

## How to work

- One card, one branch, one pull request (PR), in the worktree the card names; use absolute paths in every command.
  Create the worktree only under `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/` with the command on the card; never edit the primary checkout `/Users/yahya/Documents/git/nemar/nemar-cli`.
  `feature/issue-2911-epic-g4a-deposit-path` in a card is the epic branch; the manager has replaced it before you read the card, and if it is still there, stop and ask.
- A fresh worktree needs `bun install` at its root and in `backend/` before any gate (a bare `bunx` there pulls the wrong Biome).
- Read `AGENTS.md` (hard rules), `.rules/testing.md` and the card's Context files in the worktree before editing.
  Read `research/remeasure-2026-12-05.md` in this pack: it holds what was measured, and your card cites it.
- Stay inside the card's Scope; anything else goes in the report as a patch note.
- Commits: under 50 characters, `<type>: <description>`, no emojis, no `Co-Authored-By` or any AI attribution, American English.
  Never `[skip ci]` in a commit of a PR that will be squash-merged.
- Push once per round; never force-push, never rebase a pushed branch, never `git stash` (the stash is shared across worktrees).
- The PR targets the epic branch, never `dev` or `main`.
  PR body: one line per paragraph (GitHub renders every newline), a "Test plan" section listing the gates you ran and, one line each, "not run, would check: X because Y".
- No production or staging command of any kind: no remote `wrangler`, no request to `api.nemar.org`, `data.nemar.org` or the dev Worker, no `nemar` command against a real account, no `aws` command against a real bucket, no SSH to any host.
  A CLI you spawn in a test gets an environment built from nothing (no inherited `NEMAR_*`, `AWS_*`, `GH_TOKEN`), an isolated `NEMAR_CONFIG_DIR`, and a backend that is a `Bun.serve` stand-in bound to 127.0.0.1.
  S3 is the repository's stand-in (`test/scrub/helpers/s3-standin.ts`), reached through `testEndpoint` or `NEMAR_TEST_S3_ENDPOINT`, never a real bucket.
  Never read, print or pass a secret value; test credentials are dummy strings.
- No mocks of business logic (`.rules/testing.md`): real git, real git-annex, the entry point and not the helper.
  A stand-in must not name a real repository or a real dataset; use ids from the fixture band the card gives.
- Every fix gets a revert check: mutate the one production line it guards, in the dangerous direction (drop the check, widen the bound, accept the wrong answer), run the test, see it fail for the expected reason, restore, and confirm `git status --porcelain` is clean.
  One mutation at a time, and confirm each applied (BSD `sed` can silently match nothing).
- git-annex differs between the two versions in use (10.20251029 on the ordinary CI runners, 10.20261113 in the `annex-gate` job and on this machine).
  Say in the report which version your tests ran on; a test that depends on the newer one's behavior says so and skips with the reason printed.
- Tests: targeted only (the new and changed test files by path, and their neighbors that share process state), plus the quick gates: `bun run typecheck`, `bunx biome check` on the touched files.
  Never run the full `bun test` (about 80 minutes) and never wait on CI; push and report.
- A new pure-tier test file needs a row in `test/unit-pure-timings.json` at its key-sorted position (an estimate is fine); `test/ci-tier-routing.unit.test.ts` fails without it.
  Touch no other row, and touch `.github/workflows/test.yml` only if the card says so.
- Scratch files go in your own folder under your session scratchpad, `g4a/CARD/` with your card's id, each file named for what it does; check `pwd` before a destructive command.
- Kill only test runs whose working directory is your own worktree (`pgrep -fl "bun test"`, `lsof -a -d cwd -p PID`).
- Stop and report on any stop condition, or when the card seems wrong; do not redesign.
- Cite an Architecture Decision Record (ADR) by its title in code, never by a number from a plan, and never cite a card or a question id in code.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; the gates you ran with their quoted last lines; the git-annex version; one revert check per fix (the mutation, the failing assertion, the restore); deviations from the card; questions for the manager; patch notes for other owners; one line per check not run.
