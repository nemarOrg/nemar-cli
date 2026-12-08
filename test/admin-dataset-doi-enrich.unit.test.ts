/**
 * CI TIER: unit-pure. Run the CLI with closed stdin and loopback HTTP. The only `gh` on
 * the child's PATH records calls and supplies a completed enrichment with discovered authors.
 */
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedCli } from "./helpers/isolated-cli";

const id = "nm099999";
const adminPath = `/admin/datasets/${id}`;
const authors = { "Example, Alex": { orcid: "0000-0002-1825-0097" } };
const cli = startIsolatedCli(({ path }) => {
  switch (path) {
    case `/datasets/${id}`:
      return Response.json({
        dataset: { name: "Test dataset", github_repo: `nemarDatasets/${id}` },
      });
    case `${adminPath}/doi`:
      return Response.json({ ezid_identifier: `10.5072/FK2/${id}` });
    case `${adminPath}/files`:
      return Response.json({ total_size: 0, file_count: 0, extensions: [] });
    case `${adminPath}/enrichment`:
      return Response.json({ message: "Enrichment saved" });
    case `${adminPath}/doi/update`:
      return Response.json({ metadata_refreshed: true });
    default:
      return new Response(null, { status: 404 });
  }
});

const bin = mkdtempSync(join(tmpdir(), "nemar-doi-enrich-"));
const ghLog = join(bin, "gh.log");
const metadata = Buffer.from(JSON.stringify({ version: "2.0", authors })).toString("base64");
writeFileSync(
  join(bin, "gh"),
  `#!/bin/sh
printf '%s\n' "$*" >> "$HOME/gh.log"
case "$1 $2" in
  'workflow run') : > "$HOME/dispatched" ;;
  'run list') printf '%s\n' '[{"event":"workflow_dispatch","status":"completed","conclusion":"success"}]' ;;
  'api repos/nemarDatasets/${id}/contents/.nemar/metadata.json')
    [ -f "$HOME/dispatched" ] || exit 0
    printf '%s\n' '${metadata}' ;;
  *) exit 1 ;;
esac
`,
  { mode: 0o700 },
);

beforeEach(() => {
  cli.reset();
  writeFileSync(ghLog, "");
  rmSync(join(bin, "dispatched"), { force: true });
});
afterAll(() => {
  cli.stop();
  rmSync(bin, { recursive: true, force: true });
});

async function enrich(...flags: string[]) {
  const proc = Bun.spawn({
    cmd: [
      process.execPath,
      "--no-env-file",
      cli.entry,
      "admin",
      "dataset",
      "doi",
      "enrich",
      id,
      ...flags,
    ],
    cwd: bin,
    env: cli.env({ PATH: bin, HOME: bin }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

test("-y preserves discovered authors and reaches DOI refresh with closed stdin", async () => {
  const result = await enrich("-y");
  expect(cli.requests.filter(({ method }) => method === "POST")).toEqual([
    expect.objectContaining({
      path: `${adminPath}/enrichment`,
      body: expect.objectContaining({ authors }),
    }),
    { method: "POST", path: `${adminPath}/doi/update`, body: { refresh_metadata: true } },
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).not.toContain("ORCIDs?");
});

test("-n skips manual corrections and declines the final commit with closed stdin", async () => {
  const result = await enrich("-n");
  expect(readFileSync(ghLog, "utf8")).toContain("workflow run");
  expect(result.stdout).toContain("Skipped");
  expect(result.stdout).not.toContain("ORCIDs?");
  expect(cli.requests.filter(({ method }) => method === "POST")).toEqual([]);
  expect(result.exitCode).toBe(0);
});

test("closed stdin without a flag refuses before dispatching enrichment", async () => {
  const result = await enrich();
  expect(readFileSync(ghLog, "utf8")).toBe("");
  expect(cli.requests).toEqual([]);
  expect(result.stderr.trim()).toBe(
    "DOI enrichment requires a terminal; pass -y/--yes or -n/--no to run non-interactively.",
  );
  expect(result.exitCode).toBe(1);
});
