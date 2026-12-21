/**
 * The two shell tools that work on the bucket's public root, `<id>/`, leave a dataset that is not
 * public alone (ADR 0194, #3320). Each runs as the real script against a local catalog; the host
 * tools they call are small executables on `PATH` that record their arguments.
 *
 * CI TIER: process. It spawns the scripts and serves a catalog on loopback. No request leaves the
 * machine.
 */

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

const SCRIPTS = join(import.meta.dir, "..", "scripts");
const T = 60_000;

let dir: string;
let bin: string;
let calls: string;
let answer: (path: string) => Response;

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => answer(new URL(req.url).pathname),
});
const API = `http://127.0.0.1:${server.port}`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "public-only-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
  calls = join(dir, "calls.log");
  // Each records its arguments and succeeds; the scripts under test decide what is called.
  for (const tool of ["nemar", "git-annex", "gh", "unzip", "flock"]) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${calls}"\nexit 0\n`);
    chmodSync(join(bin, tool), 0o755);
  }
});
afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => rmSync(calls, { force: true }));

async function run(script: string, args: string[], env: Record<string, string>) {
  const child = Bun.spawn(["bash", join(SCRIPTS, script), ...args], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, API_BASE: API, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: stdout + stderr };
}

const called = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");
const row = (dataset_id: string, visibility?: string) =>
  Response.json({ dataset: { dataset_id, visibility } });

const RESTORE = [
  "nm001234",
  "v1.0.0",
  "fixture",
  "10.5281/zenodo.1",
  "f9028a54-3d7e-4af0-994f-19dc40de6a0a",
];
const restoreEnv = () => ({ ARCHIVE_DIR: join(dir, "archives") });

test.each<[string, () => Response]>([
  ["private", () => row("nm001234", "private")],
  ["without a visibility", () => row("nm001234")],
  ["another dataset's", () => row("nm001235", "public")],
  ["not listed", () => Response.json({ error: "Dataset not found" }, { status: 404 })],
  ["not JSON", () => new Response("<html>")],
])(
  "nemar-restore-dataset.sh refuses a dataset whose catalog row is %s",
  async (_name, reply) => {
    answer = reply;
    const r = await run("nemar-restore-dataset.sh", RESTORE, restoreEnv());
    expect(r.code).toBe(1);
    expect(r.out).toContain("nm001234 is not public in the catalog");
    expect(r.out).not.toContain("Checking prerequisites");
    expect(called()).toBe("");
  },
  T,
);

test(
  "nemar-restore-dataset.sh goes on with a public dataset",
  async () => {
    answer = () => row("nm001234", "public");
    const r = await run("nemar-restore-dataset.sh", RESTORE, restoreEnv());
    expect(r.out).not.toContain("is not public");
    // It stops later: there are no credentials and no archive here.
    expect(r.out).toContain("Checking prerequisites");
    expect(r.code).not.toBe(0);
  },
  T,
);

test(
  "hallu-sync.sh syncs the public rows of the listing and no other",
  async () => {
    const listed = [
      { dataset_id: "nm000901", visibility: "private", latest_version: "v1.0.0" },
      { dataset_id: "nm000902", latest_version: "v1.0.0" },
      { dataset_id: "nm000903", visibility: "public", latest_version: "v1.0.0" },
    ];
    answer = (path) =>
      path === "/datasets"
        ? Response.json({ datasets: listed })
        : new Response("", { status: 404 });
    const data = join(dir, "data");
    mkdirSync(join(data, "zip_files"), { recursive: true });
    const group = Bun.spawnSync(["id", "-gn", userInfo().username]).stdout.toString().trim();
    const r = await run("hallu-sync.sh", [], { DATA_DIR: data, S3_BASE: API, NEMAR_GROUP: group });
    expect(r.out).toContain("nm000901: not public in the catalog (private); not synced");
    expect(r.out).toContain("nm000902: not public in the catalog (unknown); not synced");
    expect(r.out).toContain("Sync complete: 1 datasets");
    expect(called()).toContain("nm000903");
    expect(called()).not.toContain("nm000901");
    expect(called()).not.toContain("nm000902");
  },
  T,
);
