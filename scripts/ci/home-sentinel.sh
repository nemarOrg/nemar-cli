#!/usr/bin/env bash
# A sentinel at $HOME/.config/nemar for the unit-pure tier (#1349).
#
# No pure test has any business with the developer's real configuration directory: every test
# process gets a temporary NEMAR_CONFIG_DIR from test/helpers/config-dir-preload.ts (preloaded by
# bunfig.toml) unless it set one, and so does a child it spawns with that environment. A child
# spawned with an environment built without it, and code that falls back to homedir() (the
# completion cache, the update check), still land here. In CI the runner has no
# such directory, so the shard job plants one before its tests and checks it after them:
#
#   home-sentinel.sh setup  [state-file]   refuse (exit 2) if $HOME/.config/nemar exists; otherwise
#                                          create it with a config.json holding a marker line, make
#                                          the file mode 0000 and the directory mode 0700, and
#                                          record the listing, both modes and the file's SHA-256
#   home-sentinel.sh verify [state-file]   fail (exit 1, one ::error:: per difference or per check
#                                          it could not make) when the directory's mode, its
#                                          listing, the file's mode or the file's hash differs
#                                          from the record
#
# A read of config.json is refused by the operating system (the shard runs the tests as the
# unprivileged runner user), so code that does not swallow the error fails on the spot. The
# directory stays writable on purpose: code that swallows write errors would otherwise leave no
# trace, while a write that lands is a listing or hash change that verify reports. The state file
# defaults to $RUNNER_TEMP/home-sentinel.state. verify never deletes the sentinel.
set -euo pipefail

MARKER="nemar home sentinel (#1349): no test may read or write this file"

die() {
  echo "::error::home-sentinel: $2" >&2
  exit "$1"
}

cmd=${1:-}
case "$cmd" in setup | verify) ;; *) die 2 "usage: home-sentinel.sh setup|verify [state-file]" ;; esac
[ -n "${HOME:-}" ] || die 2 "HOME is not set"
if [ -n "${2:-}" ]; then
  state=$2
elif [ -n "${RUNNER_TEMP:-}" ]; then
  state="$RUNNER_TEMP/home-sentinel.state"
else
  die 2 "no state file given and RUNNER_TEMP is not set"
fi

dir="$HOME/.config/nemar"
file="$dir/config.json"

# Octal permission bits, on Linux (GNU stat) and macOS (BSD stat).
mode_of() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# Every entry, hidden ones included, one per line in a fixed order, joined with '/' (which no file
# name can contain) so the listing fits on one line of the state file.
listing_of() {
  (cd "$1" && find . -mindepth 1 -maxdepth 1 | sed 's#^\./##' | LC_ALL=C sort | tr '\n' '/')
}

if [ "$cmd" = setup ]; then
  if [ -e "$dir" ] || [ -L "$dir" ]; then
    die 2 "$dir already exists; the sentinel is planted only where there is nothing to clobber"
  fi
  mkdir -p "$HOME/.config"
  mkdir "$dir"
  printf '%s\n' "$MARKER" >"$file"
  sha=$(sha256_of "$file")
  chmod 0000 "$file"
  chmod 0700 "$dir"
  {
    echo "listing=$(listing_of "$dir")"
    echo "dir_mode=$(mode_of "$dir")"
    echo "file_mode=$(mode_of "$file")"
    echo "sha256=$sha"
  } >"$state"
  echo "home-sentinel: planted $file (file 0000, directory 0700); state in $state"
  exit 0
fi

# verify
[ -f "$state" ] || die 1 "state file $state is missing, so the sentinel cannot be checked (did setup run?)"
want() {
  sed -n "s/^$1=//p" "$state"
}
[ -d "$dir" ] || die 1 "$dir is gone: a test removed the sentinel directory"

failed=0
report() {
  echo "::error::home-sentinel: $1" >&2
  failed=1
}

# The directory's mode first: a mode that hides the listing is reported as itself.
dir_mode=$(mode_of "$dir")
[ "$dir_mode" = "$(want dir_mode)" ] || report "the mode of $dir changed: was $(want dir_mode), now $dir_mode"
if listing=$(listing_of "$dir"); then
  [ "$listing" = "$(want listing)" ] || report "the entries of $dir changed: was '$(want listing)', now '$listing' (a test wrote to the real configuration directory)"
else
  report "could not list $dir, so whether a test added a file is unknown"
fi

if [ ! -f "$file" ]; then
  report "$file is gone or no longer a regular file"
else
  # The mode is compared before anything here touches the file.
  file_mode=$(mode_of "$file")
  if [ "$file_mode" != "$(want file_mode)" ]; then
    report "the mode of $file changed: was $(want file_mode), now $file_mode"
  else
    # The file is unreadable by design: make it readable for the hash, then put the recorded mode
    # back whether or not the hash worked.
    if chmod 0400 "$file" && sha=$(sha256_of "$file"); then
      [ "$sha" = "$(want sha256)" ] || report "$file was rewritten: its SHA-256 was $(want sha256), now $sha"
    else
      report "could not hash $file, so whether a test rewrote it is unknown"
    fi
    chmod "$(want file_mode)" "$file" || report "could not put the mode of $file back to $(want file_mode)"
  fi
fi

[ "$failed" = 0 ] || exit 1
echo "home-sentinel: $dir is unchanged"
