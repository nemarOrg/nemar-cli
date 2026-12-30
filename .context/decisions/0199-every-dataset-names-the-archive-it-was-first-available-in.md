# ADR 0199: Every dataset names the archive it was first available in

**Status:** proposed
**Date:** 2026-12-30
**Owner:** Seyed Yahya Shirazi

*Number 0198 is taken by pull request #3396.*

## Context

`datasets.source` had four values (`openneuro`, `nemar`, `gin`, `other`) and only the importer and the exemplar route wrote it.
On 2026-12-30, 977 of the 1600 public datasets had none, so the `source` filter found OpenNeuro mirrors and nothing else.
Depositors do say where the data come from: a redistribution attests its upstream source (ADR 0024), as free text.
About a dozen places read `source = 'openneuro'` as "a mirror NEMAR imported": the submission gate, the publication review, the storage check before publication, the importer's list of what it holds, the re-pull.

## Decision

**`source` names the archive where a dataset was first available and `source_id` holds its address there; one rule derives both from what the depositor declared, at upload and again before publication, and the column is never left empty.**

1. **Names.** An open archive with at least 8 public datasets on 2026-12-30 has a name: `zenodo`, `figshare`, `dataverse`, `osf`, `dryad`, `mendeley`, `physionet`, `bnci_horizon_2020`, `gin`, `scidb`, `huggingface`, `pennsieve`, `github`, `dandi`, `synapse`.
   Software that many institutions run (Dataverse, figshare) is one name, whoever hosts it.
   Everything else is `other`: IEEE DataPort, GigaDB, PsychArchives, the archives of one university or unit, storage links, project pages.
2. **`openneuro`** still means a mirror NEMAR imported, and only the importer writes it.
   A deposit that declares OpenNeuro is `other`, with the OpenNeuro address in `source_id`.
3. **`nemar`** means first published on NEMAR. **`unknown`** means nobody could tell. NULL means nothing was recorded, which no upload leaves any more.
4. **The rule** is `shared/dataset-origin.ts`: the attested upstream source, then `SourceDatasets` of `dataset_description.json`, then `nemar` for an owner's deposit, then `unknown`.
   An article is not an origin. The first archive named decides.
5. **No upload is refused** for lacking an origin. The attestation is optional on the wire (ADR 0024), so a refusal would break older command lines and scripts. The command line asks for the address instead, and takes "unknown".
6. **The backfill** (migration 0216) fills NULL only. A later correction is a new migration.

## Consequences

- The `source` filter and its counts cover the whole catalog.
- A new upload records what its depositor declared. When that is a copy (a Zenodo record of a Dryad dataset), the copy is recorded until someone corrects it; the backfill corrected ten of these.
- `source_id` of a deposit is a DOI or a URL, several joined by "; ". The list's text search therefore reads it only when it has no slash, which keeps finding `ds005342`.
- A new archive needs a value in `datasetSourceSchema` and a line in the rule.
- `metadata.json` on data.nemar.org is unchanged: it says `nemar`, and its schema (neuroschema 0.6.2) allows four values.

## Alternatives considered

- **Every archive by its own name.** 30 or more values, most with one or two datasets: a filter nobody can read.
- **`openneuro` for deposits that declare it.** It would lift the submission gate and the storage check for them.
- **Refuse an upload without an origin.** It breaks every released command line for a field that a publication review can still complete.
- **Fill production with an admin command.** A migration is reviewed with the code, applied once by the release, and tested on the recorded catalog.

## Receipts

- Issue #3339; `backend/test/dataset-origins-migration.test.ts` and `backend/test/dataset-origin.test.ts`.
- ADR 0024 (attestation), ADR 0005 (facets).
