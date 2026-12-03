-- The entry's own exit code of a failed job (nemar-cli #2065; ADR 0118, amendment of 2026-12-02).
--
-- WHAT THIS IS FOR. The launcher ends any non-zero exit of the entry as `runtime_error` / `entry_failed` and
-- writes the entry's own number into `result.json` as `entry_exit_code`. The Worker already reads that file and
-- trusts it under ADR 0118 decision 7 (this job's id, an exit number that agrees with the one Tapis or the
-- runner reports, and a provenance whose launch specification digest is the one NEMAR stored). This column
-- keeps the number, so the pipeline stamp sync can tell a recipe's declared "nothing to process" exits
-- (`nemar-floor` and `nemar-ica`: 3 and 7) from a failure, and end the stamp `nothing_to_process` instead of
-- retrying the dataset.
--
-- WRITTEN ONLY FROM A TRUSTED result.json, by the terminal transition of a failed job (Tapis and runner paths
-- alike). NULL for every row that exists when this lands, for every job that did not fail, and for every
-- failed job whose `result.json` was absent, unreadable or untrusted. Never written from `tapisjob.out` or any
-- other job output.
--
-- ADDITIVE AND NULLABLE. No row is rewritten and no index changes. The CHECK is named, and every term is TRUE or
-- FALSE and never NULL, as 0117 requires; the range is the launcher contract's (-255..255,
-- `shared/contract/compute-launch.schema.json`).

ALTER TABLE compute_jobs ADD COLUMN entry_exit_code INTEGER
  CONSTRAINT compute_jobs_entry_exit_code CHECK (
    entry_exit_code IS NULL
    OR (typeof(entry_exit_code) = 'integer' AND entry_exit_code BETWEEN -255 AND 255));
