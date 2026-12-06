#!/usr/bin/env bash
# Sign the processing host's deploy tag for a release, for sign-deploy-tag.yml (ADR 0166,
# "The release workflow signs the processing host's deploy tag", which amends ADR 0154).
#
# Usage: scripts/ci/sign-deploy-tag.sh
#
# Run in a checkout of nemarOrg/nemar-cli whose `origin` can be pushed to. Environment:
#
#   HEAD_SHA               the commit on main whose push auto-tag.yml ran for
#   SIGNING_KEY_FILE       path of the private key file; missing or empty means "not configured"
#   DEPLOY_SIGNING_PUBKEY  the public half, `ssh-ed25519 AAAA...` on one line
#
# What it signs is decided here and by nothing the caller passes beyond a commit of main: the
# version is read from package.json at HEAD_SHA (its `-dev*` suffix stripped, as auto-tag strips
# it), the release tag `vX.Y.Z` must already be on origin, its commit must be on main and carry
# that same version, and the signed tag is `deploy/vX.Y.Z` on `vX.Y.Z^{commit}`. The tag is
# verified against the public key the way the host verifies it (signature, signed name, type)
# before it is pushed, and it is pushed alone and never forced. The version must be above every
# well-formed `deploy/vX.Y.Z` already on origin, so a run for an old release signs nothing; a
# version field is at most nine digits, here and in those names, so the comparison cannot wrap.
#
# Exit 0 with a `::notice::` and nothing signed: no key configured, a prerelease version, or an
# SSH-signed tag object naming the release's commit is already on origin under that name. Exit 1
# with an `::error::` and nothing pushed: anything else that is not a signed, verified, pushed
# tag, including a deploy tag of that name that the host would never take this release from
# (another commit, lightweight, unsigned, a tag of a tag, another name in its header).
#
# The script never prints the key and never copies it; removing the file is the caller's job.
#
# One check has no test that can fail: that the signed tag's header names the tag. git writes
# that header from the ref name it was given, so no input reaches the refusal; it is there
# because the host checks the same thing.

set -euo pipefail

# The principal the CI key is listed under, here and in the host's anchor.
PRINCIPAL="nemar-cli-ci"

notice() { echo "::notice::$*"; }
fail() {
  echo "::error::$*" >&2
  exit 1
}

key="${SIGNING_KEY_FILE:-}"
if [[ -z "$key" || ! -s "$key" ]]; then
  notice "No signing key configured; the owner signs the deploy tag by hand (.rules/release-and-repull.md)."
  exit 0
fi

head_sha="${HEAD_SHA:-}"
[[ "$head_sha" =~ ^[0-9a-f]{40}$ ]] || fail "HEAD_SHA is not a full commit sha; nothing signed."

# Trailing whitespace is what a paste into the variable's web form leaves behind.
pubkey="${DEPLOY_SIGNING_PUBKEY:-}"
pubkey="${pubkey%"${pubkey##*[![:space:]]}"}"
if [[ -z "$pubkey" ]]; then
  fail "The DEPLOY_SIGNING_KEY secret is set but the DEPLOY_SIGNING_PUBKEY variable is not, so the tag cannot be verified before it is pushed; nothing signed."
fi
# One line, an ed25519 key, an optional comment: nothing else can become an allowed-signers line.
if [[ "$pubkey" == *$'\n'* || ! "$pubkey" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [^\"]*)?$ ]]; then
  fail "DEPLOY_SIGNING_PUBKEY is not one 'ssh-ed25519 <key>' line; nothing signed."
fi
read -r pub_type pub_blob _ <<<"$pubkey"

git fetch --quiet --no-tags origin '+refs/heads/main:refs/remotes/origin/main' ||
  fail "Could not fetch origin's main; nothing signed."
git merge-base --is-ancestor "$head_sha" refs/remotes/origin/main 2>/dev/null ||
  fail "The push auto-tag ran for ($head_sha) is not on origin's main; nothing signed."

raw="$(git show "$head_sha:package.json" | jq -er '.version | strings')" ||
  fail "No version in package.json at $head_sha; nothing signed."
version="${raw%-dev*}"
# A field is at most nine digits: shell arithmetic wraps above 2^63, and a wrapped field would
# compare as lower than it is.
if [[ ! "$version" =~ ^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$ ]]; then
  if [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    fail "Version $version has a field of more than nine digits or with a leading zero; nothing signed."
  fi
  notice "Version $version is not a stable X.Y.Z release; the host takes no deploy tag for it."
  exit 0
fi
release="v$version"
deploy="deploy/v$version"

# True when version $1 is above version $2 (both X.Y.Z, compared field by field as numbers).
version_gt() {
  local -a a b
  local i
  IFS=. read -r -a a <<<"$1"
  IFS=. read -r -a b <<<"$2"
  for i in 0 1 2; do
    ((10#${a[i]} > 10#${b[i]})) && return 0
    ((10#${a[i]} < 10#${b[i]})) && return 1
  done
  return 1
}

# Origin's answer, not this clone's: a tag this checkout happens to hold proves nothing.
remote_tags="$(git ls-remote --refs --tags origin "refs/tags/$release" 'refs/tags/deploy/v*')" ||
  fail "Could not list origin's tags; nothing signed."
grep -q "[[:space:]]refs/tags/$release\$" <<<"$remote_tags" ||
  fail "Release tag $release is not on origin; nothing signed."
deploy_exists=""
while read -r _ ref; do
  name="${ref#refs/tags/}"
  if [[ "$name" == "$deploy" ]]; then
    deploy_exists=1
  elif [[ "$name" =~ ^deploy/v(([0-9]+)\.([0-9]+)\.([0-9]+))$ ]]; then
    # The shape the host reads as a deploy version (leading zeros included). Any other name
    # under deploy/ is not one, to the host or here.
    other="${BASH_REMATCH[1]}"
    for field in "${BASH_REMATCH[@]:2:3}"; do
      ((${#field} <= 9)) ||
        fail "$name is on origin and has a version field of more than nine digits, which cannot be compared safely; nothing signed (see .rules/release-and-repull.md, a deploy name that is already taken)."
    done
    # The host takes only a higher tag; signing a lower one means this run is for an old release.
    version_gt "$version" "$other" ||
      fail "$name is already on origin and $deploy is not above it; nothing signed."
  fi
done <<<"$remote_tags"

git fetch --quiet --no-tags origin "+refs/tags/$release:refs/tags/$release" ||
  fail "Could not fetch $release; nothing signed."
commit="$(git rev-parse --verify --quiet "$release^{commit}")" ||
  fail "$release does not name a commit; nothing signed."
git merge-base --is-ancestor "$commit" refs/remotes/origin/main ||
  fail "$release ($commit) is not a commit of origin's main; nothing signed."
tagged="$(git show "$commit:package.json" | jq -er '.version | strings')" ||
  fail "No version in package.json at $release; nothing signed."
[[ "$tagged" == "$version" ]] ||
  fail "$release names a commit whose package.json says $tagged; nothing signed."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
printf '%s namespaces="git" %s %s\n' "$PRINCIPAL" "$pub_type" "$pub_blob" >"$work/allowed-signers"
# True when tag (a name or an object) $1 carries an SSH signature by DEPLOY_SIGNING_PUBKEY, with
# the other verifiers pinned off, as the host pins them.
verifies_with_ci_key() {
  git -c gpg.format=ssh -c "gpg.ssh.allowedSignersFile=$work/allowed-signers" \
    -c gpg.program=false -c gpg.openpgp.program=false -c gpg.x509.program=false \
    verify-tag "$1" >/dev/null 2>&1
}

# A deploy tag of this name on origin settles the run, one way or the other. It is green only
# for what the host could take this release from: an SSH-signed tag object whose header names
# this tag and, directly, the release's commit. Whose signature it is cannot be checked here
# beyond the CI key's own (the host's anchor is not in reach), so the notice says which it found.
# Anything else under this name means the host will never get this release from it: red.
if [[ -n "$deploy_exists" ]]; then
  scratch="refs/sign-deploy-tag/existing"
  git fetch --quiet --no-tags origin "+refs/tags/$deploy:$scratch" ||
    fail "Could not fetch origin's $deploy; nothing signed."
  existing_obj="$(git rev-parse --verify --quiet "$scratch")"
  existing_type="$(git cat-file -t "$existing_obj")"
  existing_commit="$(git rev-parse --verify --quiet "$existing_obj^{commit}" || true)"
  git update-ref -d "$scratch"
  if [[ "$existing_commit" != "$commit" ]]; then
    fail "$deploy is already on origin but names ${existing_commit:-no commit}, not $release's commit $commit; the host will not get this release from it. Nothing signed (see .rules/release-and-repull.md, a deploy name that is already taken)."
  fi
  existing_ok=""
  if [[ "$existing_type" == "tag" ]]; then
    existing_body="$(git cat-file tag "$existing_obj")"
    existing_header="$(sed '/^$/q' <<<"$existing_body")"
    if [[ "$(sed -n 's/^type //p' <<<"$existing_header")" == "commit" &&
      "$(sed -n 's/^object //p' <<<"$existing_header")" == "$commit" &&
      "$(sed -n 's/^tag //p' <<<"$existing_header")" == "$deploy" ]] &&
      grep -q -- '-----BEGIN SSH SIGNATURE-----' <<<"$existing_body"; then
      existing_ok=1
    fi
  fi
  [[ -n "$existing_ok" ]] ||
    fail "$deploy is already on origin on $release's commit $commit but is not an SSH-signed tag object naming that commit and that tag (it is lightweight, unsigned, a tag of a tag, or carries another name), so the host refuses it. Nothing signed (see .rules/release-and-repull.md, a deploy name that is already taken)."
  if verifies_with_ci_key "$existing_obj"; then
    notice "$deploy is already on origin, on $release's commit $commit, signed by the CI key; nothing to sign."
  else
    notice "$deploy is already on origin, on $release's commit $commit, signed by another key (the owner's, if the host's anchor lists it); nothing to sign."
  fi
  exit 0
fi

# The secret and the variable must be the two halves of one key. A carriage return is refused
# here, by name, because OpenSSH versions differ on whether they read such a key.
if LC_ALL=C grep -q $'\r' "$key"; then
  fail "The signing key has carriage returns (CRLF line endings, a paste from Windows or a web form); store it again from the file ssh-keygen wrote. Nothing signed."
fi
derived="$(ssh-keygen -y -P "" -f "$key" 2>/dev/null)" ||
  fail "ssh-keygen cannot read the signing key: it must be an unencrypted OpenSSH private key (no passphrase) in a file only its owner can read (mode 0600); nothing signed."
read -r derived_type derived_blob _ <<<"$derived"
[[ "$derived_type" == "$pub_type" && "$derived_blob" == "$pub_blob" ]] ||
  fail "DEPLOY_SIGNING_PUBKEY is not the public half of the DEPLOY_SIGNING_KEY secret; nothing signed."

# A local tag of that name can only be left over from a run that did not push it.
git tag -d "$deploy" >/dev/null 2>&1 || true
git -c gpg.format=ssh -c "user.signingkey=$key" \
  -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  tag -s "$deploy" "$release^{commit}" -m "processing host deploy $release" ||
  fail "Could not sign $deploy; nothing pushed."

# The host's checks (hallu-zarr.sh): the signature against the listed key with the other
# verifiers pinned off, the signed header names this tag, and the tag points at a commit.
# With an honest git these cannot fail after the checks above; the tests reach them with a
# `git` on PATH that signs with another key or on another commit.
refuse() {
  git tag -d "$deploy" >/dev/null 2>&1 || true
  fail "$1; nothing pushed."
}
verifies_with_ci_key "$deploy" || refuse "$deploy does not verify against DEPLOY_SIGNING_PUBKEY"
header="$(git cat-file tag "$deploy" | sed '/^$/q')"
[[ "$(sed -n 's/^tag //p' <<<"$header")" == "$deploy" ]] ||
  refuse "The signed tag does not name $deploy"
[[ "$(sed -n 's/^type //p' <<<"$header")" == "commit" &&
  "$(sed -n 's/^object //p' <<<"$header")" == "$commit" ]] ||
  refuse "The signed tag does not point at $release's commit $commit"

# Alone and never forced: origin refuses the push if the name appeared meanwhile.
git push --quiet origin "refs/tags/$deploy:refs/tags/$deploy" ||
  refuse "Could not push $deploy (it may have been created meanwhile)"
notice "Signed and pushed $deploy on $commit ($release). The host deploys it on its next run once the CI key is in its anchor."
