# ADR 0146: Quality is three axes over one declared inventory and one state vocabulary, and NEMAR computes no composite score

**Status:** proposed
**Date:** 2026-11-28
**Owner:** Seyed Yahya Shirazi

Epic #2524, phase 0a (#2525).
This Architecture Decision Record (ADR) sets the model every NEMAR quality surface follows.
Partially supersedes [ADR 0137](0137-quality-views-are-declared-data-drawn-in-the-browser-and-no-figure-image-is-stored.md) decision 9,
only where its first sentence places the per-recording views in "a Quality panel (Spectrum, Components, Activations and Signal)" on the dataset page.
The server-drawn dataset summary and the administrators' drill-down from the pipeline run page, which the same sentence names, stand,
as does every other part of decision 9 and of ADR 0137.
For the website, it supersedes the "Where it lives" item of website ADR 0035's addendum of 2026-11-25 (the per-recording panel, phase W6);
the website records the pointer in its own repository.
It names the quality results of [ADR 0134](0134-pipelines-report-checkpoints-live-and-quality-metrics-are-reviewed-plugins.md) and ADR 0137 the signal axis, and changes nothing else in them.
It applies principles P4 (declare once), P5 (unknown is never clean), P6 (honest status),
P7 (keep the history) and P8 (take what owns the semantics) of [ADR 0136](0136-nemars-design-principles-and-what-a-third-party-must-do-to-connect.md).

## Context

ADR 0134 and ADR 0137 built one kind of quality:
what NEMAR's default cleaning kept and what the decomposition found, stored as neuroschema `dataQuality`.
It exists for electroencephalography (EEG) only,
because nemar-process ignores magnetoencephalography (MEG), intracranial EEG (iEEG), electromyography (EMG), near-infrared spectroscopy (NIRS) and motion recordings (`IGNORED_DATATYPES` in `common/io.py`).
Metadata completeness has research (`.context/research-bids-quality-guidelines.md`), a publication gate for native datasets (ADR 0026, `shared/submission-minimums.ts`)
and catalog columns read from one exemplar sidecar (`backend/src/services/dataset-metadata-columns.ts`), but no per-dataset measurement.
Hierarchical Event Descriptors (HED) are recorded as presence and version only (`has_hed`, `hed_version`),
and the pinned Brain Imaging Data Structure (BIDS) validator's result is kept as pass or fail only.

The 13-row metadata table of NEMAR's renewal grant proposal reports the share of NEMAR datasets that have each of 13 categories.
Its computation descends from `bids_metadata_stats.m` in sccn/EEG-BIDS, which counts a field present when any recording has it,
reads channel types from the first recording, and checks presence, never content.

The website's dataset quality summary draws whatever a run wrote, and its own docblock says "nothing shows nothing":
a dataset without a run shows no quality at all,
and a dataset where half the recordings failed shows clean histograms, because distributions cover only the recordings that passed.
The legacy gold, silver and bronze badge images were never backed by a rule, and EEGDash's documentation shows one metadata completeness badge per dataset.
A single number hides which fact is missing, rewards the cheapest fix (`n/a` in every field, every event tagged `Event`),
and is undefined for modalities NEMAR does not assess and for mirrors whose depositors cannot act on NEMAR.
Finally, the per-recording panel of ADR 0137 decision 9 became a Recording quality tab with its own recording picker beside the signal viewer (website ADR 0035, phase W6):
a second navigation for one recording, with component maps away from any trace.

## Decision

**1. Quality has three axes, shown side by side and never combined.**
The axes are signal (the pipeline's metrics and views), metadata completeness (how well the BIDS description supports reuse) and annotation (events and HED).
Conformance (the pinned validator's result, ADR 0108) and integrity (data present, ADR 0005 and ADR 0064) are precondition lines shown above the axes; they are not axes.
A new axis needs a new ADR.

**2. NEMAR computes no composite.**
No score, index, completeness percentage, grade or dataset-wide medal exists in any NEMAR surface, application programming interface (API) or export,
and no signal grade exists.
A tally of states ("7 present, 2 absent, 3 not applicable") is a count, not a score, and may be shown.
A criterion-referenced attainment (decision 16) is not a grade either: it names the declared criteria a dataset meets on one axis, ranks no dataset and combines no axes.
A search filter on a declared metric is the visitor's own threshold, not a grade;
it follows ADR 0032, reports what it excluded, and counts datasets that are `not_processed`, `not_supported` or `unknown` apart, never as failing it.

**3. Every element is declared once, in an inventory.**
`shared/contract/quality/inventory.json` declares every element a quality surface can show, before any dataset is measured,
with its JavaScript Object Notation (JSON) Schema, a typed reader and a digest list beside it.
Each element has an id, an axis, a level (dataset, recording, channel, component or event),
the BIDS datatypes it applies to and the ones NEMAR has a checker for,
its evidence (`file_fact`, `validator`, `pipeline`, `model_judged`, `curated`; a `model_judged` element says "judged by a model" wherever it is shown),
its fixability (`author`, `curator`, `upstream`, `intrinsic`),
a direction for a metric (`higher_better`, `lower_better`, `none`),
a display name with its unit, display precision and definition, the exported variable it is stored as,
its producers, its fix sentence, and the elements it needs.
Every surface draws from the inventory and no call site spells a name:
the website copies it byte for byte by digest, as website ADR 0035 decision 2 copies the view vocabulary,
and tests hold the recipes' metric names, the plugin manifests and the documentation to it.
An element is declared once its producer's contract exists;
a chart that waits on a field nobody writes yet is not an element and is not drawn.

**4. One state vocabulary, owned by neuroschema.**
Each element of a dataset version is in exactly one state:

| State | Meaning |
|---|---|
| `measured` | the checker ran on this version and produced a value |
| `not_applicable` | a declared rule says the element does not apply to this modality or design |
| `not_supported` | NEMAR has no checker for this modality; nothing is pending |
| `not_processed` | a checker exists and has not run on this version |
| `not_computable` | the checker ran and a declared prerequisite was missing |
| `failed` | the checker ran and failed, with its public code |
| `unknown` | the checker could not decide |
| `withheld` | a value exists and a named rule keeps it off this page |

On the metadata and annotation axes a measured value is `present`, `placeholder` (`n/a`, empty or a known sentinel, shown as "declared as n/a") or `absent`.
neuroschema owns the words and the item result shape, from 0.7.0 (`qualityState` and `qualityItemResult`, with vectors);
the sentence for each state, banner and reason is written once in `shared/contract/quality/copy.json`, as account copy is (ADR 0045).
`not_supported` is never shown as `not_processed`, `unknown` is never shown as absent or zero (ADR 0054),
and in-progress is not a public state (ADR 0134's amendment of 2026-11-26).
`stale` is a qualifier derived on read from a record's provenance (computed on an older dataset version or by an older checker), never a stored state;
"partial" is `measured` with coverage below N, not a state.
The words the website shows today for a skipped view, a refused check and an expired result map onto this vocabulary.

**5. Nothing is hidden and nothing is zero-filled.**
A page shows every declared element of the dataset's modalities in its state.
A panel without data keeps its full layout, grayed in place, with one banner that says the state once;
an element is marked on its own only when its state differs from the banner's.
This replaces "nothing shows nothing" in the website's quality components.

**6. Every aggregate carries its coverage.**
Every dataset-level number is shown with n of N applicable recordings,
so a dataset where half the recordings failed cannot show clean-looking summaries.
Readability by NEMAR's reader, naming its engine and version, is itself a metadata element, the successor of "importable in EEGLAB".
Each display name's definition says exactly what was measured or kept, so no label reads as a verdict on the data.

**7. A grayed element points to its fix, and a mirror says where the fix belongs.**
An `author`-fixable element carries its fix sentence and a documentation link.
A `not_computable` element names the element that blocks it, across axes: no electrode positions means no brain-component share.
On an OpenNeuro mirror the same cell says that the fix belongs upstream, since the depositor cannot edit the dataset on NEMAR (ADR 0111).
An `intrinsic` element carries no fix.

**8. The metadata axis is measured per recording and reported as k of n.**
A pure checker reads the git-tracked files of the version tag's commit with BIDS inheritance resolved and reads no data bytes,
so it runs for every dataset and every modality.
It counts each item per recording as `present`, `placeholder` or `absent`, and the dataset result is k of n recordings, never "any recording has it".
The item set is NEMAR's own: its first version is one item per category of the renewal proposal's table,
with HED moved to the annotation axis and "importable in EEGLAB" replaced by readability by NEMAR's reader,
and NEMAR changes it through reviewed pull requests to the inventory, a new item with its measured omission rate.
Ethical approval is two facts: the `EthicsApprovals` field, and a statement found in the README by pattern, labeled as pattern evidence.
For BIDS REQUIRED and RECOMMENDED keys the pinned validator's issue codes are the authority (P8);
the checker covers what the validator does not judge, such as `n/a` content and RECOMMENDED columns.
Records hold class words and counts, never values (no ages, no free text), and small cells are `withheld`.
The legacy rule of `bids_metadata_stats.m` stays reproducible as the named profile `eeg-bids-metadata-stats-2024`,
computed from the same per-recording facts, so the table's percentages can be regenerated;
it is never the model.

**9. The annotation axis is a ladder, and each rung is its own fact.**
C0: task recordings have events.
C1: event codes are described.
C2: HED is declared and present.
C3: the HED is valid, by validator code, with the validator and HED schema versions.
C4: how much is annotated.
C5: how rich the annotation is, described and never ranked.
C6, whether the annotation is right, is not built and never feeds a grade.
A dataset that uses HED without `HEDVersion` is `unknown` at C3, never valid, because the validator skips it.
A dataset without events by design is `not_applicable` at C0 to C5, never "missing HED".

**10. The signal axis is `dataQuality`, unchanged in meaning.**
neuroschema `dataQuality` stays the projection of the signalJourney record (ADR 0134, ADR 0137) and is documented as the signal axis.
Recordings of a datatype no recipe reads (MEG, iEEG, EMG, NIRS and motion today) are `not_supported`, not `not_processed`.
`direction` on `qualityMetric` and coverage on each dataset distribution join neuroschema in 0.8.0, an additive release.
Every signal result names the copy it describes (`profile`: the archive or the serving copy), and no comparison mixes the two.
The plugin manifest's next version declares each metric's axis, level, direction and interpretation (`descriptive`, `normed` or `criterion`);
a new plugin metric enters as `descriptive`, and only an ADR or the attainment Request for Comment (RFC) makes one `criterion`.
How additional metrics proposed by others enter an axis is decided by that RFC (decision 16).
A metric from a run outside NEMAR's pipeline is shown apart, if at all, and never enters a reference set or an attainment.

**11. Each axis has its own home, and none is a `datasets` column.**

| Artifact | Home |
|---|---|
| Signal results | neuroschema `dataQuality`, where ADR 0137 decisions 8 and 10 place them |
| Metadata completeness results | neuroschema `metadataQuality`, dataset and record level |
| Annotation results | neuroschema `annotationQuality`; C4 and C5 are recipe output in the derivatives store (ADR 0123), projected |
| Validator issue summary | neuroschema `conformance`: codes, severity and counts, with validator and BIDS schema versions, never paths or issue text |
| State words and item result shape | neuroschema `qualityState` and `qualityItemResult`, with vectors |
| Inventory and sentences | nemar-cli `shared/contract/quality/` |
| A later attainment rule | nemar-cli `shared/contract/`, one versioned pure function, derived and never stored |

The metadata, annotation (C0 to C3) and conformance documents are stored append-only in D1,
one per dataset version, namespace, checker version and input digest, each under a byte cap.
They are never `datasets` columns (ADR 0034), and never files in the dataset repository, where a recompute would commit to every repository (ADR 0020).
They are built into `metadata.json`'s extensions on read, and every axis document is served under the gate of ADR 0137 decision 7.

**12. Records are versioned and kept.**
Each record names the checker and its version, the item-set version, the dataset version and commit, the digest of its input,
the validator and schema versions it relied on, and when it ran.
A new checker version adds a record and rewrites none (P7).
A page shows the newest checker's record for the current dataset version, otherwise the newest earlier one with its stale note.

**13. Two older booleans retire, and proxies stay proxies.**
neuroschema `nemar.processed` and `nemar.hed_annotation`, which nothing in NEMAR writes or reads, are deprecated in neuroschema 0.7.0 and removed in the next minor release.
The catalog columns read from one exemplar sidecar (`has_hed`, `eeg_reference`, `power_line_frequency`, `electrode_system` and the others in `dataset-metadata-columns.ts`)
stay for search and are labeled as proxies;
a quality page never shows a proxy as a measurement.

**14. Dataset-level quality is on the dataset page, and file-level quality is in the signal viewer.**
The dataset page's Data quality tab is always rendered and holds the three axis panels and the precondition lines.
File-level quality is added minimally to the existing signal viewer, and no second viewer is built:
a SOURCE toolbar group (Signal or Activations),
badges on channel and component rows,
the component maps with their activity rings in the existing TOPO panel, with the component selection and back-projection interaction,
the run's bad segments shaded on every open,
and one quality clause on the status line that opens one small section.
No dataset content goes inside the viewer.
The Recording quality tab and its picker are retired once the viewer carries their views.
This replaces the placement in ADR 0137 decision 9's first sentence and in website ADR 0035's W6 addendum;
what decision 9 says about drawing (numbers from stored rows, the activation formula and its captions, colors, exports and budgets) stands.

**15. A comparison with the archive needs a named reference.**
A percentile, or "typical for the archive", is computed only against a named, frozen reference snapshot of public datasets of one modality and one recipe version,
of at least about 30 datasets, and only for a metric with a direction.
It is context, never a verdict, and none is built yet.

**16. Attainments come later, per axis, through an RFC.**
Per-axis attainments are decided by an RFC under ADR 0130, calibrated on catalog-wide results; until one is accepted, no badge is shown.
That RFC also decides what constitutes each attainment and how additional metrics proposed by others enter an axis;
NEMAR's own item set is not part of it and changes through reviewed pull requests (decision 8).
An attainment is not a grade (decision 2).
This ADR binds that RFC:

- an attainment's name is criterion-referenced and says what was met;
- it reads only `file_fact`, `validator` and `pipeline` evidence of `author`- or `curator`-fixable elements;
- a `placeholder` does not satisfy it unless BIDS defines `n/a` as the true answer;
- there is no signal attainment;
- "not graded", with its first reason, is shown when an element the rule reads is `not_processed`, `unknown`, `failed` or stale,
  when coverage is partial, when the modality has no calibrated rule, when the rule's version is newer than the record (until the recompute lands),
  or when the element is model-judged or curated;
- an unpublished, private or anonymous dataset shows no attainment on a public page (ADR 0065, ADR 0126); its owner sees it in their own view;
- an attainment is never removed silently: when a new version loses one, the page says since which version;
- on a mirror an attainment is shown as maintained upstream and is never addressed to the depositor.

Subject-level rollups of signal quality stay off public pages until a small-cell rule decides them.

## Consequences

- neuroschema gains two minor releases: 0.7.0 (the states, the item result, the three namespaces and the deprecations) and 0.8.0 (the signal members and the removals);
  nemar-cli vendors both, and the website copies the inventory and the sentences by digest.
- The website's quality components change from self-describing to inventory-driven;
  a dataset without a run shows three grayed panels with a banner instead of no tab.
- Metadata completeness becomes a measured, per-version fact for every public dataset and every modality,
  at the cost of a checker, a run per dataset version and one D1 table;
  the renewal proposal's table becomes a regenerated profile.
- Much of the archive shows `not_supported` on the signal axis until MEG and iEEG recipes exist; the page says so.
- Signal metrics favor data cleaned before deposit; showing no signal grade, and stating what each metric measured, is the guard.
  Open: a descriptor of the recording's declared preprocessing state (for example `SoftwareFilters`, or a rank below the channel count) shown beside the signal metrics;
  it needs an inventory element and a producer, and no phase builds it yet.
- Depositors get fix pointers, and a mirror's page says the fix belongs upstream.
- The Recording quality tab, its picker and its `#quality/...` deep links are retired and redirected to the viewer.
- Once metadata completeness ships, EEGDash is asked to read NEMAR's axis documents or to label its percentage as its own catalog completeness.
- No attainment, badge, percentile or reference snapshot is built by this ADR.

## Amendment 2026-11-28: how the metadata check is run (epic #2524 phase 1a.2)

This clarifies decisions 11 and 12 for the metadata axis; it changes neither.

- The checker runs in a central `nemarDatasets/.github` workflow (`run-metadata-quality`, authored in nemar-cli `.github/dataset-workflows/`), checked out of nemar-cli `main` and never from a ref the dispatch names, over the commit of the version's tag (ADR 0143), read as git data with nothing from the dataset executed.
  The Worker dispatches it with a one-shot callback token and stores what its result route accepts, append-only, in `dataset_quality_records`.
- The record carries, beside the closed `metadataQuality` document, the checker's facts the 0.7.0 schema has no member for (the recording tally, the reader it relied on, the legacy profile), counts and booleans only, and `tool_commit`, the nemar-cli commit the checker ran from; neither is projected.
- The result route takes a result within 80 minutes of its run's claim (the job's 65-minute timeout plus 15 for its posting tries; 60 and 30 plus 30 before phase 1a.3) and refuses a later one (`result_late`).
- Dispatch is gated by `METADATA_QUALITY_DISPATCH`, the owner's dark switch: absent from `backend/wrangler-sccn.toml` (a test refuses it there), set only after the workflow is deployed, and first exercised on `nm099999` alone.
  The triggers are a new version row, a Zarr conversion that brings the reader's facts for a commit already checked without them, and an administrator's catalog run, under a daily cap; there is no cron.
- The backoff after failed attempts is per version: it holds back a retry of the version that failed, never the check of a newer one, and an attempt for another version starts the count again.
  A new version that meets another version's run in flight, or the daily cap, is queued on the dataset, and the catalog run takes queued datasets first; with no cron, the next catalog run is when it runs.
  The queue is cleared by an attempt, or a stored record, of that version or a later one.
  An attempt that could not get the tag's commit (the tag is absent, or GitHub could not answer) is stamped with its word, so the catalog run moves past it.
- The projection shows the selected record or nothing: when the selected record (the newest checker's of the latest version that has records) fails the schema or the item checks on read, the namespace is left out and the page bundle is marked degraded; an earlier version's record never stands in for it.

## Amendment 2026-11-29: conformance and the archive tally (epic #2524 phase 1a.3)

This clarifies decisions 2, 11 and 12 for conformance and the archive page; it changes none.

- The same `run-metadata-quality` run lays out the tag's working tree (every git-tracked blob fetched while the read-only token is held, the `git-annex` branch best effort; checked out later with hooks and lazy fetching off) and runs the BIDS validator at the version the tool checkout's `validator-version.json` pins, without `--ignoreWarnings`.
  The dataset is data to the validator, never configuration or code: Deno runs outside the tree with no configuration, lockfile or package.json read, cached modules only, an empty environment, and read access to the tree, network access to the public S3 remote host and nothing else.
  Because Deno's read permission follows symlinks, every symlink of the tree except an annex link (its literal target, resolved lexically from its directory, inside the tree's `.git/annex/objects/`) is deleted before the validator runs, and the count is kept in the conformance facts.
  Errors on unreadable annexed content are set apart by the pull request check's own classifier, ported and held to its fixtures, and only counted beside the document; which files are annexed is read from git (symlinks into the annex at the commit), never from a file's content.
- The `conformance` record is the vendored 0.7.0 document: codes, sub-codes that match its pattern, severities, counts and versions, never a path or issue text; a sub-code of another shape is dropped and an out-of-shape code refuses the whole output.
  The closed schema has no failed state, so a validator stage that leaves no parseable output stores no conformance record: the metadata record's facts carry the word (`validator_failed` or `validator_output_unexpected`), and the validator stage never fails the run.
  A report is stored all or nothing, both records in one batch.
- A validator pin bump makes the catalog run re-check a dataset whose latest version's newest conformance record names another validator version, once per pin (the pin is kept only when the attempt's result is stored, so a failed or unreported attempt leaves the retry to the per-version backoff); that run adds a conformance record and is a duplicate for the metadata record.
- `GET /datasets/quality/metadata` tallies, per metadata element, the public datasets in each bucket of their selected record (the buckets add up to the public count), the legacy profile's true and null counts and the conformance passing and failing counts, with the checker, item-set and validator version spreads; counts only (decision 2).
  The archive is the quality gate's datasets without the reserved fixture band and the `xx` prefix.

## Alternatives considered

- **One score or completeness percentage:** hides which fact is missing, rewards the cheapest fix, and is undefined for unsupported modalities and mirrors.
- **One medal by the weakest axis, the legacy gold, silver and bronze:** simple to read, but it is one number in three colors;
  it needs a signal threshold, which grades intrinsic properties and populations;
  it is undefined for a large part of the archive;
  and an unprocessed axis either blocks the medal or is silently ignored.
- **Metadata completeness inside `dataQuality`:** a different source of truth, producer, version and recompute trigger, and `dataQuality` is a projection of the signalJourney record.
- **One `quality` namespace with an `axis` member:** the axes have different inputs, versions and recompute triggers, and neuroschema's extension model is one manager per namespace.
- **`bids_metadata_stats.m` as the definition:** any-recording and first-recording rules and presence only; kept as a named profile.
- **Results stored in the dataset repository:** every recompute would commit to every repository.
- **Hiding elements without data:** the behavior this ADR exists to end.
- **Keeping the Recording quality tab:** a second picker and a second place for one recording's views.

## Receipts

- Epic #2524; phase issues #2525 to #2530, nemarOrg/website#625 to #631, nemarOrg/neuroschema#41 and #42, nemarOrg/nemar-process#117.
- ADRs 0005, 0020, 0026, 0032, 0034, 0045, 0054, 0064, 0065, 0108, 0111, 0123, 0126, 0130, 0134, 0136 and 0137; website ADRs 0007 and 0035; the website's `.rules/ui-data-display.md`.
- `.context/research-bids-quality-guidelines.md` and its `.json`; `shared/contract/data-quality.ts`; `shared/submission-minimums.ts`; `backend/src/services/dataset-metadata-columns.ts`.
- neuroschema 0.6.1: `dataQuality`, `qualityMetric` and the `nemar` extension; nemar-process `common/io.py`.
- sccn/EEG-BIDS `bids_metadata_stats.m`; "Tools for importing and evaluating BIDS-EEG formatted data" (2021); the 13-row metadata table of NEMAR's renewal grant proposal.
- sccn/NEMAR-pipeline (`eeg_nemar_dataqual.m`, `nemar_dataqual.m`, `HED/summary/`), which holds no badge rule.
