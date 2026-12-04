/**
 * `dispatchOpenNeuroImportWorkflow` (src/commands/admin.ts), the CLI's dispatch of
 * onboard-openneuro runs (ADR 0154). It reads the org copy of the workflow first:
 *   - per-dataset group live: one run per id, at most the queue's headroom (40 minus the queued
 *     runs), more than 40 refused without `force`;
 *   - old group, or unreadable: the old comma-joined runs in chunks of 30.
 * Both read through `gh api`, so the test runs the real function against a stand-in `gh` on PATH
 * that answers those reads and records every run it is asked for; nothing reaches GitHub. The lease
 * goes through the CLI's real API client to a Bun.serve stand-in of the admin API, which records
 * each `POST /admin/imports/dispatch-lease` it receives; the route itself is tested in
 * backend/test/imports-dispatch-cooldown-route.test.ts.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_DATASETS_PER_DISPATCH,
  PER_DATASET_CONCURRENCY_GROUP,
  chunkDatasetIds,
  dispatchOpenNeuroImportWorkflow,
} from "../src/commands/admin";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";

let dir = "";
let savedPath: string | undefined;
let savedConfigDir: string | undefined;
let savedApiUrl: string | undefined;

/** The admin API stand-in: what it answers the lease with, and every lease request it received. */
const api = {
  leaseStatus: 200,
  leases: [] as Array<{ auth: string | null; source_ids: string[] }>,
};
let apiServer: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  apiServer = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname === "/admin/imports/dispatch-lease") {
        const body = (await req.json()) as { source_ids: string[] };
        api.leases.push({ auth: req.headers.get("authorization"), source_ids: body.source_ids });
        if (api.leaseStatus !== 200) {
          return Response.json({ error: "lease write failed" }, { status: api.leaseStatus });
        }
        return Response.json({ leased: body.source_ids.length });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
});
afterAll(() => {
  apiServer.stop(true);
});
const leases = () => api.leases.map((l) => l.source_ids);

/**
 * A `gh` that answers the org-copy read (`org`: the per-dataset group, the old one, or a failure),
 * the queued-runs read (`queued`), and records each `workflow run` in `runs`; it fails the run
 * whose arguments contain `failOn`.
 */
function standInGh(opts: {
  org: "live" | "old" | "unreadable";
  queued?: number;
  failOn?: string;
}): void {
  const group =
    opts.org === "live"
      ? PER_DATASET_CONCURRENCY_GROUP
      : "onboard-openneuro-$" + "{{ github.ref }}";
  writeFileSync(join(dir, "workflow.yml"), `concurrency:\n  group: ${group}\n`);
  const script = `#!/bin/sh
case "$*" in
  *contents/.github/workflows/onboard-openneuro.yml*)
    ${opts.org === "unreadable" ? 'echo "HTTP 404" >&2; exit 1' : `cat "${dir}/workflow.yml"; exit 0`};;
  *actions/runs*) echo "${opts.queued ?? 0}"; exit 0;;
  "workflow run"*)
    echo "$*" >> "${dir}/runs"
    case "$*" in *"${opts.failOn ?? "__never__"}"*) echo "HTTP 422: refused" >&2; exit 1;; esac
    exit 0;;
esac
echo "unexpected gh $*" >&2; exit 2
`;
  writeFileSync(join(dir, "gh"), script);
  chmodSync(join(dir, "gh"), 0o755);
}
const runs = () => {
  try {
    return readFileSync(join(dir, "runs"), "utf8")
      .trim()
      .split("\n")
      .map((l) => l.replace(/^.*openneuro_ids=/, ""));
  } catch {
    return [];
  }
};
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `ds${String(i + 1).padStart(6, "0")}`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "p3-gh-standin-"));
  savedPath = process.env.PATH;
  process.env.PATH = `${dir}:${savedPath ?? ""}`;
  // An admin's CLI config, and the API pointed at the stand-in.
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      activeAccount: "leaseadmin",
      accounts: { leaseadmin: { apiKey: "lease-key" } },
    }),
  );
  savedConfigDir = process.env.NEMAR_CONFIG_DIR;
  process.env.NEMAR_CONFIG_DIR = dir;
  savedApiUrl = process.env[API_URL_OVERRIDE_ENV];
  process.env[API_URL_OVERRIDE_ENV] = `http://127.0.0.1:${apiServer.port}`;
  api.leaseStatus = 200;
  api.leases = [];
});

afterEach(() => {
  process.env.PATH = savedPath;
  for (const [name, value] of [
    ["NEMAR_CONFIG_DIR", savedConfigDir],
    [API_URL_OVERRIDE_ENV, savedApiUrl],
  ] as const) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("the per-dataset org copy is live", () => {
  test("three ids are three runs, one id each, leased first", async () => {
    standInGh({ org: "live" });
    const r = await dispatchOpenNeuroImportWorkflow(ids(3));
    expect(r).toEqual({ ok: true, sent: ids(3), notSent: [], perDataset: true });
    expect(runs()).toEqual(ids(3));
    expect(api.leases).toEqual([{ auth: "Bearer lease-key", source_ids: ids(3) }]);
  });

  test("the queue's headroom cuts the batch, and the rest come back to send later", async () => {
    standInGh({ org: "live", queued: 38 });
    const r = await dispatchOpenNeuroImportWorkflow(ids(3));
    expect(r).toEqual({ ok: true, sent: ids(2), notSent: ["ds000003"], perDataset: true });
    expect(runs()).toEqual(ids(2));
    expect(leases()).toEqual([ids(2)]);
  });

  test("more than 40 ids are refused without force; with force all go, one each", async () => {
    standInGh({ org: "live", queued: 10 });
    const refused = await dispatchOpenNeuroImportWorkflow(ids(41), undefined);
    expect(refused.ok).toBe(false);
    expect(runs()).toEqual([]);
    expect(leases()).toEqual([]);
    const forced = await dispatchOpenNeuroImportWorkflow(ids(41), undefined, { force: true });
    expect(forced.ok && forced.sent.length).toBe(41);
    expect(runs()).toEqual(ids(41));
  });

  test("a lease the server cannot write (HTTP 500) sends nothing", async () => {
    standInGh({ org: "live" });
    api.leaseStatus = 500;
    const r = await dispatchOpenNeuroImportWorkflow(ids(2));
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain("could not lease the datasets on the server");
    expect(leases()).toEqual([ids(2)]);
    expect(runs()).toEqual([]);
  });

  test("a run that does not dispatch stops the rest and names what was not sent", async () => {
    standInGh({ org: "live", failOn: "ds000002" });
    const r = await dispatchOpenNeuroImportWorkflow(ids(3));
    expect(r).toEqual({
      ok: false,
      error: "ds000002 (run 2 of 3): HTTP 422: refused; not sent: ds000003",
    });
  });

  test("a tag goes with its one dataset", async () => {
    standInGh({ org: "live" });
    await dispatchOpenNeuroImportWorkflow(["ds004362"], "1.0.1");
    expect(runs()).toEqual(["ds004362 --field openneuro_tag=1.0.1"]);
  });
});

describe("the old org copy, or one that cannot be read", () => {
  for (const org of ["old", "unreadable"] as const) {
    test(`${org}: the old comma-joined runs, in chunks of 30, the queue not read`, async () => {
      standInGh({ org, queued: 99 });
      const r = await dispatchOpenNeuroImportWorkflow(ids(35), undefined);
      expect(r).toEqual({ ok: true, sent: ids(35), notSent: [], perDataset: false });
      expect(runs()).toEqual([ids(35).slice(0, 30).join(","), ids(35).slice(30).join(",")]);
      expect(leases()).toEqual([ids(35)]);
    });
  }

  test("chunkDatasetIds keeps order in chunks of 30", () => {
    expect(MAX_DATASETS_PER_DISPATCH).toBe(30);
    expect(chunkDatasetIds([])).toEqual([]);
    expect(chunkDatasetIds(ids(61)).map((c) => c.length)).toEqual([30, 30, 1]);
    expect(chunkDatasetIds(ids(61)).flat()).toEqual(ids(61));
  });
});

describe("the CLI looks for the group the workflow declares", () => {
  test("PER_DATASET_CONCURRENCY_GROUP is the authoring copy's group", () => {
    const yml = readFileSync(
      join(import.meta.dir, "..", ".github", "dataset-workflows", "onboard-openneuro.yml"),
      "utf8",
    );
    expect(yml.split("\n").map((l) => l.trim())).toContain(
      `group: ${PER_DATASET_CONCURRENCY_GROUP}`,
    );
  });
});
