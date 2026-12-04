/**
 * `dispatchOpenNeuroImportWorkflow` (src/commands/admin.ts) sends ONE onboard-openneuro run per
 * dataset (ADR 0154): the workflow's concurrency group is the id list a run imports, so only a
 * single-id run waits for the server's run of the same id. It runs the real function against a
 * stand-in `gh` on PATH that records its arguments; nothing reaches GitHub.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchOpenNeuroImportWorkflow } from "../src/commands/admin";

let dir = "";
let savedPath: string | undefined;

/** A `gh` that appends its arguments to `calls`, one line per run, and fails on `failOn`. */
function standInGh(failOn = ""): void {
  const script = `#!/bin/sh
echo "$*" >> "${dir}/calls"
case "$*" in *"${failOn || "__never__"}"*) echo "HTTP 422: refused" >&2; exit 1;; esac
exit 0
`;
  writeFileSync(join(dir, "gh"), script);
  chmodSync(join(dir, "gh"), 0o755);
}
const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "p3-gh-standin-"));
  savedPath = process.env.PATH;
  process.env.PATH = `${dir}:${savedPath ?? ""}`;
});

afterEach(() => {
  process.env.PATH = savedPath;
  rmSync(dir, { recursive: true, force: true });
});

describe("dispatchOpenNeuroImportWorkflow", () => {
  test("three ids are three runs, one id each", async () => {
    standInGh();
    const r = await dispatchOpenNeuroImportWorkflow(["ds000001", "ds000002", "ds000003"]);
    expect(r).toEqual({ ok: true });
    expect(calls()).toEqual(
      ["ds000001", "ds000002", "ds000003"].map(
        (id) =>
          `workflow run onboard-openneuro.yml --repo nemarDatasets/.github --field openneuro_ids=${id}`,
      ),
    );
  });

  test("a run that does not dispatch stops the rest and names what was not sent", async () => {
    standInGh("ds000002");
    const r = await dispatchOpenNeuroImportWorkflow(["ds000001", "ds000002", "ds000003"]);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toBe(
      "ds000002 (2 of 3): HTTP 422: refused; not sent: ds000003",
    );
    expect(calls()).toHaveLength(2);
  });

  test("a tag goes with its one dataset", async () => {
    standInGh();
    await dispatchOpenNeuroImportWorkflow(["ds004362"], "1.0.1");
    expect(calls()).toEqual([
      "workflow run onboard-openneuro.yml --repo nemarDatasets/.github --field openneuro_ids=ds004362 --field openneuro_tag=1.0.1",
    ]);
  });
});
