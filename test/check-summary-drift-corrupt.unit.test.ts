/**
 * The weekly drift workflow counts a corrupt summary.json as drift and reports it in its own
 * section (#631), and pages (P1) only on a permission majority that a re-probe 15 minutes later
 * confirms (#632). The two Python blocks are extracted from the workflow with the repo's `yaml`
 * dependency and run for real against fixture coverage reports, with the report's path
 * redirected to a temporary directory; nothing else of the workflow (curl, gh, the sleep) runs,
 * so the steps' conditions are read from the parsed workflow.
 *
 * MUTATIONS (each fails a test below): compute majority_permission from `error` instead of
 * `error_permission` (the transport-majority case); gate the P1 on the first probe's output
 * (the re-probe case).
 *
 * CI TIER: unit-pure.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const WORKFLOW = join(import.meta.dir, "..", ".github", "workflows", "check-summary-drift.yml");
const work = mkdtempSync(join(tmpdir(), "drift-corrupt-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

interface Step {
  id?: string;
  run?: string;
}

/**
 * The Python heredoc of the step with this id, with `/tmp/coverage.json` redirected when the
 * script names it. The `fetch` step writes its parser to a file (`cat > ... << 'PYEOF'`) that
 * takes the report's path as its argument, so the re-probe step runs the same rule.
 */
function pythonOf(stepId: string, coveragePath: string): string {
  const doc = parse(readFileSync(WORKFLOW, "utf8")) as { jobs: Record<string, { steps: Step[] }> };
  const step = Object.values(doc.jobs)
    .flatMap((j) => j.steps)
    .find((s) => s.id === stepId);
  const match = /<< 'PYEOF'\n([\s\S]*?)\n\s*PYEOF/.exec(step?.run ?? "");
  expect(match, `no Python heredoc in step ${stepId}`).not.toBeNull();
  // Dedent by the heredoc's common margin. The YAML parser already removed the block's own
  // indentation, so this is usually zero; stripping a FIXED width instead cut into any Python
  // line nested ten or more spaces deep.
  const lines = (match?.[1] ?? "").split("\n");
  const margin = Math.min(
    ...lines.filter((l) => l.trim() !== "").map((l) => /^ */.exec(l)?.[0].length ?? 0),
  );
  const text = lines.map((l) => l.slice(margin)).join("\n");
  return text.replaceAll("/tmp/coverage.json", coveragePath);
}

async function runPython(script: string, outputPath: string, name: string, args: string[] = []) {
  writeFileSync(join(work, `${name}.py`), script);
  const proc = Bun.spawn(["python3", "-I", join(work, `${name}.py`), ...args], {
    env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: outputPath },
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  expect(exitCode, await new Response(proc.stderr).text()).toBe(0);
}

/** Parse a GITHUB_OUTPUT file: `k=v` lines and `k<<DELIM` blocks. */
function parseOutputs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const heredoc = /^(\w+)<<(\w+)$/.exec(lines[i]);
    if (heredoc) {
      const end = lines.indexOf(heredoc[2], i + 1);
      out[heredoc[1]] = lines.slice(i + 1, end).join("\n");
      i = end;
      continue;
    }
    const kv = /^(\w+)=(.*)$/.exec(lines[i]);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}

const row = (id: string, state: Record<string, unknown>) => ({
  dataset_id: id,
  version: "1.0.0",
  doi: `10.82901/nemar.${id}.v1.0.0`,
  concept_doi: null,
  state,
});

const CORRUPT_ROW = row("nm000902", {
  kind: "corrupt",
  reason: "invalid JSON: Unexpected token '<'",
  preview: "<html>|@everyone `x`\nsecond line",
});

async function runBoth(name: string, report: Record<string, unknown>) {
  const coverage = join(work, `${name}.json`);
  const output = join(work, `${name}.out`);
  writeFileSync(coverage, JSON.stringify(report));
  writeFileSync(output, "");
  await runPython(pythonOf("fetch", coverage), output, `${name}-fetch`, [coverage]);
  await runPython(pythonOf("body", coverage), output, `${name}-body`);
  return parseOutputs(readFileSync(output, "utf8"));
}

describe("check-summary-drift: corrupt summaries (#631)", () => {
  test("a report whose only drift is corrupt still counts as drift, with its own section", async () => {
    const outputs = await runBoth("only-corrupt", {
      generated_at: "2026-12-02T00:00:00Z",
      target_schema: "1.1",
      totals: { versions: 2, ok: 1, stale: 0, missing: 0, corrupt: 1, error: 0 },
      versions: [row("nm000901", { kind: "ok", schema_version: "1.1" }), CORRUPT_ROW],
    });
    expect(outputs.drift).toBe("1");
    expect(outputs.corrupt).toBe("1");
    expect(outputs.majority_errored).toBe("false");
    expect(outputs.body).toContain("- corrupt: **1**");
    const [, corruptSection] = outputs.body.split("### Corrupt summary.json");
    expect(corruptSection).toContain("nm000902");
    expect(corruptSection).toContain("invalid JSON: Unexpected token");
    // The preview is neutralized: no raw tag, pipe, backtick or mention, and one line.
    expect(corruptSection).toContain("&lt;html&gt;&#124;&#64;everyone &#96;x&#96; second line");
    // A corrupt row is not in the table of backfillable versions.
    const [drifted] = outputs.body.split("### Corrupt summary.json");
    expect(drifted).not.toContain("nm000902");
    // Nothing backfillable, so no fix block pointing at a command that dispatches nothing.
    expect(outputs.body).not.toContain("### Fix");
    expect(outputs.body).not.toContain("--apply --yes");
  });

  test("an older backend's totals, with no corrupt key, still work", async () => {
    const outputs = await runBoth("older-backend", {
      generated_at: "2026-12-02T00:00:00Z",
      target_schema: "1.1",
      totals: { versions: 3, ok: 1, stale: 1, missing: 0, error: 1 },
      versions: [
        row("nm000901", { kind: "ok", schema_version: "1.1" }),
        row("nm000902", { kind: "stale", schema_version: "1.0" }),
        row("nm000903", { kind: "error", status: 0, message: "S3 503" }),
      ],
    });
    expect(outputs.drift).toBe("2");
    expect(outputs.corrupt).toBe("0");
    expect(outputs.body).toContain("- corrupt: **0**");
    expect(outputs.body).not.toContain("### Corrupt summary.json");
    expect(outputs.body).toContain("### Fix");
    expect(outputs.body).toContain("nemar admin fleet summary check --apply --yes");
  });

  test("a clean report has no drift", async () => {
    const outputs = await runBoth("clean", {
      generated_at: "2026-12-02T00:00:00Z",
      target_schema: "1.1",
      totals: { versions: 1, ok: 1, stale: 0, missing: 0, corrupt: 0, error: 0 },
      versions: [row("nm000901", { kind: "ok", schema_version: "1.1" })],
    });
    expect(outputs.drift).toBe("0");
  });
});

describe("check-summary-drift: error kinds and the re-probe (#632)", () => {
  const KINDS_ZERO = {
    error_permission: 0,
    error_transport: 0,
    error_upstream: 0,
    error_timeout: 0,
    error_invalid: 0,
  };
  const OK = row("nm000901", { kind: "ok", schema_version: "1.1" });
  const failed = (id: string, error_kind: string, status: number) =>
    row(id, { kind: "error", error_kind, status, message: `probe ${error_kind}` });

  test("a permission majority sets majority_permission, with the kinds in the body", async () => {
    const outputs = await runBoth("permission-majority", {
      generated_at: "2026-12-04T00:00:00Z",
      target_schema: "1.1",
      totals: {
        versions: 4,
        ok: 1,
        stale: 0,
        missing: 0,
        corrupt: 0,
        error: 3,
        ...KINDS_ZERO,
        error_permission: 2,
        error_transport: 1,
      },
      versions: [
        OK,
        failed("nm000902", "permission", 403),
        failed("nm000903", "permission", 403),
        failed("nm000904", "transport", 0),
      ],
    });
    expect(outputs.majority_permission).toBe("true");
    expect(outputs.majority_count).toBe("2");
    expect(outputs.majority_basis).toBe("permission");
    expect(outputs.error_permission).toBe("2");
    expect(outputs.error_transport).toBe("1");
    expect(outputs.body).toContain(
      "  - permission **2**, transport **1**, upstream 5xx **0**, timeout **0**, invalid **0**",
    );
    expect(outputs.body).toContain(
      "| nm000902 | 1.0.0 | error | permission, HTTP 403: probe permission |",
    );
  });

  test("a transport majority is not a permission majority, though every probe failed", async () => {
    const outputs = await runBoth("transport-majority", {
      generated_at: "2026-12-04T00:00:00Z",
      target_schema: "1.1",
      totals: {
        versions: 4,
        ok: 0,
        stale: 0,
        missing: 0,
        corrupt: 0,
        error: 4,
        ...KINDS_ZERO,
        error_transport: 3,
        error_upstream: 1,
      },
      versions: [
        failed("nm000901", "transport", 0),
        failed("nm000902", "transport", 0),
        failed("nm000903", "transport", 0),
        failed("nm000904", "upstream_5xx", 503),
      ],
    });
    // The old rule would have paged; it is still reported, but it no longer decides.
    expect(outputs.majority_errored).toBe("true");
    expect(outputs.majority_permission).toBe("false");
    expect(outputs.majority_count).toBe("0");
    expect(outputs.drift).toBe("4");
  });

  test("a report without the kinds falls back to the old majority_errored rule", async () => {
    const base = {
      generated_at: "2026-12-04T00:00:00Z",
      target_schema: "1.1",
      versions: [OK],
    };
    const errored = await runBoth("older-majority", {
      ...base,
      totals: { versions: 4, ok: 1, stale: 0, missing: 0, corrupt: 0, error: 3 },
    });
    expect(errored.majority_permission).toBe("true");
    expect(errored.majority_count).toBe("3");
    expect(errored.majority_basis).toBe("error");
    expect(errored.error_permission).toBe("");
    expect(errored.body).not.toContain("upstream 5xx");

    const minority = await runBoth("older-minority", {
      ...base,
      totals: { versions: 4, ok: 3, stale: 0, missing: 0, corrupt: 0, error: 1 },
    });
    expect(minority.majority_permission).toBe("false");
  });

  test("P1 fires only on a permission majority that the re-probe confirms", () => {
    const doc = parse(readFileSync(WORKFLOW, "utf8")) as {
      jobs: Record<
        string,
        { "timeout-minutes"?: number; steps: (Step & { name: string; if?: string })[] }
      >;
    };
    const [job] = Object.values(doc.jobs);
    const step = (name: string) => {
      const found = job.steps.find((s) => s.name === name);
      expect(found, `no step ${name}`).toBeDefined();
      return found as Step & { if?: string };
    };
    const fetch = step("Fetch coverage report");
    const reprobe = step("Re-probe after 15 minutes");
    const drift = step("Open / update drift issue");
    const p1 = step("Open / update probe-broken issue");

    // The re-probe runs only after a first-probe permission majority, and waits 15 minutes.
    expect(reprobe.id).toBe("reprobe");
    expect(reprobe.if).toContain("steps.fetch.outputs.majority_permission == 'true'");
    expect(reprobe.run).toContain("sleep 900");
    // Both reports go through the one parser the fetch step writes.
    expect(fetch.run).toContain(`python3 "$RUNNER_TEMP/parse-coverage.py" /tmp/coverage.json`);
    expect(reprobe.run).toContain(
      `python3 "$RUNNER_TEMP/parse-coverage.py" /tmp/coverage-reprobe.json`,
    );
    // The second fetch is the first's curl form: same URL, header and cap.
    const curlOf = (run = "") =>
      /curl -s -o \S+ -w "%\{http_code\}" \\\n([\s\S]*?--max-time 60\))/.exec(run)?.[1];
    expect(curlOf(reprobe.run)).toBeDefined();
    expect(curlOf(reprobe.run)).toBe(curlOf(fetch.run));
    // The admin key is used only in the Authorization header, never echoed.
    for (const s of [fetch, reprobe]) {
      const uses = (s.run ?? "").split("\n").filter((l) => l.includes("ADMIN_API_KEY"));
      expect(uses.map((l) => l.trim())).toEqual([`-H "Authorization: Bearer $ADMIN_API_KEY" \\`]);
    }

    // The P1 reads the RE-PROBE's verdict; majority_errored decides nothing any more.
    expect(p1.if).toContain("steps.reprobe.outputs.majority_permission == 'true'");
    expect(p1.if).not.toContain("majority_errored");
    expect(drift.if).toContain("steps.reprobe.outputs.majority_permission != 'true'");
    expect(drift.if).not.toContain("majority_errored");
    // Its body states both counts.
    expect(p1.run).toContain("${FIRST_COUNT}/${VERSIONS} on the first probe");
    expect(p1.run).toContain("${REPROBE_COUNT}/${REPROBE_VERSIONS} on the re-probe");

    // The job's cap covers the 15-minute sleep with room for the rest.
    expect(job["timeout-minutes"]).toBeGreaterThanOrEqual(25);
  });
});
