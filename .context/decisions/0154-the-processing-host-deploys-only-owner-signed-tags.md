# ADR 0154: The processing host deploys only owner-signed tags

**Status:** accepted
**Amended by:** ADR 0166 (proposed: the release workflow signs each release's deploy tag with a key of its own, and the owner's key stays a signer)
**Date:** 2026-12-03
**Accepted:** 2026-12-03
**Owner:** Seyed Yahya Shirazi

Accepted by the owner on 2026-12-03.

## Context

`scripts/zarr/hallu-zarr.sh` ran `git fetch && git reset --hard origin/main` on the processing host every hour, and cron runs the clone's own copy of the script, so that reset redeployed the script performing it (#1122).
Anything that landed on `main` ran on the host within the hour, with the account's credentials, including the profile that writes the production Zarr prefix (#1379).
Branch protection does not close this: three accounts can push, administrators bypass the rulesets, and a review miss on `scripts/zarr/` is enough.
Measured on 2026-12-03: `main`'s head is always an unsigned `nemar-bot` version bump; release tags `vX.Y.Z` are annotated by `github-actions[bot]` and unsigned; the only signatures on `main` are GitHub's web-flow key, which signs any writer's merge.

This amends the self-deploy in ADR 0029 ("The Zarr conversion engine lives in nemar-cli, not the Actions repo"): the host still deploys itself from its checkout, but no longer from a branch.

## Decision

The host converts only on the commit named by the highest `deploy/vX.Y.Z` tag that is signed by a key listed in an SSH allowed-signers file kept outside the clone (`ZARR_TRUST_FILE`, an absolute path, default `~/.config/nemar/zarr-deploy-allowed-signers`).
Deploy tags are immutable on the host.

1. `setup()` fetches origin's `refs/tags/deploy/*` into a quarantine namespace (`refs/deploy-incoming/*`), never over a tag the host holds, and judges each name from the highest down.
   A held tag is created once, from a tag that verified, and never rewritten; an origin tag whose object differs from the held or recorded one is refused as `rewritten`.
   A tag passes when `git verify-tag` accepts its SSH signature against the anchor (OpenPGP and X.509 verifiers are pinned off), its signed `tag` header equals the ref name, its `type` is `commit`, and it is not below the tag recorded in `$STATE_DIR/.zarr-deployed` (tag name, tag object sha, commit sha), which is judged again by its object sha.
2. The checkout is `git reset --hard` to the commit read from the verified tag object, never to a ref name, and the record is rewritten after it.
   The dependency install runs after the checkout, so `requirements.txt` is covered by the same signature.
   A new node clones with `--no-checkout` and writes no file of an unverified commit.
3. It fails closed with exit 77 (`EXIT_DEPLOY_UNVERIFIED`) before the queue is touched when the anchor is relative, missing, unreadable, empty or resolves (through any symlink) inside the clone, when the tools are too old to check a signature (git 2.34 and OpenSSH 8.2 are the floors, probed by doing it), when no tag passes at or above the recorded one, or when the record is unreadable.
4. A newer or rewritten tag that fails is reported (one `ERROR` line naming the tag, its commit and the reason, which carries `git verify-tag`'s own first line) and the run converts on the recorded tag, which is judged again like any other.
   A drain stops at a dataset boundary only for a newer tag that verifies; an unsigned tag never stops one.
5. Every production run compares the newest release tag with the deployed one and logs `WARN: vX.Y.Z released, no signed deploy tag; running deploy/vA.B.C`.
6. `ZARR_DRIVER_REF` is refused (exit 77) unless `ZARR_DEPLOY_UNVERIFIED=1`, the owner's escape hatch, which follows the branch as before and warns on every run.
   `--test` deploys `deploy-dev/vN.0.0` tags under the same anchor and rules, numbered by staging deploy, not by release, and has no release warning.
   `--verify-deploy` reports the anchor, the deployed tag, every refusal and exactly what the next run deploys, and changes nothing.

The owner signs `deploy/vX.Y.Z` on each release's commit; the step is in `.rules/release-and-repull.md`.

## Consequences

- A merged commit, a compromised writer account, an administrator bypass or a CI workflow no longer reaches the host; only the owner's signing key does.
- Freshness is no longer automatic: the host runs the previous release until the owner signs the new one, and says so every hour.
- The release that carries this halts conversion (exit 77) until the owner places the anchor and signs the first deploy tag. The epic's merge to `dev` states that order.
- The owner moves the host only forward, by signing a higher tag; a rollback is a new, higher tag on the older commit. Deleting or re-pointing a deploy tag on origin neither rolls the host back nor halts it. To stop the host, the owner edits its crontab.
- The host needs git 2.34 or later and OpenSSH 8.2 or later; below either it refuses with a named reason.
- Residual paths: the owner's signing key itself; GitHub's transport and storage, which can withhold tags (a halt or a stale host) but cannot forge a signature; and PyPI, since `requirements.txt` pins biosigIO with a range, not hashes. Root or the host account itself can edit the anchor.

## Alternatives considered

- **Verify commit signatures on `main` (#1379 option 2).** Removes no path: `main`'s head is always an unsigned bot bump, so the check either never passes or trusts the bot, whose credentials any workflow on `main` can use; and the web-flow key signs every writer's merge, so trusting it trusts every writer.
- **Allowlist the paths a reset may change (#1379 option 3).** Removes no path: the attack edits exactly the allowed paths, `scripts/zarr/`.
- **Split the deploy from the drain (#1379 option 4).** Changes when a commit is deployed, not which one.
- **Sign deploy tags in CI or reuse the release tags.** A key CI holds is usable by any change to a workflow on `main`, which is the path being closed.
- **Keep the anchor in the repository.** Whoever can write the repository would choose who is trusted.

## Receipts

- Issues: #1379 (the threat model), #1122 (host layout), #1129 (why the drain re-checks between datasets), epic #2754.
- ADR 0029, whose self-deploy this amends.
- `scripts/zarr/test_hallu_zarr_config.py`: the deploy tests run real `git` and real `ssh-keygen` keys against a local origin.
