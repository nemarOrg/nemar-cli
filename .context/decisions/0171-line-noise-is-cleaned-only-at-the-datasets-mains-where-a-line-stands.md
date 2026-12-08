# ADR 0171: Line noise is cleaned only at the dataset's mains, where a line stands, and a round that does not lower it is undone

**Status:** accepted
**Date:** 2026-12-07
**Owner:** Seyed Yahya Shirazi

Amends [ADR 0152](0152-line-noise-is-zapline-plus-in-eegprep-core-and-ica-runs-on-the-floors-data-only-when-there-is-enough.md) (decisions 1, 2 and 4); supersedes none of it whole.
It binds `nemar-floor` and `nemar-ica` from `1.0.0-b5` on; runs at `1.0.0-b3` and `1.0.0-b4` keep ADR 0152 as written.
The recipe side is nemarOrg/nemar-process#175 (the floor) and #177 (the scale of `nemar-ica`'s components), described in `docs/recipes.md` there; the registry move is #2945.

## Context

Through `1.0.0-b4` the floor's line-noise step let ZapLine-plus search 47 to 63 Hz for noise frequencies on its own, then ran one extra pass wherever more than 3 dB of a line was left (ADR 0152, decision 2).
On data notch-filtered at acquisition that search finds the shoulder of the notch, and the method then removes spatial components in every chunk, whether or not the chunk shows a peak.
The line-noise experiment of 2026-12-06 on 25 recordings of the `1.0.0-b4` canary and 21 synthetic recordings measured this (card Z1 of the canary-to-production plan, a planning document kept outside this repository and not the portable-compute plan's Z1); its reproduction on the recipe's code is in nemarOrg/nemar-process#175.
It ran the shipped step and five candidate designs; 16 of the 25 recordings have a line.
The shipped step cleaned a frequency that is not the mains in 17 of the 25 recordings and removed components without a detected peak in 5,176 chunks; the design chosen, "D2", did neither in any of the 46 cases and left untouched all 21 cases that have nothing to clean.
The same canary failed whole recordings as `all_channels_flat` when every channel paused at once, and its window step flagged windows for too little power.

## Decision

1. **The line-noise step cleans only the dataset's mains, only where a line stands, only in chunks with a detected peak.**
   The floor still fits ZapLine-plus once, as the one step `line_noise`, and stores the kept stages' factors (ADR 0152, decision 1); what it fits changes.
   A recording is assessed at the dataset's mains only: its peak statistic `E` (the peak within 0.5 Hz of the mains over the bands 1 to 3 Hz either side) classes it `line_present` at 4.0 dB or more, else `source_notched` when the dip statistic is at most -6.0 dB, else `no_line`.
   Only a `line_present` recording is fitted.
   A round is one call of ZapLine-plus at that one frequency, with every chunk in which ZapLine-plus detected no peak set to remove nothing, and no chunk removing more than `round(C / 5)` components (`C` the channels the step receives).
   At most two rounds run, the second only while the line still stands above 3.0 dB.
   A round that does not lower `E` by at least 1.0 dB is undone; when it is the first, the recording keeps its samples and says `not_reduced`.
   There is no extra pass: `extra_pass_db` is `None`, which retires decision 2 of ADR 0152.
2. **A dataset has one mains, decided by its recordings first.**
   Before any recording is processed, the run surveys every recording of the dataset at 50 and 60 Hz.
   The mains is the first rule that decides: the notch votes (`notch`), then the plain line votes (`line`), then all line votes, those near a declared stimulation frequency's harmonic included (`line_with_harmonic`).
   Only when the recordings cannot decide does the declared `PowerLineFrequency` (50 or 60, the same in every recording that states one) decide (`declared`); otherwise the dataset has no mains (`undetermined`) and nothing is cleaned.
   Every row records the basis (`line_basis`), and the dataset record holds the mains block (`extensions.nemar.mains`: the mains, its basis, the votes, the declared value and what the survey could not open).
3. **Nine status words, one per recording.**
   `line_step` is one of `cleaned`, `reduced`, `not_reduced`, `no_line`, `source_notched`, `mains_undetermined`, `too_short`, `too_few_channels` and `frequency_not_measurable`; the last four of those skip the step, and only `cleaned` and `reduced` store a stage.
   The dataset record counts the succeeded recordings by that word (`line_steps`, every word listed).
   `nemar-ica` reads its warnings from the word: `line_noise_beyond_floor` under `reduced`, `not_reduced`, `too_short`, `too_few_channels` and `mains_undetermined`, and `source_notched` under `source_notched`.
   This replaces the trigger of decision 4's warning in ADR 0152 (the floor's skip under 8 s); the warning's meaning and the rest of decision 4 stand.
4. **A stretch flat in every channel is annotated, not a failure.**
   A run of at least 1.0 s in which every signal channel is constant is a bad segment (label `flat_segment`, reason `flat_all_channels`) and is left out of the per-channel flat-line decision and of the good samples.
   A recording fails as `all_channels_flat` only when every channel is still flat outside such stretches, or nothing lies outside them.
5. **The window step's thresholds are the pipeline's defaults.**
   `clean_windows` is called with `max_bad_channels=0.25` and `zthresholds=(-inf, 7)`, the defaults of eegprep's `clean_artifacts`, in place of 0.2 and (-3.5, 5.0); a window is flagged for too much power only.

The 1.0 dB of the rule on rounds and the choice of design D2 were set after the data were seen, and card Z1 is the evidence for both.
No design met every band card Z1 fixed before its run; D2 missed one, on one recording, and was chosen with two amendments recorded as post hoc.
The 1.0 dB undoes the rounds that changed nothing there (in three of the 16 recordings with a line, `E` fell by 0.00 to 0.26 dB while components were removed), and any threshold from 0.7 to 3.1 dB selects the same rows.
Both are to be checked on recordings they were not chosen on.

`nemar-ica` `1.0.0-b5` also scales each independent component analysis (ICA) component so that its mixing column has a root mean square (RMS) of 1 before ICLabel, with eegprep's `scale_ica_to_rms_microvolt`, as EEGLAB does by default (nemarOrg/nemar-process#177).
ICLabel's power-spectrum feature is not scale invariant, so without the scaling a component's class followed each engine's own convention for its scale.
Measured on 15 recordings of nm000132: as returned, the most probable class differed between the two adaptive mixture ICA (AMICA) engines on 25 of 162 matched components, and on 2 of 162 with both scaled.
The decomposition, the back-projection, `variance_pct` and `mir_nats` are unchanged up to rounding; the four stored matrices are the scaled ones, `_sphere.tsv` is unchanged, and ICLabel's probabilities and the plan hash change.

## Consequences

- Every keyed output of both recipes changes, so no `1.0.0-b4` floor result is reused or promoted; `nemar-ica` replays a stored floor of `1.0.0-b5` only, and a floor stored at `1.0.0-b3` or `1.0.0-b4` is refused (`floor_version_refused`).
- The registry retires `1.0.0-b4` with its checkpoint map; the step ids, the checkpoint maps, the engine and the floor's memory constant do not move (the memory gate of nemarOrg/nemar-process#175 passed at 88 bytes per channel-sample).
- The survey reads every recording once more than a run without it, so a run of a few recordings on the Zarr input reads the whole dataset.
- A dataset whose recordings cannot decide its mains and that declares none is left uncleaned and says so (`mains_undetermined`), rather than cleaned at a guessed frequency.
- A line at any frequency other than the mains, and a line no single spatial component carries, is left in, and the status word says so.
- Recordings that b4 failed as `all_channels_flat` because every channel paused can now succeed, so a dataset's counts can differ from b4's by design.
- The dataQuality document carries neither the mains block nor the counts by `line_step`: neuroschema's `dataQuality` is closed, so both live in the dataset record, which the document names by its digest; a reader of the mains must read the record.
- `nemar-ica`'s classes and its share of brain components can move from b4's even on the same decomposition, because of the scaling.

## Alternatives considered

- **Keep ZapLine-plus's own frequency search and the extra pass (`1.0.0-b4`):** it cleaned frequencies that are not the mains and removed components in chunks without a peak, as card Z1 measured.
- **The other designs card Z1 measured:** an explicit frequency with the rest as shipped (D1) failed several of the card's bands; D2 without its second round (D3) left the line above 3.0 dB in two recordings D2 cleans; per-channel regression of the line with no spatial filter (D4) ended above 3.0 dB in 8 of the 9 strong-line recordings; no step at all (D5) leaves a strong line to the bad-channel and window steps.
- **Decide the mains from the declared `PowerLineFrequency` alone:** a converter's default is a declared value too, and it was wrong in three of the 19 canary datasets the rule was checked on.
- **Keep every fitted round:** a round that does not lower the line changes the samples for no gain.
- **Leave ICLabel's input at each engine's scale:** the class would follow the engine, not the component.

## Receipts

- nemarOrg/nemar-process#175 (merged as `64f802d8`) and #177 (merged as `8f542b96`); `docs/recipes.md` there, the sections on `nemar-floor` 1.0.0-b5 and "The components' scale".
- The line-noise experiment of 2026-12-06 (card Z1 of the canary-to-production plan, a planning document kept outside this repository and not the portable-compute plan's Z1), whose numbers are given inline above; its reproduction on the recipe's code is in nemarOrg/nemar-process#175.
- nemar-cli #2945 (the registry move to `1.0.0-b5`).
