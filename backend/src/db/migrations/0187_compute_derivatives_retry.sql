-- When a copying derivative began to be refused, and by what (ADR 0148 decision 9, amended 2026-12-05).
--
-- WHAT THIS IS FOR. The store's pass now runs every minute, and a row's `attempts` were counted in turns: a
-- few minutes of an endpoint's errors would have used up five turns of every copying row and ended them all
-- `failed`. The rule now separates a refusal that may be the endpoint's or the key pair's (it stops the pass
-- and fails no row) from one that is the object's own (it counts a turn, and fails the row only after five
-- turns over 24 hours with another row stored since). Both need to know since when the row has been refused.
--
-- `retry_since` is when the current run of refusals began, in the form `datetime('now')` writes; NULL for a
-- row that is not being refused. A copied object sets it back to NULL, and so does a restored key.
-- `retry_cause` is the fixed word of the last refusal (`network`, `http_<status>`, `threw`,
-- `target_missing`), never a key, a path or a message.
--
-- ADDITIVE AND NULLABLE. No key changes. The one rewrite: a row still copying starts from no failed turn,
-- because its turns were counted under the old rule, where a turn could be a minute.

ALTER TABLE compute_derivatives ADD COLUMN retry_since TEXT;
ALTER TABLE compute_derivatives ADD COLUMN retry_cause TEXT;

UPDATE compute_derivatives SET attempts = 0 WHERE state = 'copying';
