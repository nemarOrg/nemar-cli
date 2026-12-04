# Owner items for epic #2731

## Q1. The hourly backup must skip the mirror before the migration reaches production

Why: `nemarOrg/nemar-db-backup` (`scripts/lib.sh`, read 2026-12-03) backs up the rows of every table except `sqlite_%`, `_cf_%` and `datasets_fts%`, and captures the schema of every object except the four `datasets_fts_*` shadow tables.
With the mirror's migration applied:

- `mesh_label_fts` (an FTS5 virtual table) would be enumerated as a data table, and `wrangler d1 export --table` refuses virtual tables, so the job would die at "export failed";
- its shadow tables' `CREATE` statements would be captured too, and the verify step's schema load would fail ("table already exists") after `CREATE VIRTUAL TABLE` recreated them;
- the rows themselves (about 31,000 descriptors and 267,000 terms per generation, two generations during a swap) would add roughly 35 to 70 MB to `data.sql`, which is already 43.5 MB toward GitHub's 100 MB file limit.

The mirror is derived data that the next sync rebuilds from NLM, and the code treats a restored database with no mirror rows as an empty mirror (it reloads), so the backup should keep the mirror's schema and skip all of its rows.

Drafted change to `scripts/lib.sh` (not applied; this epic does not touch that repository):

```sh
DATA_TABLE_FILTER="type='table' \
  AND name NOT LIKE 'sqlite_%' \
  AND name NOT LIKE '_cf_%' \
  AND name NOT LIKE 'datasets_fts%' \
  AND name NOT LIKE 'mesh\_%' ESCAPE '\'"

SCHEMA_OBJECT_FILTER="sql IS NOT NULL \
  AND name NOT LIKE 'sqlite_%' \
  AND name NOT LIKE '_cf_%' \
  AND name NOT IN ('datasets_fts_data','datasets_fts_idx','datasets_fts_docsize','datasets_fts_config') \
  AND name NOT IN ('mesh_label_fts_data','mesh_label_fts_idx','mesh_label_fts_content','mesh_label_fts_docsize','mesh_label_fts_config')"
```

plus a comment line naming the mirror tables as derived (rebuilt by `nemar admin mesh sync` or the daily cron after a restore).
Order: this lands, and one backup run is green, before the release that carries the mirror's migration is promoted to `main`.
Staging (`dev`) is not backed up, so merging the epic into `dev` does not wait on it.

## Q3. Verify the trigram tokenizer on remote D1 before the epic merges into `dev`

Result, 2026-12-04 (run by the program lead with the owner's approval): on the throwaway D1 `mesh-trigram-probe`, the `CREATE VIRTUAL TABLE ... tokenize = 'trigram'` and the insert succeeded, and `SELECT rowid FROM t WHERE t MATCH 'encephalog'` returned exactly `[{"rowid":1}]`. The probe database is deleted (`d1 list` shows none). Remote D1 supports the tokenizer; migration 0180 stands.

Why it gates the merge: migration `0180_mesh_mirror.sql` creates `mesh_label_fts USING fts5(label_norm, tokenize = 'trigram')`.
Miniflare (workerd) accepts that tokenizer; remote D1 has not been tried.
`deploy-backend.yml` runs `wrangler d1 migrations apply nemar-db-dev --remote` before the dev Worker deploy, so if remote D1 refuses the tokenizer, the first push to `dev` after this merge fails there, and so does every later push to `dev`, for every epic, until 0180 is edited.

The probe uses a throwaway database, never `nemar-db` or `nemar-db-dev`.
Run from the nemar-cli checkout's `backend/` directory (where cfman finds the account):

```sh
bunx cfman wrangler --account sccn d1 create mesh-trigram-probe
bunx cfman wrangler --account sccn d1 execute mesh-trigram-probe --remote --command "CREATE VIRTUAL TABLE t USING fts5(x, tokenize = 'trigram'); INSERT INTO t(x) VALUES ('electroencephalography');"
bunx cfman wrangler --account sccn d1 execute mesh-trigram-probe --remote --json --command "SELECT rowid FROM t WHERE t MATCH 'encephalog';"
bunx cfman wrangler --account sccn d1 delete mesh-trigram-probe
```

(`d1 delete` asks for confirmation; answer `y`.)

Expected when D1 supports it:

- the second command reports success (two queries executed, no error);
- the third prints JSON whose `results` holds exactly one row, `[{"rowid": 1}]` (the substring `encephalog` is found inside `electroencephalography`, which is the contains matching the mirror relies on).

What a refusal looks like:

- the second command fails on the `CREATE VIRTUAL TABLE` with an error naming the tokenizer, such as `no such tokenizer: trigram` (`SQLITE_ERROR`, often shown with a `[code: 7500]` suffix), and the third then fails with `no such table: t`; or
- the third returns an empty `results` array, which means the tokenizer exists but does not match substrings.

On a refusal, do not merge #2807: the lead edits the still-unapplied migration 0180 to drop the FTS5 table and answer `contains` with an `instr` scan over the 31,110 labels, in a fix PR into the epic branch, and the probe is not needed again.
Either way, delete the probe database (the fourth command).

## Q2. docs.nemar.org page for the public lookup

The public route (`GET /mesh/lookup/descriptor`, `GET /mesh`) is documented in `/openapi.json` by this epic.
A human page (what it is, NLM compatibility, the acknowledgment, rate limits, freshness) belongs in `nemarOrg/docs`, outside this epic's workspace.
Recommended: a short section on the API reference page, written after the release, from the OpenAPI entries.
Tracked in nemarOrg/docs#162 (the public lookup, `nemar admin mesh`, `--mesh-alerts`, the cron and the alert).

## Q4. Re-enriching datasets stripped during the 2026-12-03 outage

Out of this epic's scope by the program lead's ruling; filed as #2812 with read-only steps to find the affected datasets. The owner said yes on 2026-12-04; the lead places it in a later patch milestone.

## After release (production steps, the owner's)

1. Confirm Q1 landed and a backup ran green.
2. The first sync runs by itself at the first 05:20 UTC cron after deploy; to run it at once: `nemar admin mesh sync`, then `nemar admin mesh status` (expect MeSH 2026, 31,110 descriptors, about 267,000 terms, freshness `current`).
3. NLM had not published `desc2027.gz` on 2026-12-03; when it appears, the next 30-day check loads it, and `nemar admin mesh sync --force` loads it at once.
