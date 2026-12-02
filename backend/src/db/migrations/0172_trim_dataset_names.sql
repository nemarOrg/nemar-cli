-- Trim the stored dataset names (#1479).
--
-- `on004256` is stored as " Encoding of Sound Source Elevation in Human Cortex", with a leading space, so
-- `GET /datasets?sort=name` puts it ahead of "142 by Biosemi" and every other title. The code that writes
-- `datasets.name` now trims it (the upload, import and exemplar schemas, and `writeDatasetCatalogFields`);
-- this backfills the rows written before that.
--
-- SQLite's one-argument trim() strips spaces only, so the character set is spelled out: space, tab, line
-- feed and carriage return (`char(9, 10, 13)`), the same set JavaScript's String.prototype.trim() strips for
-- the whitespace a title can realistically carry. The WHERE keeps the statement from touching a row that is
-- already clean, so a row it does not change keeps its `updated_at` and does not fire the FTS and
-- embedding-dirty triggers (`datasets_fts_au`, `datasets_embed_dirty_au`) for a row that needs nothing.
-- A row it does change is re-indexed and re-embedded under its trimmed name, which is the point.
-- A name of whitespace alone would trim to the empty string, which the NOT NULL column accepts; the
-- schemas that wrote names required a character, so none is expected, and an empty name is not worse than a
-- blank one.
--
-- Applying this migration UPDATEs production rows when the owner releases it. It is idempotent.

UPDATE datasets
SET name = trim(name, ' ' || char(9, 10, 13))
WHERE name != trim(name, ' ' || char(9, 10, 13));
