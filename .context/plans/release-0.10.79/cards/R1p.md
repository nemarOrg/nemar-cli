# Card R1p: the runner reports a job it stops for its own shutdown as runner_stopping

Status: ready
Tier: implement
Timebox: M, 6h; escalate at 12h or two failed approaches
Needs: none
Depends: none (nemar-cli card R1 accepts the new detail; the Worker ships first, at 0.10.79)
Branch: feature/runner-stopping-is-platform
Worktree: /Volumes/S1/nemar-work/worktrees/rel79-r1p
Plan: /Volumes/S1/nemar-work/worktrees/plan-0.10.79/.context/plans/release-0.10.79/plan.md, Steps (R1p)
Repo: nemarOrg/nemar-process, base `dev`. Refs nemarOrg/nemar-cli#3291.

## Goal
When the runner service stops (systemd stop on a reboot, a restart, the update timer), every live job ends `runtime_error` / `terminated` with exit 13 and the log field `stopped_for: "runner_stopping"`; the Worker cannot tell that from a submitter's entry that was killed. Report the runner's own stop as the platform's.

## Decided design
1. A job the runner ends because the runner itself is stopping reports `failure_code: "runtime_error"` with `failure_detail: "runner_stopping"` (and keeps `stopped_for` in the log). A job ended for any other reason is unchanged (`terminated` stays the submitter's when its entry was killed by its own limits or signal).
2. Prefer releasing over failing where the protocol allows: if the job has not started its entry yet, give the claim back (the Worker's release path) instead of reporting a failure; a started job reports `runner_stopping` as above. Do not wait for jobs to finish on stop (a reboot will not wait).
3. Update the runner docs (docs/runner.md) failure-word table and the schema copy the runner validates against, if it vendors one.

## Scope
runner/nemar_runner (job.py, agent.py, wire.py, contract or schema copies), docs/runner.md, tests/runner. Not: the Worker (nemar-cli R1), the image or launcher contracts beyond the one detail word.

## Acceptance
- A started job interrupted by the runner's own stop reports runtime_error / runner_stopping; a test sends the service's stop signal and asserts the report.
- A job killed by its own limit keeps its existing detail.
- An unstarted claim is released on stop, not failed.
- Revert: drop the runner_stopping branch -> the stop test fails.
- `uv run pytest tests/runner -q -k "stop or release or terminated"` passes, and fails with the branch removed.

## Gates
`uv sync --frozen`, `uv run ruff check .`, `uv run ruff format --check .`, `uv run ty check`, `uv run pytest tests/runner -q` (report pre-existing local failures as before, compared with dev). Tests: a job interrupted by a runner stop (send the service's stop signal in the test harness) reports `runner_stopping`; a job whose entry is killed by its own time limit still reports its existing detail; a not-yet-started claim is released, not failed.

## Stop conditions
- The Worker contract enum rejects `runner_stopping` and nemar-cli R1 has not merged: open the PR as draft and report (it must not ship in a runner release before the Worker accepts it).

## Report
The standard report schema.
