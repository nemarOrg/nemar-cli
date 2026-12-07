# 0.10.73 close-out

Owner go: 2026-12-07 ("go get them").
Epic #2977, branch `feature/issue-2977-epic-0.10.73-closeout`; phase PRs into it, the epic into `dev`, then the release (the lead's).
Pre-screens: `research/g3a-prescreen.md`, `research/carryover-prescreen.md` (2026-12-07, every claim marked measured or inferred).

## Goal

Milestone 0.10.73 ships with no open issue: the data host tells absent from unavailable, the over-bound manifest has a working listing and a full list the CLI follows, cross-origin readers see the range headers, the S3 endpoint override is fenced, plus the carried-over test-infrastructure and docs work.

## Steps (one card each; slots, not waves)

| Card | Issue | Tier | After |
|---|---|---|---|
| D1 fence S3 endpoint | #1987 | implement | - |
| D2 listing_url | #1785 | implement | D1 |
| D3 503 for an unavailable store | #1507 | hard | D2 |
| D4 exposed headers | #2401 | implement | D3 |
| D5 full manifest for over-bound versions | #1506 | hard | D4; advisor consult first |
| M1 metadata.json edge cache | #520 | simple | D3 |
| P1 deploy-tag bound | #2925 | implement | - |
| T1, T2, T3 lifecycle helper | #2859 | simple | T2 after T1, T3 after T2 and E1 |
| E1 PR #2772 | #1280 | implement | - (targets dev) |
| DOC docs PR | #2839 | implement | D2, D3, D4, D5, M1 |
| GATE seam review, epic to dev | #2977 | hard | all |

Collisions: D1 to D5 and M1 share `backend/src/routes/data.ts` and `services/s3.ts`, so they run one after another; T1 to T3 share the guard test; T3 and E1 share `backend/test/mail-admin-routes.test.ts`.

## Merge authority

The manager merges phase PRs into the epic after each PR's own pr-review-toolkit review and green checks; E1 merges into `dev` the same way; the lead merges the epic into `dev` after GATE; the release PR and its timing are the owner's go.

## Owner steps

- #2812: the re-enrich run for the 50 datasets named on the issue (`nemar admin dataset doi enrich <id>`, rewrites DOI metadata at EZID).
- Public-contract notice for D3 (404 to 503) and D5 (`full_manifest_url`): the lead drafts it, the owner sends it to the EEGDash and nemar-py maintainers.
- #2911 closes at release.

## Risks

- D3 and D5 change public answers: CHANGELOG "Public contract" block and the notice.
- The edge cache keeps an answer for up to 300 s after deploy (ADR 0066, 0072).
- D5 writes a new object per over-bound version: prove the anonymous-deposit shape clean before any write.
