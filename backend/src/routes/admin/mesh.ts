/**
 * The MeSH mirror's administration: its state and freshness, and one sync step on demand.
 *
 *   GET  /admin/mesh        { state, freshness }
 *   POST /admin/mesh/sync   one step of services/mesh/sync.ts; optional body { "force": boolean }
 *
 * Admin and owner, through the router's middleware. A step is one bounded unit of work, so a
 * whole sync is a loop of requests (`nemar admin mesh sync`), each audit-logged.
 */

import { z } from "zod";
import { auditLogStatement } from "../../db/audit-log";
import { meshMirrorFreshness, readMeshMirrorState } from "../../services/mesh/store";
import { runMeshSyncStep } from "../../services/mesh/sync";
import type { AdminRouter } from "./shared";

const syncBodySchema = z.object({ force: z.boolean().optional() }).strict();

export function registerMeshAdminRoutes(admin: AdminRouter): void {
  admin.get("/mesh", async (c) => {
    const state = await readMeshMirrorState(c.env.DB);
    return c.json({ state, freshness: meshMirrorFreshness(state, new Date()) });
  });

  admin.post("/mesh/sync", async (c) => {
    const text = await c.req.text();
    let raw: unknown = {};
    if (text.trim() !== "") {
      try {
        raw = JSON.parse(text);
      } catch {
        return c.json({ error: 'The body must be JSON: {} or {"force": true}.' }, 400);
      }
    }
    const parsed = syncBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: 'The body takes only "force", a boolean.', details: parsed.error.issues },
        400,
      );
    }
    const force = parsed.data.force === true;
    const result = await runMeshSyncStep(c.env, { force });
    await auditLogStatement(c.env.DB, {
      userId: c.get("user").id,
      action: "mesh_sync_step",
      resourceType: "mesh_release",
      resourceId: result.generation === undefined ? null : String(result.generation),
      details: JSON.stringify({
        step: result.step,
        generation: result.generation ?? null,
        force,
      }),
    }).run();
    return c.json(result);
  });
}
