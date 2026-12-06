# G5a accounts and access: plan

Manager: `g5a-accounts-access` (not started; this pack is a draft for the lead to approve).
Program plan: `.context/plans/program-2026-12/plan.md` on branch `chore/program-2026-12` (section 1, P3 and P7; section 3, G5; section 5, the manager rules; section 7.5, milestone 0.10.78).
Milestone 0.10.78: a collaborator grant is recorded when GitHub confirms it (with a reconcile sweep), legacy account holders can sign in again, the email-verified loop is closed, and a deferred credential cleanup is recorded without a status the database refuses.
Issues: #2196, #2691, #1765, #833, #2315, #1267.
State lives on `board.md`; cards in `cards/` (preamble `cards/README.md`).
Measured against `origin/dev` at `4f291079` (0.10.72-dev3) on 2026-12-05; highest migration `0185`, highest Architecture Decision Record (ADR) `0164`.

Abbreviations used in this pack: Architecture Decision Record (ADR), pull request (PR), command-line interface (CLI), continuous integration (CI), Identity and Access Management (IAM), Open Researcher and Contributor ID (ORCID).

## 0. How the manager uses this plan

- One epic for the milestone, created with `/project:epic-dev`; the cards call its branch `feature/issue-2910-epic-g5a-accounts-access` and the manager substitutes the real name at dispatch.
- Phase PRs squash-merge into the epic branch after one `project:pr-review-toolkit` review (at most two rounds); the epic-to-`dev` merge and every release belong to the lead.
- Nothing in wave 2 of the sign-in lane (L1, L2) is dispatched before the owner answers Q4 to Q9; cards say which question they wait on.
- Production and staging reads go to the lead as exact commands (section 5); no implementer runs one.
- Hot files and who holds them: `shared/contract/account-copy.ts` (K1 only), `src/commands/admin.ts` (B1 in wave 1 for the backfill command only, then X1 in wave 3; never both at once), `backend/src/index.ts` (C2 only, the `scheduled()` section), `.context/decisions/README.md` (C1, then L1, numbers from the program board), `test/unit-pure-timings.json` (append-only, every card with a new test file), `shared/openapi.json` (no card needs it; a card that finds it must ask for the token).
- Migrations are written as `NNNN_name.sql` and numbered at the gate above the highest on `origin/dev` (0185 today); three cards add one (C1, R1, L1), none rebuilds a table.

## 1. Re-measurement, issue by issue

| Issue | Verdict on `origin/dev` | Evidence |
| --- | --- | --- |
| #2196 | Open, and the cause is wider than stated. | `backend/src/routes/datasets/collaborators.ts:50-55` awaits `addCollaborator` and discards its boolean, and `backend/src/services/github/collaborators.ts:46-59` returns `false` for every refused request, so a refused or unanswered grant is recorded as access at `:65`. The 409 is `collaborators.ts:459-466`: any `dataset_collaborators` row means "already has access". No code lists or deletes a repository invitation (`git grep invitations backend/src` is empty). The backend has `DELETE /datasets/:id/collaborators/:username` (`:715`) but the CLI has no command for it. No backend test drives `POST /datasets/:id/invite` past its guards. |
| #2691 | Open. | `backend/src/routes/auth-orcid.ts:946-997`: a sign-in whose iD has no `oauth_identities` row is sent to email collection; `:1063-1072` (`/orcid/finalize`) then refuses with `orcid_in_use` because `users.orcid` lists the iD; the sentence in `shared/contract/identity.ts` says "Sign in to that account instead", which is the same loop. Email-code sign-in is closed in production (`auth-web.ts:139-149`, owner ruling of 2026-11-09). The one working route today needs a live API key: `nemar auth profile orcid link` (the signed CLI intent, `auth-orcid.ts:551`). An owner attestation (ADR 0106) does not end the loop for a plain sign-in. |
| #1765 | Fixed on `dev` and released; the issue was never closed. | PR #1769 (commit `47d682d2`, 2026-10-14, an ancestor of `origin/dev`): the email-change write goes through `applyEmailVerification` (`auth-web.ts:1730`), migration `0096_pending_cannot_have_verified_email.sql` promoted the stuck rows and added a trigger that aborts a `pending` row with a verified email, and `backend/test/web-email-verification.test.ts:587` drives the route. Remaining: one production read to confirm no stuck row (section 5), a pin of the exact reported sequence (card E1), and the Settings "Username could not load" line, which is website code. |
| #833 | Superseded in part; the import is the owner's call. | The profile gate shipped as the profile-gap matrix (ADR 0045, ADR 0048; `shared/contract/profile-gaps.ts`). The issue's sign-in path (email code first) contradicts the later owner ruling that ORCID is the only sign-in. No import code exists (`git grep legacy_imported backend/src scripts src shared` is empty), and the issue itself says the export does not exist. What #2691 needs from it is the recovery ladder of card L1; the import stays an outline (card L4, question Q12). |
| #2315 | Open. | `backend/src/routes/admin/user-usernames.ts:112-125` (`VERIFY_CANDIDATES_SQL`) selects every web account with a username and an unverified email and no live code, and pass 1 (`:183-203`) mails each one on `--apply`. A code lives 10 minutes (`services/auth-code.ts:22`), so every later `--apply` mails the same people again. |
| #1267 | Open, one writer left, and worse than stated. | `backend/src/routes/admin/users.ts:549` still computes `revoked_iam_pending`; it is written inside the cascade batch (`:589`, `:591-624`), so the CHECK of migration `0026:58` fails the whole batch and the route answers 500 after tokens were revoked and the IAM columns nulled (`:489-511`). The table the failure is logged to, `iam_revocation_failures` (`:455`, `:478`), is created by no migration, so the insert always throws and is swallowed. After the retry the row is `revoked` and nothing anywhere records the IAM user that still exists. `services/repo-spec.ts:37` and two comments still name the status. No test revokes a user with IAM credentials present. |

## 2. Cards

| ID | Card | Issue | Tier | Depends | Migration | Hot files |
| --- | --- | --- | --- | --- | --- | --- |
| PS | Pre-screen: close #1765 with evidence, hand the lead the reads | #1765, all | implement (read-only) | none | none | none |
| K1 | Every new account sentence, declared once | #2196, #2691 | implement | none | none | `account-copy.ts` |
| C1 | A grant is recorded after GitHub is read back; a re-invite renews, never 409s on a dead invitation | #2196 | hard | K1 | collaborator GitHub columns | ADR index |
| C2 | Reconcile sweep, live listing, admin reconcile route | #2196 | hard | C1 | none | `backend/src/index.ts` |
| C3 | CLI: collaborators show GitHub state, `uninvite`, `invitations` | #2196 | implement | C1 | none | none |
| C4 | Removal, revocation and deletion cancel an open invitation | #2196 | hard | C1, R1 | none | none |
| R1 | A deferred IAM cleanup is a record, never a status | #1267 | hard | none | `iam_cleanup_pending` | none |
| B1 | `backfill-usernames` sends no mail | #2315 | implement | Q11 | none | `src/commands/admin.ts` |
| E1 | Pin the reported email-change sequence | #1765 | simple | none | none | none |
| L1 | Recovery ladder: an existing account is claimed by proving its listed iD | #2691, #833 | hard | K1, R1, C4, Q4 to Q9 | `account_claims` | ADR index |
| L2 | CLI and device sign-in through a claim | #2691 | implement | L1 | none | none |
| X1 | Admin CLI: collaborations repair and IAM cleanup list | #2196, #1267 | implement | C2, R1, B1 | none | `src/commands/admin.ts` |
| L4 | Legacy import (outline, not dispatchable) | #833 | none | Q12 | would need one | none |
| GATE | Epic-to-`dev` seam review | all | reviewer | all | renumber | none |

Tier names follow the board's Parity table: `implement` is a straightforward card, `hard` is protocol, security or revocation work.

## 3. Order and parallelism

- Wave 0 (now, no owner answer needed): PS, K1, E1.
- Wave 1 (three slots in parallel): C1, R1, B1.
  C1 and R1 touch different files (`routes/datasets/collaborators.ts` against `routes/admin/users.ts`); B1 touches the backfill route and the backfill command only.
- Wave 2: C2 and C3 in parallel after C1; C4 after C1 and R1; L1 after K1, C4 and the owner's answers.
  R1, C4 and L1 each edit `finalizeRevocation`, so they run one after another, never side by side.
- Wave 3: X1 after C2, R1 and B1 (B1 held the `src/commands/admin.ts` token in wave 1 and has released it); L2 after L1.
- GATE last.
- Serial chains: K1 then C1 then C2 then X1; R1 then C4 then L1 then L2 (the three share `finalizeRevocation`).
- With the rest of the program: G5a runs beside G4 (the program's parallel table); G5b starts only after 0.10.78 is released, because it edits the same routes.
- New tables in this pack write SQLite's time format (`datetime('now', ...)`) into every column SQL compares with `datetime('now')`, so G5b's normalizing migration has nothing to fix here (program rule 8).

## 4. Owner decisions (not the manager's; each card names the ones it waits on)

| ID | Card | Question | Recommended default |
| --- | --- | --- | --- |
| Q1 | C1 | While a GitHub invitation is pending or expired, does the NEMAR-side grant (private listing, manifests, upload permission) stay active, as it is today? | Yes, unchanged. The row is the dataset owner's decision; the new columns record what GitHub says. |
| Q2 | C2 | May the sweep act on GitHub or on grants (re-create an expired invitation, delete a grant GitHub no longer shows)? | No. The sweep reads GitHub and writes state only. A re-invite mails a person, and a removal changes access; both stay a person's command. |
| Q3 | X1 | After the fix is in production, will the owner run the prepared re-invite for the blocked collaborator of #2196 (322 datasets, GitHub mails the invitee per invitation)? This is the program's Q10. | Yes, in batches of 50, after the lead's read of one affected repository confirms the cause. |
| Q4 | L1 | May a person who signs in with ORCID as iD X complete the link on the one live account that lists X without proof, by redeeming a code mailed to that account's address on record? | Yes. Two proofs: the iD by sign-in, the inbox by code. |
| Q5 | L1 | May an owner-attested iD (ADR 0106) complete on the ORCID sign-in alone, with no code? | Yes. ADR 0106 already says a later link "only adds the sign-in record"; it is also the route when the inbox is dead. |
| Q6 | L1 | An existing account that lists no iD at all (reached by typing its email at sign-up): self-service by inbox code, or support plus an owner attestation? | Support plus attestation. Self-service would reopen email-code sign-in, retired on 2026-11-09, once per account. |
| Q7 | L1 | Approve the new mail kind: a claim code to the account's address on record (production only, fenced to synthetic addresses elsewhere, 1 a minute and 5 an hour per account), and its wording in K1? | Yes. |
| Q8 | L1 | Which accounts may be claimed? | `person` accounts of role member or admin. Never `service` or `test` accounts, never an owner account. |
| Q9 | C1, L1 | Two ADRs: "A collaborator grant records what GitHub confirmed" (refines ADR 0002) and "An existing account is recovered by proving the iD it lists" (amends ADR 0043 and ADR 0106). Accept as drafted in the PRs? | Yes, after reading the drafts. |
| Q10 | R1 | Record a deferred IAM cleanup in its own table, `iam_cleanup_pending`, and keep `revoked` the only revoked status? This is the program's Q12 with one change: a table, not a column. | Yes. The revoke nulls the account's IAM columns even when cleanup fails, so the record must carry the IAM user name itself; no rebuild of `users`. |
| Q11 | B1 | Remove all mail from `nemar admin users backfill-usernames` (the retry pass and the one message per assigned row)? | Yes. A code lives 10 minutes, so an unsolicited one cannot be used; the dashboard and the CLI let the person ask for one. |
| Q12 | L4 | Close #833 as superseded (gate shipped as profile gaps, sign-in replaced by the recovery ladder) and take up a legacy import only when the export exists, as a new issue? | Yes. An import of about 400 people's addresses is a decision of its own, and under Q6's default imported accounts could not self-serve. |

## 5. Reads for the lead (read-only; implementers never run them)

Each prints counts or states, never a name or an address.

1. #1765, no stuck row: `SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND status = 'pending' AND email_verified = 1;` on production D1; expected 0.
   And the reporter's row, selected by the iD in the issue, columns `status, email_verified` only; expected `verified` or `approved`, 1.
2. #2691, how many accounts each rung of the ladder serves: `SELECT CASE WHEN u.orcid IS NULL OR TRIM(u.orcid) = '' THEN 'no_id' WHEN u.orcid_verified = 1 THEN 'flag_without_sign_in' ELSE 'listed_unproven' END AS shape, u.status, u.role, COUNT(*) FROM users u WHERE u.deleted_at IS NULL AND u.status != 'revoked' AND u.account_kind = 'person' AND NOT EXISTS (SELECT 1 FROM oauth_identities oi WHERE oi.user_id = u.id AND oi.provider = 'orcid') GROUP BY 1, 2, 3;`
   The `no_id` count sizes Q6.
3. #2196, which cause is real: for one affected dataset id from the issue, `gh api repos/nemarDatasets/ID/invitations --jq '.[] | {id, created_at, expired, permissions}'` and `SELECT COUNT(*), MIN(granted_at), MAX(granted_at) FROM dataset_collaborators WHERE user_id = ?` with the collaborator's id.
   An invitation with `expired: true` confirms the issue's reading; no invitation at all means the request was refused and recorded anyway (the discarded boolean).
   The issue reports `granted_at` dates of the second round of invitations, which `INSERT OR IGNORE` could not have written over an older row, so the first round may have left no record at all; the date range settles it.
   The design of C1 holds in every case.
4. #1267, size: `SELECT COUNT(*) FROM users WHERE aws_iam_username IS NOT NULL AND deleted_at IS NULL;` and `SELECT name FROM sqlite_master WHERE name = 'iam_revocation_failures';` (expected: no row).
5. #2315, size: `SELECT COUNT(*) FROM users WHERE deleted_at IS NULL AND signup_source = 'web' AND email_verified = 0 AND username IS NOT NULL;`
6. C1's stop condition: the datasets installation token can list repository invitations (`gh api repos/nemarDatasets/nm099999/invitations` with that token answers 200, not 403).

## 6. Steps in other repositories (lead windows)

- `nemarOrg/website`: transcribe K1's keys into `src/lib/account-copy.ts` and `src/lib/identity-errors.ts` (its drift test compares them); add the claim page `src/pages/auth/orcid/claim.astro` for L1 (two calls through `/api/v1/auth/orcid/claim/request` and `/claim/verify`); show the GitHub state on the dashboard's collaborator list; check the Settings "Username could not load" line of #1765.
  The claim page must be on production before the release that carries L1, because L1's callback redirects to it.
- docs repository: Hosts and Routes says what the sign-in page offers and names the recovery ladder; the collaborator pages name the four GitHub states and the two new dataset commands.
- No change in `nemarDatasets/.github`.

## 7. What the epic-to-`dev` seam review must check

1. Revocation: `finalizeRevocation` still writes the status in the cascade batch and last; the caller counts in the docblocks of `services/docs-auth.ts` and `services/private-auth.ts` are unchanged or updated; `backend/test/admin-credential-cascade.test.ts`, `private-site-cascade.test.ts`, `mail-ticket-cascades.test.ts`, `compute-end-callers.test.ts`, `compute-runner-end-callers.test.ts` and `oidc-cascade-callers.test.ts` pass; L1's claim purge is in both `finalizeRevocation` and `tombstoneUserCascade` and its callers test names exactly those two.
2. `git grep -n revoked_iam_pending` and `git grep -n iam_revocation_failures` print nothing outside migrations and ADR text.
3. Cron: the sweep is not in `DEV_CRON_ALLOWLIST` or `[env.dev.triggers]`, refuses outside production on its own, makes no GitHub write, and has a heartbeat registry row; `backend/test/cron-dev-safety.test.ts` covers it.
4. Mail: no statement in the epic selects users by a predicate and mails them; the only new mail is the claim code to the one account being claimed, fenced outside production; `VERIFY_CANDIDATES_SQL` is gone.
5. Shared organization: every GitHub write added (delete an invitation, re-create one) is reached only from a route acting on one named dataset row of its own database, or from the admin route with an explicit `--apply`.
6. Migrations: three new files, renumbered above the highest on `dev`, `bun run scripts/ci/migration-number-check.ts --base origin/dev` passes and `bun run scripts/d1-migration-check.ts` replays them in local D1; no CHECK on an existing table changed.
7. Copy: every new sentence is a key in `shared/contract/account-copy.ts` or an entry of `IDENTITY_CONFLICT_MESSAGES`; no call site holds one; `test/account-copy-parity.test.ts` passes with the website checkout beside it.
8. The pieces meet: C1's state vocabulary is one exported list read by C2, C3, C4 and X1; R1's response shape is what X1 prints; L1's refusal codes are what L2 and the website switch on.
9. Release order: the website claim page is on production; the docs pages are merged.
10. ADR index and files agree (`bun test test/adr-index.unit.test.ts`); the two ADRs cite earlier ones by title.
11. The full `bun test` and the live tier run on the epic-to-`dev` PR, once.

## 8. Risks

- GitHub's answers to a second PUT for a login with an open or expired invitation are not measured; C1 never depends on them (it reads, acts, then reads back).
- A renamed GitHub login that a stranger later registers can be invited by its old name; C1 records GitHub's numeric id per grant so a later mismatch shows, but the first invitation still trusts `users.github_username` (patch note for G5b and #1740).
- L1 changes who can end up signed in; it ships only with the owner's answers and its ADR.
