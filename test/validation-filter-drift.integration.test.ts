/**
 * The vendored copy of the central validation workflow still matches the deployed one (#1866).
 *
 * validation-filter-copy.integration.test.ts holds scripts/validator/compare-gating.sh to
 * test/fixtures/validation-filter/run-bids-validation.yml. That only guards the script if the
 * fixture is what nemarDatasets/.github really runs, so this test reads the deployed workflow from
 * main and compares the gate in it (the validator flags, the pointer collection and the
 * classification, as test/helpers/validation-filter.ts defines them) with the fixture's.
 *
 * It reads the public raw file, so it belongs to the integration tier (network). On a difference,
 * copy the deployed file over the fixture, then follow the change in the two filter functions of
 * the script, which the other test names line by line.
 *
 * The stand-in tests serve files from a local Bun.serve, so the comparison itself is proved
 * without the network: it reports a changed filter, and a failed read is a failure, not "no drift".
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CENTRAL_WORKFLOW_URL,
  extractFilterSurface,
  fetchWorkflow,
  surfaceDifferences,
} from "./helpers/validation-filter";

const VENDORED = join(import.meta.dir, "fixtures/validation-filter/run-bids-validation.yml");
const vendoredText = readFileSync(VENDORED, "utf-8");
const vendored = extractFilterSurface(vendoredText);

const servers: ReturnType<typeof Bun.serve>[] = [];
afterAll(() => {
  for (const server of servers) server.stop(true);
});

/** Serve these bodies by path on a loopback port; returns the base URL. */
function serve(routes: Record<string, { status: number; body: string }>): string {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const route = routes[new URL(request.url).pathname];
      return route
        ? new Response(route.body, { status: route.status })
        : new Response("not found", { status: 404 });
    },
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}`;
}

describe("the deployed validation workflow", () => {
  test("has the same annex filter as the vendored copy", async () => {
    const central = extractFilterSurface(await fetchWorkflow(CENTRAL_WORKFLOW_URL));
    expect(
      surfaceDifferences(central, vendored),
      "nemarDatasets/.github changed the annex filter: copy its run-bids-validation.yml over test/fixtures/validation-filter/ and follow the change in scripts/validator/compare-gating.sh",
    ).toEqual([]);
  }, 60_000);
});

describe("the drift check itself", () => {
  test("reads a workflow over HTTP and finds no drift in an identical copy", async () => {
    const base = serve({ "/wf.yml": { status: 200, body: vendoredText } });
    const served = extractFilterSurface(await fetchWorkflow(`${base}/wf.yml`));
    expect(surfaceDifferences(served, vendored)).toEqual([]);
  });

  test("reports a changed jq line, a changed find expression and changed flags", async () => {
    const edits: [string, string][] = [
      ['elif $c == "FILE_READ" then "skipped"', 'elif $c == "FILE_READ" then "annex_real"'],
      ["-size -1024c", "-size -4096c"],
      ["--ignoreWarnings --max-rows -1", "--ignoreWarnings"],
    ];
    for (const [from, to] of edits) {
      expect(vendoredText).toContain(from);
      const base = serve({ "/wf.yml": { status: 200, body: vendoredText.replace(from, to) } });
      const served = extractFilterSurface(await fetchWorkflow(`${base}/wf.yml`));
      expect(surfaceDifferences(served, vendored), from).not.toEqual([]);
    }
  });

  test("ignores a change outside the gate", async () => {
    const base = serve({
      "/wf.yml": {
        status: 200,
        body: vendoredText.replace("timeout-minutes: 120", "timeout-minutes: 60"),
      },
    });
    const served = extractFilterSurface(await fetchWorkflow(`${base}/wf.yml`));
    expect(surfaceDifferences(served, vendored)).toEqual([]);
  });

  test("a file that cannot be read is an error, not an absence of drift", async () => {
    const base = serve({ "/wf.yml": { status: 500, body: "boom" } });
    await expect(fetchWorkflow(`${base}/wf.yml`)).rejects.toThrow(/answered 500/);
    await expect(fetchWorkflow(`${base}/missing.yml`)).rejects.toThrow(/answered 404/);
  });
});
