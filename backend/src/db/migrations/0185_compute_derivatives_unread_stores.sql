-- How many stores a partial derivative's run did not read (ADR 0123, amendment 2026-12-04; nemar-cli #2861).
--
-- WHAT THIS IS FOR. A Zarr run that could not read some stores in scope states them in its record, and from
-- the version 3 input digest (`nemar.input-digest.v3`) on, those stores are rows of the digest, so the run is
-- keyed instead of discarded. Such a derivative is PARTIAL: it lacks those stores. `unread_stores` says how
-- many, so the row, `derivative.json` (`Partial`) and the administrator's commands say it without reading the
-- record; which stores and why stay in the recipe's record (`stores_unread_rows`).
--
-- NULL is a derivative that lacks no store: every row that exists when this lands (a version 2 record with an
-- unread store was never keyed), every BIDS row, and every version 3 run that read every store. A count is at
-- least 1 and only on the Zarr input. The count is fixed by the key (the unread rows are in the input digest),
-- so a restored key keeps it.
--
-- ADDITIVE AND NULLABLE. No row is rewritten and no key changes. Every CHECK is named, as 0117 requires.

ALTER TABLE compute_derivatives ADD COLUMN unread_stores INTEGER
  CONSTRAINT compute_derivatives_unread_stores CHECK (
    unread_stores IS NULL OR (input = 'zarr' AND typeof(unread_stores) = 'integer' AND unread_stores >= 1));
