# ADR 0147: nemar-ica fits up to K recordings at once inside one runner job

**Status:** proposed
**Date:** 2026-11-29
**Owner:** Seyed Yahya Shirazi

Refines nothing and supersedes nothing.
[ADR 0121](0121-a-job-names-its-executor-and-its-accounting-class-and-a-workstation-runner-pulls-its-work.md) stands as it is: a registration's capacity bounds what it holds, and a GPU is counted whole.
[ADR 0134](0134-pipelines-report-checkpoints-live-and-quality-metrics-are-reviewed-plugins.md) stands as it is: the progress contract keeps one running recording.
The recipe side is nemarOrg/nemar-process#121, released in nemar-process 0.1.4 (`docs/recipes.md`, "Recordings at once").

Refined by [ADR 0148](0148-a-recipe-may-start-from-a-stored-derivative-of-the-same-dataset-version.md) (2026-12-01), a pointer only, with no text below changed: a `nemar-ica` run handed the stored floor's decisions does not run the floor's searches in its job, so its `cores`, `memoryMb` and time are measured again for that run; the rule of this record stands.

## Context

One dataset is one `nemar-ica` job, and until nemar-process 0.1.4 that job decomposed its recordings one at a time.
One fit leaves most of a large GPU idle.
On an RTX 4090 (float64, block 131072), one copy of a fit reached at most 88 percent GPU utilization, and three or more copies at once reached 100 percent.
Five copies at once gave 1.93 times the throughput of one (12.63 against 6.54 iterations per second), and every copy ended with the same iterations, stop reason and log-likelihood as the single copy.
End to end, five real recordings of one dataset took 646.1 s five at once against 942.0 s one at a time, with identical results; the five fits' summed resident memory peaked at 8240 MiB.
K, the most fits at once, is 5: throughput still rose at 5, and nothing above 5 was measured.

## Decision

1. **A `nemar-ica` job on the GPU fits up to K = 5 recordings at once, inside the one job, on the one GPU its runner granted.**
   Each fit runs in its own worker process; the command's own process never initializes CUDA.
2. **The width rule.** On `cuda` the width W is the largest w at most K with `w * (R + C) <= M + C`, where M is the job's GPU memory cap (`NEMAR_GPU_MEMORY_MB`, or the GPU's memory less 1024 MiB), C is one fit's CUDA context outside its allocator (494 MiB, measured), and R bounds one fit's allocator peak from the run's largest channel count and longest recording.
   The width is at most the number of recordings the run will run.
3. **Each fit holds a share of the allocator**: `L = floor((M - (W - 1) * C) / W)` MiB, so the W fits' allocators and contexts stay within the job's cap.
4. **The two device events count per width.**
   A CUDA out-of-memory error refits that recording on the CPU and lowers the width by one for the rest of the run; at width 1 a further one moves the job to the CPU.
   Contention is growth of GPU memory outside a worker's allocator beyond what the job's other fits may hold (`256 + (W - 1) * (L + C)` MiB); beyond it the memory is another process's, and the rest of the job moves to the CPU.
5. **The progress file names one running entry**: the earliest started of the recordings still running, with its step, so the launcher's reader and the Worker's one current checkpoint are unchanged.
6. **On the CPU the job runs at width 1**, today's run of one recording at a time in the command's own process; so does any run the rule gives one.
7. **A width-1 run and a wider run on the same device give equal products, in the sense nemar-process 0.1.4 claims for each device.**
   On the CPU every array, state file, view, `_ica.json` and the recordings table are the same bytes at every width, and only the records differ: in the width facts (`parallel_width` and `gpu_allocator_limit_mb`, which `record_content_sha256` leaves out), the clock, and the dataQuality document's digests of the records' bytes.
   On the GPU the claim is what was measured: equal iterations, stop reasons and log-likelihoods at five fits at once and at one, not equal bytes; arrays fitted on a GPU are not claimed byte-equal across widths.

## Consequences

- Registrations stay whole GPUs, and one dataset stays one job: no registration, claim, lease or accounting rule changes.
- A dataset's job runs at width W, at most K, set by decision 2 from the run's channel count, its longest recording and the job's GPU memory, and takes about `ceil(N / W)` recording times instead of N.
  So a time gate counts `ceil(N / W)` recording slots, each measured under sharing; `ceil(N / K)` is the best case, and a gate is sized from the width a job was measured to run at.
- `memoryMb` grows with K: it must hold K fits' summed resident memory with a margin.
  At K = 5 it was first set to `max(16384, ceil(1.5 * 8240 / 1024) * 1024)` = 16384 MiB, the value already registered, pending a staging job's measured memory.
  That revision (card SZ, 2026-11) is `max(4096, ceil(1.5 * P / 1024) * 1024)` with P = 8240 MiB, the larger of a staging job's largest sampled `memory.current` (7680 MiB, five fits at once) and the summed resident peak of five fits at once (8240 MiB): 13312 MiB.
  The same revision sets `minutes` to 840: `need = ceil((1.5 * 48 * 646.1 + 600) / 60)` = 786 minutes for the canary's 240 recordings at width 5 (`ceil(240 / 5)` = 48 slots), rounded up to the next multiple of 60.
  A larger K, or a revised `memoryMb`, makes every registration that holds `nemar-ica` be registered again with the new memory.
- `cores` was first set to 10: five workers and the command's own process.
  That revision (card R0, 2026-12) is 6, from a staging job of six recordings over the Zarr serving copy at width 5 on one RTX 4090, at 4, 6, 8 and 10 cores with default options, under a rule fixed before the runs: the smallest core count with throughput at least 0.95 of 10 cores' and fewer than 5 percent of periods throttled.
  From the mean recordings an hour of each core count's valid runs, with ratios taken before rounding: at 4 cores 36.85 (0.983 of 10 cores') with 74 percent of periods throttled; at 6, 37.35 (0.996) with 1.96 percent; at 8, 37.50 (1.000) with 1.47 percent; at 10, 37.50 with 1.12 percent.
  At 6 cores or more the job kept about 4.1 cores busy and its GPU about 94 percent busy.
  The highest peak memory in any run was 7877 MiB (at 4 cores; 7578 MiB at 6 cores or more), and `1.5 * 7877` = 11815.5 rounds up to 12288 MiB by the memory rule, below 13312, so `memoryMb` stands.
  The recordings table was the same bytes, and every recording had the same iterations, stop reason and log-likelihood, in every valid run (one 8-core run voided for a transient read failure and rerun).
  These averages cover a six-recording job that ran partly at width 1 (its second slot held one recording alone); the canary's sustained width 5 is not measured, and `cores` is revised if a later job's throttling reaches 5 percent.
  `cores` is recipe-wide, so it is also what a BIDS job on Tapis asks `gpu-shared` for, unmeasured there; Tapis is parked.
  A registration of 10 cores still claims a 6-core job, since a claim is bounded by capacity; registering it again at 6 is an operations step, since every registration is one job's size (the production runbook, step 5).
- A single dataset's job is shorter; several datasets on one GPU still run one after another, one job at a time.
- The CPU path and the floor are untouched.
- K, C and the allocator table were measured on one GPU model; another model may want other values, which are nemar-process's to change.

## Alternatives considered

- **Fractional GPU shares across runners**: register a GPU as several fractional slots, so that several one-recording jobs share it.
  It would change three repositories (the Worker's registrations and claims, the runner, the recipe), it would need ADR 0121 changed to count a fraction of a GPU, and it would not make a single dataset's job any shorter, because that job still decomposes its recordings one at a time.
  Rejected.
- **One fit at a time** (the run before nemar-process 0.1.4): no change, and the GPU idle for most of every job.
  Rejected on the measured speedup.

## Receipts

- nemarOrg/nemar-process#121 (the recipe change) and nemar-process 0.1.4, whose `docs/recipes.md` section "Recordings at once" states the rule, the limit, the events and the run facts.
- `shared/compute-recipes.ts`, the `nemar-ica` entry: `cores` 6 (card R0's revision of the first 10, five workers and the command's process), `memoryMb` 13312 (card SZ's revision of the first 16384) and `minutes` 840, with the arithmetic above, `gpus` 1.

## Amendment 2026-12-05 (nemarOrg/nemar-process#170): `memoryMb` is 16384 MiB, because the job's memory limit now sets the width

Nothing above is rewritten.
Where the text above gives `memoryMb` as 13312 MiB (Consequences and Receipts), the value in force from this amendment is 16384 MiB.
K, `cores` (6), `minutes` (840), `gpus` (1) and every decision stand.

**What changed in the recipe.**
From nemarOrg/nemar-process#170 a `nemar-ica` job also bounds how many recordings it fits at once by its memory limit, beside decision 2's GPU rule.
One fit is estimated at `H = ceil(1.25 * (1521 + 88 * channel_samples / 2^20))` MiB, where `channel_samples` is the recording's channels times its samples and 1521 MiB is one fit's base, measured on 2026-12-05 on a workstation with a 24 GiB GPU.
The job itself is counted at 256 MiB, so a width w needs `256 + w * H` MiB of the limit.

**The canary's arithmetic.**
The canary dataset's largest recording has 8,654,250 channel-samples: `88 * 8654250 / 2^20` = 726.3, so `H = ceil(1.25 * 2247.3)` = 2810 MiB.
Five fits need `256 + 5 * 2810` = 14306 MiB, and four need 11496 MiB.
At 13312 MiB the width is therefore 4, which is `ceil(240 / 4)` = 60 slots and, by the time rule above, `need = ceil((1.5 * 60 * 646.1 + 600) / 60)` = 980 minutes, over the 840 the recipe allows.
At 16384 MiB the width is 5, with 2078 MiB to spare, the slots are 48 and the need is the 786 minutes that 840 was sized for.

**Why this is a different rule from card SZ's.**
Card SZ sized the limit from what a job was measured to use (1.5 times an 8240 MiB peak).
The recipe's estimate is deliberately above that measurement, and it is the estimate that now decides the width, so the limit is sized to admit width 5 by the estimate.
The measured peaks above are unchanged and stay well under 16384 MiB.

**Consequences.**

- `memoryMb` is a job-specification value: no recipe version, image, launch specification, fixture or derivative key moves.
- A claim is bounded by the registration's memory, so a GPU registration of 13312 MB is never offered a `nemar-ica` job dispatched after this change; such a job waits unclaimed.
  Every registration that holds `nemar-ica` is registered again with at least 16384 MB, as the Consequences above already require of a revised `memoryMb`.
- A job dispatched before the change keeps the 13312 MB written on its row.
- `memoryMb` is recipe-wide, so it is also what a BIDS job on Tapis would ask `gpu-shared` for; the charge is unchanged, since one GPU unit covers up to 94208 MB, and Tapis is parked.
- The value is sized for the canary's largest recording.
  A dataset whose largest recording gives `256 + 5 * H` above 16384 MiB (more than about 12.6 million channel-samples) runs narrower than 5, and its time is checked against `minutes` before it is dispatched.
