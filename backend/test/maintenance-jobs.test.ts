/**
 * Which scheduled jobs run while MAINTENANCE_MODE is on (#3310), through the real `beat`.
 *
 * CI TIER: unit-pure. A D1 in memory; no network.
 */

import { expect, test } from "bun:test";
import { MAINTENANCE_JOBS } from "../src/services/cron-safety";
import { MaintenanceSkip, beat, heartbeatHandlers } from "../src/services/heartbeat";
import { HEARTBEAT_REGISTRY } from "../src/services/heartbeat-registry";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { logged } from "./helpers/logs";

/** Runs `ids` as jobs of one tick and returns those whose work ran. */
async function ran(ids: string[], mode?: string): Promise<string[]> {
  const done: string[] = [];
  const waits: Promise<unknown>[] = [];
  const handlers = heartbeatHandlers({
    scheduled: async () => {
      for (const id of ids) {
        beat(id, () => done.push(id)).catch((err) => {
          if (!(err instanceof MaintenanceSkip)) throw err;
        });
      }
    },
  } as unknown as Parameters<typeof heartbeatHandlers>[0]);
  await logged(async () => {
    await handlers.scheduled(
      { cron: "*/30 * * * *", scheduledTime: 0 } as ScheduledEvent,
      { DB: realD1(freshDb()), MAINTENANCE_MODE: mode } as unknown as Bindings,
      { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext,
    );
    await Promise.all(waits);
  });
  return done;
}

const WORKER_JOBS = HEARTBEAT_REGISTRY.filter(
  ({ id, source }) => source === "worker" && !id.startsWith("tick-"),
).map(({ id }) => id);

test("every id in the list is a registered Worker job", () => {
  expect([...MAINTENANCE_JOBS].filter((id) => !WORKER_JOBS.includes(id))).toEqual([]);
});

test("maintenance runs the listed jobs and nothing else; off runs all", async () => {
  for (const mode of ["read-only", "full"]) {
    expect((await ran(WORKER_JOBS, mode)).sort()).toEqual([...MAINTENANCE_JOBS].sort());
  }
  expect(await ran(WORKER_JOBS)).toEqual(WORKER_JOBS);
});

test("no job that sends publication mail or starts a screen is in the list", () => {
  for (const id of [
    "auto-deny-digest",
    "auto-deny-resume",
    "identifier-screen-sweep",
    "identifier-sweep",
    "import-release-sweep",
    "publication-pending-sweep",
    "publication-review-sweep",
    "scheduled-cleanup",
  ]) {
    expect(WORKER_JOBS).toContain(id);
    expect(MAINTENANCE_JOBS.has(id)).toBe(false);
  }
});
