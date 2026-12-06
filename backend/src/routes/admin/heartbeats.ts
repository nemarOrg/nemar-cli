import type {
  CredentialStateRow,
  JobHeartbeatRow,
  ScheduledTickRunRow,
} from "../../services/heartbeat";
import { evaluateJob } from "../../services/heartbeat-check";
import { HEARTBEAT_REGISTRY } from "../../services/heartbeat-registry";
import type { AdminRouter } from "./shared";

/** The ticks listed for each trigger. */
const TICKS_PER_TRIGGER = 48;

/**
 * The newest ticks of EACH stored `cron` value (`unknown` included, so it does not go by the registry), newest
 * first over the whole list by start, then id. One trigger fires every minute, so the newest ticks of all
 * would be the last 48 minutes of that one. Each value's rows are read through the index on `(cron,
 * started_at)`, whose order ends in the row id.
 */
const LATEST_TICKS_SQL = `SELECT t.id, t.cron, t.started_at, t.finished_at, t.jobs, t.jobs_failed,
       t.d1_calls, t.d1_statements
  FROM (SELECT DISTINCT cron FROM scheduled_tick_runs) c
  JOIN scheduled_tick_runs t ON t.id IN (
    SELECT n.id FROM scheduled_tick_runs n WHERE n.cron = c.cron
     ORDER BY n.started_at DESC, n.id DESC LIMIT ${TICKS_PER_TRIGGER})
 ORDER BY t.started_at DESC, t.id DESC`;

/** The private ledger from the ADR "Every scheduled job reports to one heartbeat ledger". */
export function registerHeartbeatAdminRoutes(router: AdminRouter): void {
  router.get("/heartbeats", async (c) => {
    c.header("Cache-Control", "no-store");
    const now = new Date();
    const db = c.env.DB;
    const [{ results: rows }, { results: ticks }, { results: credentials }] = await Promise.all([
      db.prepare("SELECT * FROM job_heartbeats").all<JobHeartbeatRow>(),
      db.prepare(LATEST_TICKS_SQL).all<ScheduledTickRunRow>(),
      db
        .prepare(
          "SELECT label, source, state, expires_at, checked_at FROM credential_states ORDER BY label",
        )
        .all<CredentialStateRow>(),
    ]);
    const byId = new Map(rows.map((row) => [row.job_id, row]));
    const jobs = HEARTBEAT_REGISTRY.map((entry) => {
      const row = byId.get(entry.id) ?? null;
      return { ...entry, row, status: evaluateJob(entry, row, now) };
    });
    return c.json({ generated_at: now.toISOString(), jobs, ticks, credentials });
  });
}
