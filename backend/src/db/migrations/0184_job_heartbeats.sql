-- The heartbeat ledger (epic #2804, #2776; the ADR "Every scheduled job reports to one heartbeat ledger").
--
-- WHAT THIS IS FOR. Every scheduled job (a Worker cron sub-job, a GitHub scheduled workflow, a host
-- crontab line) has at most one row in `job_heartbeats` saying when it last ran, how that run ended, and
-- when it last succeeded. It is LIVENESS, not health: a job's own verdicts stay in its own section. A job
-- that never settles writes nothing and, read against its registry entry
-- (`backend/src/services/heartbeat-registry.ts`), becomes late.
--
-- job_heartbeats, one row per job id (the registry's id):
--   source               `worker`, `github` or `host`: where the run was seen.
--   first_seen_at        when the ledger first recorded the job; the lateness rule's start when the job
--                        has never succeeded.
--   last_started_at,
--   last_finished_at     the last recorded run.
--   last_outcome         `ok`, `failed`, `cancelled`, `timed_out` or `disabled`; NULL only before a
--                        first outcome is known. Every outcome but `ok` counts as a failure.
--   last_ok_at           the end of the last `ok` run; kept through failures.
--   last_failed_at       the end of the last run that was not `ok`; kept through successes.
--   consecutive_failures runs since the last `ok`; 0 after an `ok`.
--   last_error           the error class name (or a fixed word) of the last run that was not `ok`, at most
--                        64 characters of `[A-Za-z0-9_.:-]`, NEVER an error message; kept, like
--                        last_failed_at, through later successes.
--   last_run_url         an `https://` link to the last run (a GitHub run page), or NULL.
--   last_d1_calls,
--   last_d1_statements   the D1 calls and statements the last Worker run spent (a batch is one call and
--                        its length in statements); NULL for a run D1 was not counted in.
--   updated_at           the last write.
--
-- scheduled_tick_runs, one row per Worker cron invocation, written at its start and completed when every
-- job it started has settled: `finished_at`, `jobs`, `jobs_failed` and the invocation's D1 totals stay
-- NULL until then, so a row left unfinished is a tick whose jobs never all settled. Pruned after 14 days
-- by the daily check (about 700 rows).
--
-- credential_states, one row per credential label: its last probed state and expiry, from the Worker
-- (`worker`), a CI job (`ci`) or a host (`host`). A label, a fixed word and dates: never the secret.
--
-- Times are in the form `datetime()` writes (`YYYY-MM-DD HH:MM:SS`, UTC), so comparing two as text
-- compares them as times. Every CHECK is named, a numeric column is checked with
-- `typeof(...) = 'integer'`, every term is TRUE or FALSE and never NULL, and every GLOB is at most 50
-- characters (D1 refuses longer). No person, no path, no message: ids, fixed words, counts and dates.

CREATE TABLE job_heartbeats (
  job_id TEXT PRIMARY KEY NOT NULL CONSTRAINT job_heartbeats_id CHECK (
    length(job_id) BETWEEN 1 AND 64 AND job_id NOT GLOB '*[^a-z0-9-]*'),
  source TEXT NOT NULL CONSTRAINT job_heartbeats_source CHECK (
    source IN ('worker', 'github', 'host')),
  first_seen_at TEXT NOT NULL CONSTRAINT job_heartbeats_first_seen CHECK (
    datetime(first_seen_at) IS first_seen_at),
  last_started_at TEXT CONSTRAINT job_heartbeats_started CHECK (
    last_started_at IS NULL OR datetime(last_started_at) IS last_started_at),
  last_finished_at TEXT CONSTRAINT job_heartbeats_finished CHECK (
    last_finished_at IS NULL OR datetime(last_finished_at) IS last_finished_at),
  last_outcome TEXT CONSTRAINT job_heartbeats_outcome CHECK (
    last_outcome IS NULL OR last_outcome IN ('ok', 'failed', 'cancelled', 'timed_out', 'disabled')),
  last_ok_at TEXT CONSTRAINT job_heartbeats_ok_at CHECK (
    last_ok_at IS NULL OR datetime(last_ok_at) IS last_ok_at),
  last_failed_at TEXT CONSTRAINT job_heartbeats_failed_at CHECK (
    last_failed_at IS NULL OR datetime(last_failed_at) IS last_failed_at),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CONSTRAINT job_heartbeats_failures CHECK (
    typeof(consecutive_failures) = 'integer' AND consecutive_failures >= 0),
  last_error TEXT CONSTRAINT job_heartbeats_error CHECK (
    last_error IS NULL OR (length(last_error) BETWEEN 1 AND 64
      AND last_error NOT GLOB '*[^A-Za-z0-9_.:-]*')),
  last_run_url TEXT CONSTRAINT job_heartbeats_run_url CHECK (
    last_run_url IS NULL OR (length(last_run_url) BETWEEN 9 AND 512
      AND substr(last_run_url, 1, 8) = 'https://')),
  last_d1_calls INTEGER CONSTRAINT job_heartbeats_d1_calls CHECK (
    last_d1_calls IS NULL OR (typeof(last_d1_calls) = 'integer' AND last_d1_calls >= 0)),
  last_d1_statements INTEGER CONSTRAINT job_heartbeats_d1_statements CHECK (
    last_d1_statements IS NULL
    OR (typeof(last_d1_statements) = 'integer' AND last_d1_statements >= 0)),
  updated_at TEXT NOT NULL CONSTRAINT job_heartbeats_updated CHECK (
    datetime(updated_at) IS updated_at)
);

CREATE TABLE scheduled_tick_runs (
  id INTEGER PRIMARY KEY,
  -- The trigger's cron expression as Cloudflare hands it to the handler.
  cron TEXT NOT NULL CONSTRAINT scheduled_tick_runs_cron CHECK (
    length(cron) BETWEEN 1 AND 64 AND cron NOT GLOB '*[^0-9A-Za-z */,#?-]*'),
  started_at TEXT NOT NULL CONSTRAINT scheduled_tick_runs_started CHECK (
    datetime(started_at) IS started_at),
  finished_at TEXT CONSTRAINT scheduled_tick_runs_finished CHECK (
    finished_at IS NULL OR datetime(finished_at) IS finished_at),
  jobs INTEGER CONSTRAINT scheduled_tick_runs_jobs CHECK (
    jobs IS NULL OR (typeof(jobs) = 'integer' AND jobs >= 0)),
  jobs_failed INTEGER CONSTRAINT scheduled_tick_runs_jobs_failed CHECK (
    jobs_failed IS NULL OR (typeof(jobs_failed) = 'integer' AND jobs_failed >= 0)),
  d1_calls INTEGER CONSTRAINT scheduled_tick_runs_d1_calls CHECK (
    d1_calls IS NULL OR (typeof(d1_calls) = 'integer' AND d1_calls >= 0)),
  d1_statements INTEGER CONSTRAINT scheduled_tick_runs_d1_statements CHECK (
    d1_statements IS NULL OR (typeof(d1_statements) = 'integer' AND d1_statements >= 0)),
  -- The end is written as one: the time and both job counts together, never one without the others.
  CONSTRAINT scheduled_tick_runs_end_whole CHECK (
    (finished_at IS NULL) = (jobs IS NULL) AND (jobs IS NULL) = (jobs_failed IS NULL)),
  CONSTRAINT scheduled_tick_runs_failed_within CHECK (
    jobs IS NULL OR jobs_failed IS NULL OR jobs_failed <= jobs)
);

-- Per-trigger reads over a window (the weekly D1 section, the daily threshold) and the 14-day prune.
CREATE INDEX scheduled_tick_runs_cron_started ON scheduled_tick_runs (cron, started_at);

CREATE TABLE credential_states (
  label TEXT PRIMARY KEY NOT NULL CONSTRAINT credential_states_label CHECK (
    length(label) BETWEEN 1 AND 64 AND label NOT GLOB '*[^A-Za-z0-9_.:-]*'),
  source TEXT NOT NULL CONSTRAINT credential_states_source CHECK (
    source IN ('worker', 'ci', 'host')),
  state TEXT NOT NULL CONSTRAINT credential_states_state CHECK (
    state IN ('ok', 'expiring', 'expired', 'rejected', 'no_expiry')),
  expires_at TEXT CONSTRAINT credential_states_expires CHECK (
    expires_at IS NULL OR datetime(expires_at) IS expires_at),
  checked_at TEXT NOT NULL CONSTRAINT credential_states_checked CHECK (
    datetime(checked_at) IS checked_at)
);
