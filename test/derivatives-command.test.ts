/**
 * `nemar derivatives list`, `files` and `get`, run as the CLI runs: a child process with a stored,
 * signed-in account, against a `Bun.serve` stand-in for the public derivative store on 127.0.0.1
 * that answers the shapes of `shared/contract/derivative-host.ts`. A file read is answered with a
 * 302 to a second path of the same stand-in (the public object), as the store answers it. The stand-in
 * records every request's headers, so the suite can show that no key or cookie reaches the store.
 * The default store for each API host is checked in-process on the pure function.
 *
 * CI TIER: unit-pure. Loopback only: the stand-in and the child's account both live on 127.0.0.1.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import {
  DERIVATIVE_HOST_DATASET_FORMAT,
  DERIVATIVE_HOST_FOLDER_FORMAT,
  type DerivativeHostFolder,
  derivativeHostFilePath,
  derivativeHostFolderPath,
} from "../shared/contract/derivative-host.js";
import {
  DEV_DERIVATIVE_STORE,
  PRODUCTION_DERIVATIVE_STORE,
  derivativeStoreForApi,
  parseDerivativeStore,
} from "../src/lib/derivative-store.js";
import { cliBaseEnv, fakeApiKey, makeConfigDir } from "./helpers/nemar-account.js";

// CLI children: a slow runner needs more than the default 5 seconds.
setDefaultTimeout(30_000);

const CLI = join(import.meta.dir, "..", "src", "index.ts");
const DATASET = "nm099996";
const GOOD = "nemar-floor_1.0.0-b5_v1.0.3_zarr_job_543ac4c8887db96b46e0f5e2";
const CANARY = "nemar-ica_0.3.1+build.7_v1.0.0+meta_bids_job_000000000000000000000001";
const BAD = "nemar-floor_1.0.0-b5_v1.0.3_zarr_job_000000000000000000000bad";

const sha = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The files each folder holds: path and bytes. */
const CONTENT: Record<string, Record<string, string>> = {
  [GOOD]: {
    "derivative.json": '{"recipe":"nemar-floor"}\n',
    "sub-01/eeg/sub-01_desc-floor_eeg.tsv": "a\tb\n1\t2\n",
    "sub-02/eeg/sub-02_desc-floor_eeg.tsv": "a\tb\n3\t4\n",
    "dataset_description.json": '{"Name":"floor"}\n',
    "README.md": "# floor\n",
  },
  [CANARY]: { "derivative.json": "{}\n" },
  [BAD]: { "derivative.json": "{}\n", "data.tsv": "the real bytes\n" },
};

/** What the listing says of each file; BAD's `data.tsv` is listed with another file's digest. */
function listed(folder: string, path: string): { size: number; sha256: string } {
  const bytes = CONTENT[folder]?.[path] ?? "";
  if (folder === BAD && path === "data.tsv") {
    return { size: Buffer.byteLength(bytes), sha256: sha("other bytes of len\n") };
  }
  return { size: Buffer.byteLength(bytes), sha256: sha(bytes) };
}

function folderRow(folder: string, retention: "canary" | "catalog"): DerivativeHostFolder {
  const files = Object.keys(CONTENT[folder] ?? {});
  return {
    folder,
    recipe: folder.split("_")[0] as string,
    recipe_version: folder.split("_")[1] as string,
    version: `v${folder.split("_v")[1]?.split("_")[0]}`,
    input: folder.includes("_bids_") ? "bids" : "zarr",
    profile: "serving",
    key: "a".repeat(64),
    retention,
    reviewed: retention !== "canary",
    stored_at: "2026-12-09T10:00:00Z",
    superseded_at: null,
    unread_stores: null,
    object_count: files.length,
    bytes: files.reduce((n, p) => n + listed(folder, p).size, 0),
    license: "CC0-1.0",
    attribution: null,
    href: derivativeHostFolderPath(DATASET, folder),
  };
}

interface Seen {
  method: string;
  path: string;
  authorization: string | null;
  cookie: string | null;
}

let server: ReturnType<typeof Bun.serve>;
let store: string;
let seen: Seen[] = [];
let root: string;
let configDir: string;
const API_KEY = fakeApiKey();

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const path = decodeURIComponent(url.pathname);
      seen.push({
        method: req.method,
        path,
        authorization: req.headers.get("authorization"),
        cookie: req.headers.get("cookie"),
      });
      const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
      if (path === `/${DATASET}/`) {
        return Response.json({
          format: DERIVATIVE_HOST_DATASET_FORMAT,
          dataset_id: DATASET,
          folders: [folderRow(GOOD, "catalog"), folderRow(CANARY, "canary")],
        });
      }
      // The public object, where a file read is redirected.
      if (path.startsWith("/s3/")) {
        const [folder, ...rest] = path.slice("/s3/".length).split("/");
        const bytes = CONTENT[folder as string]?.[rest.join("/")];
        return bytes === undefined
          ? new Response("NoSuchKey", { status: 403 })
          : new Response(bytes);
      }
      const prefix = `/${DATASET}/`;
      if (!path.startsWith(prefix)) return notFound();
      const [folder, ...rest] = path.slice(prefix.length).split("/");
      const files = CONTENT[folder as string];
      if (files === undefined) return notFound();
      const file = rest.join("/");
      if (file === "") {
        return Response.json({
          format: DERIVATIVE_HOST_FOLDER_FORMAT,
          dataset_id: DATASET,
          folder: folderRow(folder as string, folder === CANARY ? "canary" : "catalog"),
          description: derivativeHostFilePath(DATASET, folder as string, "derivative.json"),
          files: Object.keys(files).map((p) => ({
            path: p,
            ...listed(folder as string, p),
            href: derivativeHostFilePath(DATASET, folder as string, p),
          })),
        });
      }
      if (files[file] === undefined) return notFound();
      return new Response(null, {
        status: 302,
        headers: { Location: `/s3/${folder}/${file}`, "Cache-Control": "public, max-age=3600" },
      });
    },
  });
  store = `http://127.0.0.1:${server.port}`;
  root = mkdtempSync(join(tmpdir(), "nemar-derivatives-"));
  configDir = makeConfigDir(API_KEY);
});

afterAll(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
});

interface Run {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function nemar(args: string[], withStore = true): Promise<Run> {
  const proc = spawn(["bun", "run", CLI, ...args, ...(withStore ? ["--store", store] : [])], {
    env: {
      ...cliBaseEnv(),
      NEMAR_CONFIG_DIR: configDir,
      NEMAR_API_KEY: API_KEY,
      NEMAR_NO_UPDATE_CHECK: "1",
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { stdout, stderr, exitCode: await proc.exited };
}

describe("nemar derivatives list", () => {
  test("prints each public folder and labels the canary unreviewed", async () => {
    const run = await nemar(["derivatives", "list", DATASET]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`${DATASET}: 2 public derivatives at ${store}`);
    expect(run.stdout).toContain(GOOD);
    expect(run.stdout).toContain(CANARY);
    expect(run.stdout).toContain("nemar-ica 0.3.1+build.7");
    expect(run.stdout).toContain("v1.0.0+meta, bids input");
    expect(run.stdout).toContain("canary (Unreviewed canary)");
    expect(run.stdout).toMatch(/class\s+catalog\n/);
    expect(run.stdout).toContain("stored    2026-12-09");
    expect(run.stdout).toContain("files     5,");
  });

  test("--json prints the store's answer", async () => {
    const run = await nemar(["derivatives", "list", DATASET, "--json"]);
    expect(run.exitCode).toBe(0);
    const body = JSON.parse(run.stdout);
    expect(body.format).toBe(DERIVATIVE_HOST_DATASET_FORMAT);
    expect(body.store).toBe(store);
    expect(body.folders.map((f: DerivativeHostFolder) => [f.folder, f.reviewed])).toEqual([
      [GOOD, true],
      [CANARY, false],
    ]);
  });

  test("a 404 is a clear sentence and exit 1", async () => {
    const run = await nemar(["derivatives", "list", "nm000999"]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout + run.stderr).toContain(`nm000999 has no public derivatives at ${store}.`);
    expect(run.stdout + run.stderr).toContain("Only stored derivatives of public datasets");
  });

  test("a mistyped dataset id is refused before anything is sent", async () => {
    seen = [];
    const run = await nemar(["derivatives", "list", "../etc"]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout + run.stderr).toContain("is not a dataset id");
    expect(seen).toEqual([]);
  });

  test("an API with no default store asks for --store", async () => {
    const run = await nemar(["derivatives", "list", DATASET], false);
    expect(run.exitCode).toBe(1);
    expect(run.stdout + run.stderr).toContain("This API has no default derivative store.");
    expect(run.stdout + run.stderr).toContain("--store");
  });

  test("--store refuses plain http off this machine", async () => {
    const run = await nemar(
      ["derivatives", "list", DATASET, "--store", "http://example.org"],
      false,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stdout + run.stderr).toContain("--store must be an https origin");
  });
});

describe("nemar derivatives files", () => {
  test("prints every file with its size and SHA-256", async () => {
    const run = await nemar(["derivatives", "files", DATASET, GOOD]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`${DATASET}/${GOOD}: 5 files`);
    for (const [path, bytes] of Object.entries(CONTENT[GOOD] ?? {})) {
      expect(run.stdout).toContain(`${sha(bytes)}  ${path}`);
    }
  });

  test("--json prints the folder answer", async () => {
    const run = await nemar(["derivatives", "files", DATASET, CANARY, "--json"]);
    expect(run.exitCode).toBe(0);
    const body = JSON.parse(run.stdout);
    expect(body.format).toBe(DERIVATIVE_HOST_FOLDER_FORMAT);
    expect(body.folder.reviewed).toBe(false);
    expect(body.files).toHaveLength(1);
  });

  test("an unknown folder is a clear 404", async () => {
    const run = await nemar(["derivatives", "files", DATASET, BAD.replace("bad", "fff")]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout + run.stderr).toContain(`${DATASET} has no public derivative`);
  });
});

describe("nemar derivatives get", () => {
  test("downloads the whole folder through the redirect, checked, and skips it the second time", async () => {
    const to = join(root, "full");
    seen = [];
    const run = await nemar(["derivatives", "get", DATASET, GOOD, "--to", to]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("5 downloaded, 0 already here, 0 failed");
    for (const [path, bytes] of Object.entries(CONTENT[GOOD] ?? {})) {
      expect(readFileSync(join(to, GOOD, path), "utf8")).toBe(bytes);
    }
    // Every file was read through the store's redirect to the public object.
    expect(seen.filter((s) => s.path.startsWith("/s3/"))).toHaveLength(5);
    expect(seen.filter((s) => s.path.startsWith(`/${DATASET}/${GOOD}/sub-`))).toHaveLength(2);
    // No temporary file is left behind.
    expect(readdirSync(join(to, GOOD)).filter((n) => n.includes(".nemar-part-"))).toEqual([]);

    const again = await nemar(["derivatives", "get", DATASET, GOOD, "--to", to, "--json"]);
    expect(again.exitCode).toBe(0);
    const body = JSON.parse(again.stdout);
    expect(body.files.map((f: { status: string }) => f.status)).toEqual(Array(5).fill("skipped"));
  });

  test("a damaged file in place is downloaded again", async () => {
    const to = join(root, "repair");
    const path = "README.md";
    await nemar(["derivatives", "get", DATASET, GOOD, "--to", to, "--file", path]);
    writeFileSync(join(to, GOOD, path), "damaged\n");
    const run = await nemar(["derivatives", "get", DATASET, GOOD, "--to", to, "--file", path]);
    expect(run.exitCode).toBe(0);
    expect(readFileSync(join(to, GOOD, path), "utf8")).toBe(CONTENT[GOOD]?.[path] as string);
  });

  test("--file downloads one file only", async () => {
    const to = join(root, "one");
    const path = "sub-02/eeg/sub-02_desc-floor_eeg.tsv";
    const run = await nemar([
      "derivatives",
      "get",
      DATASET,
      GOOD,
      "--to",
      to,
      "--file",
      path,
      "--json",
    ]);
    expect(run.exitCode).toBe(0);
    const body = JSON.parse(run.stdout);
    expect(body.files).toEqual([{ path, ...listed(GOOD, path), status: "downloaded" }]);
    expect(readFileSync(join(to, GOOD, path), "utf8")).toBe(CONTENT[GOOD]?.[path] as string);
    expect(existsSync(join(to, GOOD, "README.md"))).toBe(false);
  });

  test("--file names a file the folder does not list", async () => {
    const run = await nemar([
      "derivatives",
      "get",
      DATASET,
      GOOD,
      "--to",
      root,
      "--file",
      "nope.txt",
    ]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout + run.stderr).toContain("has no file");
  });

  test("a digest mismatch deletes the file and fails the command", async () => {
    const to = join(root, "bad");
    const run = await nemar(["derivatives", "get", DATASET, BAD, "--to", to]);
    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain("data.tsv: SHA-256 mismatch");
    expect(run.stdout + run.stderr).toContain("1 file did not match the listing and was not kept.");
    expect(existsSync(join(to, BAD, "data.tsv"))).toBe(false);
    expect(readdirSync(join(to, BAD))).toEqual(["derivative.json"]);
  });

  test("a 404 folder is a clear sentence and writes nothing", async () => {
    const to = join(root, "absent");
    const run = await nemar(["derivatives", "get", "nm000999", GOOD, "--to", to]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout + run.stderr).toContain(`nm000999 has no public derivative ${GOOD}`);
    expect(existsSync(to)).toBe(false);
  });
});

describe("what reaches the store", () => {
  test("no Authorization or Cookie header is ever sent", () => {
    // Every test above ran signed in, with a key in the environment too.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((s) => s.authorization !== null || s.cookie !== null)).toEqual([]);
  });
});

describe("the default store", () => {
  test("follows the API host", () => {
    expect(derivativeStoreForApi("https://api.nemar.org")).toBe(PRODUCTION_DERIVATIVE_STORE);
    expect(derivativeStoreForApi("https://nemar-api.sccn-org.workers.dev/")).toBe(
      PRODUCTION_DERIVATIVE_STORE,
    );
    expect(derivativeStoreForApi("https://api-test.nemar.org")).toBe(DEV_DERIVATIVE_STORE);
    expect(derivativeStoreForApi("https://nemar-api-dev.sccn-org.workers.dev/nemar")).toBe(
      DEV_DERIVATIVE_STORE,
    );
    expect(PRODUCTION_DERIVATIVE_STORE).toBe("https://derivatives.nemar.org");
    expect(DEV_DERIVATIVE_STORE).toBe("https://derivatives-test.nemar.org");
  });

  test("any other API has none", () => {
    for (const api of [
      "https://example.org",
      "http://api.nemar.org",
      "https://api.nemar.org:8443",
      "https://user@api.nemar.org",
      "http://127.0.0.1:8787",
      "not a url",
    ]) {
      expect(derivativeStoreForApi(api)).toBeNull();
    }
  });

  test("--store takes an https origin, or plain http on loopback only", () => {
    expect(parseDerivativeStore("https://derivatives.nemar.org/")).toBe(
      "https://derivatives.nemar.org",
    );
    expect(parseDerivativeStore("http://127.0.0.1:9000")).toBe("http://127.0.0.1:9000");
    expect(parseDerivativeStore("http://derivatives.nemar.org")).toBeNull();
    expect(parseDerivativeStore("https://derivatives.nemar.org/nm000108/")).toBeNull();
    expect(parseDerivativeStore("https://u:p@derivatives.nemar.org")).toBeNull();
    expect(parseDerivativeStore("ftp://derivatives.nemar.org")).toBeNull();
  });
});
