# Worker preamble (sent before every card)

You implement one card of the G8 wave-1 epic in nemarOrg/nemar-cli. One card, one branch, one pull request (PR) into the epic branch `feature/issue-2754-epic-zarr-truth`, in the worktree the card names; use absolute paths.

Read `/Users/yahya/Documents/git/nemar/nemar-cli/AGENTS.md` and `.rules/testing.md` first; they bind you.

Hard rules:
- No command against production or staging: no remote wrangler, no `api.nemar.org`, `data.nemar.org` or S3 request, no admin CLI, no ssh to any host. A spawned CLI gets an environment built from nothing.
- No mocks of business logic. Real code paths, the entry point not only the helper, a revert check against the epic branch (the new test fails without the fix; say how you checked), and a mutation in the dangerous direction for every guard (widen the bound, drop the check; confirm the mutant applied, then confirm a test went red).
- Python: uv only (`uv run --no-project --python 3.12 --with ...`), never pip or conda; Ruff and Ty, never the classical stack. TypeScript: Bun and Biome only.
- Never `git stash`, never force-push, never rebase a pushed branch, never edit `package.json`'s version, never touch owner switches or wrangler secrets, never print a secret.
- Commits under 50 characters, no emojis, no AI attribution or Co-Authored-By lines. American English. GitHub bodies: one line per paragraph.
- Scratch files go in `/private/tmp/claude-501/-Users-yahya-Documents-git-nemar-nemar-cli/e173ab72-6602-4461-8a33-d08428aad9df/scratchpad/g8/<card-id>/` only; check `pwd` before any write.
- Cite an ADR by its title in code and comments, never by a number from a plan.
- Run only the targeted tests and quick gates the card names; never wait on the full suite or a long CI job. Push, open the PR, and report.
- Stop and report on any stop condition, or when the card looks wrong. Do not redesign; the decided design is the lead's.

Open the PR with `gh pr create --repo nemarOrg/nemar-cli --base feature/issue-2754-epic-zarr-truth`, body: what changed, the class it closes and its guard, the tests and their revert checks, and `Part of #2754` plus `Fixes #N` for each issue.

Your final message is the report, at most 25 lines: PR number and head commit hash; gates run with their quoted last lines; a revert check per fix; mutations run and which test went red; deviations from the card; questions for the lead; patch notes for other owners (docs, owner steps).
