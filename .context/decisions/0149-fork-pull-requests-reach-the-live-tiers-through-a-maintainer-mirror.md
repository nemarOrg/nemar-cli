# ADR 0149: Fork pull requests skip the secret jobs and reach the live tiers through a maintainer mirror

**Status:** proposed
**Date:** 2026-12-02
**Owner:** Seyed Yahya Shirazi

nemarOrg/nemar-cli#2142.
Supersedes nothing.

## Context

GitHub gives a workflow run for a fork's pull request no repository secrets.
The jobs of `test.yml` that need one (`api-test`, the `integration-dev` shards, `e2e-sandbox`, `zenodo-sandbox-test`, `passwordless-auth-test`) failed with 401 on every fork pull request, whatever the change, so an outside contributor could never reach a green check list (#2142).
The workaround was a same-repository copy made by hand (PR #2630 for #2173).
The dev plane those jobs test against shares its D1 `users` table, with real email addresses, with production (ADR 0009), so the test keys are not harmless.

## Decision

On a fork pull request, each secret-dependent job of `test.yml` prints one notice and succeeds without running its checks; pushes and same-repository pull requests run unchanged.
The guard is `github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository`, held in a job-level `FORK_PR`; the event check keeps a push, which has no pull request, from counting as a fork.
The notice says: "Fork pull request: this job needs repository secrets, so it does not run here. A maintainer runs it after review with the Mirror fork pull request workflow (ADR 0149)."

After review, a maintainer runs `mirror-fork-pr.yml` (`workflow_dispatch`, inputs `pr_number` and `head_sha`).
It refuses unless the pull request is open, comes from a fork, and its current head is `head_sha`.
It then fetches `refs/pull/N/head` into an empty bare repository, refuses unless the fetched commit is `head_sha`, pushes that commit to a new branch `contrib/pr-N-SHA12` (the first 12 characters of the SHA), and opens a same-repository pull request titled "Mirror of #N:" plus the original title into the original's base branch.
The mirror's body credits the author, links the original, names the reviewed SHA and the maintainer, and comments on the original.
A rerun for a newer reviewed SHA opens a new mirror and comments on and closes the older one; branches are never deleted or force-pushed.
The commits keep the contributor as author, so a squash merge records them as co-author.

The workflow never runs code from the pull request: it has no checkout and no working tree, and runs only git, gh and jq with the commands written in it.
It authenticates with `GH_TOKEN` (the nemarAdmin personal access token with `repo` and `workflow` scopes), because a push or pull request made with the default `GITHUB_TOKEN` starts no workflow, and a commit that touches `.github/workflows/` cannot be pushed without the `workflow` scope.

## Consequences

- A fork pull request can be green on every job it can run; its live tiers are reported on the mirror.
- Remaining risk: a maintainer who mirrors without reviewing runs the contributor's code with the same secrets as any same-repository pull request. The review is the gate; the SHA input makes it a review of one named commit.
- Operating steps: review the fork's head commit; run Actions, "Mirror fork pull request", with the pull request number and the full SHA of the reviewed commit; review and merge the mirror like any pull request; close the original with a link to the mirror. A new push to the fork needs a new review and a new run.
- `test/fork-pr-mirror.unit.test.ts` pins the guards, the notice and the mirror's shape; `test/fork-pr-mirror-script.test.ts` runs the mirror script against a local repository and a stand-in `gh`.

## Alternatives considered

- **A label-gated trusted run on `pull_request_target`:** a maintainer's `safe-to-test` label would run the live tiers on the reviewed commit with secrets and post commit statuses. Rejected: a `pull_request_target` run executes in the default branch's cache scope, and contributor code there (with sudo on the runner) could write that scope's Actions cache. `e2e-upload` on main installs the cached git-annex `.deb` packages as root before it holds the nemarAdmin token and the AWS keys, so a reviewed but malicious change could reach far more than the dev-plane test keys. A same-repository pull request has its own cache scope.
- **Skip only:** the fork pull request goes green but its live tiers never run, and the maintainer still copies the branch by hand.
- **Give contributors the dev-plane test keys:** spreads keys to a plane that holds real user emails.

## Receipts

- #2142 (the report, with the 401 counts from the contributor's fork).
- PR #2630, the hand-made mirror of #2173.
