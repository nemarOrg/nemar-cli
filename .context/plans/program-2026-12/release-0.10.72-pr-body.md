Promotes dev to main for 0.10.72: OpenNeuro mirrors that upstream refuses in part can be listed with what is missing shown (ADR 0164), the FIF header scrub (ADR 0159), the refusal lane from outside PR #2641, and the fix for the daily heartbeat check that failed on its first production run. The full entry is `## 0.10.72` in `CHANGELOG.md`, and it becomes the release notes.

- **A refused OpenNeuro copy is quarantined, not rolled back** (#2891, outside PR #2641; ADR 0158 amendment 2026-12-05): the refusal marker only when every failed object was refused; the daily retry engine, never the fast first retry.
- **A mirror passes the tree gate after content recovery** (#2897, #2868; ADR 0164; migration 0186): only with an applied recovery report whose unrecoverable keys are exactly the keys the bucket cannot back, bound to the tree; non-mirrors keep the full gate; the integrity lanes use the same rule.
- **Objects over 5 GB from an unpinned source are recovered** (#2901, #2900): the source version is hashed before any upload exists, and S3 completes the assembly only under the expected full-object CRC64NVME and size; a per-dataset lock; refusal while an import or re-pull is in flight (#2905).
- **A mirror quarantined for upstream refusal reaches `complete`** when its finalize passes with a full or covered check (#2905), so the automatic release (ADR 0156) can publish it.
- **FIF header scrub for imports and corrections** (#2799; ADR 0159).
- **The daily heartbeat check runs in production** (#2896, #2895): `redirect: "manual"` in place of `"error"`, which workerd refuses; a workerd test of the real scheduled entry.
- **nemar-ica job memory 16,384 MiB** (#2893).
- Tests and tooling: #2898 (#2797), #2899 (#2860).

Reviews: every PR above had its own review (two rounds where the fixes were substantial); the release seam review of `main...dev` returned ready-with-fixes with no critical finding, and its fixes are #2905 (reviewed).

Deploy: migration 0186 applies before the Worker deploy; no new or removed binding, secret, var or cron trigger; `COMPUTE_RUNTIME_IMAGE` unchanged. Deployed once, from auto-tag's strip commit. Owner steps, in order:
- [ ] Right after auto-tag creates `v0.10.72`: sign and push `deploy/v0.10.72`; confirm with `hallu-zarr.sh --verify-deploy` on the host.
- [ ] Confirm `/health` and npm both say 0.10.72.
- [ ] Register the GPU runners again at 16384 MB (production and staging) before the next `nemar-ica` dispatch; a 13312 MB registration is never offered the job.
- [ ] Heartbeats: after the first half-hour tick at or after 12:00 UTC, `GET /admin/heartbeats` shows `heartbeat-check` ok and `credential_states` rows (closes #2895 and #2160).
- [ ] Before any large-object recovery: the #2900 canary against real S3 (script in #2901's body, writes only under `nm099999/canary-2900/` and the lock key for `nm099999`); record the result on #2900.
- [ ] Before the first FIF `--execute`: canary C12 on `nm099999`, then the corrections on007523, on004078, on007353, one at a time, each with a public issue first (`.context/scrub-runbook.md`, "FIF recordings (ADR 0159)").
- [ ] For each quarantined mirror: no import or re-pull in flight; `nemar admin rework annex content-recovery <on id> --apply` until nothing is `failed`; the next workflow run's finalize lifts the quarantine and the release sweep publishes it. Deploy the Worker before using the new CLI for this: `--apply` refuses until the Worker answers the in-flight fields.
- [ ] Docs (lead merges for the owner): import and recovery operations, identifier screening (FIF), compute recipes (nemar-ica memory), observability; nemarOrg/docs#161 (G2a); #2839.

Known limits, awaiting the owner's ruling: a mirror whose refused objects include a recording whose header must be read (FIF, EDF, BDF) stops at prepare as `header-unreadable` and never reaches content recovery; the re-pull keeps the full gate (ADR 0111); a finalize that answers already-published posts no check, so that quarantine does not lift; availability is not yet on the API record (website#646, #2869).

Closes on observed events after deploy: #2895, #2160 (ledger), #2900 (canary), #2839 (docs).
