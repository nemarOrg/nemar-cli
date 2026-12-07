#!/usr/bin/env bash
# Read the `deploy-signing` environment back and say whether it may hold the signing key
# (ADR 0166). The owner runs this between restricting the environment and storing the secret
# (.rules/release-and-repull.md); it only reads.
#
# Usage: scripts/ci/check-deploy-signing-environment.sh [owner/repo]
#
# Exit 0 only when the environment exists, deploys from selected branches only
# (`custom_branch_policies` true, `protected_branches` false) and its one and only branch policy
# is the branch `main`. An environment without that restriction hands its secrets to a workflow
# on any branch, so anything else is exit 1 with the reason, and a failed read is exit 1 too.

set -euo pipefail

repo="${1:-nemarOrg/nemar-cli}"
env_name="deploy-signing"

stop() {
  echo "STOP: $1 Do not store DEPLOY_SIGNING_KEY in the $env_name environment." >&2
  exit 1
}

environment="$(gh api "repos/$repo/environments/$env_name")" ||
  stop "Could not read the $env_name environment of $repo."
jq -e '.deployment_branch_policy
  | type == "object" and .custom_branch_policies == true and .protected_branches == false' \
  <<<"$environment" >/dev/null ||
  stop "The $env_name environment is not limited to selected branches."

policies="$(gh api "repos/$repo/environments/$env_name/deployment-branch-policies")" ||
  stop "Could not read the branch policies of the $env_name environment."
jq -e '(.branch_policies | type == "array" and length == 1)
  and .total_count == 1
  and .branch_policies[0].name == "main"
  and .branch_policies[0].type == "branch"' <<<"$policies" >/dev/null ||
  stop "The $env_name environment's branch policies are not exactly one policy, the branch main: $(jq -c '[.branch_policies[]? | {name, type}]' <<<"$policies" 2>/dev/null || echo unreadable)."

echo "OK: the $env_name environment of $repo deploys only from the branch main."
