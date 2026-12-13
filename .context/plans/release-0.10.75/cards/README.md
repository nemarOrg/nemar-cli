# Worker preamble (sent before every card)

- One card, one branch, one PR. Fetch first (`git -C /Users/yahya/Documents/git/nemar/nemar-cli fetch origin feature/epic-0.10.75`), then create your worktree: `git -C /Users/yahya/Documents/git/nemar/nemar-cli worktree add <the card's worktree path> -b <the card's branch> origin/feature/epic-0.10.75`, then `bun install` at the root and in `backend/` (a fresh worktree's bunx pulls the wrong biome otherwise). Use absolute paths; never edit the primary checkout. Never `git stash` (the stash is shared across worktrees).
- The PR targets `feature/epic-0.10.75` unless the card says otherwise; its body says "Fixes #N" and "Refs #3099". Only the manager merges, after the PR's own pr-review-toolkit review; push once per review round; never force-push or rebase a pushed branch.
- Stay inside Scope; anything else goes in the report as a patch note.
- Run every gate yourself and quote its last lines; a computed value is never reported as measured. Mutate each fix back (one line at a time, confirm the mutant applied) and show the new test failing.
- Never run anything against production or staging: no `nemar` CLI against a real API, no wrangler/cfman, no `aws` on real buckets, no requests to any nemar.org host. Spawned CLIs get an environment built from nothing. Scratch files only under `/private/tmp/claude-501/s/140257072090/scratchpad/<card id>/`.
- Read the repo's AGENTS.md hard rules first. Cite ADRs by title in code and comments, never plan or card numbers. Commits under 50 characters, no emojis, no co-author lines. Targeted tests only; never the full `bun test`. A new pure test file gets one row in `test/unit-pure-timings.json` (append only; never edit others' rows). Any card that adds a test file also runs `bun test test/ci-tier-routing.unit.test.ts`; a file whose first `CI TIER:` line says `process` or `integration` gets no row.
- Never run Wrangler or cfman, even in local mode, and never a D1 migration replay: migrations are proven by the repository's tests and CI (lead ruling, 2026-12-12).
- No computer use, no visible GUI runs, no secrets. Do not run any Claude or other model as a self-reviewer; the manager runs the review.
- Final message = the report (at most 25 lines): PR number and head commit; gates with quoted last lines; revert checks; deviations; questions; patch notes.

## nemar-process cards (P*)

- Repository `nemarOrg/nemar-process`; clone it fresh under `/Users/yahya/Documents/git/nemar/nemar-process-worktrees/<card id>` (`gh repo clone nemarOrg/nemar-process <path> -- --branch dev`), branch from `dev`, PR to `dev`.
- Python through uv only (`uv sync`, `uv run pytest ...`, `uv run ruff check`, `uv run ty check`); never pip or conda. Read that repository's AGENTS.md first.
- The other rules above hold (scope, gates quoted, revert checks, no production, no stash, commits under 50 characters, report format).

## nemarDatasets/.github cards (D2, and M5's central part)

- Repository `nemarDatasets/.github`; the local clone `/Users/yahya/Documents/git/nemar/nemarDatasets-dotgithub` is shared: make a worktree from it (`git -C <clone> worktree add ../dotgithub-<card id> -b <branch> origin/main`), PR to `main`.
- Never dispatch a workflow there and never touch a dataset repository; workflow changes are proven with `actionlint` and the repository's own tests.
