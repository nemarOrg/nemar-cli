# S3: the production runbook for the runner canary on `nm000132`

Card S3 of the portable compute plan.
It proves each item of the bar with links to its evidence,
then lists, in order, the exact commands and the exact diff with which the owner alone turns on runner jobs in production and runs the canary:
one `nemar-floor` job and then one `nemar-ica` job on `nm000132` `v1.1.1`,
on four production registrations (one per pool on each workstation),
until both jobs are `finished` with zero `runner_lost` and both derivatives are `stored`.
Prepared 2026-11-30 (Pacific time) against `dev` at `b1622db8` (`0.10.67-dev4`).

No agent flips a switch, writes a production secret, stores a policy, registers a production runner or dispatches a production job.
Every step from section 2 on is the owner's.

Names used here: "workstation A" and "workstation B";
`$SCRATCH_A` and `$SCRATCH_B` (each workstation's runner cache directory, card H0),
written `$SCRATCH_X` where a step runs on both;
`$PROD_API`, the production API's base address, which the owner fills in;
and `$IMAGE_HEX`, `c20cecd68abdb7d5b76790575188e7424bab431302c2f0284966f7daa36b3f73`,
the 64 hexadecimal digits of the CUDA runtime image digest.
Abbreviations: Graphics Processing Unit (GPU), Central Processing Unit (CPU), Singularity Image Format (SIF), Cloudflare's SQLite database (D1), Architecture Decision Record (ADR).

The raw evidence of cards H0, S2S, S2I, S2K, S2G and S2D (operator logs, journals, job records) is held privately by the owner and the operator;
this document cites it by card, job id, board row and merged pull request only.

## 1. The bar, item by item

**How this table reads "met".**
The items that ARE the owner's step 1 are marked **pending owner step 1**, not "not met", and the document continues:
the `nemar-cli` release on `main` carrying Q1z, SZ, the derivative binding and the rerun change (#2575), its green production deploy, and the two newest production deployments reading that release.
Every other item is met with the evidence named; any other item not met would end this document here (card S3, Stop conditions).
This reading is the manager's, recorded on 2026-11-30.

| # | Item | State | Evidence |
|---|---|---|---|
| 1 | H0: both workstations ready for rootless Apptainer runners | met | Card H0, board row done 2026-11-27 (gates rerun by the manager); refreshed to the `v0.1.4` image (SIF of `$IMAGE_HEX` verified on both) 2026-11-29. Apptainer 1.5.5, rootless, `cpu` and `memory` delegated; `S_A` 22 (last refresh), `S_B` 200. |
| 2 | S2G: AMICA profiled on the GPU | met | Card S2G, board row done 2026-11-28: block 131072, K = 5 fits at once, 646 s for five fits against 942 s run one after another (1.46x), summed resident peak 8240 MiB. |
| 3 | BS1: block-size rule | met | Closed without a pull request as "block 131072 kept" (the lead's board record: block 4096 ran at 71.7% of block 131072's speed at best). |
| 4 | GC1: one job fits K recordings at once on its GPU | met | [nemar-process#121](https://github.com/nemarOrg/nemar-process/pull/121), merged (`34289362`); ADR 0147. |
| 5 | The `nemar-process` release carrying them | met | `v0.1.5` = `3d6783bd` (release pull request [nemar-process#131](https://github.com/nemarOrg/nemar-process/pull/131)); runner 0.1.2, tag `nemar-runner-v0.1.2` on the same commit, signed by its release run. It carries BS1's "131072 kept", GC1 (#121), LN1 (#119), FX2 (#118), FX3 (#123) and #114. Image `sha256:$IMAGE_HEX`: the dev Worker's `COMPUTE_RUNTIME_IMAGE`, and its SIF is on both workstations. |
| 6 | RG1: registry copies the new `nemar-ica` version | met | [nemar-cli#2564](https://github.com/nemarOrg/nemar-cli/pull/2564), merged (`66a6a7fe`); already on `main` (`0.10.66`). |
| 7 | S2K: staging `nemar-ica` at the new configuration | met | By the owner's ruling of 2026-11-30, S2K's run is S2I part 1 (same release, image, workstation B, width 5); S2K's install checks passed on both workstations. |
| 8 | S2S: staging `nemar-floor` on workstation A's CPU runner | met | Job `e2c99f93`: `finished`, 6 of 6 recordings, derivative `stored` (board row done 2026-11-29). |
| 9 | S2I part 1: staging `nemar-ica` on workstation B's GPU runner | met | Job `job_c3ae8825a0ab0557c29427c3`: `finished`, CUDA, `gpu_idle`, 6 of 6, 4000 iterations each, peak memory 7.7 GiB, derivative `stored`. |
| 10 | S2I part 2: staging `nemar-ica` on workstation A's GPU runner | met | Job `job_3252862e6656cd465707cd09` (fixture `1.1.2`): `finished`, CUDA, 6 of 6, derivative `stored`. |
| 11 | S2D: drills with the signed runner as per-role services | met, with two lead notes | See the S2D rows below. |
| 12 | S3b: every switch path fails closed on staging without Tapis | met | [nemar-cli#2573](https://github.com/nemarOrg/nemar-cli/pull/2573), `s3b-staging-probes.md`: 13 of 13 probes fail closed, ledger unchanged. |
| 13 | SZ: both recipes sized for `nm000132` | met (on `dev`) | [nemar-cli#2572](https://github.com/nemarOrg/nemar-cli/pull/2572), merged (`f78c71f4`): `nemar-ica` `minutes` 840 and `memoryMb` 13312; `nemar-floor` `minutes` 360 and `memoryMb` 16384. |
| 14 | Q1z: `nemar-ica` registered for Zarr on a runner | met | [nemar-cli#2502](https://github.com/nemarOrg/nemar-cli/pull/2502), merged; already on `main` (`0.10.66`). |
| 15 | The `nemar-cli` release on `main` carrying Q1z, SZ, the derivative binding and #2575 (and TQ), with its green production deploy | **pending owner step 1** | `main` is `0.10.66` (`7803e4d6`). It already carries Q1z (#2502), TQ (#2501), RG1 (#2564), the S3c refusal (#2168) and the derivative binding (V1c, #2194). It does not yet carry SZ (#2572), the launcher provenance device key (#2571, without which the Worker fails a GPU job's result verification, as S2I part 1's first attempt showed), the S3b record (#2573) or the rerun change (#2575, migration 0169). |
| 16 | The production derivative token probe | met | Card V1c's owner steps, production, 2026-11-30: the owner extended the production compute token to `nemar-compute-derivatives`; the production copy probe answered ok (nothing left behind); both cross checks answered `cross_refused`. No value was printed or recorded. |
| 17 | The two newest production deployments read the release | **pending owner step 1** | Read after step 1 with `bunx cfman wrangler --account sccn deployments list -c backend/wrangler-sccn.toml`. |

S2D in detail (item 11), with runner 0.1.2 installed from its signed release on both workstations (the release run's two verify steps green; `cosign verify-blob` by hand: Verified OK), one systemd user unit per role, `doctor` yes on every required line and `limits: yes` for all four configurations:

| Drill | Job | End | Detail |
|---|---|---|---|
| 1, cancel | `job_4d3931675fa0daf381f2bf61` | `cancelled` | Dispatched with `--rerun` (#2575) on staging `0.10.67-dev4`; cancel sent 1 s after `running`, reached the runner at its next heartbeat; launcher exit 13 `stopped_for cancelled`, `scratch_discarded`, the job directory gone. |
| 2, kill | `job_de4f381de9e9e547868c616f` | `failed` `runner_lost` `lease_expired` | The runner's main process killed; no saved process alive within 60 s; record `unreported`, then failed by the sweep. |
| 3, revoke | `job_e235fc7cdd83a29d0c8f6eea` | `failed` `runner_lost` `runner_revoked` | The runner logged `runner_unknown`, stopped the job, discarded its scratch and exited 3; a new registration replaced it. |
| 4, unstarted lease, busy, paused, success | `job_66055775677d904c8705bb2b` | `finished`, `claim_attempts` 2 | See the windows below. |

- Limits and priority (drills 1 and 3, the saved process tree): the container's `memory.max` 17179869184 (16384 MiB) and `cpu.max` `400000 100000` (4 cores), the job's own numbers;
  the launcher and the recipe at nice 19 with idle input and output class; journals show `limits_probed enforced=true` and `job_started ... enforce_limits=true`;
  `systemctl --user show` prints `Nice=19` and `IOSchedulingClass=3` for every role unit.
- Drill 4's windows (2026-12-01, UTC): a hand claim at 03:45:13 left the lease to expire at 03:55:13;
  busy by memory from 03:56:32 to 03:59:35 (one `claim_skipped reason=memory` line, no claim, `claim_attempts` 1);
  paused by a `pause` entry in the reservation directory from 03:59:47 to 04:01:50 (`claim_skipped reason=paused`, `claim_attempts` 1);
  the entry removed at 04:02:08, claimed at 04:02:09, `finished` at 04:03:21 with `claim_attempts` 2.
  Deviation: the paused window was shown for workstation B's CPU service only, since its GPU service is stopped and disabled by the owner's ruling; the GPU configuration's `availability` command printed `busy reason=paused`.
- All four drill jobs: zero ledger rows, `tapis_uuid` NULL, `accounting` `none`, `executor` `runner`.
- **Lead note 1** (not a blocker): the card's check "`examined_at` NULL" reads non-NULL for drills 2 to 4, because the runner sweep writes `examined_at` when it rotates over runner rows; it is not a Tapis mechanic (`tapis_uuid` NULL, ledger 0).
- **Lead note 2** (not a blocker): drill 2's parent-death chain was masked by systemd's own kill of the unit's control group when the main process died, so that run does not prove the launcher's parent-death signal alone; no leftover process remained either way.

Also satisfied (card S3, Depends): S3a and the ADR 0118 amendment of 2026-11-14 (#2176); production without Tapis (Q6); the runner cap's rollback rule (Q27 B; production has deployed many releases that read `policy.runners`); rootless Apptainer (Q30 A); the gated runner runbook (W2, docs#139, merged 2026-11-23); L2, C2, L1 and S4 in the signed runner release.

**One check the owner makes before step 4.**
ADR 0118, amendment of 2026-11-14, item 4, says the first production Apptainer runner waits for the `--no-mount hostfs` item.
The launcher at `v0.1.5` does not add that flag;
LN1's measurement found workstation A's Apptainer configuration at `mount hostfs = no`, which leaves nothing for the flag to remove there.
Workstation B's reading is not in the retained evidence: step 4 below reads it on both workstations, and any answer but `no` stops the sequence for the owner.

**TQ has landed** (#2501, already on `main`): with `COMPUTE_ENABLED` on and no Tapis credential, the production tenant sweep is quiet (no `errors=unconfigured` line every 30 minutes) while no Tapis job is live.

## 2. Owner step 1: the release

1. Open the release pull request from `dev` to `main` that carries #2571, #2572, #2573 and #2575 (and everything on `dev` before them).
   Merge it normally, never with an administrator's merge; do not hand-bump the version (ADR 0016).
2. Wait for its production deploy to go green.
   Migration 0169 (#2575) must be applied to the production D1 by that deploy.
3. Read the deployment list:

   ```bash
   bunx cfman wrangler --account sccn deployments list -c backend/wrangler-sccn.toml
   ```

   The two newest deployments both read `policy.runners` (every release since the epic does).
   Mark bar items 15 and 17 met with the release's version and the deploy run.

## 3. Owner step 2: the switch pull request

On a branch of the owner's own, from `dev`, open a pull request with exactly this diff, have it reviewed, merge it into `dev`, and carry it to production with the next release (merged normally).
It turns on exactly `COMPUTE_ENABLED` and `COMPUTE_RUNNERS_ENABLED` in the production `[vars]` table and nothing else:
`COMPUTE_PIPELINES_DISPATCH_ENABLED` (the daily dispatcher) and every Tapis or ACCESS secret stay absent, so runner jobs are dispatched by hand.
Staging's switches stay as dev Worker secrets (configuration B of S3a), so no `[env.dev.vars]` line is added.

`backend/wrangler-sccn.toml`, in the production `[vars]` table, after `COMPUTE_DERIVATIVES_BUCKET_NAME`:

```diff
 COMPUTE_DERIVATIVES_BUCKET_NAME = "nemar-compute-derivatives"
+# Runner compute in production (ADR 0121; ADR 0118, amendment of 2026-11-14, item 2): runner jobs
+# only, with no Tapis credential in this Worker, turned on by the owner on <release date> in release
+# <version>. COMPUTE_PIPELINES_DISPATCH_ENABLED (the daily dispatcher) stays absent: runner jobs are
+# dispatched by hand. backend/test/compute-switches-flag.test.ts pins exactly these two lines.
+COMPUTE_ENABLED = "1"
+COMPUTE_RUNNERS_ENABLED = "1"
```

and the switch sentence of the secrets comment:

```diff
-# The compute switches COMPUTE_ENABLED and COMPUTE_PIPELINES_DISPATCH_ENABLED are dark: exactly "1" and
-# absent from every table of this file until the owner adds them in a reviewed change that edits
-# backend/test/compute-switches-flag.test.ts. Compute runs only in `production` and `development`.
+# The compute switches read as on only as exactly "1", and only in `production` and `development`.
+# COMPUTE_ENABLED and COMPUTE_RUNNERS_ENABLED are set in the production [vars] table above, by the
+# owner; staging's are dev Worker secrets. COMPUTE_PIPELINES_DISPATCH_ENABLED is absent from every
+# table. Any change to them edits backend/test/compute-switches-flag.test.ts in a reviewed change.
```

`backend/test/compute-switches-flag.test.ts`: the header's sentence "appear in no table of `backend/wrangler-sccn.toml`, so the file turns compute on nowhere" becomes
"`COMPUTE_ENABLED` and `COMPUTE_RUNNERS_ENABLED` are set, as the string "1", in the production `[vars]` table only (the owner, <release date>, runner jobs without Tapis);
`COMPUTE_PIPELINES_DISPATCH_ENABLED` appears in no table",
and the test "no switch is set in any table of the file" is replaced by:

```ts
  test("only the production runner switches are set, each exactly '1'", () => {
    expect(pathsOfNames(SWITCH_NAMES, config)).toEqual([
      "vars.COMPUTE_ENABLED",
      "vars.COMPUTE_RUNNERS_ENABLED",
    ]);
    expect(config.vars?.COMPUTE_ENABLED).toBe("1");
    expect(config.vars?.COMPUTE_RUNNERS_ENABLED).toBe("1");
  });

  test("the daily dispatcher's switch is set nowhere", () => {
    expect(pathsOfNames(["COMPUTE_PIPELINES_DISPATCH_ENABLED"], config)).toEqual([]);
  });
```

`AGENTS.md`, the rule "The compute switches are the owner's", gains one sentence:
"`COMPUTE_ENABLED` and `COMPUTE_RUNNERS_ENABLED` are on in production's `[vars]` from release <version> (runner jobs only, no Tapis credential); `COMPUTE_PIPELINES_DISPATCH_ENABLED` stays out."

**If the owner prefers Worker secrets for production** instead of the file:

```bash
bunx cfman wrangler --account sccn secret put COMPUTE_ENABLED -c backend/wrangler-sccn.toml
bunx cfman wrangler --account sccn secret put COMPUTE_RUNNERS_ENABLED -c backend/wrangler-sccn.toml
```

each with the value `1` typed at the prompt.
A later file line of the same name then needs the secret deleted first (`secret delete <name>`), or the deploy refuses the clash.

After the deploy, with the released command-line tool, `TEST_API_URL` unset and the owner's production configuration:

```bash
env -u TEST_API_URL nemar admin compute status --json
```

shows `compute_enabled` true, `runners_enabled` true, `pipelines_dispatch_enabled` false, `tapis.configured` false, and `runtime_image` set to `sha256:$IMAGE_HEX`
(the production Worker's `COMPUTE_RUNTIME_IMAGE` must name this image before the canary; if it is ever changed, both workstations first place the new image's verified SIF in `$SCRATCH_X/sif`, card H0 step 6, because the runners never pull).
`prerequisites.pipelines_account` must be true; if it is false, the owner creates the production pipelines service account before step 5.

## 4. Owner step 3: the cap (optional)

Only after step 1's deployment list shows two releases that read `policy.runners` (ADR 0118, amendment of 2026-11-14, item 7).

```bash
env -u TEST_API_URL nemar admin compute policy show --json > policy-current.json
```

Write `policy-next.json` as the current policy plus `"runners": {"maxLiveJobs": {"cpu": 2, "gpu": 2}}`, nothing else changed, then:

```bash
env -u TEST_API_URL nemar admin compute policy set --file policy-next.json --note "Runner canary cap: 2 live jobs per pool"
env -u TEST_API_URL nemar admin compute policy show --json
```

Without this step the code default (`RUNNERS_POLICY_DEFAULT`) applies.

## 5. Owner step 4: the production runners

Run every workstation command under `umask 077`, as the runner's account, on A and then on B.

1. Stop staging, so the workstations' room goes to production (workstation B's staging GPU service is already stopped and disabled):

   ```bash
   systemctl --user stop nemar-runner-stg-cpu.service nemar-runner-stg-gpu.service
   ```

2. On workstation B only, hold its GPU runner off the GPU for the canary (owner, 2026-11-30: GPU work on workstation A, CPU work on workstation B):

   ```bash
   touch "$SCRATCH_B/reservations/gpu0"
   ```

3. The `hostfs` reading of section 1, on both workstations; it must print `mount hostfs = no`:

   ```bash
   C=$(apptainer buildcfg | sed -n 's/^SYSCONFDIR=//p')
   grep -iE '^[[:space:]]*mount hostfs[[:space:]]*=' "$C/apptainer/apptainer.conf"
   ```

4. The two production roots:

   ```bash
   mkdir -p -m 0700 "$SCRATCH_X/prod-cpu" "$SCRATCH_X/prod-gpu"
   ```

5. The four registrations, with the owner's production key, from the owner's machine (card H0's table with SZ's memory for the GPU pool: claims are bound by capacity and every registration is one job's size).
   `S_A` and `S_B` are H0's rule read on the day (22 and 200 at the last refresh).

   ```bash
   env -u TEST_API_URL nemar admin compute runners register prod_a_cpu --pool cpu --cores 4 --memory-mb 16384 --gpus 0 --scratch-gb S_A --backend local --runtime apptainer --arch amd64 --site lab_a --trust lab --json
   env -u TEST_API_URL nemar admin compute runners register prod_a_gpu --pool gpu --cores 10 --memory-mb 13312 --gpus 1 --scratch-gb S_A --backend local --runtime apptainer --arch amd64 --site lab_a --trust lab --json
   env -u TEST_API_URL nemar admin compute runners register prod_b_cpu --pool cpu --cores 4 --memory-mb 16384 --gpus 0 --scratch-gb S_B --backend local --runtime apptainer --arch amd64 --site lab_b --trust lab --json
   env -u TEST_API_URL nemar admin compute runners register prod_b_gpu --pool gpu --cores 10 --memory-mb 13312 --gpus 1 --scratch-gb S_B --backend local --runtime apptainer --arch amd64 --site lab_b --trust lab --json
   ```

   Record each `id`. Each secret is shown once: pipe only its `secret` field into its root's `secret` file on the right workstation under `umask 077` (mode 0600), never echoed or saved elsewhere.
6. Each production configuration, copied from its staging role with only `api_base`, `root` and `secret_file` changed (everything else kept: `sif_root`, `sif_pull` false, `cosign_path`, `install_prefix`, `self_update`, `availability` with the shared reservation directory, `gpu` on the GPU role):

   ```bash
   for role in cpu gpu; do
     python3 -I -c 'import json, os, sys
   src, dst, api = sys.argv[1:4]
   c = json.load(open(src))
   root = os.path.dirname(dst)
   c.update(api_base=api, root=root, secret_file=os.path.join(root, "secret"))
   fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
   os.write(fd, (json.dumps(c, indent=2) + "\n").encode())' \
       "$SCRATCH_X/stg-$role/config.json" "$SCRATCH_X/prod-$role/config.json" "$PROD_API"
   done
   ```

7. The two role units, copied from the staging role units with only `Description=` and `--config` changed:

   ```bash
   U="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
   for role in cpu gpu; do
     sed -e "s/^Description=.*/Description=NEMAR runner (production, $role)/" \
         -e "s|--config .*\$|--config $SCRATCH_X/prod-$role/config.json|" \
         "$U/nemar-runner-stg-$role.service" > "$U/nemar-runner-prod-$role.service"
     diff "$U/nemar-runner.service" "$U/nemar-runner-prod-$role.service"
   done
   systemctl --user daemon-reload
   ```

   Each `diff` shows only the `Description=` and `ExecStart=` (`--config`) lines.
8. `doctor` for each production configuration prints yes on every required line and `limits: yes`:

   ```bash
   /usr/bin/python3 -I -S "$SCRATCH_X/install/bin/boot.py" doctor --config "$SCRATCH_X/prod-cpu/config.json"
   /usr/bin/python3 -I -S "$SCRATCH_X/install/bin/boot.py" doctor --config "$SCRATCH_X/prod-gpu/config.json"
   ```

9. Start them:

   ```bash
   systemctl --user enable --now nemar-runner-prod-cpu.service nemar-runner-prod-gpu.service
   systemctl --user show nemar-runner-prod-cpu.service nemar-runner-prod-gpu.service -p Nice -p IOSchedulingClass -p ActiveState
   ```

   Both `active`, `Nice=19`, `IOSchedulingClass=3`.
   Workstation B's GPU runner logs `claim_skipped` for the `gpu0` reservation and claims nothing.
   `nemar-floor` may be claimed by either CPU runner; to keep it on workstation B as the owner ruled, start workstation A's `nemar-runner-prod-cpu.service` after the floor job is claimed.

## 6. Owner step 5: the canary

All commands with the released command-line tool, `TEST_API_URL` unset and the owner's production configuration.
Checked against `bun run src/index.ts admin compute pipeline run --help` on `dev` at `b1622db8` (options `--dataset`, `--executor`, `--input`, `--rerun`, `--dry-run`, `--json`); re-check on the released head.

1. Dry run, no refusal (`compute_enabled` and `runners_enabled` true; a `zarr_source_mismatch`, `zarr_source_unverifiable` or other refusal is reported with its word and stops the sequence):

   ```bash
   env -u TEST_API_URL nemar admin compute pipeline run nemar-floor --dataset nm000132@1.1.1 --executor runner --input zarr --dry-run --json
   ```

2. Dispatch, and record the job id:

   ```bash
   env -u TEST_API_URL nemar admin compute pipeline run nemar-floor --dataset nm000132@1.1.1 --executor runner --input zarr --json
   ```

3. Poll until `finished` (the deadline is 360 minutes; SZ's measurement puts the job near two hours):

   ```bash
   env -u TEST_API_URL nemar admin compute jobs record <job> --json
   ```

   Then the record shows `executor` `runner`, `accounting` `none`, `charged_milli` 0 and `image_digest` `sha256:$IMAGE_HEX`.
4. The same three commands for `nemar-ica` (deadline 840 minutes; SZ's measurement puts it near nine hours on workstation A's GPU):

   ```bash
   env -u TEST_API_URL nemar admin compute pipeline run nemar-ica --dataset nm000132@1.1.1 --executor runner --input zarr --dry-run --json
   env -u TEST_API_URL nemar admin compute pipeline run nemar-ica --dataset nm000132@1.1.1 --executor runner --input zarr --json
   env -u TEST_API_URL nemar admin compute jobs record <job> --json
   ```

5. The derivative store: a 240-recording product is thousands of objects and one pass copies at most 150, so repeat the pass until both rows are `stored`:

   ```bash
   env -u TEST_API_URL nemar admin compute derivatives sync --max-objects 150 --json
   env -u TEST_API_URL nemar admin compute derivatives list --dataset nm000132 --json
   ```

   A row `failed` after five passes means a copy the token cannot make; it is not retried, and it stops the sequence.
6. Optional: `env -u TEST_API_URL nemar admin compute derivatives promote <key>` raises a row to `catalog`.
   `published` is the owner's alone and mints nothing by itself.

A job dispatched while the workstations are busy waits `created` until one is idle: that is expected, not a stop.

## 7. Acceptance and stop

The canary passes when both jobs are `finished`, no job ended `runner_lost`, the ledger holds zero rows for either job, and both derivatives are `stored`.

Stop the sequence on any `runner_lost`, any ledger row for a runner job, or any refusal the dataset does not explain.
Recovery, in order:

1. On both workstations: `systemctl --user stop nemar-runner-prod-cpu.service nemar-runner-prod-gpu.service`.
2. Revoke the four production registrations: `env -u TEST_API_URL nemar admin compute runners revoke <id>` for each.
3. Revert the switch change through a release (merged normally), or, if the switches were set as secrets, `bunx cfman wrangler --account sccn secret delete COMPUTE_RUNNERS_ENABLED -c backend/wrangler-sccn.toml` and the same for `COMPUTE_ENABLED`.
4. With a cap stored in step 3, the policy recovery of ADR 0118 (a version written without the key, by the Worker's own `policy set`).

After the canary, in either case: remove `gpu0` from workstation B's reservation directory, and start the staging role units again if wanted (workstation B's staging GPU unit stays stopped and disabled by the owner's ruling).

## 8. The shared machines

For the people who share the two workstations, in plain words:

- Each workstation runs two NEMAR runners, one for CPU work and one for GPU work.
  A CPU job takes at most 4 cores and 16 GiB of memory; a GPU job takes at most 10 cores, 13 GiB of memory and the one GPU.
  Each runner runs one job at a time.
- They run at the lowest CPU and disk priority, and they start a job only when the machine is idle:
  enough free memory, and on workstation A a low load.
  They never stop or slow a job someone has already started; a running NEMAR job finishes or is cancelled.
- To stop both runners on a workstation from taking new work, create a file named `pause` in that workstation's runner reservation directory (`touch`); to keep the GPU runner off the GPU only, create `gpu0`.
  Remove the file when done. During the canary, workstation B's GPU stays reserved this way, for the people who use it.
- Workstation A also runs NEMAR's Zarr conversion; the runners there keep 16 GiB of memory and half the CPUs free for it and for people.
- Questions go to the owner.
  The gated runner runbook's etiquette section (W2) has the longer version.
