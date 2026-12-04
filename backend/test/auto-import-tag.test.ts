/**
 * The real auto-import tick dispatches exactly one dataset and pins the import
 * and audit row to the tag discovery saw. OpenNeuro and GitHub are loopback
 * HTTP stand-ins, and SQLite uses the production schema.
 *
 * CI TIER: unit-pure. Both HTTP services run on loopback.
 */

import { describe, expect, test } from "bun:test";
import { autoImportTick } from "../src/services/auto-import";
import { OPENNEURO_GRAPHQL_URL } from "../src/services/openneuro-discovery";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const UPSTREAM_ID = "ds000248";
const UPSTREAM_TAG = "1.2.4";

describe("autoImportTick dispatches at the discovered tag", () => {
  test("the dispatch payload and the audit row carry the tag OpenNeuro reports as latest", async () => {
    const db = freshDb();
    const dispatches: Array<{ path: string; body: Record<string, unknown> }> = [];
    const edges = [
      { id: UPSTREAM_ID, tag: UPSTREAM_TAG },
      { id: "ds000249", tag: "2.0.0" },
    ].map(({ id, tag }) => ({
      node: { id, latestSnapshot: { tag, summary: { modalities: ["eeg"] } } },
    }));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (req.method !== "POST") return new Response(null, { status: 405 });
        if (path === "/crn/graphql") {
          return Response.json({
            data: { datasets: { edges, pageInfo: { count: edges.length, hasNextPage: false } } },
          });
        }
        if (path.endsWith("/dispatches")) {
          dispatches.push({ path, body: (await req.json()) as Record<string, unknown> });
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      },
    });
    const seams = globalThis as { NEMAR_GITHUB_API_URL?: string };
    const priorGithub = seams.NEMAR_GITHUB_API_URL;
    const priorFetch = globalThis.fetch;
    seams.NEMAR_GITHUB_API_URL = server.url.origin;
    // Discovery has no endpoint binding. Route its exact URL to the stand-in and keep HTTP local.
    globalThis.fetch = ((input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const target = url.href === OPENNEURO_GRAPHQL_URL ? new URL(url.pathname, server.url) : url;
      if (target.origin !== server.url.origin) {
        throw new Error(`Unexpected HTTP origin in auto-import test: ${target.origin}`);
      }
      return priorFetch(input instanceof Request ? new Request(target, input) : target, {
        ...init,
        redirect: "error",
      });
    }) as typeof fetch;

    try {
      const env = {
        DB: realD1(db),
        ENVIRONMENT: "production",
        AUTO_IMPORT_ENABLED: "true",
        GITHUB_ADMIN_PAT: "test-pat",
      } as unknown as Bindings;

      await autoImportTick(env);

      // Both datasets are eligible. The tick dispatches the first in discovered order.
      expect(dispatches).toHaveLength(1);
      expect(dispatches[0]).toMatchObject({
        path: "/repos/nemarDatasets/.github/dispatches",
        body: {
          event_type: "onboard-openneuro",
          client_payload: { openneuro_ids: UPSTREAM_ID, openneuro_tag: UPSTREAM_TAG },
        },
      });

      const audit = db
        .query("SELECT resource_id, details FROM audit_log WHERE action = 'auto_import_dispatch'")
        .get() as { resource_id: string; details: string };
      expect(audit.resource_id).toBe(UPSTREAM_ID);
      expect(JSON.parse(audit.details)).toMatchObject({ tag: UPSTREAM_TAG, candidates: 2 });
    } finally {
      globalThis.fetch = priorFetch;
      seams.NEMAR_GITHUB_API_URL = priorGithub;
      server.stop(true);
      db.close();
    }
  });
});
