Promotes dev to main for 0.10.71: OpenNeuro Release A, the G2b heartbeat ledger, G1b test isolation, floor memory sizing, Zarr input digest v3 and the #1515 fix (milestone 0.10.71). The full entry is `## 0.10.71` in `CHANGELOG.md`, and it becomes the release notes.

- **OpenNeuro mirrors public within 24 hours** (#2838; ADRs 0156, 0157, 0158): publish on verdict behind the tree-check data gate, a production-only release sweep at `15,45 * * * *`, auto-acknowledgment only for unreadable formats and recording dates, one named held cause, no pace cap, metrics at `/stats/openneuro-mirror`; FIF, NIfTI and MEF3 header readers in the identifier screen.
- **Heartbeat ledger** (#2863; ADR 0161): every scheduled job, workflow and host cron line reports to one registry; a daily check keeps one tracking issue; `POST /webhooks/heartbeat`; credential expiry probe; an outside watcher at 15:00 UTC.
- **Floor memory sized from the dataset** (#2852, #2855; ADR 0163).
- **Zarr derivatives record unread stores** (#2864; input digest v3; ADR 0123 amended; `--allow-partial` to promote a partial).
- **Default data host follows the API host** (#2871; ADR 0162; the CI key leak of 2026-12-04) and **CI isolation** (G1b: production hosts denied in every secret-holding job, Miniflare keeper, sharded nightly, live jobs after the dev deploy, one production deploy per release). CI's nemar-process checkout is pinned to b3 until #2866 (#2872).
- **Release seam fixes** (#2874): CHANGELOG, ADR 0064 and 0005 no longer claim ADR 0164 is in force.

Deploy: migrations 0181 to 0185 apply before the Worker deploy; one new cron trigger (`15,45 * * * *`); new Worker secret `HEARTBEAT_PUSH_SECRET` (owner set it 2026-12-04; confirm with `bunx cfman wrangler --account sccn secret list -c backend/wrangler-sccn.toml`); `AUTO_IMPORT_MIN_INTERVAL_MIN` removed; no new binding. This is the first release deployed once, from auto-tag's strip commit (#2845). Owner steps, in order:
- [ ] Before merge: confirm `HEARTBEAT_PUSH_SECRET` is set on the production Worker.
- [ ] After merge: exactly one production deploy (from the strip commit); `curl https://api.nemar.org/health` answers 0.10.71.
- [ ] Right after auto-tag: sign and push `deploy/v0.10.71` on `v0.10.71^{commit}`, then `hallu-zarr.sh --verify-deploy` on the host (commands in `.rules/release-and-repull.md`).
- [ ] After npm publishes 0.10.71: `nemar admin import held`; for any `release-gate` / `data-unverified` import started in the deploy-to-publish window, `nemar admin import openneuro <id> --phase finalize --trust-upstream`.
- [ ] OpenNeuro, runbook steps 4b and 5: `nemar admin dataset publish screen-batch` (paced; again later for any left `no-rule`), then `nemar admin fleet sweep availability --all --summaries`; read-only `nemar admin import metrics` and `nemar admin import coverage --json`.
- [ ] Heartbeats: wrap the hallu `hallu-zarr` and `hallu-sync` cron lines with `scripts/ops/heartbeat-run.sh` and flip their `wired` flag in a PR; nemaring lines wait on QB4, db-backup on QB2. If the deploy lands after about 14:30 UTC, expect one watcher issue that closes itself.
- [ ] Docs at production (lead merges for the owner): nemarOrg/docs#165 and #166 together, then #167; regenerate `admin/commands.mdx` (adds `admin import held`, `admin import metrics`, `--allow-partial`, `screen-batch`). Website: `prepare-release` on staging, then staging to main carrying website#643, after `/stats/openneuro-mirror` answers.
- [ ] After the release: the lead merges #2799 (OpenNeuro Release B, F1 FIF scrub) into dev for 0.10.72.

Closes on observed events after deploy: #1515 (first 03:00 UTC anonymity sweep shows nm000284 without `description_funding_named`), #2822 (this PR's e2e-upload, the first nightly shards, the first deployed dev push in passwordless-auth each run the production-host deny step), #2776 (first ledger counts), and the shipped OpenNeuro and G2b issues on milestone 0.10.71.

Every PR above was reviewed (pr-review-toolkit, at most two rounds, every finding fixed or rejected with a reason) and merged on a completed green Tests run. A release seam review of main...dev ran before this PR (ready-with-fixes; fixed in #2874). `bun run migrations:d1-check`: catalog matches bun:sqlite (306 objects, 96 tables), OK; migration-number check: 0181 to 0185, above main's 0180, no gaps; owner-only switches unchanged.

*Agentic AI tools were used. Workflows follow the Research Skills ([doi:10.5281/zenodo.20696515](https://doi.org/10.5281/zenodo.20696515)). The author assumes full responsibility for this content and associated changes.*
