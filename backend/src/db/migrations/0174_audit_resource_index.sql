-- An index on the audit log by the resource a row is about (#2086).
--
-- The administrator's compute-access reads put each account's newest decision on its row: a correlated
-- subquery over `audit_log` for `resource_type = 'user'`, `resource_id` the account id as text, the highest
-- `id` first. `audit_log` was indexed on `action`, `user_id` and `timestamp` only, so with the planner's
-- statistics that subquery scanned the whole log once per account on the page. Measured on a scratch
-- database (3,000 open requests, 5,000 decision rows, 20,000 other rows, after ANALYZE, no production data):
-- a 200-row page went from a full scan per row to an index search per row.
--
-- `id` is the third column so "the newest row for this resource" is read from the end of the index
-- without a sort. IF NOT EXISTS so a replay is harmless; an index changes no row and fires no trigger.

CREATE INDEX IF NOT EXISTS idx_audit_resource ON audit_log(resource_type, resource_id, id);
