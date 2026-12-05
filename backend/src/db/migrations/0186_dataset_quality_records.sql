-- The quality records of a dataset version (ADR 0146 decisions 11 and 12, epic #2524 phase 1a.2).
--
-- WHAT THIS IS FOR. The central `run-metadata-quality` workflow runs NEMAR's metadata completeness checker
-- over the commit of one version's tag and posts back a neuroschema 0.7.0 `metadataQuality` document at
-- `level: dataset` (and, from phase 1a.3, a `conformance` document from the same run). The Worker checks
-- each document (the vendored schema, the item checks, the identity it was dispatched for, the inventory's
-- item ids) and keeps it here. `/<id>/metadata.json` and the page bundle build `extensions.metadataQuality`
-- from these rows on read, under the gate of ADR 0137 decision 7: the newest checker's record of the
-- current dataset version, else of the newest earlier version that has one. Whether a record is stale is
-- derived by readers from its provenance and never stored.
--
-- WHY A TABLE AND NOT A `datasets` COLUMN. ADR 0034 keeps `datasets` under a column budget and ADR 0146
-- decision 11 gives each axis its own home: a record per dataset version, namespace, checker version and
-- input digest, which a column cannot hold.
--
-- APPEND-ONLY. A row is inserted once and never updated; a recompute on the same input is a duplicate of
-- the key and adds nothing, and a new checker version or a new input (the reader's facts arriving after the
-- first run) adds a row. Only the deletion of a dataset removes its rows (services/deletion.ts, in its
-- batch); backend/test/metadata-quality-append-only.test.ts holds every other statement to that.
--
-- `document` is the namespace's document exactly as stored and served (at most 65,536 characters, an
-- object). `facts` is what the checker computed beside the document that the closed 0.7.0 schema has no
-- member for (the recording tally, the reader it relied on, the legacy profile `eeg-bids-metadata-stats-2024`),
-- counts and booleans only, for the archive tally and the reader hook; null for a namespace without them.
-- `tool_commit` is the nemar-cli commit the workflow ran the checker from.
--
-- NO FOREIGN KEY. Deleting a dataset deletes its rows in the deletion's batch. No column names a person,
-- holds a credential, a path or a value read from a dataset file.
--
-- Every CHECK is named, every term is TRUE or FALSE and never NULL, and every GLOB is at most 50 characters
-- (D1 refuses longer), as 0117 requires.

CREATE TABLE dataset_quality_records (
  id INTEGER PRIMARY KEY,
  dataset_id TEXT NOT NULL CONSTRAINT dataset_quality_records_dataset CHECK (
    length(dataset_id) = 8 AND substr(dataset_id, 1, 2) NOT GLOB '*[^a-z]*'
    AND substr(dataset_id, 3) NOT GLOB '*[^0-9]*'),
  dataset_version TEXT NOT NULL CONSTRAINT dataset_quality_records_version CHECK (
    length(dataset_version) BETWEEN 5 AND 32 AND dataset_version NOT GLOB '*[^0-9.]*'),
  namespace TEXT NOT NULL CONSTRAINT dataset_quality_records_namespace CHECK (
    namespace IN ('metadataQuality', 'conformance', 'annotationQuality')),
  checker_name TEXT NOT NULL CONSTRAINT dataset_quality_records_checker CHECK (
    length(checker_name) BETWEEN 1 AND 64 AND checker_name NOT GLOB '*[^a-z0-9-]*'),
  checker_version TEXT NOT NULL CONSTRAINT dataset_quality_records_checker_version CHECK (
    length(checker_version) BETWEEN 5 AND 32 AND checker_version NOT GLOB '*[^0-9.]*'),
  source_commit TEXT NOT NULL CONSTRAINT dataset_quality_records_commit CHECK (
    length(source_commit) = 40 AND source_commit NOT GLOB '*[^0-9a-f]*'),
  tool_commit TEXT NOT NULL CONSTRAINT dataset_quality_records_tool CHECK (
    length(tool_commit) = 40 AND tool_commit NOT GLOB '*[^0-9a-f]*'),
  input_sha256 TEXT NOT NULL CONSTRAINT dataset_quality_records_input CHECK (
    length(input_sha256) = 64 AND input_sha256 NOT GLOB '*[^0-9a-f]*'),
  document TEXT NOT NULL CONSTRAINT dataset_quality_records_document CHECK (
    length(document) BETWEEN 2 AND 65536 AND substr(document, 1, 1) = '{'),
  facts TEXT CONSTRAINT dataset_quality_records_facts CHECK (
    facts IS NULL OR (length(facts) BETWEEN 2 AND 16384 AND substr(facts, 1, 1) = '{')),
  computed_at TEXT NOT NULL CONSTRAINT dataset_quality_records_computed CHECK (
    length(computed_at) BETWEEN 20 AND 30 AND computed_at GLOB '[0-9][0-9][0-9][0-9]-*Z'),
  stored_at TEXT NOT NULL DEFAULT (datetime('now')),
  CONSTRAINT dataset_quality_records_key
    UNIQUE (dataset_id, dataset_version, namespace, checker_version, input_sha256)
);

-- A dataset's records by namespace and version (the projection's read, the hooks and deletion).
CREATE INDEX dataset_quality_records_read
  ON dataset_quality_records (dataset_id, namespace, dataset_version);
