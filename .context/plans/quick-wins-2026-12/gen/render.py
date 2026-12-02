import os
import re
import sys

import steps

PACK = sys.argv[1]
WT = "/Users/yahya/Documents/git/nemar/nemar-cli-worktrees"
PRIMARY = "/Users/yahya/Documents/git/nemar/nemar-cli"
os.makedirs(f"{PACK}/cards", exist_ok=True)
os.makedirs(f"{PACK}/evidence", exist_ok=True)


def slug(t):
    return re.sub(r"[^a-z0-9]+", "-", t.lower()).strip("-")[:40].rstrip("-")


def issues_md(s):
    return ", ".join(f"#{i}" for i in s["issues"])


def card(s):
    sid = s["id"]
    br = f"fix/qw-{sid.lower()}-{slug(s['title'])}"
    wt = f"{WT}/qw-{sid.lower()}"
    dep = ", ".join(s["depends"]) or "none"
    head = [f"# Card {sid}: {s['title']}", ""]
    if s["kind"] in ("outline", "held"):
        head += [f"Status: {s['kind']}", f"Tier: {s['tier']}", f"Issues: {issues_md(s)}", "",
                 "## Goal", "", s["design"], ""]
        return "\n".join(head)
    if s["kind"] == "verify":
        return "\n".join(head + [
            "Status: ready", f"Tier: {s['tier']}", "Timebox: S, 1 h; escalate at 2 h",
            "Needs: none", f"Depends: {dep}", "Branch: none (read-only; no PR)",
            f"Worktree: {WT}/qw-{sid.lower()} (detached at origin/dev)",
            "Plan: ../plan.md, lane A", "",
            "## Goal", "",
            f"A verdict per issue ({issues_md(s)}): fixed, partly fixed, superseded, or not fixed, each backed by evidence observed on origin/dev or the live public surface.", "",
            "## Context", "",
            "Read each issue and its comments in full with `gh issue view N --json title,body,comments` (plain `--comments` prints nothing in this environment).",
            "An issue's stated cause and a PR's claim are hypotheses; re-measure (`.memory/retest-a-filed-diagnosis.md`).",
            "A PR that mentions an issue is not proof it fixed it; merged to dev is not deployed.", "",
            "## Scope", "",
            f"Read-only. Write only `{PACK}/evidence/{sid}.md`. No commits, no PR, no GitHub writes (the manager closes issues).", "",
            "## Decided design", "",
            "Settled: " + s["design"], "The worker may choose: which commands prove each verdict.", "",
            "## Acceptance", "",
            f"- `git -C {WT}/qw-{sid.lower()} rev-parse HEAD` equals `git -C {WT}/qw-{sid.lower()} rev-parse origin/dev` at the time of the check, quoted in the evidence file.",
            f"- `{PACK}/evidence/{sid}.md` has one section per issue headed `## #N`, with a line `Verdict: <fixed|partly fixed|superseded|not fixed>`, the commands run with their quoted output, the commit or PR that fixed it, and for 'partly' what remains.",
            "- Where a test proves the fix, run it: `bun test <file>` with the last lines quoted.", "",
            "## Gates", "",
            f"`for n in {' '.join(str(i) for i in s['issues'])}; do grep -q \"^## #$n\" {PACK}/evidence/{sid}.md || exit 1; done && grep -c -E '^Verdict: (fixed|partly fixed|superseded|not fixed)$' {PACK}/evidence/{sid}.md` prints {len(s['issues'])}.", "",
            "## Stop conditions", "",
            "A check needs credentials, a production command, or a write anywhere: stop and report what you would run.", "",
            "## Report", "",
            "Final message, at most 25 lines: the verdict per issue with one line of evidence each, the evidence file path, and questions for the lead.", ""])
    # fix and pr cards
    tests = s["tests"]
    test_cmd = []
    for t in tests:
        if t.endswith(".ts"):
            cwd = "" if not t.startswith("backend/") else ""
            test_cmd.append(f"- `bun test {t}` passes on the final head (quote the summary line).")
    scope = "\n".join(f"- {x}" for x in s["scope"]) or "- as the design says"
    if s["kind"] == "pr":
        goal = f"The outside pull request is mergeable into dev: origin/dev merged in, gates green on its final head, and every review finding the manager sends is fixed on its branch ({issues_md(s)})."
        branch = "the PR's own head branch (see Decided design)"
    else:
        goal = f"{s['title']}: a PR into dev that fixes {issues_md(s)}, with a test that fails on origin/dev and passes on the branch for each fix."
        branch = br
    lines = head + [
        "Status: ready", f"Tier: {s['tier']}", f"Timebox: {s['timebox']}", "Needs: none",
        f"Depends: {dep}", f"Branch: {branch}", f"Worktree: {wt}",
        f"Plan: ../plan.md, lane {s['lane']}", "",
        "## Goal", "", goal, "",
        "## Context", "",
        f"Read each issue in full first: {', '.join(f'`gh issue view {i} --json title,body,comments --jq \"{{title,body,comments:[.comments[].body]}}\"`' for i in s['issues'])} (plain `gh issue view --comments` prints nothing in this environment).",
        "Step one is always to reproduce each issue on origin/dev and quote the result: if an issue is already fixed there, change nothing for it and report the fixing commit so the manager can close it.",
        "Hard rules: AGENTS.md in the worktree; read the .rules/ file for the area you touch.",
        "Live facts (dev tip, open PRs touching the same files) are added below by the manager at dispatch.", "",
        "## Scope", "", scope, "- new test files for these changes", "",
        "Everything else is out of scope: put it in the report as a patch note.", "",
        "## Decided design", "", "Settled: " + s["design"],
        "The implementer may choose: names, helper placement inside Scope, and test file names (say them in the report).", "",
        "## Acceptance", "",
        f"- `git diff --name-only origin/dev...HEAD` lists only files inside Scope.",
        *test_cmd,
        "- Each new or changed test file passes with `bun test <file>` (TypeScript) or `uv run --with pytest pytest <file> -q` (Python), last lines quoted.",
        "- Revert check per fix: `git checkout origin/dev -- <changed source files>`, rerun the new test and quote its failure, then `git checkout HEAD -- <changed source files>` (never git stash: the stash is shared across worktrees).",
        f"- The PR body says `Fixes #N` for each issue fixed, and `Refs #N` for one only partly fixed, with what remains.", "",
        "## Gates", "",
        f"`cd {wt} && bun install && (cd backend && bun install) && bun run typecheck && bun run lint && (git diff --name-only --diff-filter=d origin/dev...HEAD -- '*.ts' '*.json' | xargs -r bunx biome check --no-errors-on-unmatched)` exits 0.",
        "Targeted tests only; the full `bun test` is not run (report it as \"not run, would check: full suite because it is the integration gate\").",
        "Never run a command against production or staging, never use a real dataset S3 path or a real dataset repo in a test.",
        "A new or changed live-tier test (api-test, integration-dev) that exercises backend behavior not yet deployed to the dev Worker probes for the behavior and skips with a reason when it is absent, so the PR's checks can be green before the dev deploy.",
        "A D1 migration number is checked against origin/dev again right before the final push; on a collision, renumber.", "",
        "## Stop conditions", "",
        "- The fix needs a file outside Scope, a new ADR, a migration not named in the design, or a change to a gate's expectation.",
        "- The issue no longer reproduces and nothing else in the card remains.",
        "- A gate fails twice for a reason that is not mechanical.",
        "- The design above looks wrong once you read the code.", "",
        "## Report", "",
        "Your final message is the report, at most 25 lines: PR number and head commit hash; gates run with their quoted last lines; evidence paths; a revert check per fix; deviations from this card; questions for the lead; patch notes for other owners.", ""]
    return "\n".join(lines)


for s in steps.S:
    with open(f"{PACK}/cards/{s['id']}.md", "w") as f:
        f.write(card(s))

# Board rows: print shell lines for manager_board.py set
with open(f"{PACK}/.board-rows.tsv", "w") as f:
    for s in steps.S:
        state = {"fix": "todo", "pr": "todo", "verify": "todo", "outline": "outline", "held": "owner"}[s["kind"]]
        tb = s["timebox"].split(";")[0] if s["kind"] in ("fix", "pr") else ("1h" if s["kind"] == "verify" else "-")
        f.write("\t".join([s["id"], f"{s['title'][:70]} ({issues_md(s)})", s["tier"], state,
                           ",".join(s["depends"]) or "-", tb]) + "\n")
print(len(steps.S), "cards")
