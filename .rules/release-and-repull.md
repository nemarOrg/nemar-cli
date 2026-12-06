# Versions, Releases and the Re-pull Switches

The detail behind the "Never hand-bump the version" and "The re-pull switches and caps are the owner's" hard rules in `AGENTS.md`.
The decisions are ADR 0016 (release versioning is owned by CI), ADR 0020 (workflow edits hit about 785 repositories at once), ADR 0111 (an upstream re-pull is a reviewed delta on a release branch), ADR 0154 (the processing host deploys only signed tags) and ADR 0166 (the release workflow signs them).
Where this file and an ADR disagree, the ADR wins.

## [STRICT] Never hand-bump the version

The `package.json` version is owned by CI.
Do not edit it, and do **not** run `./scripts/bump-version.sh` before a `dev` to `main` pull request: a manual bump desyncs the tag, the version and the npm release.
How a version reaches npm, and when a bump by hand is ever right, is on the [release pipeline](https://docs.nemar.org/develop/release-pipeline/) page; the CI side (bump and sync commits, `[skip ci]`) is in `.rules/ci_cd.md`.

## [STRICT] Sign the processing host's deploy tag for every release

The processing host converts only on a `deploy/vX.Y.Z` tag signed by a key listed in its anchor (ADR 0154, #1379); a merge to `main` and the `vX.Y.Z` release tag change nothing there.
The anchor lists two signers: the owner's key, and, once the owner has set it up, the release workflow's key (ADR 0166).
Once configured, CI signs each release: after auto-tag has created `vX.Y.Z`, `.github/workflows/sign-deploy-tag.yml` signs `deploy/vX.Y.Z` on `vX.Y.Z^{commit}`, verifies it and pushes it.
Until it is configured the workflow ends green with a notice and signs nothing, and the owner signs each release by hand with the command below.
The host keeps converting on the previous deploy tag until the new one exists, and logs `WARN: vX.Y.Z released, no signed deploy tag; running deploy/vA.B.C` every run.

**Who holds which key.**
The CI key's private half lives only in the `DEPLOY_SIGNING_KEY` secret of the `deploy-signing` environment; only the owner creates, replaces or removes it, and no other workflow, job or step names that secret or that environment (`test/sign-deploy-tag.test.ts` pins the one step that is handed it).
The owner's key and the host's allowed-signers file are the owner's; no agent creates, holds or uses either, and no agent generates a signing key, sets the secret or the variable, or edits the anchor.
The owner's key is an `ed25519` key with a passphrase held in the owner's macOS Keychain (`ssh-keygen -t ed25519 -f ~/.ssh/nemar_deploy_signing`, then `ssh-add --apple-use-keychain ~/.ssh/nemar_deploy_signing`; owner decision of 2026-12-04, replacing the earlier `ed25519-sk` choice).
After a reboot, `ssh-add --apple-use-keychain ~/.ssh/nemar_deploy_signing` loads it again before signing.

**What a CI signature means.**
Only what the script checked: at signing time origin's `vX.Y.Z` named a commit reachable from `main` whose `package.json` says `X.Y.Z`, some commit of `main` strips to that version, and no well-formed `deploy/vX.Y.Z` at or above it was on origin.
It does not mean that auto-tag created the tag, that it is the newest release, or that anyone reviewed it.
No review is enforced on `main` (status checks bind non-administrators only, and there is no pull-request rule), so in practice it means "someone who can push to `main` and push tags did this"; any push to `main` that changes the version in `package.json` is a release.
ADR 0166 lists what that gives up and what remains.

**The owner's one-time setup for CI signing.**
The owner runs the two blocks below from a checkout of `nemarOrg/nemar-cli` at `main` or `dev`, in bash or zsh.
An unrestricted environment hands its secrets to a workflow on any branch, so the first block restricts the environment and the second stores nothing unless the restriction reads back.
The blocks hold no comment lines, so they paste into zsh as they are.

Block 1 limits the environment to the branch `main`; a release may already have created it, empty and unrestricted.
Run it once: the `PUT` replaces the environment's settings, so repeating it after a required reviewer or a wait timer was added removes them.

```bash
gh api -X PUT repos/nemarOrg/nemar-cli/environments/deploy-signing \
  -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api -X POST repos/nemarOrg/nemar-cli/environments/deploy-signing/deployment-branch-policies \
  -f name=main -f type=branch
```

Block 2 is a hard stop, then the key.
The check reads the environment back, and everything after it runs only if it prints `OK`: selected branches only, and exactly one policy, the branch `main`.
The key is `ed25519` with no passphrase, used for nothing else, and its directory is removed at the end whether or not the steps before it worked.

```bash
if scripts/ci/check-deploy-signing-environment.sh; then
  KEYDIR="$(mktemp -d)" && chmod 700 "$KEYDIR" &&
    ssh-keygen -q -t ed25519 -N '' -C nemar-cli-ci -f "$KEYDIR/deploy_signing" &&
    gh secret set DEPLOY_SIGNING_KEY --repo nemarOrg/nemar-cli --env deploy-signing < "$KEYDIR/deploy_signing" &&
    gh variable set DEPLOY_SIGNING_PUBKEY --repo nemarOrg/nemar-cli < "$KEYDIR/deploy_signing.pub" &&
    echo "Anchor line: nemar-cli-ci $(cat "$KEYDIR/deploy_signing.pub")"
  rm -rf "$KEYDIR"
else
  echo "Nothing was generated or stored. Fix the environment (block 1), then run this block again."
fi
```

If the check prints `STOP`, it says why; a policy list that is not exactly `main` is corrected in the repository's Settings, Environments page, or by deleting the extra policy, never by storing the key anyway.
The private key now exists only in the secret.
Then, on the processing host, append the printed line to the anchor and check it (`signers:` is one higher than before and the verdict is unchanged):

```bash
echo 'nemar-cli-ci ssh-ed25519 AAAA... nemar-cli-ci' >> ~/.config/nemar/zarr-deploy-allowed-signers
hallu-zarr.sh --verify-deploy
```

The next release is the first one CI signs; `hallu-zarr.sh --verify-deploy` then shows `deploy/vX.Y.Z` as the tag the next run deploys.
A required reviewer on the `deploy-signing` environment is the owner's option at any time (add it in Settings, not by repeating block 1) and needs no change to the workflow.

**Revoking or replacing the CI signer.**
Revocation is three steps, in this order when there is no hurry:

1. Sign a bridge tag with the owner's key: a deploy tag above the deployed one, on the commit the host should run (the manual command below with the next version number), and wait until `--verify-deploy` shows it deployed.
   Without it, a host whose deployed tag the CI key signed exits 77 as soon as the line is gone, because the deployed tag is judged again on every run.
2. Delete the `nemar-cli-ci` line from the anchor on the host.
3. Delete the secret, so CI returns to the green notice: `gh secret delete DEPLOY_SIGNING_KEY --env deploy-signing --repo nemarOrg/nemar-cli`.
   Otherwise CI keeps pushing tags the host refuses, and each one takes its release's deploy name.

For a suspected theft of the key, step 2 comes first and the halt is accepted; then steps 3 and 1.
To replace the key, run block 2 again, append the new line, and remove the old line only after a tag signed by the new key is deployed.

**A deploy name that is already taken.**
Deploy tags cannot be updated or deleted by anyone while the tag ruleset `keep-deploy-tags` (id 28862966, on `refs/tags/deploy/**`) is active; creating one is still open to every writer, and CI never forces or deletes.
The workflow leaves a `deploy/vX.Y.Z` that is already on origin alone, and its run is green only when that tag is an SSH-signed tag object naming the release's commit; the notice says whether the CI key signed it or another key did (the owner's, if the anchor lists it; CI cannot read the host's anchor, so a tag signed by an unlisted key is green in CI and shows as the host's hourly `ERROR` and `WARN`).
A rollback or bridge tag spends its version number: when the release train reaches `vX.Y.Z` and `deploy/vX.Y.Z` already names another commit, the workflow's run is red and names both commits, and the host skips that release and takes the next one.
If that release must reach the host before the next one, the owner signs the next number by hand on its commit (`deploy/vX.Y.(Z+1)` on `vX.Y.Z^{commit}`), which spends that number in turn.
A well-formed higher deploy tag pushed by any writer, even lightweight and unsigned, makes every later run of the workflow red until the owner clears it with the ruleset commands below; so does one with a version field of more than nine digits, which is refused by name; names that are not `deploy/v<digits>.<digits>.<digits>` are ignored, and signing by hand still works meanwhile.
A tag under a deploy name that the host never held (a CI tag pushed before the anchor listed the key, a lightweight, unsigned or unknown-signer tag someone pushed first) is cleared by the owner, who disables the ruleset, deletes the tag, enables the ruleset again and signs the name by hand:

```bash
gh api -X PUT repos/nemarOrg/nemar-cli/rulesets/28862966 -f enforcement=disabled
git push origin :refs/tags/deploy/vX.Y.Z
gh api -X PUT repos/nemarOrg/nemar-cli/rulesets/28862966 -f enforcement=active
gh api repos/nemarOrg/nemar-cli/rulesets/28862966 -q '[.enforcement, (.rules | length)]'
```

The last command prints `["active",3]`: the ruleset is on again, with its three rules.

The host holds and records only tags that verified, so the name signed again is a first sight of it there, not a `rewritten` tag.
This does not work for a tag the host has deployed or holds: that one stays, and the way forward is a higher tag.

**Optional hardening (owner).**
The tag ruleset on `refs/tags/deploy/**` is in place (2026-12-06); extending it to `refs/tags/deploy-dev/**` would give staging tags the same protection, and is the owner's choice.
The CI line in the anchor may carry `namespaces="git"` (`nemar-cli-ci namespaces="git" ssh-ed25519 AAAA...`), which limits that key to git signatures, as the workflow's own check does; the host counts and accepts such a line (`scripts/zarr/test_hallu_zarr_config.py`).
Release tags `v*` have no ruleset.

**By hand: the fallback, rollbacks and staging.**
The owner signs with their own key when CI is not configured, when the workflow's run is red or did not happen, for a rollback or a bridge tag, and for every staging tag (CI signs only `deploy/vX.Y.Z` for a release).
After auto-tag has created `vX.Y.Z`, from a checkout of `nemarOrg/nemar-cli`:

```bash
git fetch origin --tags
git -c gpg.format=ssh -c user.signingkey=$HOME/.ssh/nemar_deploy_signing.pub tag -s deploy/vX.Y.Z 'vX.Y.Z^{commit}' -m 'processing host deploy vX.Y.Z'
git push origin refs/tags/deploy/vX.Y.Z
```

If CI has already pushed `deploy/vX.Y.Z`, that push is refused and nothing more is needed; the workflow in turn never replaces a tag that is already on origin.

The host's anchor is an SSH allowed-signers file at `~/.config/nemar/zarr-deploy-allowed-signers` (or `ZARR_TRUST_FILE`, an absolute path), outside the clone, one line per key: `<principal> <public key>`.
The host needs git 2.34 or later and OpenSSH 8.2 or later (`ssh-keygen -Y find-principals`).
Without the anchor, without those tools, or without a deploy tag that verifies, every run exits 77 before touching the queue, naming the reason.
`hallu-zarr.sh --verify-deploy` on the host shows the anchor, the deployed tag, the tag the next run would take and every refused tag with its reason, and changes nothing.
Deploy tags are immutable on the host: deleting or re-pointing one on origin neither rolls it back nor halts it (a re-pointed name is refused as `rewritten`).
The host moves only forward, to a higher signed tag; a rollback is a new, higher deploy tag that the owner signs on the older commit, since a tag below the deployed one is refused as a downgrade.
To stop the host, edit its crontab.

**First signed release.**
No deploy tag exists before the first one (`git ls-remote --tags origin 'deploy*'` returns nothing), so there is no previous tag to fall back to (ADR 0154).
The order is: the anchor is in place on the host, the release merges, auto-tag creates `vX.Y.Z`, `deploy/vX.Y.Z` is signed on `vX.Y.Z^{commit}` and pushed (by CI once configured, by the owner otherwise), and `hallu-zarr.sh --verify-deploy` shows it.
Between the release and the signature, every production run exits 77 without touching the queue.
Staging likewise exits 77 until the first `deploy-dev/v1.0.0` exists and verifies.

Staging (`--test`) takes `deploy-dev/vN.0.0` tags, signed by the owner only, where N goes up by one per staging deploy, independent of release numbers, and above the last staged number:

```bash
git -c gpg.format=ssh -c user.signingkey=$HOME/.ssh/nemar_deploy_signing.pub tag -s deploy-dev/vN.0.0 <dev commit> -m 'staging deploy N'
git push origin refs/tags/deploy-dev/vN.0.0
```

`ZARR_DRIVER_REF` with `ZARR_DEPLOY_UNVERIFIED=1` follows a branch with no signature check; it is the owner's escape hatch, logged on every run, and nobody else sets it.

## [STRICT] The re-pull switches and caps are the owner's

`AUTO_REPULL_ENABLED`, `AUTO_REPULL_MERGE_ENABLED`, `REPULL_DAILY_OPEN_CAP` and `REPULL_DAILY_MERGE_CAP` appear in no table of `backend/wrangler-sccn.toml`, and `backend/test/repull-switches-flag.test.ts` fails a change that adds one.
No change adds one except the owner's own, in a reviewed pull request that edits that test, because every merge of a re-pull mints a version DOI that cannot be withdrawn (ADR 0111).
The test reads the file only; a Worker secret of the same name also takes effect, so `GET /admin/repulls/switches` is what says what the Worker reads.

A manual major bump on an `on` dataset is refused by the CLI, in `nemar dataset release` and in `nemar dataset update --bump major`: a major of a mirror is an upstream re-pull, so plan one with `nemar admin repull plan <id>`.
The refusal is the CLI's only; the dataset repositories' `version-check` workflow does not read it (ADR 0020).

The runbooks are gated: [freshness](https://docs.nemar.org/admin/operations/upstream-freshness/), [manual re-pull](https://docs.nemar.org/admin/operations/upstream-repull/) and [automatic re-pull](https://docs.nemar.org/admin/operations/upstream-repull-automatic/).

## [STRICT] iEEG geometry release order

The iEEG geometry pipeline (`scripts/ieeg_geometry`, ADR 0129, planner version 3) has to ship in this order:

1. Have the Worker on planner 3 before running the new CLI on a geometry dataset.
   The Worker refuses another planner's plan on the automatic path (`auto-planner-version`).
   A manual planner-3 CLI against an older Worker gets a 400 when it writes a new count: `invalid-body` at create, `field-invalid` on a transition.
   The backend deploy and the npm publish run concurrently from `main`, so check the `version` in `/health` and `npm view nemar-cli version` first.
   Roll the Worker and the CLI back together, never the Worker alone.
2. The central `nemarDatasets/.github` `run-upstream-repull.yml` carries the geometry step (applied 2026-11-20, nemarDatasets/.github#156; the patch file is `.context/plans/ieeg-geometry/workflow-patches/run-upstream-repull.yml.patch`).
   It skips, logging `ieeg-geometry: not in this CLI release`, for a tag that lacks the package.
3. Merge geometry or integration pull requests only after a CLI release whose `IEEG_GEOMETRY_PIPELINE_VERSION` equals the pipeline version that wrote the files is published, and that patch is live.
   A re-pull runs the pipeline from the released CLI tag and ownership is hash-based, so an older CLI would silently regenerate the files with its older pipeline.
4. A mirror's N.0.1 is one integration pull request, one merge and one tag.
   The central release workflow tags `v<Version>` from `dataset_description.json` on `main` when any pull request merges, and the tag mints a version DOI, so every collaborator and fix commit must be in the pull request that carries the final Version.
   Branch from `main`, merge the collaborator branch (a merge commit, authorship kept), commit the BIDS fixes, push that branch, then run `python -m ieeg_geometry pr <id> --from-ref <branch> --bump-version`: it clones the branch, computes the geometry on its tree, adds one commit on top, pushes the same branch (fast-forward only, refused if the branch moved) and opens the pull request into `main` (or updates the open one).
   A branch Version is kept only when it is `X.Y.Z` and above `main`'s Version and every tag (matching `versionbump.plan`); otherwise the next patch above all of them is set (a Version that is not `X.Y.Z` is refused; the central `version-check` needs the Version to differ from `main`'s).
   When the collaborator's branch already holds every file the pipeline would write, `pr --from-ref` still opens (or updates) the pull request: no geometry commit, no ownership file written, only the `Set Version to X.Y.Z` commit if the Version changes, and a body that states the geometry adds no files with what each track decided. An errored track still refuses.
   Merging cuts the release, so do not run `nemar dataset release` afterwards: it would cut a further patch. A `main` or branch ahead of the latest release does not stop `pr` (a missing release tag, or an input that changed after the release and could not be fetched, does).
