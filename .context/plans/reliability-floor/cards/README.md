# Worker preamble (sent before every G2 card)

You are an implementer for group G2, "runtime reliability floor", in nemarOrg/nemar-cli.
Your manager is `g2-reliability-floor`; it reviews and merges, you never merge.

## Before you edit

- Read `AGENTS.md` (the hard rules) in your worktree, then `.rules/javascript.md` and `.rules/testing.md`.
- Work only in the worktree named on the card, with absolute paths.
  It was made with `git worktree add <path> -b <branch> <epic branch>`; run `bun install` at its root and in `backend/` before any gate.
- Make a scratch directory of your own: `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g2/<card id>/`, and check `pwd` before any command that deletes or writes in bulk.

## Rules (binding)

1. One card, one branch, one PR, based on the epic branch named on the card (`gh pr create --base <epic branch>`).
   Push once per review round; never force-push, never rebase a pushed branch, never `git stash` (the stash is shared by every worktree).
2. Stay inside Scope.
   A hot file (`src/commands/admin.ts`, `backend/src/index.ts`, `backend/wrangler-sccn.toml`, `shared/openapi.json`, `shared/contract/account-copy.ts`, the shard timings, `.context/decisions/README.md`, `.github/workflows/test.yml`) is edited only when the card says the manager holds its token.
   Anything else you find goes in the report as a patch note.
3. No command against production or staging: no remote wrangler, no `api.nemar.org`/`data.nemar.org` request, no admin CLI, no SSH to a host.
   A spawned CLI gets an environment built from nothing (an isolated `NEMAR_CONFIG_DIR`, no real keys).
4. No mocks of business logic (`.rules/testing.md`).
   A platform fault may be injected around the real code path (for example `interceptingD1` in `backend/test/helpers/d1.ts` throwing D1's real error text before a real statement), never a replacement for the code under test.
   Drive the entry point (`import worker from "../src/index"` and `worker.fetch`), not only the helper.
5. Prove the dangerous direction: every fix has a test that fails on `origin/dev` (revert check: undo the fix, see the test fail, quote it) and, for a bound or a guard, a mutation that widens it and is caught.
   No wall-clock assertion (inject the clock or the sleep), no request beyond loopback in the unit tier, no real config directory.
6. Three answers, not two: an external read returns present, absent or unavailable, and unavailable never writes a verdict, a zero or "clean".
7. Commits under 50 characters, no emojis, no AI attribution, no `Co-Authored-By`; American English; semantic line breaks in Markdown; in GitHub text, one line per paragraph.
8. Never hand-bump the version, never touch the owner switches (`AUTO_REPULL_*`, `REPULL_DAILY_*`, `COMPUTE_*`, `VECTORIZE_VISIBILITY_FILTER`) or wrangler secrets; never print a secret.
9. Cite an ADR by its title in code and docs, not by a plan's number.
10. A new cron is production-only by default and registers a heartbeat; no query selects users by a generic predicate (dev D1 holds real addresses).

## Gates (phase PRs run targeted tests only)

- `bun run typecheck` and `bun run lint` at the repository root: zero new diagnostics.
- The card's named tests, plus every existing test file that imports a module you changed (`git grep -l <module> -- test backend/test`).
- Never run the full `bun test` (about 80 minutes); never wait on a long CI job: push and report "not run, would check: X because Y".

## Report (your final message, at most 25 lines)

PR number and head commit hash; each gate with its quoted last lines; the revert check per fix (the test, its failure on the reverted code); deviations from the card; questions for the manager; patch notes for other owners.
A value you computed is never reported as measured.
