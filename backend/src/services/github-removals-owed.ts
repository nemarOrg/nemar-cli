/**
 * GitHub removals that are owed after a collaborator's access ended (#2196; ADR "A collaborator
 * grant records what GitHub confirmed"; hard rule "Revocation cascades, always").
 *
 * Three paths end a grant: the dataset owner's removal of a collaborator, an administrator's
 * revocation of an account and the owner-only deletion of one. Each ends the NEMAR-side grant (the
 * `dataset_collaborators` row and the upload permission) and then has GitHub work to do: remove the
 * collaborator and cancel any invitation, because an open invitation is a grant that has not been
 * used yet. GitHub can be down, slow or over budget, and the request can die; none of that may keep
 * NEMAR-side access, and none of it may lose the work.
 *
 * So the order is always:
 *
 * 1. In ONE batch with the deletes of the NEMAR-side rows, one `github_removals_owed` record per
 *    repository (the `owed*` statements below). Before any GitHub request.
 * 2. The GitHub work, bounded ({@link settleOwedRemovals}); each record is marked done as its work
 *    completes.
 * 3. Whatever is not done stays owed, and {@link performOwedGithubRemovals} finishes it later.
 *
 * Nothing here schedules that later run. A record is closed only by doing its work.
 */

import type { Bindings } from "../types/bindings";
import { getDatasetsTokenWithRefresher } from "./github-auth";
import {
  type GrantAuth,
  type RepoAccessEnd,
  type RepoAccessWork,
  endRepoAccess,
} from "./github/collaborators";

export type OwedRemovalSource = "owner_removal" | "revoke" | "delete";
export type OwedRemovalReason = "unavailable" | "budget" | "failed" | "unproven";

/** One record, as the work reads it. `github_login` is never returned by the admin listing. */
export interface OwedRemovalRecord {
  id: number;
  dataset_id: string | null;
  repo: string;
  user_id: number;
  github_login: string | null;
  github_user_id: number | null;
  github_invitation_id: number | null;
  work: RepoAccessWork;
  source: OwedRemovalSource;
  reason: OwedRemovalReason | null;
  attempts: number;
}

const RECORD_COLUMNS =
  "id, dataset_id, repo, user_id, github_login, github_user_id, github_invitation_id, work, source, reason, attempts";

/**
 * The bounds of the GitHub work done inside a revoke or a delete, where an administrator waits.
 *
 * `requests` is logical GitHub requests, a list read counted as two because it is retried once. A
 * record starts only when what it can cost is still in the budget, and is charged what it spent.
 * The arithmetic against a Worker invocation's subrequest ceiling, which is the documented 1,000
 * for a paid plan and NOT a measurement of this Worker: 400 GitHub requests, at most one more per
 * DELETE that met a stale token (in practice one per call), one database write per record (at most
 * 400, if those count), and the calls the same invocation already makes (the IAM cleanup, the
 * token mint, the mail, the deferred logouts). That stays under 1,000 with room, where the 900 of
 * the first design did not once retries were counted.
 *
 * `deadlineMs` is one deadline over the whole loop: past it every request aborts and the records
 * not finished stay owed. `pool` is how many repositories are worked at once.
 *
 * An object so a test can lower a bound and restore it; nothing in production writes to it.
 */
export const ACCOUNT_REMOVAL_LIMITS = { requests: 400, deadlineMs: 25_000, pool: 4 };

/** The dataset owner's removal of one collaborator: one repository, the invite's own deadline. */
export const OWNER_REMOVAL_LIMITS = { requests: 12, deadlineMs: 12_000, pool: 1 };

/** The most a record of each kind is expected to spend; it starts only with this much left. */
const RESERVE: Record<RepoAccessWork, number> = {
  collaborator: 1,
  invitation_by_id: 2,
  invitation_by_list: 4,
  resolve: 6,
};

/** `nemarDatasets/nm000000` to `nm000000`, in SQL. A value without a slash is kept whole. */
const REPO_NAME_SQL = "substr(d.github_repo, instr(d.github_repo, '/') + 1)";
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

/** No second open record for the same person and repository: the open one already owes the work. */
const NO_OPEN_RECORD_SQL = `NOT EXISTS (
  SELECT 1 FROM github_removals_owed o
   WHERE o.user_id = ? AND o.repo = ${REPO_NAME_SQL} AND o.done_at IS NULL)`;

/**
 * What a grant row owes, from what was recorded on it. An accepted grant has no invitation; a
 * pending or expired one with a recorded id is cancelled by that id; a row never checked (every
 * row from before the state columns) or without an id needs the list.
 */
const WORK_FROM_ROW_SQL = `CASE
  WHEN dc.github_state = 'accepted' THEN 'collaborator'
  WHEN dc.github_invitation_id IS NOT NULL AND dc.github_state IN ('pending', 'expired') THEN 'invitation_by_id'
  ELSE 'invitation_by_list' END`;

/**
 * A grant with nothing GitHub could be asked about writes no record: no handle on the profile, no
 * recorded GitHub id and no recorded invitation.
 */
const ROW_NAMES_SOMEONE_SQL =
  "(? IS NOT NULL OR dc.github_user_id IS NOT NULL OR dc.github_invitation_id IS NOT NULL)";

/**
 * The records for everything an account touches: one per collaborator grant, and one per
 * repository it owns (a collaborator DELETE and nothing else, as before). For the batch that
 * deletes the account's `dataset_collaborators` rows; they read those rows, so they go first.
 *
 * `login` is the profile's handle. Without one a grant is still recorded when it carries a GitHub
 * id or an invitation id (under the login GitHub last showed), and an owned repository is not.
 */
export function owedStatementsForAccount(
  db: D1Database,
  userId: number,
  login: string | null,
  source: "revoke" | "delete",
): D1PreparedStatement[] {
  const grants = db
    .prepare(
      `INSERT INTO github_removals_owed
         (dataset_id, repo, user_id, github_login, github_user_id, github_invitation_id, work, source)
       SELECT d.dataset_id, ${REPO_NAME_SQL}, dc.user_id, COALESCE(?, dc.github_login),
              dc.github_user_id, dc.github_invitation_id, ${WORK_FROM_ROW_SQL}, ?
         FROM dataset_collaborators dc JOIN datasets d ON dc.dataset_id = d.id
        WHERE dc.user_id = ? AND d.github_repo IS NOT NULL AND d.github_repo != ''
          AND ${ROW_NAMES_SOMEONE_SQL}
          AND ${NO_OPEN_RECORD_SQL}`,
    )
    .bind(login, source, userId, login, userId);
  if (login === null) return [grants];
  const owned = db
    .prepare(
      `INSERT INTO github_removals_owed (dataset_id, repo, user_id, github_login, work, source)
       SELECT d.dataset_id, ${REPO_NAME_SQL}, ?, ?, 'collaborator', ?
         FROM datasets d
        WHERE d.owner_user_id = ? AND d.github_repo IS NOT NULL AND d.github_repo != ''
          AND ${NO_OPEN_RECORD_SQL}`,
    )
    .bind(userId, login, source, userId, userId);
  return [grants, owned];
}

/**
 * The record for one grant the dataset owner is removing. Its work is `resolve`: one repository,
 * read fresh, whatever the row's columns say. For the batch that deletes the row.
 */
export function owedStatementForGrant(
  db: D1Database,
  datasetRowId: number,
  userId: number,
  login: string | null,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO github_removals_owed
         (dataset_id, repo, user_id, github_login, github_user_id, github_invitation_id, work, source)
       SELECT d.dataset_id, ${REPO_NAME_SQL}, dc.user_id, COALESCE(?, dc.github_login),
              dc.github_user_id, dc.github_invitation_id, 'resolve', 'owner_removal'
         FROM dataset_collaborators dc JOIN datasets d ON dc.dataset_id = d.id
        WHERE dc.dataset_id = ? AND dc.user_id = ?
          AND d.github_repo IS NOT NULL AND d.github_repo != ''
          AND ${ROW_NAMES_SOMEONE_SQL}
          AND ${NO_OPEN_RECORD_SQL}`,
    )
    .bind(login, datasetRowId, userId, login, userId);
}

/** An account's open records, oldest first. */
export async function openOwedRemovals(
  db: D1Database,
  userId: number,
): Promise<OwedRemovalRecord[]> {
  const rows = await db
    .prepare(
      `SELECT ${RECORD_COLUMNS} FROM github_removals_owed
        WHERE user_id = ? AND done_at IS NULL
        ORDER BY id`,
    )
    .bind(userId)
    .all<OwedRemovalRecord>();
  return rows.results ?? [];
}

/** A repository that is still owed after a call, as responses and audit rows carry it. */
export interface StillOwed {
  repo: string;
  reason: OwedRemovalReason;
}

export interface SettleResult {
  /** Records whose GitHub work completed in this call. */
  done: number;
  /** What is still owed, by repository name. Never a login. */
  owed: StillOwed[];
}

export interface SettleOptions {
  limits: { requests: number; deadlineMs: number; pool: number };
  /** Who is doing the work: the request that ended the grant, or a later run of the owed work. */
  by: "request" | "owed_work";
  /**
   * Work every record that names a GitHub id or an invitation as `resolve`, whatever it says: the
   * later run has no person waiting, and a complete read settles a renamed account and a stale
   * column alike.
   */
  resolveAll?: boolean;
}

const TAG = "[github-removals-owed]";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Do the GitHub work of these records under one request budget and one deadline, `pool` at a time.
 *
 * Each record is written as it settles: done (with the login nulled, because it is kept only while
 * the work is owed), or still owed with the reason and an attempt counted. A record the budget or
 * the deadline did not reach gets `budget` and no attempt. Never throws: a database write that
 * fails leaves the record open, which is the safe direction (the work is repeated; every DELETE
 * here is safe to repeat).
 */
export async function settleOwedRemovals(
  env: Bindings,
  db: D1Database,
  records: OwedRemovalRecord[],
  opts: SettleOptions,
): Promise<SettleResult> {
  const result: SettleResult = { done: 0, owed: [] };
  if (records.length === 0) return result;

  const owe = async (record: OwedRemovalRecord, reason: OwedRemovalReason, attempted: boolean) => {
    result.owed.push({ repo: record.repo, reason });
    // `unproven` can only be settled by a read by id, so the record says so from now on.
    const work: RepoAccessWork = reason === "unproven" ? "resolve" : record.work;
    try {
      await db
        .prepare(
          `UPDATE github_removals_owed
              SET reason = ?, work = ?, attempts = attempts + ?,
                  last_attempt_at = CASE WHEN ? = 1 THEN datetime('now') ELSE last_attempt_at END
            WHERE id = ? AND done_at IS NULL`,
        )
        .bind(reason, work, attempted ? 1 : 0, attempted ? 1 : 0, record.id)
        .run();
    } catch (e) {
      console.error(`${TAG} record ${record.id} (${record.repo}) not updated: ${errText(e)}`);
    }
  };

  let auth: GrantAuth;
  try {
    auth = await getDatasetsTokenWithRefresher(env);
  } catch (e) {
    console.error(`${TAG} no GitHub token, ${records.length} record(s) stay owed: ${errText(e)}`);
    for (const record of records) await owe(record, "unavailable", false);
    return result;
  }

  const deadline = AbortSignal.timeout(opts.limits.deadlineMs);
  let remaining = opts.limits.requests;
  const queue = [...records];
  /** Records the budget or the deadline did not reach; written together, after the loop. */
  const unreached: OwedRemovalRecord[] = [];

  const worker = async (): Promise<void> => {
    while (true) {
      const record = queue.shift();
      if (!record) return;
      if (!REPO_NAME_RE.test(record.repo)) {
        console.error(`${TAG} record ${record.id} names no usable repository`);
        await owe(record, "failed", false);
        continue;
      }
      const work: RepoAccessWork =
        opts.resolveAll && (record.github_user_id !== null || record.github_invitation_id !== null)
          ? "resolve"
          : record.work;
      const reserve = RESERVE[work];
      if (deadline.aborted || remaining < reserve) {
        unreached.push(record);
        continue;
      }
      remaining -= reserve;
      let end: RepoAccessEnd;
      try {
        end = await endRepoAccess(
          record.repo,
          {
            login: record.github_login,
            githubUserId: record.github_user_id,
            invitationId: record.github_invitation_id,
          },
          work,
          auth,
          deadline,
        );
      } catch (e) {
        end = { outcome: "unavailable", requests: reserve, detail: errText(e) };
      }
      remaining += reserve - end.requests;

      if (end.outcome === "unavailable" || end.outcome === "unproven") {
        console.error(
          `${TAG} record ${record.id} (${record.repo}) still owed, ${end.outcome}: ${end.detail}`,
        );
        await owe(record, end.outcome, true);
        continue;
      }
      try {
        await db
          .prepare(
            `UPDATE github_removals_owed
                SET done_at = datetime('now'), done_by_kind = ?, github_login = NULL, reason = NULL,
                    attempts = attempts + 1, last_attempt_at = datetime('now')
              WHERE id = ? AND done_at IS NULL`,
          )
          .bind(opts.by, record.id)
          .run();
        result.done++;
      } catch (e) {
        // The GitHub work is done and the record does not say so: it stays open and is repeated.
        console.error(`${TAG} record ${record.id} (${record.repo}) not marked done: ${errText(e)}`);
        result.owed.push({ repo: record.repo, reason: "unavailable" });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, opts.limits.pool) }, () => worker()));

  // One statement per 50 records, not one each: an account can leave hundreds unreached.
  for (let at = 0; at < unreached.length; at += 50) {
    const chunk = unreached.slice(at, at + 50);
    for (const record of chunk) result.owed.push({ repo: record.repo, reason: "budget" });
    try {
      await db
        .prepare(
          `UPDATE github_removals_owed SET reason = 'budget'
            WHERE done_at IS NULL AND id IN (${chunk.map(() => "?").join(",")})`,
        )
        .bind(...chunk.map((r) => r.id))
        .run();
    } catch (e) {
      console.error(`${TAG} ${chunk.length} unreached record(s) not updated: ${errText(e)}`);
    }
  }
  return result;
}

/** The bounds of one later run of the owed work, when the caller gives none. */
export const OWED_WORK_DEFAULTS = { records: 50, requests: 300, deadlineMs: 25_000, pool: 4 };

/**
 * Do the owed work of up to `records` open records, the ones tried longest ago first (never tried
 * before any). For a scheduled caller, in production only: every request here is a write against
 * the datasets organization, which production and staging share. This module schedules nothing.
 */
export async function performOwedGithubRemovals(
  env: Bindings,
  bounds: Partial<typeof OWED_WORK_DEFAULTS> = {},
): Promise<SettleResult & { examined: number }> {
  const limits = { ...OWED_WORK_DEFAULTS, ...bounds };
  const rows = await env.DB.prepare(
    `SELECT ${RECORD_COLUMNS} FROM github_removals_owed
      WHERE done_at IS NULL
      ORDER BY last_attempt_at IS NOT NULL, last_attempt_at, id
      LIMIT ?`,
  )
    .bind(limits.records)
    .all<OwedRemovalRecord>();
  const records = rows.results ?? [];
  const settled = await settleOwedRemovals(env, env.DB, records, {
    limits,
    by: "owed_work",
    resolveAll: true,
  });
  return { ...settled, examined: records.length };
}

/** The columns the admin listing shows: everything but the login. */
export const OWED_LISTING_COLUMNS =
  "id, dataset_id, repo, user_id, github_user_id, github_invitation_id, work, source, reason, attempts, created_at, last_attempt_at, done_at, done_by_kind";
