/**
 * `nemar admin rework recover`: `--apply` is the write flag and `--execute` its hidden alias
 * (ADR 0135 decision 4). Driven through the real entry point against a recording Bun.serve
 * stand-in, with the checked-in recover list. `--no` declines the confirmation that only a
 * writing run asks for, so reaching "This verifies" with no request proves the flag turned the
 * dry run off. The queue-limit cases use a stand-in gh that only serves the workflow definition.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
 */

import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PER_DATASET_CONCURRENCY_GROUP } from "../src/commands/admin";
import { loadRecoverDatasets } from "../src/lib/recover-datasets";
import { startIsolatedCli } from "./helpers/isolated-cli";

setDefaultTimeout(30_000);

const imports = loadRecoverDatasets(join(import.meta.dir, "../scripts/recover-datasets.json"))
  .slice(0, 41)
  .map(({ dataset_id }) => ({ dataset_id, source_id: dataset_id.replace(/^on/, "ds") }));
const cli = startIsolatedCli(({ method, path }) => {
  if (method === "GET" && path === "/admin/imports") return Response.json({ imports });
  if (
    method === "POST" &&
    imports.some(({ dataset_id }) => path === `/admin/imports/${dataset_id}/verify`)
  ) {
    return Response.json({ complete: false, missingKeys: [], expectedCount: 0 });
  }
  if (method === "POST" && path === "/admin/imports/dispatch-cooldown") {
    return Response.json({ updated: imports.length });
  }
  return Response.json({ error: "unexpected request" }, { status: 500 });
});
const binDir = mkdtempSync(join(tmpdir(), "nemar-recover-gh-"));
symlinkSync(process.execPath, join(binDir, "bun"));
writeFileSync(
  join(binDir, "gh"),
  `#!/bin/sh
case "$*" in
  'api -H Accept: application/vnd.github.raw+json repos/nemarDatasets/.github/contents/.github/workflows/onboard-openneuro.yml?ref=main')
    printf '%s\\n' 'group: ${PER_DATASET_CONCURRENCY_GROUP}';;
  *) exit 2;;
esac
`,
  { mode: 0o755 },
);
afterAll(() => {
  cli.stop();
  rmSync(binDir, { recursive: true, force: true });
});
beforeEach(() => cli.reset());

describe("admin rework recover", () => {
  test("without a write flag it is a dry run that names --apply", async () => {
    const r = await cli.run(["admin", "rework", "recover", "--all"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("[dry-run] Would recover");
    expect(r.stdout).toContain("Pass --apply to run.");
    expect(cli.requests).toEqual([]);
  });

  test.each(["--apply", "--execute"])("%s asks before verifying anything", async (flag) => {
    const r = await cli.run(["admin", "rework", "recover", "--all", flag, "--no"]);
    expect(r.stdout).not.toContain("[dry-run]");
    expect(r.stdout).toContain("This verifies (reclassifies) and re-dispatches");
    expect(cli.requests).toEqual([]);
  });

  test("help lists --apply and hides --execute", async () => {
    const r = await cli.run(["admin", "rework", "recover", "--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("--apply");
    expect(r.stdout).not.toMatch(/^\s+--execute/m);
  });

  test("refuses 41 recoveries with advice that applies to recover", async () => {
    const command = ["admin", "rework", "recover"];
    const help = await cli.run([...command, "--help"]);
    expect(help.exitCode).toBe(0);
    const options = help.stdout
      .match(/^\s+(?:-\w,\s+)?--[\w-]+/gm)
      ?.map((flag) => flag.trim().split(/,\s+/).at(-1));
    expect(options).toContain("--apply");

    const r = await cli.runRaw(
      [...command, "--apply", "--yes", ...imports.map(({ dataset_id }) => dataset_id)],
      { PATH: binDir },
    );
    expect(r.exitCode).toBe(1);
    const refusal = r.stderr
      .split("\n")
      .find((line) => line.startsWith("Failed to dispatch workflow:"));
    const refusalFlags = refusal?.match(/--[\w-]+/g) ?? [];
    // Guard future refusal advice that names a flag by checking it against --help.
    for (const flag of refusalFlags) {
      expect(options).toContain(flag);
    }
    expect(refusalFlags).toEqual([]);
    expect(refusal).toBe(
      "Failed to dispatch workflow: 41 datasets is more than 40 at once; recover them in groups of at most 40",
    );
    expect(cli.requests.map(({ path }) => path)).not.toContain("/admin/imports/dispatch-lease");
  });

  test("OpenNeuro dispatch still names its queue override", async () => {
    const r = await cli.runRaw(
      ["admin", "import", "openneuro", imports.map(({ source_id }) => source_id).join(",")],
      { PATH: binDir },
    );
    expect(r.exitCode).toBe(1);
    expect(r.stderr.split("\n")).toContain(
      "Failed to dispatch workflow: 41 datasets is more than 40 at once; send fewer, or pass --force to send them all past the queue's headroom",
    );
    expect(cli.requests).toEqual([]);
  });
});
