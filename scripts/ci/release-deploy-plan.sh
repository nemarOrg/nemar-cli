#!/usr/bin/env bash
# Plan a main-push deploy under "CI owns version bumping and tagging".
# Stdout is GitHub step outputs. A missing proof keeps the ordinary deploy and gate.

set -uo pipefail

note() { printf '%s\n' "$*" >&2; }

emit_decision() {
  printf '%s\n' "$@"
  trap - EXIT
  exit 0
}

# Bash can exit on an unbound variable before it reaches the planner.
trap '
  note "Release deploy unchanged; test-gate runs"
  emit_decision deploy=true gate_reused=false
' EXIT

BOT_EMAIL="nemar-bot@users.noreply.github.com"
sha="${GITHUB_SHA:-}"
before="${BEFORE:-}"
repo="${GH_REPO:-}"
deadline=$((SECONDS + 480))

is_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ && "$1" != 0000000000000000000000000000000000000000 ]]; }

# Network calls share the wait budget, even if a remote stops responding.
bounded() {
  local remaining=$((deadline - SECONDS))
  (( remaining > 0 )) || return 124
  (( remaining <= 30 )) || remaining=30
  timeout --kill-after=2s "${remaining}s" "$@"
}

api() { bounded gh api "repos/$repo/$1"; }

version_at() {
  git show "$1:$2" | jq -er '.version | strings | select(length > 0)'
}

# Read a complete single page before using absence or unanimity as evidence.
page() {
  api "$1" | jq -ce --arg key "$2" '
    .total_count as $count | .[$key] |
    select(type == "array" and length == $count and length <= 100)
  '
}

is_strip() {
  local candidate="$1" target="$2" root backend email subject event classified
  root=$(version_at "$candidate" package.json) || return 1
  backend=$(version_at "$candidate" backend/package.json) || return 1
  [[ "$root" == "$target" && "$backend" == "$target" ]] || return 1
  # The strip must also trigger deploy-backend's backend/** path filter.
  git diff --quiet "$sha" "$candidate" -- backend/package.json
  [[ $? == 1 ]] || return 1
  email=$(git show -s --format=%ae "$candidate") || return 1
  subject=$(git show -s --format=%s "$candidate") || return 1
  event=$(mktemp) || return 1
  classified=$(
    jq -n --arg before "$sha" --arg email "$email" --arg message "$subject" \
      '{before: $before, head_commit: {author: {email: $email}, message: $message}}' > "$event" &&
      GITHUB_EVENT_PATH="$event" GITHUB_SHA="$candidate" bounded bash scripts/ci/classify-push.sh
  )
  rm -f "$event"
  [[ "$classified" == *$'\nauto_bump=true\n'* ]]
}

plan_merge() {
  local email version target parent_change candidates candidate runs pause attempt
  local auto_tag_complete=false
  email=$(git show -s --format=%ae "$sha") || return 1
  version=$(version_at "$sha" package.json) || return 1
  if [[ ! "$version" =~ -dev[0-9]+$ || "$email" == "$BOT_EMAIL" ]]; then
    note "No release strip expected for $sha"
    return 1
  fi
  bounded git fetch --quiet --no-tags --depth=2 origin "$sha" || return 1
  git diff --quiet "$sha^1" "$sha" -- package.json
  parent_change=$?
  [[ "$parent_change" == 1 ]] || return 1
  target="${version%-dev*}"
  git check-ref-format "refs/tags/v$target" || return 1

  # Auto-tag may have already published the tag. Only the strip can defer a deploy.
  for ((attempt = 0; ; attempt++)); do
    bounded git fetch --quiet --no-tags --depth=32 origin refs/heads/main || return 1
    candidates=$(git rev-list --parents --max-count=64 FETCH_HEAD |
      awk -v parent="$sha" 'NF == 2 && $2 == parent {print $1}') || return 1
    for candidate in $candidates; do
      if is_strip "$candidate" "$target"; then
        note "::notice::Production deploy deferred from $sha to release strip $candidate"
        emit_decision deploy=false
      fi
    done

    if [[ "$auto_tag_complete" == true ]]; then
      note "::notice::Auto-tag completed without a release strip for $sha"
      return 1
    fi
    runs=$(page "actions/workflows/auto-tag.yml/runs?head_sha=$sha&event=push&branch=main&per_page=100" workflow_runs) || return 1
    if ! jq -e 'all(.[]; (.status | type == "string") and (.status != "completed" or .conclusion == "success"))' <<<"$runs" >/dev/null; then
      note "::notice::Auto-tag failed or is unverifiable for $sha"
      return 1
    fi
    if jq -e 'length > 0 and all(.[]; .status == "completed" and .conclusion == "success")' <<<"$runs" >/dev/null; then
      # The strip may have landed after this poll's fetch. Check main once more.
      auto_tag_complete=true
      continue
    fi
    pause=$((deadline - SECONDS))
    if (( attempt == 24 || pause <= 0 )); then break; fi
    (( pause <= 20 )) || pause=20
    sleep "$pause" || return 1
  done
  note "::notice::No release strip observed for $sha within the wait limit"
  return 1
}

reuse_strip_gate() {
  local deploy_runs run jobs parents first head merge_tree head_tree compare pr_runs
  # Preserve the previous-commit gate lookup before considering the PR gate.
  deploy_runs=$(api "actions/workflows/deploy-backend.yml/runs?head_sha=$before&event=push&branch=main&status=completed&per_page=1") || return 1
  run=$(jq -er --arg before "$before" '
    if .workflow_runs == [] and .total_count == 0 then "absent"
    else
      select((.total_count | type == "number" and . > 0) and
        (.workflow_runs | type == "array" and length == 1)) |
      .workflow_runs[0] |
      select(.head_sha == $before and .event == "push" and
        .head_branch == "main" and .status == "completed") |
      .id | numbers | select(. > 0) | tostring
    end
  ' <<<"$deploy_runs") || return 1
  if [[ "$run" != absent ]]; then
    jobs=$(page "actions/runs/$run/jobs?filter=latest&per_page=100" jobs) || return 1
    if jq -e '[.[] | select(.name == "test-gate") | .conclusion] == ["success"]' <<<"$jobs" >/dev/null; then
      note "::notice::test-gate skipped: $before passed it in deploy run $run"
      emit_decision gate_reused=true "gate_source=deploy-run:$run"
    fi
  fi

  bounded git fetch --quiet --no-tags --depth=2 origin "$before" || return 1
  parents=$(git rev-list --parents -n 1 "$before") || return 1
  # Exactly two parents, in merge order.
  read -r _ first head extra <<<"$parents"
  [[ -z "$extra" ]] && is_sha "$first" && is_sha "$head" || return 1
  merge_tree=$(git rev-parse "$before^{tree}") || return 1
  head_tree=$(git rev-parse "$head^{tree}") || return 1
  [[ "$merge_tree" == "$head_tree" ]] || return 1
  # e2e-upload success identifies a same-repo PR into main. With its base
  # already in H, Actions' pull_request merge checkout has the same tree as H.
  compare=$(api "compare/$first...$head" | jq -er '.status | strings') || return 1
  [[ "$compare" == ahead ]] || return 1
  pr_runs=$(page "actions/workflows/test.yml/runs?head_sha=$head&event=pull_request&per_page=100" workflow_runs) || return 1
  run=$(jq -er --arg head "$head" '
    select(length > 0 and all(.[];
      .head_sha == $head and .event == "pull_request" and
      .status == "completed" and .conclusion == "success" and
      (.id | type == "number" and . > 0) and
      (.run_attempt | type == "number" and . > 0)
    )) | max_by(.id).id
  ' <<<"$pr_runs") || return 1
  jobs=$(page "actions/runs/$run/jobs?filter=latest&per_page=100" jobs) || return 1
  jq -e '
    . as $jobs |
    (["lint", "unit-pure", "process-tier", "e2e-upload"] +
      [range(1; 7) | "unit-pure shard \(.)/6"]) |
    all(.[]; . as $name | [$jobs[] | select(.name == $name) | .conclusion] == ["success"])
  ' <<<"$jobs" >/dev/null || return 1
  note "::notice::test-gate skipped: release PR Tests run $run passed on the release tree"
  emit_decision gate_reused=true "gate_source=pr-run:$run"
}

if [[ "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_REF:-}" == refs/heads/main && -z "${INPUT_SHA:-}" && -n "$repo" ]] && is_sha "$sha"; then
  case "${1:-}" in
    merge) plan_merge ;;
    strip) if is_sha "$before"; then reuse_strip_gate; fi ;;
  esac
fi
exit 0
