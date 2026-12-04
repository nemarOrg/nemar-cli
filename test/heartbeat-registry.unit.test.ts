/**
 * The heartbeat registry's class guard (the ADR "Every scheduled job reports to one heartbeat ledger"):
 * a new Worker trigger or a new scheduled workflow in this repository is not merged without a registry
 * entry, and an entry cannot outlive the trigger or workflow it names.
 *
 * Read from the real files: `backend/wrangler-sccn.toml` (Bun's TOML parser, every environment's
 * `triggers`) and every `.github/workflows/*.yml` (the repository's `yaml` dependency, `on.schedule`).
 * Workflows in other repositories cannot be read here; the daily check's read of each repository's
 * scheduled runs covers them at run time.
 *
 * MUTATIONS (each fails a case below): change a registered workflow's `cron`; drop a trigger's cron from
 * `tick-daily`; add a scheduled workflow without an entry (a temporary file in `.github/workflows/`);
 * register a 45th Worker job; give a daily job a grace other than 360.
 *
 * CI TIER: unit-pure. Offline: it reads files from disk and runs nothing.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  HEARTBEAT_REGISTRY,
  type HeartbeatEntry,
  tickEntryForCron,
  workerJobIds,
} from "../backend/src/services/heartbeat-registry";

const ROOT = new URL("..", import.meta.url).pathname;
const WORKFLOWS = join(ROOT, ".github/workflows");
const THIS_REPO = "nemarOrg/nemar-cli";

/** Every `crons` list under any `triggers` table of the Worker's configuration, every environment's. */
function wranglerCrons(): string[] {
  const config = Bun.TOML.parse(readFileSync(join(ROOT, "backend/wrangler-sccn.toml"), "utf8"));
  const found: string[] = [];
  const walk = (node: unknown, key: string | null) => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return;
    const table = node as Record<string, unknown>;
    if (key === "triggers") {
      const crons = table.crons;
      if (!Array.isArray(crons)) throw new Error("a triggers table without a crons list");
      found.push(...crons.map(String));
    }
    for (const [k, v] of Object.entries(table)) walk(v, k);
  };
  walk(config, null);
  return found;
}

/** Each scheduled workflow file of this repository with its cron expressions. */
function scheduledWorkflows(): { file: string; crons: string[] }[] {
  return readdirSync(WORKFLOWS)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .sort()
    .flatMap((file) => {
      const doc = parse(readFileSync(join(WORKFLOWS, file), "utf8")) as {
        on?: { schedule?: { cron?: unknown }[] } | string | string[];
      } | null;
      const on = doc?.on;
      if (typeof on !== "object" || on === null || Array.isArray(on) || !on.schedule) return [];
      return [{ file, crons: on.schedule.map((s) => String(s.cron)) }];
    });
}

const byId = (id: string): HeartbeatEntry | undefined =>
  HEARTBEAT_REGISTRY.find((entry) => entry.id === id);

describe("the registry's entries", () => {
  test("ids are unique, `[a-z0-9-]` and at most 64 characters (the ledger's CHECK)", () => {
    const ids = HEARTBEAT_REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,64}$/);
  });

  test("the registry and every entry in it are frozen", () => {
    expect(Object.isFrozen(HEARTBEAT_REGISTRY)).toBe(true);
    for (const entry of HEARTBEAT_REGISTRY) {
      expect(Object.isFrozen(entry)).toBe(true);
      if (entry.crons) expect(Object.isFrozen(entry.crons)).toBe(true);
    }
  });

  test("44 Worker jobs: 17 on the 30-minute trigger and 27 on the daily one", () => {
    expect(workerJobIds("30m")).toHaveLength(17);
    expect(workerJobIds("daily")).toHaveLength(27);
    const workers = HEARTBEAT_REGISTRY.filter((e) => e.source === "worker");
    // The 44 jobs and the two triggers.
    expect(workers).toHaveLength(46);
    expect(workers.filter((e) => e.crons).map((e) => e.id)).toEqual(["tick-30m", "tick-daily"]);
  });

  test("each source carries its own fields and no other source's", () => {
    for (const e of HEARTBEAT_REGISTRY) {
      const fields = {
        tick: e.tick !== undefined,
        crons: e.crons !== undefined,
        repo: e.repo !== undefined,
        workflow: e.workflow !== undefined,
        cron: e.cron !== undefined,
        pushSource: e.pushSource !== undefined,
      };
      if (e.source === "worker") {
        expect({ id: e.id, ...fields, xor: fields.tick !== fields.crons }).toEqual({
          id: e.id,
          ...fields,
          repo: false,
          workflow: false,
          cron: false,
          pushSource: false,
          xor: true,
        });
        expect(e.wired).toBe(true);
      } else if (e.source === "github") {
        expect({ id: e.id, ...fields }).toEqual({
          id: e.id,
          tick: false,
          crons: false,
          repo: true,
          workflow: true,
          cron: true,
          pushSource: false,
        });
        expect(e.repo).toMatch(/^nemarOrg\/[A-Za-z0-9._-]+$/);
      } else {
        expect({ id: e.id, ...fields }).toEqual({
          id: e.id,
          tick: false,
          crons: false,
          repo: false,
          workflow: false,
          cron: true,
          pushSource: true,
        });
      }
    }
  });

  test("grace: 90 min for 30-minute jobs, 6 h daily, a day weekly; pulled and pushed sources max(2 h, a quarter)", () => {
    for (const e of HEARTBEAT_REGISTRY) {
      if (e.source === "worker") {
        const expected = { 30: 90, 1440: 360, 10080: 1_440 }[e.everyMinutes as 30 | 1_440 | 10_080];
        expect({ id: e.id, grace: e.graceMinutes }).toEqual({ id: e.id, grace: expected });
      } else {
        expect({ id: e.id, grace: e.graceMinutes }).toEqual({
          id: e.id,
          grace: Math.max(120, Math.ceil(e.everyMinutes / 4)),
        });
      }
    }
    expect(byId("import-weekly")).toMatchObject({ everyMinutes: 10_080, graceMinutes: 1_440 });
  });

  test("`all` environments: exactly the daily jobs outside the production block and the daily trigger", () => {
    expect(
      HEARTBEAT_REGISTRY.filter((e) => e.environments === "all")
        .map((e) => e.id)
        .sort(),
    ).toEqual(
      [
        "citation-sync",
        "data-papers-sync",
        "drain-embedding-dirty",
        "scheduled-cleanup",
        "ticket-retention",
        "tick-daily",
        "zarr-catalog",
        "zarr-fidelity-sweep",
      ].sort(),
    );
  });

  test("not wired: the private backup workflow and the host lines, until the owner wires them", () => {
    expect(
      HEARTBEAT_REGISTRY.filter((e) => !e.wired)
        .map((e) => e.id)
        .sort(),
    ).toEqual(["db-backup", "hallu-sync", "hallu-zarr"]);
  });
});

describe("the class guard: every trigger and scheduled workflow has an entry", () => {
  test("every cron in backend/wrangler-sccn.toml (every environment) fires a trigger entry, and every trigger entry's cron is there", () => {
    const crons = wranglerCrons();
    // Production's two and `[env.dev]`'s one, as read: a parser that found none would pass vacuously.
    expect(crons.length).toBeGreaterThanOrEqual(3);
    for (const cron of crons)
      expect({ cron, entry: tickEntryForCron(cron)?.id ?? null }).not.toEqual({
        cron,
        entry: null,
      });
    const registered = HEARTBEAT_REGISTRY.flatMap((e) => e.crons ?? []);
    expect([...registered].sort()).toEqual([...new Set(crons)].sort());
  });

  test("every .github/workflows file with on.schedule has an entry with this repository, its file and each cron", () => {
    const workflows = scheduledWorkflows();
    expect(workflows.length).toBeGreaterThanOrEqual(4);
    const mine = HEARTBEAT_REGISTRY.filter((e) => e.source === "github" && e.repo === THIS_REPO);
    for (const { file, crons } of workflows) {
      for (const cron of crons) {
        const entry = mine.find((e) => e.workflow === file && e.cron === cron);
        expect({ file, cron, registered: entry !== undefined }).toEqual({
          file,
          cron,
          registered: true,
        });
      }
    }
  });

  test("every entry for this repository names a workflow file that runs on exactly that cron", () => {
    const workflows = scheduledWorkflows();
    for (const e of HEARTBEAT_REGISTRY.filter(
      (x) => x.source === "github" && x.repo === THIS_REPO,
    )) {
      const file = workflows.find((w) => w.file === e.workflow);
      expect({ id: e.id, crons: file?.crons ?? null }).toEqual({
        id: e.id,
        crons: expect.arrayContaining([e.cron]),
      });
    }
  });
});
