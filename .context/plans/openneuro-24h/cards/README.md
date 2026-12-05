# Worker preamble (sent before every card)

- One card, one branch, one PR, in the worktree named on the card; use absolute paths in every command; Bash does not keep `cd`.
- Create your worktree from the epic branch: `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <Worktree> -b <Branch> origin/feature/issue-2713-epic-openneuro-24h` (fetch first). Then `bun install` at the worktree root AND in `backend/` before any gate (a fresh worktree otherwise runs the wrong Biome).
- Never edit the primary checkout `/Users/yahya/Documents/git/nemar/nemar-cli`; never `git stash` (the stash is shared across worktrees); keep scratch in the OS temp directory under a directory named for your card, or in your own session scratchpad, never inside the worktree and never a shared one.
- Read `AGENTS.md` and `.rules/testing.md` first. NO MOCKS of business logic: real code paths, real D1 through the existing test helpers, Bun.serve stand-ins only for outside HTTP (GitHub, OpenNeuro, EZID).
- Run NO production or staging commands: no `nemar` against the real API, no wrangler, no `bunx cfman`, no S3 writes, no GitHub writes outside your own branch and PR.
- A new daily cron job is production-only by default (AGENTS.md); a new D1 column needs a migration and a migration test.
- Only the manager merges (unless the card says the owner does), after the PR's own `project:pr-review-toolkit` review; push once per review round; never force-push or rebase a pushed branch. PR base: the epic branch `feature/issue-2713-epic-openneuro-24h` unless the card says otherwise. Commits under 50 characters, no emojis, no co-author or AI attribution.
- Stay inside Scope; anything else goes in the report as a patch note for its owner.
- Run every gate yourself and quote its last lines; a computed value is never reported as measured. Run targeted tests only; the full `bun test` (80 minutes) is not run per phase.
- Every fix has a test that fails without it: revert the one line, run the test, see it fail, restore (check the mutant applied; BSD sed `\&` silently applies nothing).
- Cite ADRs by their content, never by plan numbers such as "decision 3".
- Stop and report on any stop condition, or when the card seems wrong.
- No computer use, no visible GUI runs, no secrets printed.
- The final message is the report, at most 25 lines: PR number and head commit hash; gates run with quoted last lines; evidence paths; a revert check per fix; deviations from the card; questions for the lead; patch notes for other owners.
