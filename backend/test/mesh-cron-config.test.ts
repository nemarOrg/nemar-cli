/**
 * The MeSH sync cron's pure parts: which run summaries are logged as errors, over every step the
 * loop can end on and every freshness status, and the committed triggers, parsed from
 * `backend/wrangler-sccn.toml` (the mirror's cron in production's crons, not in staging's).
 *
 * MUTATIONS (each fails a test below): drop a step or the freshness from the error rule in
 * `meshCronLogLine`; add the cron to `[env.dev.triggers]`.
 *
 * CI TIER: unit-pure. No database, no network, nothing spawned.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MESH_SYNC_CRON, meshCronLogLine } from "../src/services/mesh/cron";

describe("meshCronLogLine", () => {
  const STEPS = [
    "loaded_chunk",
    "activated",
    "activation_refused",
    "abandoned",
    "purged",
    "checked_unchanged",
    "skipped_refused",
    "load_started",
    "idle",
    "failed",
    null,
  ] as const;
  const FAILED_STEPS = new Set<string | null>(["activation_refused", "abandoned", "failed"]);

  for (const last of STEPS) {
    for (const status of ["current", "stale", "empty"] as const) {
      const error = FAILED_STEPS.has(last) || status !== "current";
      test(`last=${last} freshness=${status} is ${error ? "an error" : "routine"}`, () => {
        const out = meshCronLogLine({
          steps: 1,
          last,
          freshness: { status, reasons: status === "stale" ? ["behind_year"] : [] },
          alerted: [],
        });
        expect(out.error).toBe(error);
        expect(out.line).toBe(
          `[mesh-sync] steps=1 last=${last ?? "none"} freshness=${status} reasons=${status === "stale" ? "behind_year" : "none"} alerted=none`,
        );
      });
    }
  }
});

describe("wrangler-sccn.toml", () => {
  const config = Bun.TOML.parse(
    readFileSync(join(import.meta.dir, "../wrangler-sccn.toml"), "utf8"),
  ) as {
    triggers?: { crons?: string[] };
    env?: { dev?: { triggers?: { crons?: string[] } } };
  };

  test("the mirror's cron fires in production only", () => {
    expect(config.triggers?.crons).toContain(MESH_SYNC_CRON);
    expect(config.env?.dev?.triggers?.crons ?? []).not.toContain(MESH_SYNC_CRON);
  });
});
