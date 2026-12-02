# Worker preamble (sent before every card)

- One card, one branch, one PR into `dev`, in the worktree named on the card; use absolute paths. The worktree already exists; run `bun install` at its root and in `backend/` before any gate.
- Only the manager merges, and only after the PR's own review; push once per review round; never force-push, never rebase a pushed branch; to take in `dev`, merge `origin/dev`.
- Stay inside Scope; anything else goes in the report as a patch note.
- Reproduce each issue on `origin/dev` first and quote it. An issue already fixed there gets no change: report the fixing commit.
- Run every gate yourself and quote its output; a computed value is never reported as measured.
- Targeted tests only. Do not run the full `bun test` (about 80 minutes); report it as "not run, would check: full suite because it is the integration gate". Do not wait on CI.
- **No production or staging commands of any kind**: no `nemar` command against the real API, no `wrangler` deploy or remote D1, no real S3 bucket, no real dataset repository, no mail. Spawned CLIs in tests get an environment built from nothing and an isolated `NEMAR_CONFIG_DIR`. **Every** `nemar` or `bun run src/index.ts` invocation, in a test or by hand while investigating, sets the API URL override (`TEST_API_URL`, exported as `API_URL_OVERRIDE_ENV` from src/lib/api/client.ts) to a local `Bun.serve` stand-in; a CLI run without it reaches api.nemar.org, which is production. If you cannot set it, do not run the command. The same holds for every other outside service: a test or an investigation never reaches api.github.com, raw.githubusercontent.com, EZID, DataCite, ORCID, Zenodo or S3; point the code at a local stand-in through its override, or do not run it. Read-only HTTPS GETs of public pages are allowed only where the card says so, with a named User-Agent.
- Never `git stash` (the stash is shared across worktrees); never write outside your worktree except the evidence path your card names; temporary files go under your worktree's `.tmp-qw/` and are deleted before you report.
- Commits: atomic, under 50 characters, no emojis, no co-author or AI attribution lines. PR body: what changed, the issues (`Fixes #N` or `Refs #N`), the gates with quoted results, the revert checks. Plain GitHub text: one line per paragraph.
- Do not edit `package.json`'s version, the owner's switches (`AUTO_REPULL_*`, `REPULL_DAILY_*`, `COMPUTE_*`, `VECTORIZE_VISIBILITY_FILTER`), or anything about `nm000103` to `nm000107` or `nm099998`.
- Stop and report on any stop condition, or when the card seems wrong.
- No computer use, no visible GUI runs, no secrets read or printed.
- The final message is the report, in the card's schema.
