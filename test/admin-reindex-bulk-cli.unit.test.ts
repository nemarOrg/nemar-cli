/**
 * `nemar admin dataset reindex --all/--stale/--missing-metadata` walks the bulk route's keyset
 * cursor page by page (#1555): the server takes on at most 10 datasets per request, so the CLI
 * follows `last_id` until `has_more` is false, totals the Claude spend across pages, and on a
 * failed page stops with the `--after` value to resume from.
 *
 * Driven through the real entry point against a recording Bun.serve stand-in that pages a fixed
 * list of twelve dataset ids by the request's own `after`, the way the route does.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
 */

import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import {
  type CliRun,
  type RecordedRequest,
  startIsolatedCli,
  stripAnsi,
} from "./helpers/isolated-cli";

setDefaultTimeout(30_000);

const IDS = Array.from({ length: 12 }, (_, i) => `nm${String(i + 1).padStart(6, "0")}`);
const PAGE = 5;
const USAGE = { calls: 2, input_tokens: 100, output_tokens: 10, est_cost_usd: 0.0125 };

/** When set, the request whose `after` equals this cursor answers 500. */
let failAfter: string | null = null;
/** When true, the stand-in answers like a server without paging: everything, no cursor fields. */
let unpaged = false;
/** When true, every page says there is more but its cursor never moves past nm000005. */
let stuck = false;

function answer(req: RecordedRequest): Response {
  if (req.path !== "/admin/datasets/reindex/bulk") {
    return Response.json({ error: "not stood in" }, { status: 500 });
  }
  const body = req.body ?? {};
  const after = typeof body.after === "string" ? body.after : "";
  if (body.dry_run === true) {
    return Response.json({
      filter: body.filter,
      dry_run: true,
      total: IDS.length,
      datasets: IDS,
      elapsed_ms: 1,
    });
  }
  // Like the route: a paged request names its limit; one without it is refused when the
  // match is larger than a page.
  if (!unpaged && typeof body.limit !== "number") {
    return Response.json({ error: "update the CLI" }, { status: 409 });
  }
  if (failAfter !== null && after === failAfter) {
    return Response.json({ error: "Worker exceeded its subrequest limit" }, { status: 500 });
  }
  const ids = unpaged
    ? IDS
    : IDS.filter((id) => id > after).slice(0, stuck ? PAGE : (body.limit as number));
  const results = ids.map((dataset_id) => ({
    dataset_id,
    enrichment: { status: "ok", llm_usage: USAGE },
    sync: { status: "ok" },
  }));
  return Response.json({
    filter: body.filter,
    total: results.length,
    results,
    llm_usage_total: {
      calls: USAGE.calls * ids.length,
      input_tokens: USAGE.input_tokens * ids.length,
      output_tokens: USAGE.output_tokens * ids.length,
      est_cost_usd: USAGE.est_cost_usd * ids.length,
    },
    ...(!unpaged && {
      last_id: stuck ? "nm000005" : (ids.at(-1) ?? after),
      has_more: stuck || ids.length === body.limit,
    }),
    elapsed_ms: 1,
  });
}

const cli = startIsolatedCli(answer);

async function reindex(...args: string[]): Promise<CliRun> {
  // The stored account already points at the stand-in; the override is set too, so no
  // invocation here can fall through to the production API.
  const r = await cli.runRaw(["admin", "dataset", "reindex", ...args], {
    [API_URL_OVERRIDE_ENV]: standInUrl(),
  });
  return { ...r, stdout: stripAnsi(r.stdout), stderr: stripAnsi(r.stderr) };
}

/** The stand-in's URL, read back from the account the helper wrote. */
function standInUrl(): string {
  const config = JSON.parse(
    readFileSync(join(cli.env().NEMAR_CONFIG_DIR as string, "config.json"), "utf8"),
  ) as { accounts: { root: { apiUrl: string } } };
  return config.accounts.root.apiUrl;
}

const bulkRequests = (): RecordedRequest[] =>
  cli.requests.filter((r) => r.path === "/admin/datasets/reindex/bulk");

const bulkCursors = (): (string | undefined)[] =>
  cli.requests
    .filter((r) => r.path === "/admin/datasets/reindex/bulk")
    .map((r) => (r.body?.after as string | undefined) ?? undefined);

beforeEach(() => {
  cli.reset();
  failAfter = null;
  unpaged = false;
  stuck = false;
});

afterAll(() => cli.stop());

describe("admin dataset reindex bulk paging (#1555)", () => {
  test("--all follows last_id until has_more is false and reindexes every dataset once", async () => {
    const r = await reindex("--all");
    expect(r.exitCode).toBe(0);
    expect(bulkCursors()).toEqual([undefined, "nm000005", "nm000010"]);
    for (const id of IDS) expect(r.stdout.split(id).length - 1).toBe(1);
    expect(r.stdout).toContain("12/12 datasets reindexed");
    // The server reads `limit` as the paging opt-in, so every request names it.
    expect(bulkRequests().map((q) => q.body?.limit)).toEqual([PAGE, PAGE, PAGE]);
  });

  test("--json totals results and Claude spend across every page", async () => {
    const r = await reindex("--stale", "--json");
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout) as {
      total: number;
      results: { dataset_id: string }[];
      llm_usage_total: typeof USAGE;
    };
    expect(out.results.map((x) => x.dataset_id)).toEqual(IDS);
    expect(out.total).toBe(12);
    expect(out.llm_usage_total.calls).toBe(24);
    expect(out.llm_usage_total.input_tokens).toBe(1200);
    expect(out.llm_usage_total.est_cost_usd).toBe(0.15);
  });

  test("a failed page stops the walk and names the cursor to resume from", async () => {
    failAfter = "nm000005";
    const r = await reindex("--missing-metadata");
    expect(r.exitCode).toBe(1);
    expect(bulkCursors().at(-1)).toBe("nm000005");
    expect(bulkCursors()).not.toContain("nm000010");
    expect(r.stderr).toContain("5 datasets were reindexed before the stop");
    expect(r.stderr).toContain("Resume with --after nm000005");
  });

  test("--json on a failed page prints the partial aggregate and the cursor to resume from", async () => {
    failAfter = "nm000010";
    const r = await reindex("--all", "--json");
    expect(r.exitCode).toBe(1);
    const out = JSON.parse(r.stdout) as {
      total: number;
      results: { dataset_id: string }[];
      llm_usage_total: typeof USAGE;
      error: string;
      resume_after: string | null;
    };
    expect(out.results.map((x) => x.dataset_id)).toEqual(IDS.slice(0, 10));
    expect(out.total).toBe(10);
    expect(out.llm_usage_total.calls).toBe(20);
    expect(out.resume_after).toBe("nm000010");
    expect(out.error).toContain("subrequest limit");
  });

  test("a cursor that does not advance stops the walk after a bounded number of requests", async () => {
    stuck = true;
    const r = await reindex("--all");
    expect(r.exitCode).toBe(1);
    expect(bulkCursors()).toEqual([undefined, "nm000005"]);
    expect(r.stderr).toContain("does not advance past nm000005");
    expect(r.stderr).toContain("Resume with --after nm000005");
  });

  test("--after must be a dataset id", async () => {
    const r = await reindex("--all", "--after", "nm5; drop");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("is not a dataset id");
    expect(bulkRequests()).toEqual([]);
  });

  test("--after starts the walk past the given dataset", async () => {
    const r = await reindex("--all", "--after", "nm000010");
    expect(r.exitCode).toBe(0);
    expect(bulkCursors()).toEqual(["nm000010"]);
    expect(r.stdout).toContain("2/2 datasets reindexed");
  });

  test("a server without paging is asked once", async () => {
    unpaged = true;
    const r = await reindex("--all");
    expect(r.exitCode).toBe(0);
    expect(bulkCursors()).toEqual([undefined]);
    expect(r.stdout).toContain("12/12 datasets reindexed");
  });

  test("--dry-run stays one unpaged request", async () => {
    const r = await reindex("--all", "--dry-run");
    expect(r.exitCode).toBe(0);
    expect(bulkCursors()).toEqual([undefined]);
    expect(r.stderr).toContain("12 datasets match filter=all"); // the spinner writes to stderr
    expect(r.stdout).toContain("nm000012");
  });

  test("--after is refused with --dry-run and with a single dataset id", async () => {
    const dry = await reindex("--all", "--dry-run", "--after", "nm000005");
    expect(dry.exitCode).toBe(1);
    const single = await reindex("nm000001", "--after", "nm000005");
    expect(single.exitCode).toBe(1);
    expect(bulkCursors()).toEqual([]);
  });
});
