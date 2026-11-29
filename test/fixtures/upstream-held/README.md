# Public-upstream fixtures: screened commits

Real GitHub answers for three queued conversions,
used by the public-upstream acknowledgment of recording findings (ADR 0086, amendment of 2026-11-28; `shared/upstream-held.ts`).
They were fetched on 2026-11-29 (UTC) from the public `nemarDatasets` repositories, at the commit each identifier screen read, and stored as fetched.

- `<id>-tree-<commit>.json`: the recursive tree listing (`GET /repos/nemarDatasets/<id>/git/trees/<commit>?recursive=1`), the API's own answer.
- `<id>-blobs-<commit>.json`: the text of each blob the rule reads (the git-annex pointers of the files a finding could come from), from GitHub's GraphQL API (`object(expression: "<commit>:<path>") { ... on Blob { text byteSize isBinary } }`), keyed by path.
- `<id>-dataset_description-<commit>.json`: the dataset's `dataset_description.json` at that commit.

The cases:

- **nm000807** (commit `88fd47fc`) converts Zenodo record 1419151.
  Its screen found NIRx header dates inside its one archive, `sourcedata/zenodo_1419151/RemainingDataPatientF.zip`, whose annex key gives Zenodo's size: every file the finding could come from is upstream.
- **nm000646** (commit `4eb878be`) converts figshare article 29979727 v1.
  Its screen found SNIRF measurement dates; the `sourcedata/figshare_29979727/` copies are figshare's files, the converted `sub-*/nirs/*_nirs.snirf` recordings are not.
- **nm000703** (commit `ff9c0029`) converts the OSF project `kwhde`; only the pointer of its archive is kept, matched by SHA-256 against OSF's own checksum.

The registries' answers for the same releases are in `../license-lineage/` (93 to 106).
