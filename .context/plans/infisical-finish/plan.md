# Finish the Infisical migration (epic #885, Phases 2-5) and the fork-PR mirror token

Status: DRAFT, awaiting owner approval. Planned 2026-12-02 by the lead (Opus) for the quick-wins manager loop; owner direction of 2026-12-02 ("complete the Infisical migration as part of this round"; "you can drive the fine-grained system").
Source of truth for the epic's earlier phases: nemarOrg/nemar-infisical RESUME.md.

## Corrections to the July plan
1. Worker secrets added after the July import are not in Infisical yet (Anthropic, OIDC, mail-link, compute R2, Tapis, access gateway, runtime image; staging also holds two compute switches as secrets). Re-inventory first (S0).
2. Worker and GitHub secret values cannot be read back: the first sync is verified by names and behavior, never by value diff. Every sync is created with auto-sync off and deletion disabled, recursive or with imports so /backend/compute is included.
3. Dev D1 holds real users, so a fresh dev ENCRYPTION_KEY is not assumed safe (S1 counts encrypted rows). OIDC_SECRET and MAIL_LINK_SECRET never change; only the owner sets them.
4. The callback secrets are shared across planes (one nemarDatasets org set serves dev and prod), so a dev-only sync of the fresh values would break dev callbacks (Q-A).
5. nemar-bot (the prod App) already has workflows write but is the prod Worker's identity with administration write on both orgs: never used for CI. The mirror gets its own App (G4).

## Steps (ID | goal | who; marked OUTWARD where it changes live secrets)
Phase 2, Cloudflare Workers: S0 re-inventory names (agent); S1 count encrypted dev rows (agent); S2 fill gaps and regenerate the catalog (owner values, agent PR); Q-A callback pairs (owner); S3 create dev sync, never synced (owner); CP-A owner go and a 2 h freeze of dev deploys and live tiers; S4 OUTWARD trigger dev sync (owner); S5 verify dev plane: health, fleet e2e-test on nm099999, passwordless, callbacks (agent); S6 OUTWARD retire old dev AWS key after 48 h (owner); CP-B owner go for prod; S7 OUTWARD prod sync at low traffic, verified by health, a 15-minute error tail, owner sign-in and private download, one callback (owner trigger, agent verify); S8 OUTWARD retire old prod AWS key after 48 h, then auto-sync on (owner).
Phase 3, GitHub: G0 map 16 repo and 10 org secrets, mark cruft (agent, owner confirms the sync App); G1 populate /ci-nemar-cli and /ci-datasets, rotating AUTO_TAG_PAT, GH_TOKEN, DOCS_READ_TOKEN as fine-grained (owner); G2 OIDC machine identities ci-nemar-cli, ci-deploy, ci-mirror with a smoke run (owner dashboard, agent smoke PR); G3a CI workflows read secrets through infisical/secrets-action by OIDC (agent, after X1 and B6 merge); G3b deploy-backend.yml the same, never during a release (agent PR, owner prod run); G4 mirror token: a dedicated nemar-ci-mirror App (contents, pull requests, workflows write, installed on nemar-cli only), key in Infisical /ci-nemar-cli/mirror, minted per run with actions/create-github-app-token (owner creates the App, agent wires it, proven on fork PR #2144); G5 OUTWARD sync /ci-datasets to nemarDatasets org secrets, after granting the sync App the organization Secrets permission (owner).
Phase 4: A1 CI AWS by GitHub OIDC to an IAM role, no static keys in CI (owner IAM, agent PR); L1 local dev and tests through infisical run, retire .dev.vars and test/.env.test (agent PR; the AGENTS.md change needs the owner); L2 owner deletes the local files.
Phase 5: D1 OUTWARD delete replaced repo secrets and cruft after 14 green days (owner); D2 OUTWARD Worker secret cleanup and PRESCREEN_ENABLED to a var (owner and agent); H1 offsite age-encrypted pg dumps to a write-only, object-locked bucket with a staleness alert (agent PR, owner host); H2 rotation runbook, onboarding and break-glass pages, uptime monitor for infisical.nemar.org (agent).

## Ordering with the quick-wins loop
Parallel now: S0, S1, G0, H1, the L1 draft (read-only or nemar-infisical only). Serialized: G3a after #2631 and #2629; G3b never during a release; S4 and S7 need the 2 h freeze; every workflow-editing card collides with G3a, G3b, G4.

## Risks and rollback
Infisical outage: Workers unaffected; CI, deploys, local dev blocked; break-glass is the old GitHub secrets until D1. First-sync overwrite: deletion off, auto-sync off, names diff, options recorded; rollback re-puts the old value from Infisical history or the sealed backup (confirm both exist before CP-A). Must-match pairs: Q-A plus callback gates. Never-change keys: S1, verbatim import, decrypt gates. A sync creates a Worker version: never during a deploy.

## Estimate
Agent work about 3-4 days; owner dashboard and console time about 5-7 h over about 10 checkpoints; about 4 calendar weeks including soak windows before deletions.
