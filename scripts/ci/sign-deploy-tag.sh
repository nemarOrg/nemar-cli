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
# before it is pushed, and it is pushed alone and never forced.
#
# Exit 0 with a `::notice::` and nothing signed: no key configured, a prerelease version, or the
# deploy tag is already on origin. Exit 1 with an `::error::` and nothing pushed: anything else
# that is not a signed, verified, pushed tag.
#
# The script never prints the key and never copies it; removing the file is the caller's job.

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

pubkey="${DEPLOY_SIGNING_PUBKEY:-}"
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
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  notice "Version $version is not a stable X.Y.Z release; the host takes no deploy tag for it."
  exit 0
fi
release="v$version"
deploy="deploy/v$version"

# Origin's answer, not this clone's: a tag this checkout happens to hold proves nothing.
remote_tags="$(git ls-remote --tags origin "refs/tags/$release" "refs/tags/$deploy")" ||
  fail "Could not list origin's tags; nothing signed."
if grep -q "[[:space:]]refs/tags/$deploy\$" <<<"$remote_tags"; then
  notice "$deploy is already on origin; nothing to sign."
  exit 0
fi
grep -q "[[:space:]]refs/tags/$release\$" <<<"$remote_tags" ||
  fail "Release tag $release is not on origin; nothing signed."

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

# The secret and the variable must be the two halves of one key.
derived="$(ssh-keygen -y -P "" -f "$key" 2>/dev/null)" ||
  fail "The signing key cannot be read as an unencrypted private key; nothing signed."
read -r derived_type derived_blob _ <<<"$derived"
[[ "$derived_type" == "$pub_type" && "$derived_blob" == "$pub_blob" ]] ||
  fail "DEPLOY_SIGNING_PUBKEY is not the public half of the DEPLOY_SIGNING_KEY secret; nothing signed."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
printf '%s namespaces="git" %s %s\n' "$PRINCIPAL" "$pub_type" "$pub_blob" >"$work/allowed-signers"

# A local tag of that name can only be left over from a run that did not push it.
git tag -d "$deploy" >/dev/null 2>&1 || true
git -c gpg.format=ssh -c "user.signingkey=$key" \
  -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  tag -s "$deploy" "$release^{commit}" -m "processing host deploy $release" ||
  fail "Could not sign $deploy; nothing pushed."

# The host's checks (hallu-zarr.sh): the signature against the listed key with the other
# verifiers pinned off, the signed header names this tag, and the tag points at a commit.
refuse() {
  git tag -d "$deploy" >/dev/null 2>&1 || true
  fail "$1; nothing pushed."
}
git -c gpg.format=ssh -c "gpg.ssh.allowedSignersFile=$work/allowed-signers" \
  -c gpg.program=false -c gpg.openpgp.program=false -c gpg.x509.program=false \
  verify-tag "$deploy" >/dev/null 2>&1 ||
  refuse "$deploy does not verify against DEPLOY_SIGNING_PUBKEY"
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
