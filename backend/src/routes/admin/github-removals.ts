/**
 * The GitHub removals still owed after a collaborator's access ended (#2196):
 *
 *   GET /admin/github-removals   admin and owner: open records (`?all=1` for every record)
 *
 * A record is written when a collaborator is removed, or an account revoked or deleted, and is
 * closed only by the work itself, by being superseded, or by a terminal rule
 * (services/github-removals-owed.ts). There is no resolve route: nothing here is finished by an
 * attestation. The listing never shows a login, and a closed record holds no GitHub identifier at
 * all, so `?all=1` cannot be used to find out who a deleted account was on GitHub. A record with
 * `needs_person_at` set is still open and is no longer retried: someone has to do its work on
 * GitHub (the repository, and the GitHub id or invitation id, are what it keeps for that).
 *
 * The path is its own first segment under the admin router, where no pattern takes a username, so
 * it shadows no account and needs no reserved name.
 */

import { OWED_LISTING_COLUMNS } from "../../services/github-removals-owed";
import type { AdminRouter } from "./shared";

/** The most records one listing returns, oldest first; `open` is the whole count. */
const LISTING_LIMIT = 500;

export function registerGithubRemovalRoutes(admin: AdminRouter) {
  admin.get("/github-removals", async (c) => {
    const db = c.env.DB;
    const all = c.req.query("all") === "1";
    const rows = await db
      .prepare(
        `SELECT ${OWED_LISTING_COLUMNS} FROM github_removals_owed
         ${all ? "" : "WHERE done_at IS NULL"}
         ORDER BY id LIMIT ?`,
      )
      .bind(LISTING_LIMIT)
      .all();
    const open = await db
      .prepare("SELECT COUNT(*) AS n FROM github_removals_owed WHERE done_at IS NULL")
      .first<{ n: number }>();
    const needsPerson = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM github_removals_owed WHERE done_at IS NULL AND needs_person_at IS NOT NULL",
      )
      .first<{ n: number }>();
    return c.json({
      records: rows.results ?? [],
      open: open?.n ?? 0,
      needs_person: needsPerson?.n ?? 0,
      limit: LISTING_LIMIT,
    });
  });
}
