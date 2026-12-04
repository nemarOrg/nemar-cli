#!/usr/bin/env bash
# Wait for the dev Worker deploy of the pushed commit before test.yml's live jobs start (#1798).
#
# A merge into dev starts the Tests push run and, in the same minute, auto-bump-dev.yml, whose
# `deploy` job (deploy-backend.yml) replaces the dev Worker. The live jobs used to run against
# the Worker while it was being replaced. This script finds the auto-bump-dev.yml run for the
# same commit (its head SHA is the pushed commit, the one this run tests) and waits until that
# run's dev deploy job has finished.
#
# IT FAILS OPEN. Every way it cannot tell lets the live jobs run as they did before, with a
# warning that says why: no run for the commit within FIND_LIMIT seconds, a deploy that failed
# or was skipped, a `gh` error, or no finish within WAIT_LIMIT seconds. It exits 0 in all of
# those; only a missing input exits 2.
#
# Inputs (environment):
#   COMMIT_SHA   the pushed commit (github.sha)
#   GH_TOKEN, GH_REPO   for `gh`
#   FIND_LIMIT   seconds to look for the run (default 180)
#   WAIT_LIMIT   seconds, from the start, to wait for the deploy (default 1200)
#   POLL         seconds between polls (default 20)

set -uo pipefail

if [ -z "${COMMIT_SHA:-}" ]; then
  echo "::error::COMMIT_SHA is required" >&2
  exit 2
fi
FIND_LIMIT="${FIND_LIMIT:-180}"
WAIT_LIMIT="${WAIT_LIMIT:-1200}"
POLL="${POLL:-20}"
WORKFLOW="auto-bump-dev.yml"
# deploy-backend.yml's dev job, as it is named inside auto-bump-dev.yml's `deploy` call.
DEPLOY_JOB="deploy / deploy-dev"

start=$SECONDS
open() {
  echo "::warning::$1; the live jobs run without waiting for the dev deploy"
  exit 0
}

run_id=""
while :; do
  if ids="$(gh run list --workflow "$WORKFLOW" --commit "$COMMIT_SHA" --event push \
    --json databaseId --jq '.[].databaseId')"; then
    run_id="$(head -n 1 <<<"$ids")"
    [ -n "$run_id" ] && break
  else
    echo "::warning::gh run list failed; trying again"
  fi
  if [ $((SECONDS - start)) -ge "$FIND_LIMIT" ]; then
    open "no $WORKFLOW run for $COMMIT_SHA within ${FIND_LIMIT}s"
  fi
  sleep "$POLL"
done
echo "$WORKFLOW run $run_id is the one for $COMMIT_SHA"

while :; do
  # One line of four words: the run's status and conclusion, then the deploy job's status and
  # conclusion. "-" stands for an empty value: a conclusion not reached yet, or no deploy job
  # (none yet, or none at all because the run deploys nothing).
  if state="$(gh run view "$run_id" --json status,conclusion,jobs --jq \
    'def word: if . == null or . == "" then "-" else . end;
     [(.status | word), (.conclusion | word),
      ([.jobs[] | select(.name == "'"$DEPLOY_JOB"'")][0] // {} | (.status | word), (.conclusion | word))]
     | join(" ")')"; then
    read -r run_status run_conclusion job_status job_conclusion <<<"$state"
    if [ "$job_status" = "completed" ]; then
      if [ "$job_conclusion" = "success" ]; then
        echo "::notice::the dev deploy for $COMMIT_SHA finished (run $run_id) after $((SECONDS - start))s"
        exit 0
      fi
      open "the dev deploy of run $run_id ended as '$job_conclusion'"
    fi
    if [ "$run_status" = "completed" ]; then
      if [ "$run_conclusion" != "success" ]; then
        open "run $run_id ended as '$run_conclusion' without a finished dev deploy"
      fi
      echo "::notice::run $run_id finished without a dev deploy (this push deploys nothing)"
      exit 0
    fi
  else
    echo "::warning::gh run view $run_id failed; trying again"
  fi
  if [ $((SECONDS - start)) -ge "$WAIT_LIMIT" ]; then
    open "the dev deploy of run $run_id had not finished after ${WAIT_LIMIT}s"
  fi
  sleep "$POLL"
done
