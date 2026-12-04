/**
 * The write flag of the two `admin fleet` commands that had their own spelling (ADR 0135 decision
 * 4): `fleet sweep availability` (formerly `--write`) and `fleet summary check` (formerly `--fix`,
 * with `--yes` to skip its prompt). `--apply` writes and the old spelling is a hidden alias of it.
 * Driven through the real entry point against a recording Bun.serve stand-in, so each assertion is
 * on what reached the backend.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
 */

import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { startIsolatedCli } from "./helpers/isolated-cli";

setDefaultTimeout(30_000);

const COVERAGE = {
  generated_at: "2026-11-23T00:00:00Z",
  target_schema: "2",
  totals: { versions: 2, ok: 1, stale: 1, missing: 0, error: 0 },
  versions: [
    {
      dataset_id: "nm000901",
      version: "1.0.0",
      doi: "10.82901/nemar.nm000901.v1.0.0",
      concept_doi: null,
      state: { kind: "ok", schema_version: "2" },
    },
    {
      dataset_id: "nm000902",
      version: "1.0.0",
      doi: "10.82901/nemar.nm000902.v1.0.0",
      concept_doi: null,
      state: { kind: "stale", schema_version: "1" },
    },
  ],
};

/** What the summary sweep has left before each call: 650 mirrors, 400 a call. */
let summaryLeft = 650;
/** `stuck`: each call stores 50 but the count stays at 300; `none`: a call stores nothing. */
let summaryMode: "drains" | "stuck" | "none" = "drains";

const cli = startIsolatedCli(({ path, query }) => {
  if (path === "/admin/summary/coverage") return Response.json(COVERAGE);
  if (path === "/admin/datasets/availability-report-sweep" && query?.includes("summary-passes")) {
    if (summaryMode !== "drains") {
      const written = summaryMode === "stuck" ? 50 : 0;
      return Response.json({
        summaries: { passes: 1, examined: 50, written, failed: 50 - written, remaining: 300 },
      });
    }
    const written = Math.min(summaryLeft, 400);
    summaryLeft -= written;
    return Response.json({
      summaries: {
        passes: Math.ceil(written / 50),
        examined: written,
        written,
        failed: 0,
        remaining: summaryLeft,
      },
    });
  }
  if (path === "/admin/datasets/availability-report-sweep") {
    return Response.json({ processed: 1, written: 1, errors: [], remaining: 0 });
  }
  if (path === "/admin/manifest/dispatch") {
    return Response.json({ dispatched: true, dataset_id: "nm000902", version: "1.0.0" });
  }
  return Response.json({ error: "not stood in" }, { status: 500 });
});
afterAll(() => cli.stop());
beforeEach(() => {
  cli.reset();
  summaryLeft = 650;
  summaryMode = "drains";
});

const availabilityCalls = () =>
  cli.requests
    .filter((q) => q.path === "/admin/datasets/nm000999/availability-report")
    .map((q) => q.query ?? "");
const dispatches = () => cli.requests.filter((q) => q.path === "/admin/manifest/dispatch");

describe("admin fleet sweep availability", () => {
  test("without a write flag it previews (dry_run=1)", async () => {
    await cli.run(["admin", "fleet", "sweep", "availability", "nm000999"]);
    expect(availabilityCalls()).toEqual(["?dry_run=1"]);
  });

  test.each(["--apply", "--write"])("%s commits the report (no dry_run)", async (flag) => {
    await cli.run(["admin", "fleet", "sweep", "availability", "nm000999", flag]);
    expect(availabilityCalls()).toEqual([""]);
  });

  test("help lists --apply and hides --write", async () => {
    const r = await cli.run(["admin", "fleet", "sweep", "availability", "--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("--apply");
    expect(r.stdout).not.toContain("--write");
  });

  // ADR 0135 decision 4 keeps each command's default: the bulk sweep always wrote, so it still does,
  // and the help has to say so rather than "dry-run by default".
  test("--all writes without --apply, and the help says so", async () => {
    await cli.run(["admin", "fleet", "sweep", "availability", "--all"]);
    expect(cli.requests.map((q) => `${q.method} ${q.path}`)).toEqual([
      "POST /admin/datasets/availability-report-sweep",
    ]);
    expect(cli.requests[0].query).not.toContain("dry_run");
    const help = await cli.run(["admin", "fleet", "sweep", "availability", "--help"]);
    const text = help.stdout.replace(/\s+/g, " ");
    expect(text).toContain("One dataset: a preview unless --apply.");
    expect(text).toContain("--all runs the sweep and WRITES");
    expect(text).not.toContain("Dry-run by default");
  });
});

describe("admin fleet sweep availability --all --summaries", () => {
  test("calls the summary passes until no mirror lacks a summary: two calls for 650", async () => {
    const r = await cli.run(["admin", "fleet", "sweep", "availability", "--all", "--summaries"]);
    expect(r.exitCode).toBe(0);
    expect(cli.requests.map((q) => `${q.method} ${q.path}${q.query ?? ""}`)).toEqual([
      "POST /admin/datasets/availability-report-sweep?summary-passes=8",
      "POST /admin/datasets/availability-report-sweep?summary-passes=8",
    ]);
    expect(r.stdout).toContain("Done in 2 call(s), 13 pass(es): stored=650 failed=0 remaining=0");
  });

  test("a call that stores nothing stops the loop after one call, exit 1", async () => {
    summaryMode = "none";
    const r = await cli.run(["admin", "fleet", "sweep", "availability", "--all", "--summaries"]);
    expect(r.exitCode).toBe(1);
    expect(cli.requests.filter((q) => q.query?.includes("summary-passes"))).toHaveLength(1);
    expect(r.stdout).toContain("stored=0 failed=50 remaining=300");
  });

  test("a count that does not fall stops the loop at the first call that shows it, exit 1", async () => {
    summaryMode = "stuck";
    const r = await cli.run(["admin", "fleet", "sweep", "availability", "--all", "--summaries"]);
    expect(r.exitCode).toBe(1);
    // The first call's count has nothing before it to fall from; the second shows it did not.
    expect(cli.requests.filter((q) => q.query?.includes("summary-passes"))).toHaveLength(2);
    expect(r.stdout).toContain("remaining=300");
  });

  test("is refused with a dataset id", async () => {
    const r = await cli.run(["admin", "fleet", "sweep", "availability", "nm000999", "--summaries"]);
    expect(r.exitCode).toBe(1);
    expect(cli.requests.filter((q) => q.path.includes("availability"))).toEqual([]);
  });
});

describe("admin fleet summary check", () => {
  test("without a write flag it reports and names --apply, dispatching nothing", async () => {
    const r = await cli.run(["admin", "fleet", "summary", "check"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Run with --apply to dispatch generate-manifest for the 1");
    expect(dispatches()).toEqual([]);
  });

  test("--yes alone, without a write flag, is still a report", async () => {
    const r = await cli.run(["admin", "fleet", "summary", "check", "--yes"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Run with --apply to dispatch");
    expect(dispatches()).toEqual([]);
  });

  test.each(["--apply", "--fix"])("%s with --no asks and dispatches nothing", async (flag) => {
    const r = await cli.run(["admin", "fleet", "summary", "check", flag, "--no"]);
    expect(r.stdout).toContain("Skipped");
    expect(dispatches()).toEqual([]);
  });

  test.each(["--apply", "--fix"])("%s with --yes dispatches each drifted version", async (flag) => {
    const r = await cli.run(["admin", "fleet", "summary", "check", flag, "--yes"]);
    expect(r.exitCode).toBe(0);
    expect(dispatches().map((q) => q.body)).toEqual([
      { dataset_id: "nm000902", version: "1.0.0", skip_canary: false },
    ]);
  });

  test("help lists --apply and hides --fix", async () => {
    const r = await cli.run(["admin", "fleet", "summary", "check", "--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("--apply");
    expect(r.stdout).not.toContain("--fix");
  });
});
