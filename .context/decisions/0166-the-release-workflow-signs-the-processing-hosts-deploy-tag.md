# ADR 0166: The release workflow signs the processing host's deploy tag

**Status:** proposed
**Date:** 2026-12-06
**Owner:** Seyed Yahya Shirazi
**Amends:** ADR 0154 (who signs `deploy/vX.Y.Z` for a release: a key held by CI, where 0154 had the owner sign each one by hand; what the host checks is unchanged)

Decided by the owner on 2026-12-06.
It takes effect only when the owner has stored the key and listed its public half in the host's anchor; until then every release is signed by hand, as before.

## Context

ADR 0154 made the processing host deploy only the commit of a `deploy/vX.Y.Z` tag signed by a key in an anchor outside the clone, and had the owner sign that tag by hand after every release.
Between the release and the signature the host runs the previous release and warns every hour, and a release a day (0.10.70 to 0.10.72 in three days) makes that a daily manual step whose only content is "the release happened".
ADR 0154 considered signing in CI and rejected it: "A key CI holds is usable by any change to a workflow on `main`, which is the path being closed."
That objection is true and this ADR does not answer it; the owner accepts it in exchange for a host that follows each release without a manual step.

## Decision

After auto-tag has created `vX.Y.Z`, a workflow signs `deploy/vX.Y.Z` on `vX.Y.Z^{commit}` with a dedicated SSH signing key and pushes it; the owner's own key stays in the anchor as a second signer.

1. The key is an unencrypted `ed25519` key used for nothing else.
   Its private half exists only as the secret `DEPLOY_SIGNING_KEY` of the GitHub environment `deploy-signing`, which the owner restricts to the branch `main` before storing it; its public half is the repository variable `DEPLOY_SIGNING_PUBKEY` and one line of the host's anchor, under the principal `nemar-cli-ci`.
   The owner generates it and performs both steps; no agent creates, holds or uses it, and no key material is committed.
2. `.github/workflows/sign-deploy-tag.yml` starts from the completion of "Auto Tag and Release" (`workflow_run`), so it always runs the workflow file and the script of the default branch at ref `main`, takes no input, and is not a job of auto-tag (whose conclusion times the production deploy).
3. `scripts/ci/sign-deploy-tag.sh` decides what is signed: the version in `package.json` at the pushed commit of `main` with its `-dev*` suffix stripped, a stable `X.Y.Z` only; the release tag must be on origin, its commit on `main` and carrying that version.
   It creates the tag with the manual command's shape, verifies it against `DEPLOY_SIGNING_PUBKEY` the way the host does (SSH signature with the other verifiers off, the signed `tag` header names the ref, `type` is `commit`) and pushes `refs/tags/deploy/vX.Y.Z` alone, never forced.
4. No secret means a green run with a notice and nothing signed; a deploy tag already on origin (the owner's, or an earlier run's) is left as it is; the secret without the variable, a variable that is not the secret's public half, or a tag that does not verify is a red run and nothing pushed.
5. The secret is handed to one step, which writes it to a `0600` file under `RUNNER_TEMP`; a final `always()` step removes the file; the job's only permission is `contents: write`.
6. The owner's key remains a signer: for a rollback (a higher tag on an older commit), for staging's `deploy-dev/vN.0.0` tags, which CI never signs, and for any release the workflow did not sign.
7. The host's verification is unchanged: the anchor, the downgrade refusal, immutable held tags and exit 77 are ADR 0154's.

## Consequences

- A release reaches the host on its next hourly run with no manual step, and the hourly `WARN` between release and signature shrinks to the minutes the workflow takes.
- **What this gives up.** ADR 0154's first consequence, "a merged commit, a compromised writer account, an administrator bypass or a CI workflow no longer reaches the host; only the owner's signing key does", no longer holds for the CI key.
  The CI signature attests "the release workflow ran on `main` for this release", not "the owner looked".
  Whoever can land a change to `sign-deploy-tag.yml` or `scripts/ci/sign-deploy-tag.sh` on `main` (a writer with a review miss, an administrator bypassing the rulesets) can make the workflow sign any commit or print the key, and a repository administrator can lift the environment's branch restriction and then use the secret from any branch.
  A change to `scripts/zarr/` that passes review and is released now runs on the host within the hour of the release, with the production credential, without a second look.
- **Mitigations built here.** The key is used for nothing else and lives only in an environment secret, so the environment's branch restriction (and a required reviewer, if the owner adds one) gates every use; the trigger runs only the default branch's file and takes no input; one step is handed the secret, and `test/sign-deploy-tag.test.ts` fails a change that hands it to another, moves it to a job or workflow `env`, changes the trigger, the environment or the permissions; the script signs only a release tag's commit that is on `main` with a matching version, verifies before it pushes, and never replaces a tag.
  A merged commit alone still does not reach the host: it needs a release.
- **What remains.** The two paths above (a change to the workflow or script on `main`; an administrator editing the environment); GitHub itself, which now holds a signing key and not only transports tags; `actions/checkout`, pinned by major tag as everywhere in this repository, which runs in the job before the key is written; and a stolen key, which signs offline until its line leaves the anchor.
  The host's downgrade refusal and immutable tags do not help against a forged higher tag.
- The owner revokes the CI signer alone, on the host, by deleting its anchor line; no repository access can undo that.
  A host whose deployed tag was signed by the removed key then refuses to run (exit 77) until a higher tag signed by a listed key exists, because the recorded tag is judged again on every run; rotating the CI key therefore keeps the old line until a tag signed by the new key is deployed.
- Merging this before the owner's two steps changes nothing: the run is green with a notice, and a tag signed by a key the anchor does not list is refused as an unknown signer.
- The first run creates the `deploy-signing` environment if it does not exist, with no restriction; the owner's setup sets the `main` restriction before the secret, in that order.

## Alternatives considered

- **Keep signing by hand (ADR 0154 as written).** Keeps "the owner looked"; costs a manual step per release and a stale host until it is done. The owner chose automation.
- **Require a reviewer on the environment from the start.** Restores an owner action per release (a click instead of a command) while the key still sits where a workflow change can reach it. Left as the owner's option; the workflow needs no change for it.
- **A job inside auto-tag.yml.** `scripts/ci/release-deploy-plan.sh` reads that workflow's conclusion to time the production deploy, so a refused signature or a run waiting for a reviewer would slow or reroute every release deploy.
- **Start from the tag push.** A tag-triggered run uses the workflow file at the tagged commit and a tag ref, so the environment could be restricted only by a tag pattern any writer can push, on a branch with its own copy of the workflow.
- **Sigstore keyless signing (`gitsign`, the workflow's OIDC identity).** No stored key, but the host would verify with different tools and trust roots than ADR 0154 built and tested; the same "a workflow change on `main` can sign" remains.
- **Commit the public key to the repository.** The pre-push check would then trust whatever the branch says the key is; a variable is set by the owner beside the secret, and the anchor on the host is the only trust decision either way.

## Receipts

- ADR 0154, which this amends, and its "Alternatives considered" entry on signing in CI.
- `.github/workflows/sign-deploy-tag.yml`, `scripts/ci/sign-deploy-tag.sh`, `test/sign-deploy-tag.test.ts` (real `git`, real `ssh-keygen` keys, a local origin).
- `scripts/zarr/test_hallu_zarr_config.py`: a tag signed by a second key listed in the anchor deploys, and one signed by an unlisted key is refused.
- `.rules/release-and-repull.md`, "Sign the processing host's deploy tag for every release": the owner's one-time setup and the manual fallback.
