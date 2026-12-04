/**
 * Enrichment keeps a MeSH tag when no MeSH source can answer.
 *
 * The real `enrichDataset` runs against a real in-memory SQLite database and one local `Bun.serve`
 * stand-in that plays GitHub (through `NEMAR_GITHUB_API_URL`), the Claude Messages API (through
 * `ANTHROPIC_BASE_URL`), and NLM and OLS4 (through `MESH_NLM_BASE_URL` and `MESH_OLS_BASE_URL`).
 * The model returns one MeSH-tagged keyword; both MeSH sources answer HTTP 503. Before this change
 * an NLM failure read as "no such descriptor" and the tag was stripped from the written metadata.
 *
 * The validation call (Stage 3) is answered with an error, so the run keeps Stage 2b's output as
 * its final metadata and no correction round or GitHub issue follows.
 *
 * CI TIER: unit-pure. Offline: the only network is the loopback stand-in.
 */

import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type FakeGithubServer, json, startFakeGithub } from "../../test/helpers/fetch-counter";
import { enrichDataset } from "../src/services/enrich-dataset";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const REPO = "nm099991";
const COMMIT_SHA = "c0".repeat(20);
const TREE_SHA = "e0".repeat(20);
const README = "# A study\n\nScalp recordings of resting-state brain activity in adults.\n";
const DESCRIPTION = { Name: "A study", BIDSVersion: "1.9.0", Authors: ["Ada Lovelace"] };
const MODEL_OUTPUT = {
  description: "Resting-state scalp recordings from adults.",
  keywords: [{ term: "Electroencephalography", subject_scheme: "MeSH" }, { term: "resting state" }],
};

const blob = (text: string) =>
  json(200, { content: Buffer.from(text).toString("base64"), encoding: "base64" });

let fake: FakeGithubServer;
let messagesCalls = 0;
let olsAnswer: () => Response = () => new Response("down", { status: 503 });

beforeAll(() => {
  fake = startFakeGithub({
    [`GET /repos/nemarDatasets/${REPO}`]: () => json(200, { default_branch: "main" }),
    [`GET /repos/nemarDatasets/${REPO}/commits/main`]: () =>
      json(200, { sha: COMMIT_SHA, commit: { tree: { sha: TREE_SHA } } }),
    [`GET /repos/nemarDatasets/${REPO}/git/trees/${TREE_SHA}`]: () =>
      json(200, {
        sha: TREE_SHA,
        truncated: false,
        tree: ["README.md", "dataset_description.json", "participants.tsv"].map((path) => ({
          path,
          mode: "100644",
          type: "blob",
          sha: `blob-${path}`,
          size: 10,
        })),
      }),
    [`GET /repos/nemarDatasets/${REPO}/git/blobs/blob-README.md`]: () => blob(README),
    [`GET /repos/nemarDatasets/${REPO}/git/blobs/blob-dataset_description.json`]: () =>
      blob(JSON.stringify(DESCRIPTION)),
    [`GET /repos/nemarDatasets/${REPO}/git/blobs/blob-participants.tsv`]: () =>
      blob("participant_id\nsub-01\n"),
    // The first model call is Stage 2's extraction; any later one is Stage 3's validation, refused
    // so the run ends with Stage 2b's metadata.
    "POST /v1/messages": () => {
      messagesCalls++;
      if (messagesCalls > 1) return json(500, { error: "the test stops validation here" });
      return json(200, {
        content: [{ type: "text", text: JSON.stringify(MODEL_OUTPUT) }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
    "GET /mesh/lookup/descriptor": () => new Response("down", { status: 503 }),
    "GET /api/search": () => olsAnswer(),
  });
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = fake.url;
});

afterAll(() => {
  fake.stop();
  Reflect.deleteProperty(globalThis, "NEMAR_GITHUB_API_URL");
});

let db: Database;

beforeEach(() => {
  fake.reset();
  messagesCalls = 0;
  olsAnswer = () => new Response("down", { status: 503 });
  db = freshDb();
  db.prepare(
    `INSERT INTO users (id, username, email, github_username, status, role)
     VALUES (7, 'owner', 'owner@example.org', 'owner-gh', 'approved', 'user')`,
  ).run();
  db.prepare(
    `INSERT INTO datasets (dataset_id, name, description, owner_user_id, status, visibility,
                           is_sandbox, github_repo)
     VALUES (?, 'A study', 'description', 7, 'active', 'public', 0, ?)`,
  ).run(REPO, `nemarDatasets/${REPO}`);
});

function envFor(): Bindings {
  return {
    DB: realD1(db),
    ANTHROPIC_API_KEY: "test-key",
    ANTHROPIC_BASE_URL: fake.url,
    ANTHROPIC_WORKSPACE_ID: "wrkspc_test",
    GITHUB_ADMIN_PAT: "fake-pat",
    MESH_NLM_BASE_URL: fake.url,
    MESH_OLS_BASE_URL: fake.url,
  } as unknown as Bindings;
}

/** Run `fn` while collecting what it writes through console.log. */
async function captureLog<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    return { result: await fn(), lines };
  } finally {
    console.log = original;
  }
}

describe("Stage 2b keeps a MeSH keyword when both MeSH sources are down", () => {
  test("the written metadata keeps subject_scheme MeSH and the run logs it as unchecked", async () => {
    const { result: out, lines } = await captureLog(() =>
      enrichDataset(envFor(), { datasetId: REPO, clientCommits: true }),
    );
    expect(out.ok).toBe(true);
    // Stage 2b ran: NLM was asked once (an outage stops it for the rest of the run), then OLS4.
    expect(fake.countByMethodPath["GET /mesh/lookup/descriptor"]).toBe(1);
    expect(fake.countByMethodPath["GET /api/search"]).toBe(1);

    const row = db
      .prepare("SELECT enrichment_json FROM datasets WHERE dataset_id = ?")
      .get(REPO) as { enrichment_json: string | null };
    const written = JSON.parse(row.enrichment_json ?? "{}") as {
      keywords?: Array<Record<string, unknown>>;
    };
    expect(written.keywords).toContainEqual({
      term: "Electroencephalography",
      subject_scheme: "MeSH",
    });
    expect(written.keywords).toContainEqual({ term: "resting state" });

    expect(lines).toContain(
      '[llm-enrich]   MeSH unchecked: "Electroencephalography" (mirror: mirror_empty; nlm: HTTP 503; ols4: HTTP 503)',
    );
    expect(lines).toContain(
      `[llm-enrich] Stage 2b (MeSH): ${REPO} - 0 confirmed, 0 corrected, 0 scheme removed, 1 unchecked, 0 via OLS4`,
    );
  });

  test("an NLM outage that OLS4 covers is confirmed and counted as via OLS4", async () => {
    olsAnswer = () =>
      json(200, {
        response: {
          docs: [{ iri: "http://id.nlm.nih.gov/mesh/D004569", label: "Electroencephalography" }],
          numFound: 1,
          start: 0,
        },
      });
    const { result: out, lines } = await captureLog(() =>
      enrichDataset(envFor(), { datasetId: REPO, clientCommits: true }),
    );
    expect(out.ok).toBe(true);
    const row = db
      .prepare("SELECT enrichment_json FROM datasets WHERE dataset_id = ?")
      .get(REPO) as { enrichment_json: string | null };
    const written = JSON.parse(row.enrichment_json ?? "{}") as {
      keywords?: Array<Record<string, unknown>>;
    };
    expect(written.keywords).toContainEqual({
      term: "Electroencephalography",
      subject_scheme: "MeSH",
      value_uri: "http://id.nlm.nih.gov/mesh/D004569",
    });
    expect(lines).toContain(
      `[llm-enrich] Stage 2b (MeSH): ${REPO} - 1 confirmed, 0 corrected, 0 scheme removed, 0 unchecked, 1 via OLS4`,
    );
  });
});
