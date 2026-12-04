-- Local mirror of NLM's Medical Subject Headings (MeSH) descriptors.
--
-- Every table here is DERIVED from NLM's yearly descriptor file
-- (desc<year>.gz) and can be rebuilt from it by a sync; nothing in them is
-- authored by NEMAR.
--
-- Rows are keyed by `generation`, one per loaded file. A generation is
-- written while `loading` and served only once it is complete, checked
-- against plausibility floors and flipped to `active`, so a half-loaded
-- release is never served; the release it replaces becomes `retired` and its
-- rows are purged afterwards. The two partial unique indexes allow at most
-- one `active` and one `loading` release at any time.
--
-- `mesh_label_fts` is a content-storing FTS5 table over the normalized
-- preferred labels whose rowid is `mesh_descriptors.id`. AUTOINCREMENT keeps a
-- purged descriptor's id from ever being reused, so a stale index row can
-- never shadow a new descriptor.
--
-- `mesh_sync_state` holds a single row (id = 1). A restored database may lack
-- it, so every write to it is an upsert on id = 1 and a missing row reads as
-- all-null. Its `refused_*` columns fingerprint a file whose load was refused,
-- so the sync does not reload that file every day.
--
-- ! BACKUP: the hourly backup must skip the rows of mesh_releases,
--   mesh_descriptors, mesh_terms, mesh_label_fts and mesh_sync_state, and the
--   FTS5 shadow tables mesh_label_fts_data, mesh_label_fts_idx,
--   mesh_label_fts_content, mesh_label_fts_docsize and mesh_label_fts_config.
--   They are derived data, rebuildable by a sync, and a virtual table breaks
--   `wrangler d1 export` (see 0031_datasets_fts.sql).

CREATE TABLE mesh_releases (
  generation INTEGER PRIMARY KEY,
  mesh_year INTEGER NOT NULL,
  source_url TEXT NOT NULL,
  source_last_modified TEXT,
  source_etag TEXT,
  state TEXT NOT NULL CHECK (state IN ('loading', 'active', 'retired', 'abandoned')),
  cursor INTEGER NOT NULL DEFAULT 0,
  descriptor_count INTEGER NOT NULL DEFAULT 0,
  term_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  activated_at TEXT,
  ended_at TEXT,
  purged_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX mesh_releases_one_active ON mesh_releases (state) WHERE state = 'active';
CREATE UNIQUE INDEX mesh_releases_one_loading ON mesh_releases (state) WHERE state = 'loading';

CREATE TABLE mesh_descriptors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  generation INTEGER NOT NULL,
  ui TEXT NOT NULL,
  label TEXT NOT NULL,
  label_norm TEXT NOT NULL,
  UNIQUE (generation, ui)
);
CREATE INDEX mesh_descriptors_label_norm ON mesh_descriptors (generation, label_norm);

-- Entry terms (the preferred label among them), normalized in TypeScript.
CREATE TABLE mesh_terms (
  generation INTEGER NOT NULL,
  term_norm TEXT NOT NULL,
  ui TEXT NOT NULL,
  term TEXT NOT NULL,
  PRIMARY KEY (generation, term_norm, ui)
) WITHOUT ROWID;

CREATE VIRTUAL TABLE mesh_label_fts USING fts5(label_norm, tokenize = 'trigram');

CREATE TABLE mesh_sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_check_at TEXT,
  last_check_ok_at TEXT,
  last_check_error TEXT,
  newest_seen_year INTEGER,
  newest_seen_last_modified TEXT,
  newest_seen_etag TEXT,
  newest_seen_at TEXT,
  refused_year INTEGER,
  refused_last_modified TEXT,
  refused_etag TEXT,
  refused_reason TEXT,
  refused_at TEXT,
  updated_at TEXT
);
INSERT INTO mesh_sync_state (id) VALUES (1);
