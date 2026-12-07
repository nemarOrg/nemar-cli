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
 * 1. Before any GitHub request, one `github_removals_owed` record per repository (the `owed*`
 *    statements below), in one batch with the deletes of the NEMAR-side rows where the path owns
 *    that batch.
 * 2. The GitHub work, bounded ({@link settleOwedRemovals}); each record is closed as its work
 *    completes.
 * 3. Whatever is not closed stays owed, and {@link performOwedGithubRemovals} finishes it later.
 *
 * A record closes in exactly three ways: its work was done and GitHub answered; it was SUPERSEDED
 * (the same GitHub identity holds a grant on the repository again, or the account stands approved
 * again on a repository it owns, so nothing is owed and GitHub is not asked); or a terminal rule
 * applies (GitHub answers 404 for a repository that no dataset names any more, or
 * the record names no repository). Never by an attestation, with one exception that is not in
 * this file: a record marked `needs_person_at`, which nothing retries, may be closed by an owner's
 * statement that a person did the work (routes/admin/github-removals.ts). Closing a record nulls
 * the login, the GitHub id and the invitation id in the same statement.
 *
 * The later run is the production-only daily job `github-removals-owed` (index.ts).
 */

import type { GithubRemovalClosedBy } from "../../../shared/contract/github-removals.js";
import type { Bindings } from "../types/bindings";
import { getDatasetsTokenWithRefresher } from "./github-auth";
import {
  type GrantAuth,
  type RepoAccessEnd,
  type RepoAccessWork,
  endRepoAccess,
} from "./github/collaborators";
import { isExactProduction } from "./repull-switches";

export type OwedRemovalSource = "owner_removal" | "revoke" | "delete";
export type OwedRemovalReason = "unavailable" | "budget" | "failed";
export type OwedRemovalClosedBy = GithubRemovalClosedBy;

/** One record, as the work reads it. The admin listing never returns `github_login`. */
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
 * `requests` is logical GitHub requests, a read counted as two because it is retried once (which
 * assumes a list fits one page; a longer one is charged what it took). A record starts only when
 * what it can cost is still in the budget, and is charged what it spent. A grant never checked
 * against GitHub costs 3 to 5, so one call finishes roughly 80 to 130 such repositories and leaves
 * the rest owed.
 *
 * Against one invocation's allowances (lib/invocation-budget.ts): the GitHub requests, 400 and a
 * few more for stale-token repeats, are far inside SUBREQUESTS_PER_INVOCATION. The allowance that
 * binds is D1_QUERIES_PER_INVOCATION, and a D1 query is also a subrequest. This loop makes one D1
 * write per record it works (at most 400, when every record costs a single request), and its
 * bulk passes (the superseded check, the unreached records, the long-owed check) make one per 50
 * records. For an account with 900 records that is about 400 + 3 x 18 = 454 D1 queries, beside
 * the route's own statements (a few dozen, the cascade being one batch), so about half of the D1
 * allowance. Computed from the code, not measured on a Worker.
 *
 * `deadlineMs` is one deadline over the whole loop: past it every request aborts and the records
 * not finished stay owed. `pool` is how many repositories are worked at once; each holds one
 * connection at a time, inside the six simultaneous outgoing connections a Worker invocation is
 * documented to have (not measured here).
 *
 * The loop also stops at the first answer that is GitHub's rate limit (a 403 or a 429 carrying
 * `retry-after`, or with no requests remaining): the installation token is shared with publishing,
 * imports and every sweep, so a request sent into a rate limit is wasted at best and is taken from
 * them at worst. No figure of GitHub's rate limits is relied on here.
 *
 * An object so a test can lower a bound and restore it; nothing in production writes to it.
 */
export const ACCOUNT_REMOVAL_LIMITS = { requests: 400, deadlineMs: 25_000, pool: 4 };

/** The dataset owner's removal of one collaborator: one repository, the invite's own deadline. */
export const OWNER_REMOVAL_LIMITS = { requests: 16, deadlineMs: 12_000, pool: 1 };

/**
 * When repeating the work is no longer expected to finish it: after this many passes that asked
 * GitHub, or this many days owed. The later run is meant for a daily job, so 14 passes are two
 * weeks of it: twice the 7 days after which GitHub expires an invitation (an expired invitation
 * can no longer be accepted, so the urgent half of the work has lapsed by itself), and longer than
 * a GitHub incident. A record older than 30 days is marked after 3 such passes: age alone never
 * marks one, because a record no pass has reached (nothing schedules the run yet, and a budget or
 * a rate limit can keep a pass from it) has not been tried at all. Such a record is marked
 * `needs_person_at`, keeps what a person needs to finish it (the repository, the GitHub id, the
 * invitation id), loses the login when an id remains, and is not picked up again.
 */
export const OWED_NEEDS_PERSON = { attempts: 14, days: 30, attemptsWhenOld: 3 };

/** What a record of each kind is expected to spend; it starts only with this much left. */
function reserveFor(work: RepoAccessWork, hasGithubId: boolean): number {
  if (work === "resolve") return 6;
  const collaborator = hasGithubId ? 3 : 1;
  if (work === "collaborator") return collaborator;
  return collaborator + (work === "invitation_by_id" ? 1 : 3);
}

/** `nemarDatasets/nm000000` to `nm000000`, in SQL. A value without a slash is kept whole. */
const REPO_NAME_SQL = "substr(d.github_repo, instr(d.github_repo, '/') + 1)";
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

/** Closing a record, whatever closes it, takes the three GitHub identifiers with it. */
const CLOSE_SET_SQL = `done_at = datetime('now'), github_login = NULL, github_user_id = NULL,
       github_invitation_id = NULL, last_attempt_at = datetime('now')`;

/**
 * No second open record for the same person and repository: the open one already owes the work.
 * The inserts are also `INSERT OR IGNORE`, and need to be: nothing makes `datasets.github_repo`
 * unique, so one statement can select two grants that name one repository, and the second would
 * break the one-open-record index and fail the batch that ends the NEMAR-side grant with it.
 */
const NO_OPEN_RECORD_SQL = `NOT EXISTS (
  SELECT 1 FROM github_removals_owed o
   WHERE o.user_id = ? AND o.repo = ${REPO_NAME_SQL} AND o.done_at IS NULL)`;

/**
 * What a grant row owes, from what was recorded on it. An accepted grant has no invitation; a
 * pending or expired one with a recorded id is canceled by that id; a row never checked (every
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

/** The grant row behind an open record: same account, same dataset. `one` narrows to one dataset. */
function grantRowSql(column: string, one: boolean): string {
  return `(SELECT ${column} FROM dataset_collaborators dc JOIN datasets d ON dc.dataset_id = d.id
            WHERE dc.user_id = github_removals_owed.user_id
              AND d.dataset_id = github_removals_owed.dataset_id${one ? " AND dc.dataset_id = ?" : ""})`;
}

/**
 * An open record that is still there when the same grant ends again is REWRITTEN to what this
 * removal needs, never left as it was: it may be an old `collaborator` record from a revoke, and
 * the grant made since may be an open invitation. It becomes `resolve` (a full read, whatever the
 * columns say), takes the row's current GitHub id, invitation id and login, and starts over: its
 * attempts, its age and its `needs_person_at` are reset, so it gets a full run like a new record.
 * Runs BEFORE the insert, which then finds the open record and adds no second one.
 */
function refreshOpenRecord(
  db: D1Database,
  userId: number,
  login: string | null,
  source: OwedRemovalSource,
  datasetRowId?: number,
): D1PreparedStatement {
  const one = datasetRowId !== undefined;
  const row = one ? [datasetRowId] : [];
  return db
    .prepare(
      `UPDATE github_removals_owed
          SET work = 'resolve', source = ?, reason = NULL, needs_person_at = NULL,
              attempts = 0, created_at = datetime('now'),
              github_login = COALESCE(?, ${grantRowSql("dc.github_login", one)}, github_login),
              github_user_id = COALESCE(${grantRowSql("dc.github_user_id", one)}, github_user_id),
              github_invitation_id =
                COALESCE(${grantRowSql("dc.github_invitation_id", one)}, github_invitation_id)
        WHERE user_id = ? AND done_at IS NULL AND ${grantRowSql("1", one)} IS NOT NULL`,
    )
    .bind(source, login, ...row, ...row, ...row, userId, ...row);
}

/**
 * The records for everything an account touches: one per collaborator grant, and one per
 * repository it owns (a collaborator removal and nothing else, as before). They read the
 * `dataset_collaborators` rows, so they run before the statement that deletes them.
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
      `INSERT OR IGNORE INTO github_removals_owed
         (dataset_id, repo, user_id, github_login, github_user_id, github_invitation_id, work, source)
       SELECT d.dataset_id, ${REPO_NAME_SQL}, dc.user_id, COALESCE(?, dc.github_login),
              dc.github_user_id, dc.github_invitation_id, ${WORK_FROM_ROW_SQL}, ?
         FROM dataset_collaborators dc JOIN datasets d ON dc.dataset_id = d.id
        WHERE dc.user_id = ? AND d.github_repo IS NOT NULL AND d.github_repo != ''
          AND ${ROW_NAMES_SOMEONE_SQL}
          AND ${NO_OPEN_RECORD_SQL}`,
    )
    .bind(login, source, userId, login, userId);
  const statements = [refreshOpenRecord(db, userId, login, source), grants];
  if (login === null) return statements;
  const owned = db
    .prepare(
      `INSERT OR IGNORE INTO github_removals_owed (dataset_id, repo, user_id, github_login, work, source)
       SELECT d.dataset_id, ${REPO_NAME_SQL}, ?, ?, 'collaborator', ?
         FROM datasets d
        WHERE d.owner_user_id = ? AND d.github_repo IS NOT NULL AND d.github_repo != ''
          AND ${NO_OPEN_RECORD_SQL}`,
    )
    .bind(userId, login, source, userId, userId);
  return [...statements, owned];
}

/**
 * The record for one grant the dataset owner is removing, as two statements for the batch that
 * deletes the row (they read it, so they go first). Its work is `resolve`: one repository, read
 * fresh, whatever the row's columns say.
 */
export function owedStatementsForGrant(
  db: D1Database,
  datasetRowId: number,
  userId: number,
  login: string | null,
): D1PreparedStatement[] {
  const insert = db
    .prepare(
      `INSERT OR IGNORE INTO github_removals_owed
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
  return [refreshOpenRecord(db, userId, login, "owner_removal", datasetRowId), insert];
}

/**
 * Whether an open record and a grant are about the SAME GITHUB IDENTITY, as a SQL CASE over
 * `github_removals_owed`. `grantId`, `grantLogin` and `grantUser` are SQL for the grant's side.
 *
 * - Both have a GitHub id: the ids are equal, and nothing else counts. The same NEMAR account
 *   with another GitHub account is another identity: its old account's invitation is still owed.
 * - Otherwise the record's login is the grant's login.
 * - The NEMAR account alone only when the record has neither an id nor a login.
 */
function sameIdentitySql(grantId: string, grantLogin: string, grantUser: string): string {
  return `CASE
    WHEN github_removals_owed.github_user_id IS NOT NULL AND ${grantId} IS NOT NULL
      THEN github_removals_owed.github_user_id = ${grantId}
    WHEN github_removals_owed.github_login IS NOT NULL
      THEN github_removals_owed.github_login = ${grantLogin} COLLATE NOCASE
    ELSE github_removals_owed.github_user_id IS NULL AND github_removals_owed.user_id = ${grantUser}
  END`;
}

/**
 * A grant was just recorded for a GitHub identity on this dataset: a removal still owed there for
 * the same identity (see {@link sameIdentitySql}) is superseded, and closes without a GitHub
 * request. For the batch that records the grant (`ensureCollaboratorGrant`); it does nothing
 * unless the grant row is there when it runs.
 */
export function supersedeOnGrantStatement(
  db: D1Database,
  grant: {
    datasetPk: number;
    datasetId: string;
    userId: number;
    githubUserId: number | null;
    login: string | null;
  },
): D1PreparedStatement {
  // Numbered parameters: the grant's id and account are each named twice.
  return db
    .prepare(
      `UPDATE github_removals_owed
          SET ${CLOSE_SET_SQL}, done_by_kind = 'superseded', reason = NULL
        WHERE done_at IS NULL AND dataset_id = ?1
          AND ${sameIdentitySql("?2", "?3", "?4")}
          AND EXISTS (SELECT 1 FROM dataset_collaborators WHERE dataset_id = ?5 AND user_id = ?4)`,
    )
    .bind(grant.datasetId, grant.githubUserId, grant.login, grant.userId, grant.datasetPk);
}

/**
 * The profile handle of the GRANTEE of a `dataset_collaborators` row aliased `dc` (a collaborator,
 * never the dataset's owner), when the account is not deleted. Compared with a record's login and
 * never selected out: no response, log line or row carries it. It is the grant's GitHub identity
 * only for a row GitHub was never read for, which has no recorded login of its own.
 */
const GRANTEE_HANDLE_SQL =
  "(SELECT grantee.github_username FROM users grantee WHERE grantee.id = dc.user_id AND grantee.deleted_at IS NULL)";

/**
 * True of an open record whose removal is no longer owed, in SQL over `github_removals_owed`:
 *
 * - a live grant stands on its dataset for the same GitHub identity (see {@link sameIdentitySql};
 *   the grant's identity is what GitHub confirmed for the row, or the handle of its undeleted
 *   account when the row was never checked); or
 * - it came from a revoke or a delete, the account stands approved and undeleted again (a
 *   re-approval, or a delete whose tombstone failed and whose records could not be withdrawn), AND
 *   the repository is one the account OWNS. Only for those: an owner's push is restored by the
 *   approval itself, while a collaborator grant the revoke deleted is not, so its invitation is
 *   still owed after a re-approval.
 *
 * Working such a record would take away access somebody rightly holds.
 */
const SUPERSEDED_SQL = `(
  EXISTS (SELECT 1 FROM dataset_collaborators dc
            JOIN datasets d ON dc.dataset_id = d.id
           WHERE d.dataset_id = github_removals_owed.dataset_id
             AND ${sameIdentitySql(
               "dc.github_user_id",
               `COALESCE(dc.github_login, ${GRANTEE_HANDLE_SQL})`,
               "dc.user_id",
             )})
  OR (source IN ('revoke', 'delete')
      AND EXISTS (SELECT 1 FROM users u
                   WHERE u.id = github_removals_owed.user_id
                     AND u.status = 'approved' AND u.deleted_at IS NULL)
      AND EXISTS (SELECT 1 FROM datasets d
                   WHERE d.dataset_id = github_removals_owed.dataset_id
                     AND d.owner_user_id = github_removals_owed.user_id)))`;

/**
 * True when no dataset names the record's repository any more, in SQL over `github_removals_owed`.
 * GitHub's 404 for a repository is not proof that it is gone: an installation token gets the same
 * answer for a repository it cannot see, and a change to the installation's repository selection
 * would then close records in bulk, identifiers nulled, for good. A record closes as
 * `repository_gone` only when NEMAR agrees.
 */
const NO_DATASET_NAMES_REPO_SQL = `NOT EXISTS (
  SELECT 1 FROM datasets d WHERE ${REPO_NAME_SQL} = github_removals_owed.repo)`;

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

/**
 * A repository a call could not finish, as responses and audit rows carry it. `failed` is the one
 * reason that is not owed any more: the record names no usable repository and was closed.
 */
export interface StillOwed {
  repo: string;
  reason: OwedRemovalReason;
}

export interface SettleResult {
  /** Records whose GitHub work completed in this call: `ended` + `nothing` + `repositoryGone`. */
  done: number;
  /** Of those, GitHub removed something. */
  ended: number;
  /** Of those, there was nothing to remove. */
  nothing: number;
  /** Of those, the repository itself is gone. */
  repositoryGone: number;
  /** Records GitHub was asked about in this call, whatever it answered. */
  asked: number;
  /** Records closed with no GitHub request because nothing is owed any more. */
  superseded: number;
  /** What this call could not finish, by repository name. Never a login. */
  owed: StillOwed[];
}

export interface SettleOptions {
  limits: { requests: number; deadlineMs: number; pool: number };
  /** Who is doing the work: the request that ended the grant, or a later run of the owed work. */
  by: "request" | "owed_work";
  /**
   * Work every record that names a GitHub id or an invitation as `resolve`, whatever it says: the
   * later run has no person waiting, and a complete read settles a stale column too (an
   * `accepted` row whose person was invited again since).
   */
  resolveAll?: boolean;
}

const TAG = "[github-removals-owed]";
const CHUNK = 50;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Run `sql` (which ends in an `id IN (...)` it completes) over the records, 50 ids a statement. */
async function inChunks<T>(
  db: D1Database,
  records: OwedRemovalRecord[],
  sqlFor: (placeholders: string) => string,
  what: string,
): Promise<T[]> {
  const out: T[] = [];
  for (let at = 0; at < records.length; at += CHUNK) {
    const chunk = records.slice(at, at + CHUNK);
    try {
      const rows = await db
        .prepare(sqlFor(chunk.map(() => "?").join(",")))
        .bind(...chunk.map((r) => r.id))
        .all<T>();
      out.push(...(rows.results ?? []));
    } catch (e) {
      console.error(`${TAG} ${what} failed for ${chunk.length} record(s): ${errText(e)}`);
      throw e;
    }
  }
  return out;
}

/**
 * Do the GitHub work of these records under one request budget and one deadline, `pool` at a time.
 *
 * Before any request, in bulk: a record that names no usable repository is closed (`failed`,
 * terminal), and a record that is superseded is closed. If the superseded check cannot run,
 * NOTHING is worked: a removal that may no longer be owed is not sent.
 *
 * Each remaining record is written as it settles: closed (identifiers nulled), or still owed with
 * the reason and an attempt counted. A record the budget, the deadline or a rate limit did not
 * reach gets `budget`. Every record a pass looked at gets `last_attempt_at`. Never throws: a
 * database write that fails leaves the record open, which is the safe direction (the work is
 * repeated; every DELETE here is safe to repeat).
 */
export async function settleOwedRemovals(
  env: Bindings,
  db: D1Database,
  records: OwedRemovalRecord[],
  opts: SettleOptions,
): Promise<SettleResult> {
  const result: SettleResult = {
    done: 0,
    ended: 0,
    nothing: 0,
    repositoryGone: 0,
    asked: 0,
    superseded: 0,
    owed: [],
  };
  if (records.length === 0) return result;

  /** Records left owed without a GitHub request, by reason; written 50 to a statement. */
  const leaveOwed = async (left: OwedRemovalRecord[], reason: OwedRemovalReason) => {
    for (const record of left) result.owed.push({ repo: record.repo, reason });
    await inChunks(
      db,
      left,
      (ids) =>
        `UPDATE github_removals_owed SET reason = '${reason}', last_attempt_at = datetime('now')
          WHERE done_at IS NULL AND id IN (${ids})`,
      `marking ${reason}`,
    ).catch(() => {});
  };

  // Terminal at once: no request can be built for this record, now or later.
  const unusable = records.filter((r) => !REPO_NAME_RE.test(r.repo));
  if (unusable.length > 0) {
    console.error(`${TAG} ${unusable.length} record(s) name no usable repository; closed`);
    for (const record of unusable) result.owed.push({ repo: record.repo, reason: "failed" });
    await inChunks(
      db,
      unusable,
      (ids) =>
        `UPDATE github_removals_owed SET ${CLOSE_SET_SQL}, done_by_kind = 'unusable', reason = 'failed'
          WHERE done_at IS NULL AND id IN (${ids})`,
      "closing unusable records",
    ).catch(() => {});
  }
  let workable = records.filter((r) => REPO_NAME_RE.test(r.repo));

  try {
    const closed = await inChunks<{ id: number }>(
      db,
      workable,
      (ids) =>
        `UPDATE github_removals_owed SET ${CLOSE_SET_SQL}, done_by_kind = 'superseded', reason = NULL
          WHERE done_at IS NULL AND id IN (${ids}) AND ${SUPERSEDED_SQL}
          RETURNING id`,
      "the superseded check",
    );
    const superseded = new Set(closed.map((r) => r.id));
    result.superseded = superseded.size;
    workable = workable.filter((r) => !superseded.has(r.id));
  } catch {
    await leaveOwed(workable, "unavailable");
    return result;
  }
  if (workable.length === 0) return result;

  let auth: GrantAuth;
  try {
    auth = await getDatasetsTokenWithRefresher(env);
  } catch (e) {
    console.error(`${TAG} no GitHub token, ${workable.length} record(s) stay owed: ${errText(e)}`);
    await leaveOwed(workable, "unavailable");
    return result;
  }

  const deadline = AbortSignal.timeout(opts.limits.deadlineMs);
  let remaining = opts.limits.requests;
  /** Set by the first answer that is GitHub's rate limit; nothing more is started after it. */
  let rateLimited = false;
  const queue = [...workable];
  const unreached: OwedRemovalRecord[] = [];
  /** Records GitHub was asked about in this pass and that are still owed. */
  const asked: OwedRemovalRecord[] = [];

  const worker = async (): Promise<void> => {
    while (true) {
      const record = queue.shift();
      if (!record) return;
      const hasId = record.github_user_id !== null;
      const work: RepoAccessWork =
        opts.resolveAll && (hasId || record.github_invitation_id !== null)
          ? "resolve"
          : record.work;
      const reserve = reserveFor(work, hasId);
      if (rateLimited || deadline.aborted || remaining < reserve) {
        unreached.push(record);
        continue;
      }
      remaining -= reserve;
      result.asked++;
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
        end = { outcome: "unavailable", requests: reserve, detail: errText(e), rateLimited: false };
      }
      remaining += reserve - end.requests;

      // GitHub says the repository is gone. Believed only when no dataset names it any more.
      let gone = false;
      if (end.outcome === "repository_gone") {
        try {
          const closed = await db
            .prepare(
              `UPDATE github_removals_owed
                  SET ${CLOSE_SET_SQL}, done_by_kind = 'repository_gone', reason = NULL,
                      attempts = attempts + 1
                WHERE id = ? AND done_at IS NULL AND ${NO_DATASET_NAMES_REPO_SQL}`,
            )
            .bind(record.id)
            .run();
          gone = (closed.meta.changes ?? 0) > 0;
        } catch (e) {
          console.error(`${TAG} record ${record.id} (${record.repo}) not closed: ${errText(e)}`);
        }
        if (gone) {
          result.done++;
          result.repositoryGone++;
          continue;
        }
        end = {
          outcome: "unavailable",
          requests: end.requests,
          detail: "GitHub answers 404 for a repository a dataset still names",
          rateLimited: false,
        };
      }

      if (end.outcome === "unavailable") {
        if (end.rateLimited) rateLimited = true;
        asked.push(record);
        console.error(`${TAG} record ${record.id} (${record.repo}) still owed: ${end.detail}`);
        result.owed.push({ repo: record.repo, reason: "unavailable" });
        try {
          await db
            .prepare(
              `UPDATE github_removals_owed
                  SET reason = 'unavailable', attempts = attempts + 1,
                      last_attempt_at = datetime('now')
                WHERE id = ? AND done_at IS NULL`,
            )
            .bind(record.id)
            .run();
        } catch (e) {
          console.error(`${TAG} record ${record.id} (${record.repo}) not updated: ${errText(e)}`);
        }
        continue;
      }
      const closedBy: OwedRemovalClosedBy = opts.by;
      try {
        await db
          .prepare(
            `UPDATE github_removals_owed
                SET ${CLOSE_SET_SQL}, done_by_kind = ?, reason = NULL, attempts = attempts + 1
              WHERE id = ? AND done_at IS NULL`,
          )
          .bind(closedBy, record.id)
          .run();
        result.done++;
        if (end.outcome === "ended") result.ended++;
        else result.nothing++;
      } catch (e) {
        // The GitHub work is done and the record does not say so: it stays open and is repeated.
        console.error(`${TAG} record ${record.id} (${record.repo}) not closed: ${errText(e)}`);
        result.owed.push({ repo: record.repo, reason: "unavailable" });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, opts.limits.pool) }, () => worker()));
  if (rateLimited) {
    console.error(`${TAG} GitHub's rate limit answered; ${unreached.length} record(s) not started`);
  }
  await leaveOwed(unreached, "budget");

  // Owed for long enough: stop repeating, keep what a person needs, drop the login when an id is
  // left to finish the work by (see OWED_NEEDS_PERSON). Only for records this pass ASKED GitHub
  // about: one the budget, the deadline or a rate limit kept it from reaching has not been tried,
  // however old it is, and marking it would mean nothing ever tries it.
  await inChunks(
    db,
    asked,
    (ids) =>
      `UPDATE github_removals_owed
          SET needs_person_at = datetime('now'),
              github_login = CASE WHEN github_user_id IS NOT NULL OR github_invitation_id IS NOT NULL
                                  THEN NULL ELSE github_login END
        WHERE done_at IS NULL AND needs_person_at IS NULL AND id IN (${ids})
          AND (attempts >= ${OWED_NEEDS_PERSON.attempts}
               OR (attempts >= ${OWED_NEEDS_PERSON.attemptsWhenOld}
                   AND created_at < datetime('now', '-${OWED_NEEDS_PERSON.days} days')))`,
    "the long-owed check",
  ).catch(() => {});
  return result;
}

/**
 * The bounds of one run of the daily job, and the most a caller may ask for (a larger value is
 * clamped to these). A scheduled tick is ONE invocation shared by all its jobs
 * (lib/invocation-budget.ts), so this is a share:
 *
 * - `records`: at most 50 open records a run.
 * - `requests`: at most 300 logical GitHub requests (a read counted as two for each page). A record
 *   starts only with its reserve left, so the count can pass 300 by one record's overrun at most
 *   (a list longer than a page, or more invitations than one), for each of the `pool` workers.
 * - D1: one select, at most two writes a record (the second only when GitHub's 404 for a
 *   repository is not believed) and four bulk statements (unusable records, the superseded check,
 *   unreached records, the long-owed check; each is one statement for up to 50 records): at most
 *   1 + 2 x 50 + 4 = 105 D1 queries, of D1_QUERIES_PER_INVOCATION, and well under the 800
 *   statements at which the heartbeat check reports a tick (`D1_TICK_STATEMENT_THRESHOLD`).
 *   Computed from the code, not measured on a Worker.
 * - `deadlineMs`: 25 seconds over all GitHub requests of the run; past it every request aborts.
 * - `pool`: 4 repositories at a time.
 */
export const OWED_WORK_DEFAULTS = { records: 50, requests: 300, deadlineMs: 25_000, pool: 4 };

/**
 * A run had records to work and finished none, for a reason other than its own budget. Counts only: no repository, no login
 * and no id of a person is in the message or on the error.
 */
export class OwedRemovalsUnavailableError extends Error {
  constructor(
    readonly examined: number,
    /** Records GitHub was asked about; 0 when the run could not even start asking. */
    readonly asked: number,
    /** Records left owed as unavailable. */
    readonly unavailable: number,
  ) {
    super(
      `GitHub removed nothing: ${unavailable} of ${examined} record(s) unavailable, ${asked} asked about`,
    );
    this.name = "OwedRemovalsUnavailableError";
  }
}

/** What a run came to. `skipped` is a run outside production: nothing was read, asked or written. */
export type OwedWorkRun = SettleResult & { examined: number; skipped: boolean };

/**
 * The daily job: do the owed work of up to `records` open records, the ones looked at longest ago
 * first (never looked at before any). A record marked `needs_person_at` is not picked up.
 *
 * PRODUCTION ONLY, on its own account: outside exact production it returns `skipped` before any
 * database or network use, so a staging tick, or an environment whose `ENVIRONMENT` is unset or
 * misspelled, asks GitHub nothing and writes nothing. Every request here is a WRITE against the
 * datasets organization, which production and staging share, and the staging database holds
 * records about real people's grants.
 *
 * It resolves with what it did when it finished at least one record it asked about, had nothing
 * to do, or stopped only on its own budget.
 *
 * @throws OwedRemovalsUnavailableError when there were records to work, none finished, and at least
 *   one was left unavailable (GitHub down, a rate limit from the first request, a lost installation
 *   permission, a token that could not be minted, a superseded check that could not run), after
 *   those records were written, so the heartbeat ledger records a failure. Also rejects when the
 *   database cannot be read.
 */
export async function performOwedGithubRemovals(
  env: Bindings,
  /** For tests of the bounds; clamped to {@link OWED_WORK_DEFAULTS}. `scheduled()` passes none. */
  bounds: Partial<typeof OWED_WORK_DEFAULTS> = {},
): Promise<OwedWorkRun> {
  if (!isExactProduction(env)) {
    return {
      done: 0,
      ended: 0,
      nothing: 0,
      repositoryGone: 0,
      asked: 0,
      superseded: 0,
      owed: [],
      examined: 0,
      skipped: true,
    };
  }
  const atMost = (key: keyof typeof OWED_WORK_DEFAULTS) =>
    Math.max(0, Math.min(bounds[key] ?? OWED_WORK_DEFAULTS[key], OWED_WORK_DEFAULTS[key]));
  const limits = {
    records: atMost("records"),
    requests: atMost("requests"),
    deadlineMs: atMost("deadlineMs"),
    pool: atMost("pool"),
  };
  const rows = await env.DB.prepare(
    `SELECT ${RECORD_COLUMNS} FROM github_removals_owed
      WHERE done_at IS NULL AND needs_person_at IS NULL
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
  // Counts only: no repository of a person, no login.
  console.log(
    `${TAG} examined ${records.length}, done ${settled.done} (ended ${settled.ended}, nothing ${settled.nothing}, repository gone ${settled.repositoryGone}), superseded ${settled.superseded}, still owed ${settled.owed.length}`,
  );
  // There were records to work, none finished, and not merely because the run's own budget ran
  // out: GitHub is down, rate-limiting from the first request, or the installation lost its
  // permission, or the token could not be minted at all, or the superseded check could not run. A
  // nightly job that cannot authenticate or reach GitHub must not read as healthy. The records
  // are already written (`last_attempt_at` stamped, all still owed), so nothing is lost by
  // rejecting, and the rejection is what makes the heartbeat ledger record a failure.
  const unavailable = settled.owed.filter((o) => o.reason === "unavailable").length;
  if (settled.done === 0 && unavailable > 0) {
    throw new OwedRemovalsUnavailableError(records.length, settled.asked, unavailable);
  }
  return { ...settled, examined: records.length, skipped: false };
}

/** The columns the admin listing shows: everything but the login. */
export const OWED_LISTING_COLUMNS =
  "id, dataset_id, repo, user_id, github_user_id, github_invitation_id, work, source, reason, attempts, created_at, last_attempt_at, needs_person_at, done_at, done_by_kind";
