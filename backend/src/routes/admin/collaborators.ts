/**
 * An administrator re-reads, and on command repairs, collaborator grants (#2196; ADR "A
 * collaborator grant records what GitHub confirmed").
 *
 *   POST /admin/collaborators/reconcile   admin
 *   body { username?, dataset_id?, reinvite?, apply?, limit?, after? }
 *
 * SCOPE. At least one of `username` (every dataset that account is a collaborator of) and
 * `dataset_id` (every grant of that dataset) is required: there is no "everything". `limit` counts
 * datasets, 1 to 100, default 50.
 *
 * ORDER AND CURSOR. The matching datasets are read in dataset id order, starting after `after`
 * (a dataset id). The answer's `remaining` counts the matching datasets after the last one this
 * call finished, and `next_after` is that last one's id, the `after` of the next call. So a pass
 * advances by its cursor, never by what it wrote: a dry run, which writes nothing, moves on as an
 * apply does. A call that stops early reports the last dataset it finished, and the next call
 * resumes after it. A dataset GitHub could not be read for is finished (reported in
 * `unavailable`, nothing recorded) and is not read again by the same pass; it is repaired with
 * `dataset_id`. The scheduled sweep (services/collaborator-reconcile.ts) keeps its own order: it
 * shares the reading and stamping of a dataset with this route, not the choice of datasets.
 *
 * WHAT IT WRITES, by what it is told:
 *  - nothing without `apply`: it reads GitHub and reports each matching grant's state (a dry run;
 *    no column, no audit row);
 *  - with `apply`, the `github_*` columns of every collaborator row of each dataset it read (one
 *    read of a repository decides all of its rows, so all are stamped, not only the matching one);
 *    the role of a matching direct collaborator is reconciled to the stored tier;
 *  - with `apply` AND `reinvite`, also a new invitation for each matching grant GitHub shows as
 *    `expired` or `absent`, through `ensureCollaboratorGrant`, the same function the owner's invite
 *    runs. Each new invitation makes GitHub mail a person.
 *    `reinvite` without `apply` reports what would be renewed and sends nothing.
 *
 * A renewal is recorded as `invited` whatever the row's own `access_type`: `INSERT OR IGNORE` keeps
 * the stored row (who granted, when, how), while `requested` would make the record wait on a
 * pending access request that no longer exists. The renewal's own audit row names the
 * administrator, who is the one acting.
 *
 * A renewal is only for an `approved` account. A grant of an account in any other status is
 * reported as `account_not_active` and nothing is sent for it: the record of a renewal also writes
 * an upload permission, which such an account must not be given back.
 *
 * BOUNDS. One deadline of {@link RECONCILE_CALL_DEADLINE_MS} over the call and at most
 * COLLABORATOR_RECONCILE_MAX_RENEWALS renewal ATTEMPTS: every call of `ensureCollaboratorGrant`
 * counts, whatever it came to, because an attempt can send the PUT and still end as a refusal.
 * Past either bound, or at the first renewal GitHub could not be asked about
 * (`github_unavailable`), the call stops and reports `remaining` and `next_after`, and the same
 * call with `after` set to `next_after` resumes at the first dataset it did not finish. The deadline is checked before each dataset and each
 * renewal; a renewal already started runs to the end of its own 12 s deadline.
 *
 * GitHub requests, with each list on one page: 2 for a dataset's read, 1 for the organization's
 * owners per call, and 6 for a renewal (ensure's two reads of both lists, the delete or the
 * lookup, the PUT), so a renewed grant costs 8 with its dataset's read. The most, 100 datasets and
 * 50 attempts: 200 + 1 + 300 = 501. Every read may be retried once by the transport (a write never
 * is): 400 + 2 + 50 x 11 = 952 at the very most, of the 10,000 subrequests
 * (SUBREQUESTS_PER_INVOCATION in lib/invocation-budget.ts) of one invocation.
 *
 * ENVIRONMENTS. The datasets organization is shared with development, whose database holds real
 * people's rows. Outside exact production `dataset_id` is required (one named dataset, never an
 * account's whole list), and `apply` with `reinvite` is refused unless the dataset is one the
 * development Worker owns (`isDevOwnedDatasetId`): no invitation leaves for a repository that is
 * not development's. A dry run and a stamp only read GitHub and are allowed there.
 *
 * The audit row carries counts and dataset ids, never a login.
 *
 * ANONYMOUS DEPOSITS. Nothing here reads a dataset's owner: the queries select collaborator rows
 * and the accounts of those collaborators, and the answer, the log lines and the audit row name
 * dataset ids, collaborators' NEMAR usernames (to an administrator) and counts.
 */

import { zValidator } from "@hono/zod-validator";
import {
  COLLABORATOR_GITHUB_STATES,
  COLLABORATOR_RECONCILE_DEFAULT_LIMIT,
  COLLABORATOR_RECONCILE_MAX_RENEWALS,
  type CollaboratorGithubState,
  type CollaboratorReconcileGrant,
  type CollaboratorReconcileResponse,
  collaboratorReconcilePage,
  collaboratorReconcileRequestFields,
  collaboratorReconcileScopeRule,
} from "../../../../shared/contract/collaborators.js";
import { GrantRecordError, ensureCollaboratorGrant } from "../../services/collaborator-grants";
import {
  type ReconcileSession,
  type ReconcileTarget,
  loadGrantRows,
  openReconcileSession,
  reconcileGrantRows,
} from "../../services/collaborator-reconcile";
import { isDevOwnedDatasetId } from "../../services/datasetId";
import {
  computeCollaboratorActions,
  isOrgOwnerRefusal,
  putCollaborator,
  readDirectCollaborators,
  readOrgOwners,
} from "../../services/github/collaborators";
import { errText } from "../../services/github/shared";
import { resolveApprovedWriters } from "../../services/repo-spec";
import { isExactProduction } from "../../services/repull-switches";
import type { AdminRouter } from "./shared";

/** One call's reads and renewals share this deadline; each GitHub request has its own bound too. */
export const RECONCILE_CALL_DEADLINE_MS = 60_000;

const TAG = "[collaborator-reconcile]";

type RoleCounts = { demoted: number; promoted: number; untouched: number; role_errors: number };

/** Apply role changes only to existing direct collaborators in the requested scope. */
async function reconcileDirectRoles(
  db: D1Database,
  session: ReconcileSession,
  dataset: ReconcileTarget,
  userId: number | null,
  counts: RoleCounts,
): Promise<void> {
  const current = await readDirectCollaborators(dataset.repo, session.auth, session.deadline);
  session.pages += current.pages;
  if (!current.complete) {
    counts.role_errors++;
    return;
  }
  // Reuse the session's owner list when the grant-state read already needed it.
  if (session.owners === undefined) {
    const owners = await readOrgOwners(session.auth, session.deadline);
    session.pages += owners.pages;
    session.owners = owners.complete
      ? {
          ids: new Set(owners.items.map((o) => o.id)),
          logins: new Set(owners.items.map((o) => o.login.toLowerCase())),
        }
      : "unavailable";
  }
  const owners = session.owners;
  if (owners === "unavailable") {
    counts.role_errors++;
    return;
  }
  const approvedWriters = await resolveApprovedWriters(db, dataset.datasetId, { userId });
  const actions = computeCollaboratorActions({
    current: current.items.filter(({ id }) => !owners.ids.has(id)),
    visibility: "private",
    ownerLogin: null,
    approvedWriters,
    orgAdmins: [...owners.logins],
  });

  counts.untouched += actions.untouched.length;
  for (const [name, changes] of [
    ["demoted", actions.toDemote],
    ["promoted", actions.toPromote],
  ] as const) {
    for (const { login, role } of changes) {
      // There is no owner in this diff, so only collaborator roles can be requested.
      if (role === "maintain") continue;
      try {
        const write = await putCollaborator(
          dataset.repo,
          login,
          role,
          session.auth,
          session.deadline,
        );
        if (isOrgOwnerRefusal(write)) continue;
        if (write.answered && write.status === 204) {
          counts[name]++;
        } else {
          counts.role_errors++;
        }
      } catch {
        counts.role_errors++;
      }
    }
  }
}

/**
 * The body as this route takes it: the contract's fields and scope rule, and no other key. The
 * contract's own schema stays open for clients; here an unknown field is a 400, so a misspelled
 * `apply` or `reinvite` is refused and never read as "dry run" or "do not renew".
 */
const reconcileBodySchema = collaboratorReconcileRequestFields
  .strict()
  .refine(collaboratorReconcileScopeRule.check, {
    message: collaboratorReconcileScopeRule.message,
  });

/**
 * The bounds of one call. A request cannot set them: the router registers the route with the
 * defaults, and only a test registers it with others.
 */
export interface ReconcileCallBounds {
  maxRenewals: number;
  deadlineMs: number;
}

export function registerCollaboratorAdminRoutes(
  admin: AdminRouter,
  bounds: ReconcileCallBounds = {
    maxRenewals: COLLABORATOR_RECONCILE_MAX_RENEWALS,
    deadlineMs: RECONCILE_CALL_DEADLINE_MS,
  },
): void {
  admin.post("/collaborators/reconcile", zValidator("json", reconcileBodySchema), async (c) => {
    const body = c.req.valid("json");
    const actor = c.get("user");
    const db = c.env.DB;
    const apply = body.apply === true;
    const reinvite = body.reinvite === true;
    const limit = body.limit ?? COLLABORATOR_RECONCILE_DEFAULT_LIMIT;

    if (!isExactProduction(c.env)) {
      if (!body.dataset_id) {
        return c.json({ error: "Outside production a dataset_id is required" }, 400);
      }
      if (apply && reinvite && !isDevOwnedDatasetId(body.dataset_id)) {
        return c.json(
          {
            error:
              "Outside production an invitation is renewed only on a dataset this environment owns",
          },
          400,
        );
      }
    }

    let target: { id: number; handle: string | null } | null = null;
    if (body.username) {
      const user = await db
        .prepare(
          "SELECT id, github_username AS handle FROM users WHERE username = ? AND deleted_at IS NULL",
        )
        .bind(body.username)
        .first<{ id: number; handle: string | null }>();
      if (!user) return c.json({ error: "User not found" }, 404);
      target = user;
    }
    let datasetPk: number | null = null;
    if (body.dataset_id) {
      const dataset = await db
        .prepare("SELECT id FROM datasets WHERE dataset_id = ?")
        .bind(body.dataset_id)
        .first<{ id: number }>();
      if (!dataset) return c.json({ error: "Dataset not found" }, 404);
      datasetPk = dataset.id;
    }

    // Every matching dataset in dataset id order; the cursor then keeps the ones after `after`.
    const where: string[] = ["d.github_repo IS NOT NULL", "u.deleted_at IS NULL"];
    const binds: Array<number> = [];
    if (target) {
      where.push("dc.user_id = ?");
      binds.push(target.id);
    }
    if (datasetPk !== null) {
      where.push("d.id = ?");
      binds.push(datasetPk);
    }
    const all = (
      await db
        .prepare(
          `SELECT d.id AS pk, d.dataset_id AS datasetId FROM dataset_collaborators dc
               JOIN datasets d ON d.id = dc.dataset_id
               JOIN users u ON u.id = dc.user_id
              WHERE ${where.join(" AND ")}
              GROUP BY d.id
              ORDER BY d.dataset_id`,
        )
        .bind(...binds)
        .all<{ pk: number; datasetId: string }>()
    ).results;
    const after = body.after;
    const pkOf = new Map(all.map((m) => [m.datasetId, m.pk]));
    const ids = [...pkOf.keys()];

    const response: CollaboratorReconcileResponse & RoleCounts = {
      apply,
      reinvite,
      grants: [],
      states: Object.fromEntries(COLLABORATOR_GITHUB_STATES.map((s) => [s, 0])) as Record<
        CollaboratorGithubState,
        number
      >,
      renewed: 0,
      renewals_attempted: 0,
      would_renew: 0,
      remaining: 0,
      next_after: null,
      stopped: null,
      unavailable: [],
      accepted_without_push: { count: 0, dataset_ids: [] },
      stray_invitations: 0,
      demoted: 0,
      promoted: 0,
      untouched: 0,
      role_errors: 0,
    };

    const { batch } = collaboratorReconcilePage(ids, after, limit);
    const work = await loadGrantRows(
      db,
      batch.map((id) => pkOf.get(id) as number),
    );
    // A dataset of the batch with nothing to read (no repository name, no live collaborator) is
    // finished as it stands; every other one is finished when the loop below says so.
    const finished = new Set<string>(
      batch.filter((id) => !work.some((w) => w.target.datasetId === id)),
    );
    let session: ReconcileSession | null = null;
    const stamped: string[] = [];

    let failed = false;
    try {
      for (const { target: dataset, rows } of work) {
        if (response.stopped) break;
        const mine = rows.filter((row) => !target || row.userId === target.id);
        const entry = (
          row: (typeof rows)[number],
          githubState: CollaboratorGithubState | null,
          outcome: CollaboratorReconcileGrant["outcome"],
        ): CollaboratorReconcileGrant => ({
          dataset_id: dataset.datasetId,
          username: row.username,
          github_state: githubState,
          outcome,
        });

        // Nobody here that GitHub could be asked about: say so, and ask nothing.
        if (!mine.some((row) => row.handle?.trim())) {
          for (const row of mine) response.grants.push(entry(row, null, "no_handle"));
          finished.add(dataset.datasetId);
          continue;
        }

        if (session?.deadline.aborted) {
          response.stopped = "deadline";
          break;
        }
        try {
          session ??= await openReconcileSession(c.env, bounds.deadlineMs);
        } catch (e) {
          console.error(`${TAG} admin: no GitHub token: ${errText(e)}`);
          response.stopped = "github_unavailable";
          break;
        }

        const result = await reconcileGrantRows(db, session, dataset, rows, { apply });
        if (!result.available && session.deadline.aborted) {
          // The call's own deadline cut the read short: that is not GitHub being unreadable, and
          // the dataset is not finished, so the next call reads it.
          for (const row of mine) response.grants.push(entry(row, null, "not_reached"));
          response.stopped = "deadline";
          break;
        }
        if (!result.available) {
          console.error(`${TAG} admin: ${dataset.datasetId} unavailable (${result.detail})`);
          response.unavailable.push(dataset.datasetId);
          for (const row of mine) response.grants.push(entry(row, null, "github_unavailable"));
          finished.add(dataset.datasetId);
          continue;
        }
        if (apply) stamped.push(dataset.datasetId);
        response.stray_invitations += result.strayInvitations;

        // The organization's owners could not be read, so a grant GitHub shows nowhere cannot be
        // called `absent` (an owner has access without being listed). That is GitHub unavailable
        // for this call: stop with the dataset unfinished, so the next call reads it again.
        const ownersUnread = mine.some(
          (row) =>
            result.findings.find((f) => f.userId === row.userId)?.undetermined ===
            "owners_unavailable",
        );
        if (ownersUnread) {
          console.error(`${TAG} admin: the organization's owners could not be read; stopping`);
          for (const row of mine) {
            const state = result.findings.find((f) => f.userId === row.userId)?.state ?? null;
            response.grants.push(
              entry(row, state, state === null ? "undetermined" : apply ? "stamped" : "read"),
            );
          }
          response.stopped = "github_unavailable";
          break;
        }

        if (
          apply &&
          (isExactProduction(c.env) || isDevOwnedDatasetId(dataset.datasetId)) &&
          result.findings.some(
            (f) => f.state === "accepted" && mine.some((r) => r.userId === f.userId),
          )
        ) {
          await reconcileDirectRoles(db, session, dataset, target?.id ?? null, response);
        }

        let withoutPush = false;
        let finishedHere = true;
        for (const row of mine) {
          const finding = result.findings.find((f) => f.userId === row.userId);
          if (!finding || finding.state === null) {
            response.grants.push(
              entry(
                row,
                null,
                finding?.undetermined === "no_handle" ? "no_handle" : "undetermined",
              ),
            );
            continue;
          }
          response.states[finding.state] = (response.states[finding.state] ?? 0) + 1;
          withoutPush ||= finding.withoutPush;
          const dead = finding.state === "expired" || finding.state === "absent";
          if (!reinvite || !dead || !row.handle) {
            response.grants.push(entry(row, finding.state, apply ? "stamped" : "read"));
            continue;
          }
          if (row.status !== "approved") {
            response.grants.push(entry(row, finding.state, "account_not_active"));
            continue;
          }
          if (!apply) {
            response.would_renew++;
            response.grants.push(entry(row, finding.state, "would_renew"));
            continue;
          }
          if (response.stopped) {
            response.grants.push(entry(row, finding.state, "not_reached"));
            finishedHere = false;
            continue;
          }
          if (response.renewals_attempted >= bounds.maxRenewals) {
            response.stopped = "renewal_cap";
          } else if (session.deadline.aborted) {
            response.stopped = "deadline";
          }
          if (response.stopped) {
            response.grants.push(entry(row, finding.state, "not_reached"));
            finishedHere = false;
            continue;
          }

          // Renew a dead invitation only when explicitly requested.
          response.renewals_attempted++;
          try {
            const answer = await ensureCollaboratorGrant(c.env, db, {
              repoName: dataset.repo,
              datasetPk: dataset.pk,
              datasetId: dataset.datasetId,
              granteeUserId: row.userId,
              granteeGithubUsername: row.handle,
              grantedBy: actor.id,
              accessType: "invited",
              attestation: null,
            });
            if (answer.code === "sent" || answer.code === "resent") response.renewed++;
            response.grants.push(entry(row, answer.githubState ?? finding.state, answer.code));
            if (answer.code === "github_unavailable") {
              response.stopped = "github_unavailable";
              finishedHere = false;
            }
          } catch (e) {
            if (!(e instanceof GrantRecordError)) throw e;
            response.grants.push(entry(row, finding.state, "record_failed"));
            response.stopped = "record_failed";
            finishedHere = false;
          }
        }
        if (withoutPush) {
          response.accepted_without_push.count++;
          response.accepted_without_push.dataset_ids.push(dataset.datasetId);
        }
        if (finishedHere) finished.add(dataset.datasetId);
      }
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      const page = collaboratorReconcilePage(ids, after, limit, finished);
      response.remaining = page.remaining;
      response.next_after = page.next_after;
      // In a `finally`: a call that throws after earlier datasets were stamped or renewed still
      // leaves the record of what it did, and that it ended in an error.
      if (apply) {
        try {
          await db
            .prepare(
              "INSERT INTO audit_log (user_id, action, resource_type, resource_id, details) VALUES (?, 'collaborators_reconciled', 'collaborators', ?, ?)",
            )
            .bind(
              actor.id,
              body.dataset_id ?? `user:${target?.id ?? ""}`,
              JSON.stringify({
                target_user_id: target?.id ?? null,
                reinvite,
                dataset_ids: stamped,
                unavailable: response.unavailable,
                states: response.states,
                renewed: response.renewed,
                renewals_attempted: response.renewals_attempted,
                remaining: response.remaining,
                stopped: response.stopped,
                accepted_without_push: response.accepted_without_push.count,
                stray_invitations: response.stray_invitations,
                demoted: response.demoted,
                promoted: response.promoted,
                untouched: response.untouched,
                role_errors: response.role_errors,
                ended_in_error: failed,
              }),
            )
            .run();
        } catch (e) {
          console.error(`${TAG} admin: audit log write failed: ${errText(e)}`);
        }
      }
    }

    return c.json(response);
  });
}
