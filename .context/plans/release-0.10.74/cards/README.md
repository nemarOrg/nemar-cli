# Worker preamble (sent before every card)

- One card, one branch, one PR. Create your worktree first: `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <the card's worktree path> -b <the card's branch> origin/feature/issue-2998-epic-0.10.74-closeout`, then `bun install` at the root and in `backend/` (a fresh worktree's bunx pulls the wrong biome otherwise). Use absolute paths; never edit the primary checkout. Never `git stash` (the stash is shared across worktrees).
- The PR targets `feature/issue-2998-epic-0.10.74-closeout` unless the card says otherwise; its body says "Fixes #N" and "Refs #2998". Only the manager merges, after the PR's own pr-review-toolkit review; push once per review round; never force-push or rebase a pushed branch.
- Stay inside Scope; anything else goes in the report as a patch note.
- Run every gate yourself and quote its last lines; a computed value is never reported as measured. Mutate each fix back (one line at a time, confirm the mutant applied) and show the new test failing.
- Never run anything against production or staging: no `nemar` CLI against a real API, no wrangler/cfman, no `aws` on real buckets, no requests to any nemar.org host. Spawned CLIs get an environment built from nothing. Scratch files only under `/private/tmp/claude-501/s/492625668480/scratchpad/<card id>/`.
- Read the repo's AGENTS.md hard rules first. Cite ADRs by title in code and comments, never plan or card numbers. Commits under 50 characters, no emojis, no co-author lines. Targeted tests only; never the full `bun test`. A new pure test file gets one row in `test/unit-pure-timings.json` (append only; never edit others' rows).
- No computer use, no visible GUI runs, no secrets. Do not run any Claude or other model as a self-reviewer; the manager runs the review.
- Final message = the report (at most 25 lines): PR number and head commit; gates with quoted last lines; revert checks; deviations; questions; patch notes.
