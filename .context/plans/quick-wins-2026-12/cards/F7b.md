# Card F7b: Compute access needs an ORCID sign-in, and the status says so

Status: ready
Tier: worker-hard
Timebox: M, 4 h; escalate at 8 h or two failed approaches
Needs: none
Depends: F7
Branch: fix/qw-f7b-compute-orcid-sign-in-gap
Worktree: /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-f7b
Plan: ../plan.md, lane F; owner decision of 2026-12-02 (compute requires an ORCID sign-in; an ADR 0106 attestation is not enough)

## Goal

For compute access, the profile-gap status and the compute access request read the same fact (an ORCID sign-in, the identity row), so an attested account (ADR 0106: `users.orcid_verified` set without a sign-in row) is told it is missing ORCID proof for compute before it requests, instead of seeing no gap and then being refused `orcid_not_proven`; upload access keeps accepting the attestation.

## Context

Read first: PR #2680 (F7, merged before this card starts) and its advisor review (the divergence note at `shared/contract/profile-gaps.ts` on the `orcid_verified` row), `gh issue view 2098 --json title,body,comments`, ADR 0045 (one gap rule, `computeProfileGaps`), ADR 0106 (ORCID attestation), AGENTS.md "Account copy and the profile-gap matrix are declared once", `shared/contract/account-copy.ts`, `backend/src/services/compute-access.ts` (`checkComputeAccessRequest`), `backend/src/services/upload-access.ts` (~135), and the users/me and auth/me payload builders.
`COMPUTE_TERMS_PUBLISHED` is false: the `compute_access` block is withheld from `/users/me` and `/auth/me` until publication; keep it withheld.
Step one: reproduce with a test: an account with `orcid_verified = 1` and no ORCID identity row gets no `compute_access` ORCID gap from `profileGapsForRow(row, { computeTermsPublished: true })`, yet its compute request is refused `orcid_not_proven`.

## Scope

- `shared/contract/profile-gaps.ts` (the matrix and `computeProfileGaps`)
- `shared/contract/account-copy.ts` (one sentence for the new gap, if a new field is needed)
- `backend/src/services/compute-access.ts`
- the users/me and auth/me payload builders, only to pass the fact the new row reads
- ADR 0106: one dated amendment note
- tests for the above, and the timings tables

Everything else is out of scope: put it in the report as a patch note.

## Decided design

Settled:
1. The `orcid_verified` row blocks `upload_access` only again, and a new gap field (for example `orcid_signed_in`) blocks `compute_access` only, reading whether an ORCID identity row exists (`orcid_proven`), with the same service/test exemption. Both are computed by `computeProfileGaps`; no call site decides it.
2. The compute access request reads that new gap from `computeProfileGaps` (as F7 made it read the matrix) and keeps its `orcid_not_proven` refusal code and order; the accept/refuse set is unchanged for every account kind and state.
3. The gap's sentence lives in `account-copy.ts` and tells the person to sign in with ORCID.
4. ADR 0106 gets a dated "Amendment, 2026-12-02" note: an attestation satisfies upload access but not compute access, which requires an ORCID sign-in; the status shows the difference as its own gap.
The implementer may choose: the field name, helper names and test names (say them in the report).

## Acceptance

- `git diff --name-only origin/dev...HEAD` lists only files inside Scope.
- Tests show: an attested account without a sign-in row gets the new gap blocking `compute_access` (through the adapter with `computeTermsPublished: true`) and still gets no `upload_access` ORCID gap; an account with a sign-in row gets neither; service and test accounts are exempt; the compute request's accept/refuse set, refusal code and order are unchanged (the existing request route tests pass unchanged); while unpublished, `/users/me` and `/auth/me` show no `compute_access` block.
- `test/account-copy-parity` and `test/profile-gaps-matrix.test.ts` pass with the new row; `test/adr-index.unit.test.ts` passes.
- Revert check: with the matrix restored from origin/dev, the new-gap test fails; with the request restored, the exemption or refusal tests fail.
- The PR body says `Refs #2098` and lists the website follow-up (its own matrix and drift test gain the new row).

## Gates

`cd /Users/yahya/Documents/git/nemar/nemar-cli-worktrees/qw-f7b && bun install && (cd backend && bun install) && bun run typecheck && bun run lint && (git diff --name-only --diff-filter=d origin/dev...HEAD -- '*.ts' '*.json' | xargs -r bunx biome check --no-errors-on-unmatched)` exits 0, each exit code quoted directly, plus `bun test test/ci-tier-routing.unit.test.ts`.
Targeted tests only; the full `bun test` is not run (report it as "not run, would check: full suite because it is the integration gate").
Never run a command against production or staging; never touch the compute switches.

## Stop conditions

- The change would alter which accounts the compute request accepts or refuses, or the upload access rule.
- `COMPUTE_TERMS_PUBLISHED` would have to change, or the compute block would show while unpublished.
- A gate fails twice for a reason that is not mechanical.

## Report

Your final message is the report, at most 25 lines: PR number and head commit hash; gates run with their quoted last lines; a revert check per fix; the field name chosen; deviations from this card; questions for the lead; patch notes for other owners.
