#!/usr/bin/env bash
################################################################################
# Run one scheduled command and report its outcome to the heartbeat ledger
# (the ADR "Every scheduled job reports to one heartbeat ledger").
#
# Usage:
#   heartbeat-run.sh <job> -- <command> [<argument>...]
#
# Wraps a host crontab line, for example Hallu's Zarr conversion:
#   30 * * * * HEARTBEAT_HEADER_FILE=$HOME/.config/nemar/heartbeat.header \
#     /path/to/nemar-cli/scripts/ops/heartbeat-run.sh hallu-zarr -- /path/to/hallu-zarr.sh
#
# It records the start, runs the command in the foreground (its stdin, stdout
# and stderr are the wrapper's), keeps its exit status, and POSTs
#   { job, outcome, started_at, finished_at, error? }
# to ${HEARTBEAT_URL:-https://api.nemar.org}/webhooks/heartbeat. Status 0 is
# `ok`; 124 (timeout(1)) and 137 (killed) are `timed_out`; anything else is
# `failed` with error `exit_<status>`.
#
# The token is read by curl from HEARTBEAT_HEADER_FILE, one line
#   Authorization: Bearer <source>.<hex>
# written by scripts/ops/mint-heartbeat-token.ts, so it is in no argument list
# and no environment. The file must exist and be readable by its owner only
# (chmod 600); otherwise the wrapper refuses and the command does not run.
#
# A report that cannot be sent (no network, a refusal) writes one line to
# stderr and changes nothing else: the wrapper exits with the command's status.
#
# Exit codes: the command's status; 2 for a usage error; 78 when the header
# file is missing or readable by group or others (the command did not run).
################################################################################

set -u

readonly EX_USAGE=2
readonly EX_CONFIG=78

say() {
  printf 'heartbeat-run: %s\n' "$*" >&2
}

usage() {
  say "usage: heartbeat-run.sh <job> -- <command> [<argument>...]"
  exit "$EX_USAGE"
}

[ "$#" -ge 3 ] || usage
job="$1"
[ "$2" = "--" ] || usage
shift 2

# A registry id: it goes into the JSON body as is, so nothing else is allowed.
if ! [[ "$job" =~ ^[a-z0-9-]{1,64}$ ]]; then
  say "the job id must be 1 to 64 of a-z, 0-9 and -"
  exit "$EX_USAGE"
fi

header_file="${HEARTBEAT_HEADER_FILE:-}"
if [ -z "$header_file" ] || [ ! -f "$header_file" ]; then
  say "HEARTBEAT_HEADER_FILE is unset or not a file; refusing to run $job"
  exit "$EX_CONFIG"
fi
# `-perm -040` and `-perm -004` mean the same in GNU and BSD find.
if [ -n "$(find "$header_file" -prune \( -perm -040 -o -perm -004 \) -print)" ]; then
  say "HEARTBEAT_HEADER_FILE is readable by group or others (chmod 600 it); refusing to run $job"
  exit "$EX_CONFIG"
fi

now() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

started_at="$(now)"
"$@"
status=$?
finished_at="$(now)"

case "$status" in
  0) outcome="ok"; error="" ;;
  124 | 137) outcome="timed_out"; error="" ;;
  *) outcome="failed"; error="exit_$status" ;;
esac

body="{\"job\":\"$job\",\"outcome\":\"$outcome\",\"started_at\":\"$started_at\",\"finished_at\":\"$finished_at\""
if [ -n "$error" ]; then
  body="$body,\"error\":\"$error\""
fi
body="$body}"

url="${HEARTBEAT_URL:-https://api.nemar.org}/webhooks/heartbeat"
# stdout carries only the status code (on its own last line); stderr, captured
# beside it, carries curl's own one-line error when the request failed.
response="$(curl --silent --show-error --max-time 20 \
  --header @"$header_file" \
  --header "Content-Type: application/json" \
  --data-binary "$body" \
  --output /dev/null \
  --write-out '\n%{http_code}' \
  "$url" 2>&1)"
curl_status=$?
http_code="$(printf '%s\n' "$response" | tail -n 1)"

if [ "$curl_status" -ne 0 ]; then
  reason="$(printf '%s\n' "$response" | sed -n '/^curl: /{p;q;}')"
  say "report for $job not sent (curl exit $curl_status${reason:+: ${reason#curl: }})"
elif [ "$http_code" != "204" ]; then
  say "report for $job refused (HTTP $http_code)"
fi

exit "$status"
