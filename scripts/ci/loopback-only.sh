#!/usr/bin/env bash
# Run a command where nothing beyond loopback can be reached (#2724).
#
#   scripts/ci/loopback-only.sh <command> [args...]
#   scripts/ci/loopback-only.sh --proof-only
#
# The command runs in a new network namespace that has only `lo`, brought up, as the invoking user
# (never root: root ignores file modes, which would hide permission failures), with the same
# environment and working directory; the script exits with the command's status. Inside it, egress
# is impossible for the command and every process it spawns (git-annex, aws, uv, deno), which an
# in-process guard cannot promise for a child process. A request beyond loopback fails at the
# socket; whether the test then fails is up to the code under test, which may catch the error, so
# the unit-pure step also reads each log for the attempt (`.github/workflows/test.yml`).
#
# Before the command, inside the namespace, the namespace is proven: `ip -o link show` lists only
# `lo`, `ip route show` and `ip -6 route show` print no default route, a TCP connection to a
# listener this script opens on 127.0.0.1 carries a token, and, as the user, the Docker socket is
# not writable. The command's output then starts with a `loopback-only: proven:` line. A failed
# proof, or any failure to set the namespace up, exits 2 with a `::error::` line before the command
# runs: never run without it.
#
# Only network sockets are fenced. Unix sockets live in the filesystem and cross namespaces, so two
# ways back out are closed by hand: the command runs with no_new_privs (sudo and any other setuid
# program cannot raise it again) and without the `docker` group (the Docker socket would start a
# container on the host's network). The D-Bus system socket stays reachable; name resolution
# through it (systemd-resolved) is a known residual risk, though a connection to what it resolves
# still cannot leave.
#
# `--proof-only` runs the proof in the current namespace and nothing else; on a host with a real
# interface it fails, which is how the proof itself is checked.
#
# Mechanism: `sudo unshare --net`, then `setpriv` back to the invoking user's uid, gid and groups
# (less `docker`), with `--no-new-privs`. The CI runner has passwordless sudo, and Ubuntu's AppArmor
# restriction on unprivileged user namespaces leaves an unprivileged `unshare --user --net` unable
# to bring `lo` up. sudo resets the environment, so the invoking environment is written to a file
# only this user can read and restored, whole and alone (`env -i`), after the privileges are
# dropped.
#
# Linux only. Developer machines run the tests without it.

set -euo pipefail

self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

fail() {
  echo "::error::loopback-only: $*" >&2
  exit 2
}

need() {
  local tool
  for tool in "$@"; do
    command -v "$tool" > /dev/null 2>&1 || fail "\`$tool\` is not installed, so the loopback-only namespace cannot be set up or proven"
  done
}

# The proof, run inside the namespace before the command. Each check fails the run on its own.
prove() {
  need ip python3
  local links routes4 routes6 probe
  links="$(ip -o link show)" || fail "\`ip -o link show\` failed"
  # Each line is "<index>: <name>[@<peer>]: <flags> ...".
  links="$(awk -F': ' '{ sub(/@.*/, "", $2); print $2 }' <<< "$links" | sort -u | paste -sd ' ' -)"
  [ "$links" = "lo" ] || fail "the network namespace has interfaces other than lo: ${links:-none}"
  routes4="$(ip route show)" || fail "\`ip route show\` failed"
  routes6="$(ip -6 route show)" || fail "\`ip -6 route show\` failed"
  if grep -q '^default' <<< "$routes4"; then fail "the namespace has an IPv4 default route: $(grep '^default' <<< "$routes4" | head -1)"; fi
  if grep -q '^default' <<< "$routes6"; then fail "the namespace has an IPv6 default route: $(grep '^default' <<< "$routes6" | head -1)"; fi
  # A listener of our own on 127.0.0.1, and one connection to it that carries a token both ways.
  probe="$(python3 -I -c '
import socket
with socket.socket() as server:
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    with socket.create_connection(server.getsockname(), timeout=5) as client:
        conn, _ = server.accept()
        with conn:
            client.sendall(b"loopback-ok")
            print(conn.recv(32).decode())
' 2>&1)" || fail "the loopback probe could not connect to its own listener on 127.0.0.1: $probe"
  [ "$probe" = "loopback-ok" ] || fail "the loopback probe read \"$probe\", not its token"
}

case "${1:-}" in
  "")
    fail "usage: $0 <command> [args...] | --proof-only"
    ;;
  --proof-only)
    [ $# -eq 1 ] || fail "--proof-only takes no command"
    prove
    echo "loopback-only: proven: only lo, no default route, 127.0.0.1 reachable"
    exit 0
    ;;
  __loopback_only_ns__)
    # Root, inside the new namespace: bring lo up, prove, then drop to the invoking user.
    shift
    uid="$1" gid="$2" groups="$3" envfile="$4"
    shift 4
    need ip setpriv
    ip link set lo up || fail "could not bring lo up in the new network namespace"
    prove
    if [ -n "$groups" ]; then groupflag="--groups=$groups"; else groupflag="--clear-groups"; fi
    exec setpriv --reuid="$uid" --regid="$gid" "$groupflag" --no-new-privs -- \
      "$BASH" "$self" __loopback_only_user__ "$envfile" "$@"
    ;;
  __loopback_only_user__)
    # The invoking user again, still inside the namespace: restore the environment and the
    # directory, then become the command.
    shift
    envfile="$1"
    shift
    [ "$(id -u)" != 0 ] || fail "the command would run as root"
    # A writable Docker socket would start a container on the host's network.
    if [ -e /var/run/docker.sock ] && [ -w /var/run/docker.sock ]; then
      fail "/var/run/docker.sock is writable inside the namespace, a way back to the host's network"
    fi
    mapfile -d '' vars < "$envfile" || fail "could not read the saved environment"
    [ "${#vars[@]}" -gt 0 ] || fail "the saved environment is empty"
    cwd=""
    keep=()
    for kv in "${vars[@]}"; do
      case "$kv" in
        LOOPBACK_ONLY_CWD=*) cwd="${kv#LOOPBACK_ONLY_CWD=}" ;;
        *) keep+=("$kv") ;;
      esac
    done
    [ -n "$cwd" ] || fail "the saved environment does not name the working directory"
    cd "$cwd" || fail "could not enter $cwd"
    # Tells the invoking side that the command started, so its status is the command's.
    : > "$envfile.started" || fail "could not mark the command as started"
    echo "loopback-only: proven: only lo, no default route, 127.0.0.1 reachable, uid $(id -u), no new privileges, no writable docker.sock" >&2
    exec env -i "${keep[@]}" "$@"
    ;;
esac

# The invoking side.
[ "$(uname -s)" = Linux ] || fail "a network namespace needs Linux; this is $(uname -s)"
[ "$(id -u)" != 0 ] || fail "run this as the user the tests run as, not root"
need sudo unshare
sudo -n true 2> /dev/null || fail "creating the network namespace needs passwordless sudo, which $(id -un) does not have"
envfile="$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/loopback-only-env.XXXXXX")"
# A kernel with tunnel modules loaded (ip_gre, sit, ipip, ...) gives every new namespace their
# fallback devices (gre0, sit0, tunl0, ...), down and without an address, but interfaces all the
# same, and they cannot be deleted. `fb_tunnels_only_for_init_net=1` keeps them out of namespaces
# created from now on; it is set for this run and put back on exit.
fb=/proc/sys/net/core/fb_tunnels_only_for_init_net
fb_old=""
# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() {
  rm -f "$envfile" "$envfile.started"
  if [ -n "$fb_old" ]; then sudo -n tee "$fb" <<< "$fb_old" > /dev/null || true; fi
}
trap cleanup EXIT
if [ -r "$fb" ] && [ "$(cat "$fb")" = 0 ]; then
  sudo -n tee "$fb" <<< 1 > /dev/null ||
    fail "could not keep the kernel's fallback tunnel devices out of the new namespace"
  fb_old=0
fi
chmod 600 "$envfile"
LOOPBACK_ONLY_CWD="$PWD" env -0 > "$envfile"
# The supplementary groups the command keeps: the invoking user's, less `docker`.
docker_gid="$(getent group docker 2> /dev/null | cut -d: -f3 || true)"
groups=""
for g in $(id -G); do
  [ "$g" = "$docker_gid" ] || groups="${groups:+$groups,}$g"
done
status=0
sudo -n unshare --net -- "$BASH" "$self" __loopback_only_ns__ "$(id -u)" "$(id -g)" "$groups" "$envfile" "$@" || status=$?
# A failure before the command started is the namespace's, never the command's: say so, exit 2.
if [ ! -e "$envfile.started" ]; then
  fail "the namespace was not set up or not proven (exit $status), so the command did not run"
fi
exit "$status"
