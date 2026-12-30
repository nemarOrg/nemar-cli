/**
 * Every deposit saves where it comes from (#3339, ADR 0199): the rule on texts depositors really
 * declared, then each route that writes `datasets.source`: the upload, its resumption, the later
 * attestation, and the two publications.
 *
 * Real engine: bun:sqlite with every migration, the real routes and auth, a local S3 stand-in and a
 * local GitHub stand-in that serves `dataset_description.json`.
 */

import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Server } from "bun";
import { Hono } from "hono";
import { originOfDeposit, originOfDescription, originOfText } from "../../shared/dataset-origin.js";
import { PUBLICATION_STEPS } from "../../shared/publication-steps.js";
import { adminRoutes } from "../src/routes/admin";
import { datasetRoutes } from "../src/routes/datasets";
import { buildPublicAccessPolicy } from "../src/services/bucket-policy";
import { buildDatasetFilterClauses } from "../src/services/dataset-filters";
import { hashApiKey } from "../src/services/token";
import type { Bindings, Variables } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";
import { mainRefAnswer, markDatasetScreensClean } from "./helpers/identifier-screen";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

describe("the rule, on declared texts", () => {
  test.each([
    ["10.5281/zenodo.11048928", "zenodo", "10.5281/zenodo.11048928"],
    ["https://zenodo.org/records/11048928", "zenodo", "10.5281/zenodo.11048928"],
    ["zenodo:18982867", "zenodo", "10.5281/zenodo.18982867"],
    ["https://doi.org/10.7910/DVN/SG9TMD", "dataverse", "10.7910/dvn/sg9tmd"],
    ["physionet:grabmyo", "physionet", "https://physionet.org/content/grabmyo"],
    [
      "https://plos.figshare.com/articles/dataset/x/123",
      "figshare",
      "https://plos.figshare.com/articles/dataset/x/123",
    ],
    ["10.1371/journal.pone.0212205.s001", "figshare", "10.1371/journal.pone.0212205.s001"],
    ["https://osf.io/vsqht/", "osf", "https://osf.io/vsqht/"],
    // Not the archive its name ends like.
    ["https://notosf.io/vsqht", "other", "https://notosf.io/vsqht"],
    ["10.21227/abcd-1234", "other", "10.21227/abcd-1234"],
  ] as const)("%s", (text, source, source_id) => {
    expect(originOfText(text)).toEqual({ source, source_id });
  });

  test("a deposit that declares OpenNeuro is `other`: `openneuro` means a mirror NEMAR made", () => {
    const url = "https://openneuro.org/datasets/ds000000";
    expect(originOfText(url)).toEqual({ source: "other", source_id: url });
  });

  test("an article is not an origin, and the data named after it are", () => {
    expect(originOfText("https://doi.org/10.1038/s41597-020-0535-2")).toBeNull();
    expect(originOfText("10.1038/s41597-020-0535-2; 10.17605/OSF.IO/ABCDE")).toEqual({
      source: "osf",
      source_id: "10.17605/osf.io/abcde",
    });
  });

  test("the first archive decides, and its other addresses follow", () => {
    expect(originOfText("10.5281/zenodo.1, https://osf.io/abcde and 10.5281/zenodo.2")).toEqual({
      source: "zenodo",
      source_id: "10.5281/zenodo.1; 10.5281/zenodo.2",
    });
  });

  test("without an address, an owner's deposit is first on NEMAR and any other is unknown", () => {
    const unknown = { source: "unknown", source_id: null } as const;
    expect(originOfDeposit(null)).toEqual(unknown);
    expect(originOfDeposit('{"deposit_type":"redistribution"}')).toEqual(unknown);
    expect(originOfDeposit('{"deposit_type":"redistribution","upstream_source":"a lab"}')).toEqual(
      unknown,
    );
    expect(originOfDeposit('{"deposit_type":"owner"}')).toEqual({
      source: "nemar",
      source_id: null,
    });
  });

  test("the attestation comes before the description, and a broken description is no answer", () => {
    const description = JSON.stringify({ SourceDatasets: [{ DOI: "doi:10.5061/dryad.abc12" }] });
    expect(originOfDescription(description)?.source).toBe("dryad");
    expect(originOfDeposit('{"deposit_type":"owner"}', description).source_id).toBe(
      "10.5061/dryad.abc12",
    );
    expect(originOfDeposit('{"upstream_source":"https://osf.io/abcde"}', description).source).toBe(
      "osf",
    );
    for (const broken of [
      null,
      "not json",
      "[]",
      '{"SourceDatasets":"x"}',
      '{"SourceDatasets":[null]}',
    ]) {
      expect(originOfDescription(broken)).toBeNull();
    }
  });
});

const BUCKET = "nemar-origin-test";
const OWNER_KEY = "origin-owner-key-0123456789abcdef0123456789abcdef";
const ADMIN_KEY = "origin-admin-key-0123456789abcdef0123456789abcdef";
const NAME = "Origin Fixture";
const ID = "nm000280";
const OSF = "https://osf.io/vsqht/";
const REDISTRIBUTION = {
  deposit_type: "redistribution",
  key_status: "retained",
  deidentified: true,
  no_duplicate: true,
};
const OWNER = { deposit_type: "owner", key_status: "destroyed", deidentified: true };

let db: Database;
let app: Hono<{ Bindings: Bindings; Variables: Variables }>;
let s3: S3ManifestStandin;
let github: Server;
let description: () => Response;
let ownerId: number;

const describes = (doi: string) => () =>
  Response.json({
    encoding: "base64",
    content: btoa(JSON.stringify({ Name: NAME, SourceDatasets: [{ DOI: doi }] })),
  });
const noDescription = () => new Response("{}", { status: 404 });

async function seedUser(username: string, role: string, key: string): Promise<number> {
  const { id } = db
    .query<{ id: number }, [string, string, string]>(
      `INSERT INTO users (username, email, password_hash, github_username, status, role, signup_source,
                          email_verified, service_access, sandbox_completed, given_name, family_name)
       VALUES (?1, ?2, 'x', ?1, 'approved', ?3, 'cli', 1, 1, 1, 'Ada', 'Lovelace') RETURNING id`,
    )
    .get(username, `${username}@example.org`, role) as { id: number };
  db.query("INSERT INTO tokens (user_id, api_key_hash, api_key_prefix) VALUES (?, ?, ?)").run(
    id,
    await hashApiKey(key),
    key.slice(0, 8),
  );
  return id;
}

/** A private deposit as an upload left it before this column was written, unless `set` says more. */
function seedDataset(id: string, set: Record<string, string | number | null> = {}): void {
  db.query(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, github_repo, is_sandbox, visibility, status, license_tier)
     VALUES (?, ?, ?, ?, ?, 'private', 'active', 'attribution')`,
  ).run(id, NAME, ownerId, `nemarDatasets/${id}`, id.startsWith("xx") ? 1 : 0);
  for (const [column, value] of Object.entries(set)) {
    db.query(`UPDATE datasets SET ${column} = ? WHERE dataset_id = ?`).run(value, id);
  }
}

const origin = (id: string) =>
  db
    .query<{ source: string | null; source_id: string | null }, [string]>(
      "SELECT source, source_id FROM datasets WHERE dataset_id = ?",
    )
    .get(id);
const visibility = (id: string) =>
  db
    .query<{ visibility: string }, [string]>("SELECT visibility FROM datasets WHERE dataset_id = ?")
    .get(id)?.visibility;

function call(method: string, path: string, key: string, body: unknown): Promise<Response> {
  return Promise.resolve(
    app.request(
      path,
      {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "X-CLI-Version": "99.0.0",
        },
        body: JSON.stringify(body),
      },
      {
        DB: realD1(db),
        ENVIRONMENT: "test",
        SANDBOX_ID_FLOOR: "90001",
        S3_BUCKET: BUCKET,
        AWS_REGION: "us-east-2",
        AWS_ACCESS_KEY_ID: "ASIASTANDINONLY00000",
        AWS_SECRET_ACCESS_KEY: "standin-secret-never-real",
        S3_ENDPOINT_URL: s3.url,
        GITHUB_ADMIN_PAT: "standin-pat",
      } as Bindings,
    ),
  );
}

beforeEach(async () => {
  db = freshDb();
  app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.route("/datasets", datasetRoutes);
  app.route("/admin", adminRoutes);
  ownerId = await seedUser("originowner", "member", OWNER_KEY);
  await seedUser("originadmin", "admin", ADMIN_KEY);
  s3 = startS3ManifestStandin();
  s3.setBucketPolicy(buildPublicAccessPolicy(BUCKET, ["nm000111", ID]));
  description = noDescription;
  github = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const main = mainRefAnswer(req);
      if (main) return main;
      if (pathname.endsWith("/contents/dataset_description.json")) {
        return description();
      }
      if (pathname === "/orgs/nemarDatasets/repos") {
        const { name } = (await req.json()) as { name: string };
        const at = `github.invalid/nemarDatasets/${name}`;
        return Response.json(
          {
            name,
            full_name: `nemarDatasets/${name}`,
            html_url: `https://${at}`,
            clone_url: `https://${at}.git`,
            ssh_url: `git@${at}.git`,
            private: true,
          },
          { status: 201 },
        );
      }
      if (/^\/repos\/nemarDatasets\/[^/]+$/.test(pathname)) {
        return Response.json({ private: false, default_branch: "main" });
      }
      // Not 404: the client would ask again for seconds at every step after the one tested here.
      return new Response("{}", { status: 422 });
    },
  });
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL =
    `http://127.0.0.1:${github.port}`;
});

afterEach(() => {
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = undefined;
  github.stop(true);
  s3.stop();
});

describe("an upload", () => {
  const cases = [
    ["a declared home", { ...REDISTRIBUTION, upstream_source: OSF }, "osf", OSF],
    ["no declared home", REDISTRIBUTION, "unknown", null],
    ["its owner's", OWNER, "nemar", null],
    ["no attestation (an older command line)", undefined, "unknown", null],
  ] as const;

  test.each(cases)("%s: a new dataset", async (_, attestation, source, source_id) => {
    const res = await call("POST", "/datasets", OWNER_KEY, {
      name: NAME,
      files: [{ path: "sub-01/eeg/sub-01_task-rest_eeg.set", size: 10, type: "data" }],
      attestation,
    });
    expect(res.status).toBeLessThan(300);
    const { dataset } = (await res.json()) as { dataset: { dataset_id: string } };
    expect(origin(dataset.dataset_id)).toEqual({ source, source_id });
  });

  test.each(cases.slice(0, 3))("%s: a resumed one", async (_, attestation, source, source_id) => {
    seedDataset("xx090002");
    await call("POST", "/datasets", OWNER_KEY, { name: NAME, sandbox: true, attestation });
    expect(origin("xx090002")).toEqual({ source, source_id });
  });

  test.each(cases.slice(0, 3))("%s: attested later", async (_, attestation, source, source_id) => {
    seedDataset("xx090003", { source: "unknown" });
    const res = await call("PUT", "/datasets/xx090003/attestation", OWNER_KEY, { attestation });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(origin("xx090003")).toEqual({ source, source_id });
  });

  test.each([
    ["a mirror", { source: "openneuro", source_id: "ds000117" }],
    ["an exemplar", { source: "nemar", source_id: "on003805", is_exemplar: 1 }],
  ])("%s keeps its record when it is attested", async (_, set) => {
    seedDataset("xx090004", set);
    const res = await call("PUT", "/datasets/xx090004/attestation", OWNER_KEY, {
      attestation: { ...REDISTRIBUTION, upstream_source: OSF },
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(origin("xx090004")).toEqual({ source: set.source, source_id: set.source_id });
  });
});

/** Both ways a dataset turns public, each through its route. */
const PUBLICATIONS: [string, () => Promise<unknown>][] = [
  ["the direct publication", () => call("POST", `/datasets/${ID}/publish`, ADMIN_KEY, {})],
  [
    "an approved request",
    () => {
      const done = PUBLICATION_STEPS.slice(0, PUBLICATION_STEPS.indexOf("repo_public"));
      db.query(
        `INSERT INTO publication_requests (dataset_id, status, requested_by, requested_at, steps_completed)
         VALUES (?, 'requested', ?, datetime('now'), ?)`,
      ).run(ID, ownerId, JSON.stringify(done));
      markDatasetScreensClean(db, ID);
      return call("POST", `/admin/publish/${ID}/approve`, ADMIN_KEY, { resume: true });
    },
  ],
];

describe.each(PUBLICATIONS)("%s", (_, publish) => {
  const attested = (more: object = {}) => JSON.stringify({ ...REDISTRIBUTION, ...more });

  test("fills a dataset uploaded before the column was written, from its attestation", async () => {
    seedDataset(ID, { attestation: attested({ upstream_source: OSF }) });
    await publish();
    expect(visibility(ID)).toBe("public");
    expect(origin(ID)).toEqual({ source: "osf", source_id: OSF });
  });

  test("reads the description where the attestation names no address", async () => {
    seedDataset(ID, { attestation: JSON.stringify(OWNER), source: "nemar" });
    description = describes("doi:10.5061/dryad.abc12");
    await publish();
    expect(visibility(ID)).toBe("public");
    expect(origin(ID)).toEqual({ source: "dryad", source_id: "10.5061/dryad.abc12" });
  });

  test("leaves a recorded address, and one set by hand", async () => {
    seedDataset(ID, { attestation: attested(), source: "gin", source_id: "10.12751/g-node.x" });
    description = describes("doi:10.5061/dryad.abc12");
    await publish();
    expect(visibility(ID)).toBe("public");
    expect(origin(ID)).toEqual({ source: "gin", source_id: "10.12751/g-node.x" });
  });

  test("goes on when the description cannot be read, and says unknown", async () => {
    const warned = spyOn(console, "warn");
    try {
      seedDataset(ID, { attestation: attested() });
      description = () => new Response("{}", { status: 403 });
      await publish();
      expect(visibility(ID)).toBe("public");
      expect(origin(ID)).toEqual({ source: "unknown", source_id: null });
      expect(warned.mock.calls.flat().join("\n")).toContain(
        `[dataset-origin] ${ID}: description read failed`,
      );
    } finally {
      warned.mockRestore();
    }
  });

  test("goes on when the origin cannot be written", async () => {
    seedDataset(ID, { attestation: attested({ upstream_source: OSF }) });
    db.run(
      "CREATE TRIGGER no_origin BEFORE UPDATE OF source ON datasets BEGIN SELECT RAISE(ABORT, 'injected'); END",
    );
    await publish();
    expect(visibility(ID)).toBe("public");
    expect(origin(ID)).toEqual({ source: null, source_id: null });
  });
});

test("a text search finds a mirror by its accession, and no dataset by a word of its address", () => {
  seedDataset("on005342", { name: "A", source: "openneuro", source_id: "ds005342" });
  seedDataset("nm000501", { name: "B", source: "osf", source_id: "https://osf.io/vsqht/" });
  const found = (q: string) => {
    const params: (string | number)[] = [];
    const clauses = buildDatasetFilterClauses(params, { search: q });
    return db
      .query<{ dataset_id: string }, (string | number)[]>(
        `SELECT d.dataset_id FROM datasets d WHERE 1 = 1 ${clauses}`,
      )
      .all(...params)
      .map((r) => r.dataset_id);
  };
  expect(found("ds005342")).toEqual(["on005342"]);
  expect(found("osf")).toEqual([]);
  expect(found("nm000501")).toEqual(["nm000501"]);
});
