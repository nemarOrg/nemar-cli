# Worker preamble (sent before every card)

- One card, one branch, one PR. Create your worktree first: `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <the card's worktree path> -b <the card's branch> origin/feature/issue-2977-epic-0.10.73-closeout`, then `bun install` at the root and in `backend/` (a fresh worktree's bunx pulls the wrong biome otherwise). Use absolute paths; never edit the primary checkout. Never `git stash` (the stash is shared across worktrees).
- The PR targets `feature/issue-2977-epic-0.10.73-closeout` unless the card says otherwise. Only the manager merges, after the PR's own pr-review-toolkit review; push once per review round; never force-push or rebase a pushed branch.
- Stay inside Scope; anything else goes in the report as a patch note.
- Run every gate yourself and quote its last lines; a computed value is never reported as measured. Mutate each fix back (one line at a time, confirm the mutant applied) and show the new test failing.
- Never run anything against production or staging: no `nemar` CLI against a real API, no wrangler/cfman, no `aws` on real buckets, no requests to any nemar.org host. Spawned CLIs get an environment built from nothing. Scratch files only under `/private/tmp/claude-501/s/492625668480/scratchpad/<card id>/`.
- Read the repo's AGENTS.md hard rules first. Cite ADRs by title in code and comments, never plan numbers. Commits under 50 characters, no emojis, no co-author lines. Targeted tests only; never the full `bun test`.
- No computer use, no visible GUI runs, no secrets.
- Final message = the report (at most 25 lines): PR number and head commit; gates with quoted last lines; revert checks; deviations; questions; patch notes.
