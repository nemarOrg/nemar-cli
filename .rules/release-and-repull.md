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
A CI signature means "the release workflow ran on `main` for this release", not "the owner looked" (ADR 0166 says what that gives up).
The owner's key is an `ed25519` key with a passphrase held in the owner's macOS Keychain (`ssh-keygen -t ed25519 -f ~/.ssh/nemar_deploy_signing`, then `ssh-add --apple-use-keychain ~/.ssh/nemar_deploy_signing`; owner decision of 2026-12-04, replacing the earlier `ed25519-sk` choice).
After a reboot, `ssh-add --apple-use-keychain ~/.ssh/nemar_deploy_signing` loads it again before signing.

**The owner's one-time setup for CI signing.**
The owner runs these, in this order; the environment is restricted to `main` before it holds the secret, because an unrestricted environment hands its secrets to a workflow on any branch.

```bash
# 1. The environment, restricted to main (safe to repeat; a release may already have created it).
gh api -X PUT repos/nemarOrg/nemar-cli/environments/deploy-signing \
  -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api -X POST repos/nemarOrg/nemar-cli/environments/deploy-signing/deployment-branch-policies \
  -f name=main -f type=branch
# Expect exactly one line: main, branch.
gh api repos/nemarOrg/nemar-cli/environments/deploy-signing/deployment-branch-policies \
  -q '.branch_policies[] | [.name, .type] | @tsv'

# 2. The key: ed25519, no passphrase, used for nothing else, made in a private temporary directory.
KEYDIR="$(mktemp -d)" && chmod 700 "$KEYDIR"
ssh-keygen -q -t ed25519 -N '' -C nemar-cli-ci -f "$KEYDIR/deploy_signing"

# 3. The private half into the environment secret, the public half into the repository variable.
gh secret set DEPLOY_SIGNING_KEY --repo nemarOrg/nemar-cli --env deploy-signing < "$KEYDIR/deploy_signing"
gh variable set DEPLOY_SIGNING_PUBKEY --repo nemarOrg/nemar-cli < "$KEYDIR/deploy_signing.pub"

# 4. Print the anchor line, then delete the local private file. Nothing else keeps a copy.
echo "nemar-cli-ci $(cat "$KEYDIR/deploy_signing.pub")"
rm -f "$KEYDIR/deploy_signing"
```

Then, on the processing host, append the printed line to the anchor and check it (`signers:` is one higher than before and the verdict is unchanged):

```bash
echo 'nemar-cli-ci ssh-ed25519 AAAA... nemar-cli-ci' >> ~/.config/nemar/zarr-deploy-allowed-signers
hallu-zarr.sh --verify-deploy
```

The next release is the first one CI signs; `hallu-zarr.sh --verify-deploy` then shows `deploy/vX.Y.Z` as the tag the next run deploys.
A required reviewer on the `deploy-signing` environment is the owner's option at any time and needs no change to the workflow.
To revoke the CI signer, delete its line from the anchor; a host whose deployed tag that key signed then exits 77 until a higher tag signed by a listed key exists, so sign one with the owner's key first.
To replace the CI key, repeat steps 2 to 4, append the new line, and remove the old line only after a tag signed by the new key is deployed.

**By hand: the fallback, rollbacks and staging.**
The owner signs with their own key when CI is not configured, when the workflow's run is red or did not happen, for a rollback, and for every staging tag (CI signs only `deploy/vX.Y.Z` for a release).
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
