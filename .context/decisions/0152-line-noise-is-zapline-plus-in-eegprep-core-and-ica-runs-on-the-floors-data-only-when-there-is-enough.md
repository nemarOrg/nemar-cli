# ADR 0152: Line noise is ZapLine-plus in eegprep's core, and ICA runs on the floor's data only when there is enough of it

**Status:** accepted
**Date:** 2026-12-01
**Accepted:** 2026-12-03
**Owner:** Seyed Yahya Shirazi
**Amended by:** [ADR 0171](0171-line-noise-is-cleaned-only-at-the-datasets-mains-where-a-line-stands.md) (from `1.0.0-b5`: line noise is cleaned only at the dataset's mains, where a line stands, with no extra pass)

Partially supersedes [ADR 0137](0137-quality-views-are-declared-data-drawn-in-the-browser-and-no-figure-image-is-stored.md):
its decision 5's line-noise method, a conditional band-stop at 50 or 60 Hz with ZapLine-plus to come as the GPL-3.0 extension package `eegprep-ext-zapline-plus`.
The rest of ADR 0137's decision 5 stands.
It binds `nemar-floor` and `nemar-ica` from `1.0.0-b3` on (floor-then-ica, #2584); the `1.0.0-b2` runs keep the band-stops.
The recipe side is nemarOrg/nemar-process#142 and #144 (`docs/recipes.md` there); the port is sccn/eegprep#1061.

## Context

ADR 0137 planned a band-stop now and ZapLine-plus later as a GPL-3.0 extension.
Both parts of that plan fell: a notch degrades the decomposition the floor feeds, and Zapline-plus was relicensed under the MIT License on 2026-11-30 (covering the NoiseTools functions it bundles), so it could be ported into eegprep's BSD-2-Clause core.
`nemar-ica` now starts from the stored floor, so how line noise is removed, and whether the floor's cleaning can be applied again without refitting, became part of what a decomposition reads.
Short recordings also reached the decomposition with too little data for the components fitted, or with their line still in them.

## Decision

1. **Line noise is ZapLine-plus in eegprep's core.**
   The port of sccn/eegprep#1061 (BSD-2-Clause, under Zapline-plus's MIT License, parity with the MATLAB implementation measured) is the only line-noise method of the `1.0.0-b3` recipes.
   No notch or band-stop is applied, and no GPL-licensed package is installed or called.
   The floor fits it once, before its bad-channel and window steps, as one progress step `line_noise` (in place of `line_noise_50` and `line_noise_60`), and stores each chunk's low-rank filter factors in `_filters.json`.
2. **The floor runs one extra pass, `extra_pass_db=3.0`.**
   After the plugin's own cleaning, each frequency whose excess over its surroundings is still above 3 dB is fitted and cleaned once more, at most one extra stage per frequency, recorded with its own factors.
   This is a deliberate EEGPrep extension beyond the MATLAB plugin (`None` gives the plugin's behavior); the record states what is left after it.
3. **Replay never refits and is bit-identical.**
   `nemar-ica` given the stored floor (`--floor-decisions`) applies the stored filters with `zapline_plus_apply`, in the stored order, and never fits; without it, it runs the floor's own fit-then-apply.
   A replay on one machine and one image gives the same bytes as the floor's run; any difference refuses the recording (`floor_refused`, detail `replay_mismatch`).
4. **ICA runs on the floor's data (ZapLine-cleaned where the floor ran it), never notch-filtered, and only when there is enough of it.**
   The gate is the pre-check `ica_eligibility`, before ASR, on the decomposition's `rank` (`min(N_good - 1, 64)`, `N_good` the channels the floor kept) and `frames` (every sample of the recording; the floor annotates bad windows and cuts nothing, and ASR repairs).
   A recording is skipped as `ica_ineligible` with the detail `rank_too_low` when its rank is under 2 (fewer than two components could be fitted), and with the detail `insufficient_data` when `K = frames / rank^2` is under 20, after Onton and Makeig (30 would be better).
   Both details are checked in that order, and the row records the numbers the gate read.
   A recording that passes both but whose line the floor left in (the floor skips ZapLine-plus under 8 s, `too_short`) is decomposed on the floor's data as it is, never notch-filtered, and its record carries the warning `line_noise_beyond_floor` with the excess at 50 and 60 Hz the floor measured and left.
   A dataset where no recording succeeded and the gate ruled out every recording not skipped for its format ends with the entry's exit 17, `ica_data_gated`, terminal in nemar-cli (ADR 0118, amendment of 2026-12-02 for #2584); a mix with genuinely failed recordings stays exit 4.

Change note, 2026-12-02 (#2584, nemarOrg/nemar-process#150), while proposed: decision 4 replaced the skip `line_noise_not_removed` with the warning `line_noise_beyond_floor` and made a dataset the gate rules out whole terminal at exit 17.

## Consequences

- The progress step ids change: `line_noise_50` and `line_noise_60` become `line_noise`, so a consumer that names the old ids must follow (registry checkpoint maps and progress vectors move with the recipe version).
- The engine moves to an eegprep commit that carries the port (`172b4d48` at this writing); the image, the registry and the recipes must move together, as for every engine change.
- `_filters.json` grows with the stored factors.
- The recording record's cap rises from 512 KiB to 4 MiB, because the floor's record now carries its decisions inline (its channel table and bad windows, nemarOrg/nemar-process#143).
- Recordings shorter than the gate allows get no decomposition and say why, rather than a decomposition that cannot be trusted.
- Recordings under 8 s that pass the gate are decomposed with their line noise left in, so some of their components may capture it; the warning `line_noise_beyond_floor` says so.
- A dataset the gate rules out whole is terminal at exit 17: it costs one charged attempt and is never retried at that recipe version and engine.
- nemar-ica writes a new dataset file on every run, `desc-nemarica_datagate.json`, listing the gated recordings and the warnings; it lasts as long as the job's results (see ADR 0118's amendment of 2026-12-02 for #2584 on what lasts).
- The extra pass makes NEMAR's output differ from the MATLAB plugin's on recordings where it fires; the record names the pass so the difference is visible.
- Docs that describe band-stop filters (the portable-processing page, its `lineNoiseBeforeDb`/`lineNoiseAfterDb` wording) must describe ZapLine-plus at release.

## Alternatives considered

- **Keep the conditional band-stop:** a notch removes signal around the line and degrades the decomposition the floor feeds.
- **ZapLine-plus as a GPL-3.0 extension package (ADR 0137's plan):** no longer needed once Zapline-plus was relicensed MIT, and it would have kept a GPL package in the image.
- **Refit ZapLine-plus in `nemar-ica`:** a second fit can differ from the floor's, so the decomposition would read data the floor never judged.
- **No data gate, or a fixed minimum length:** a length bound ignores the number of components; `frames / rank^2` scales with them.

## Receipts

- sccn/eegprep#1061, merged as `172b4d48`.
- nemarOrg/nemar-process#142 and #144 (ZapLine-plus in the floor), #146 (the eegprep pin), `docs/recipes.md` (the gate, replay and the extra pass).
- Onton and Makeig on the data an ICA decomposition needs relative to the number of channels.
