/**
 * `nemar dataset download --http` fetches a version over `manifest.json`'s bound (#1506).
 *
 * The real CLI entry point runs against a local stand-in for the API's data mount: the stand-in
 * answers `manifest.json` with the 413 the data plane gives a version over its bound, and serves
 * the version's full file list the way the data plane does, as a redirect to a gzipped object
 * stored with `Content-Encoding: gzip`. The 413's `full_manifest_url` names a different host on
 * purpose: the CLI must build the list's URL from its own data-plane base, never follow a URL
 * from a response body.
 *
 * CI TIER: process. It spawns the CLI against a loopback `Bun.serve` stand-in; offline.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type IsolatedCli, type RecordedRequest, startIsolatedCli } from "./helpers/isolated-cli";

const ID = "nm000281";
const VERSION = "v1.0.3";
const LIST_PATH = `/data/${ID}/${VERSION}/files.json.gz`;
const OBJECT_PATH = `/s3/${ID}/version/${VERSION}-files.json.gz`;
const TIMEOUT_MS = 60_000;

/** The version's files: path, whether git carries it (metadata), and its bytes. */
const FILES: { path: string; git: boolean; body: string }[] = [
  { path: "dataset_description.json", git: true, body: '{"Name":"x"}' },
  { path: "participants.tsv", git: true, body: "participant_id\nsub-01\nsub-02\n" },
  { path: "sub-01/eeg/sub-01_task-rest_eeg.json", git: true, body: '{"TaskName":"rest"}' },
  { path: "sub-01/eeg/sub-01_task-rest_eeg.set", git: false, body: "sub-01 recording" },
  { path: "sub-02/eeg/sub-02_task-rest_eeg.json", git: true, body: '{"TaskName":"rest2"}' },
  { path: "sub-02/eeg/sub-02_task-rest_eeg.set", git: false, body: "sub-02 recording, longer" },
];

let cli: IsolatedCli;
let api = "";
let work: string;

function entries(): Record<string, unknown>[] {
  return FILES.map((f) => {
    const url = `${api}/data/${ID}/${VERSION}/${f.path}`;
    return {
      path: f.path,
      size: new TextEncoder().encode(f.body).length,
      checksum_algorithm: f.git ? "git" : "SHA256E",
      checksum: f.git ? "a".repeat(40) : "b".repeat(64),
      bytes_url: url,
      url,
    };
  });
}

function answer(req: RecordedRequest): Response {
  if (req.method !== "GET") return Response.json({ error: "not stood in" }, { status: 500 });
  if (req.path === `/data/${ID}`) {
    return Response.json({ dataset_id: ID, latest: VERSION, versions: [{ version: VERSION }] });
  }
  if (req.path === `/data/${ID}/${VERSION}/manifest.json`) {
    return Response.json(
      {
        error:
          "This version has more than 38000 files, which is more than manifest.json can list in one response.",
        dataset_id: ID,
        version: VERSION,
        limit: 38000,
        listing_url: `http://elsewhere.invalid/${ID}/${VERSION}/?format=json`,
        full_manifest_url: `http://elsewhere.invalid/${ID}/${VERSION}/files.json.gz`,
      },
      { status: 413 },
    );
  }
  if (req.path === LIST_PATH) {
    return new Response(null, {
      status: 302,
      headers: { Location: `${OBJECT_PATH}?X-Amz-Expires=300`, "Cache-Control": "no-store" },
    });
  }
  if (req.path === OBJECT_PATH) {
    return new Response(Bun.gzipSync(new TextEncoder().encode(JSON.stringify(entries()))), {
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
    });
  }
  const file = FILES.find((f) => req.path === `/data/${ID}/${VERSION}/${f.path}`);
  if (file) return new Response(file.body);
  return Response.json({ error: "not stood in" }, { status: 500 });
}

beforeAll(() => {
  cli = startIsolatedCli(answer);
  const configDir = cli.env().NEMAR_CONFIG_DIR as string;
  const config = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
  api = config.accounts.root.apiUrl;
  work = mkdtempSync(join(tmpdir(), "nemar-full-list-"));
});

afterAll(() => {
  cli.stop();
  rmSync(work, { recursive: true, force: true });
});

beforeEach(() => cli.reset());

function landed(out: string): string[] {
  return FILES.filter((f) => existsSync(join(out, f.path))).map((f) => f.path);
}

describe("dataset download --http over the manifest bound", () => {
  test(
    "downloads every file from the full list",
    async () => {
      const out = join(work, "all");
      const run = await cli.run(["dataset", "download", ID, "--http", "-o", out]);
      expect(run.exitCode).toBe(0);
      for (const f of FILES) expect(readFileSync(join(out, f.path), "utf8")).toBe(f.body);
      const paths = cli.requests.map((r) => r.path);
      expect(paths).toContain(`/data/${ID}/${VERSION}/manifest.json`);
      expect(paths).toContain(LIST_PATH);
      expect(paths).toContain(OBJECT_PATH);
      expect(`${run.stdout}${run.stderr}`).toContain(`${FILES.length} files published`);
    },
    TIMEOUT_MS,
  );

  test(
    "a subject filter downloads that subject and every metadata file",
    async () => {
      const out = join(work, "sub-01");
      const run = await cli.run([
        "dataset",
        "download",
        ID,
        "--http",
        "--subjects",
        "01",
        "-o",
        out,
      ]);
      expect(run.exitCode).toBe(0);
      expect(landed(out)).toEqual([
        "dataset_description.json",
        "participants.tsv",
        "sub-01/eeg/sub-01_task-rest_eeg.json",
        "sub-01/eeg/sub-01_task-rest_eeg.set",
        "sub-02/eeg/sub-02_task-rest_eeg.json",
      ]);
      expect(cli.requests.map((r) => r.path)).not.toContain(
        `/data/${ID}/${VERSION}/sub-02/eeg/sub-02_task-rest_eeg.set`,
      );
    },
    TIMEOUT_MS,
  );
});
