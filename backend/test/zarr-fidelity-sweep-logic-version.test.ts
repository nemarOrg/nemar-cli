/**
 * The class guard for #1567: a change to what a fidelity verdict IS must bump
 * `ZARR_FIDELITY_SWEEP_LOGIC_VERSION`, because the bump is the only thing that
 * re-checks datasets whose source commit did not move.
 *
 * A fixed set of stores, one per verdict shape, runs through the REAL
 * `runZarrFidelitySweep` against a real D1 (bun:sqlite behind realD1) and one
 * local `Bun.serve()` standing in for the two network boundaries (the S3 index
 * GET and the raw.githubusercontent.com sidecar GET), the same seams
 * `zarr-fidelity-sweep.test.ts` uses. Each dataset's stamped status and
 * mismatch count are read back off the column the sweep wrote, and the whole
 * vector is pinned together with the version number. Change a rule and the
 * vector changes; the pinned literal then fails until the version is bumped
 * along with it.
 */

import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { ZARR_VERIFY_LOGIC_PATH } from "../src/services/sweep-stamps";
import {
  ZARR_FIDELITY_SWEEP_LOGIC_VERSION,
  runZarrFidelitySweep,
} from "../src/services/zarr-fidelity-sweep";
import type { Bindings } from "../src/types/bindings";
import { freshDb, realD1 } from "./helpers/d1";

const ORG_NAME = "nemarDatasets";
const COMMIT = "c".repeat(40);
const REC = "sub-01/eeg/sub-01_task-rest_eeg.set";
const CHANNELS = "sub-01/eeg/sub-01_task-rest_channels.tsv";
const SIDECAR = "sub-01/eeg/sub-01_task-rest_eeg.json";

let server: Server;
const indexes = new Map<string, unknown>();
const sidecars = new Map<string, string>();

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const parts = new URL(req.url).pathname
        .split("/")
        .filter((p) => p.length > 0)
        .map((p) => decodeURIComponent(p));
      if (parts.at(-1) === "index.json" && parts.at(-2) === "zarr") {
        const body = indexes.get(parts[0]);
        return body === undefined
          ? new Response("not found", { status: 404 })
          : new Response(JSON.stringify(body));
      }
      if (parts[0] === ORG_NAME) {
        const [, repo, commit, ...rest] = parts;
        const content = sidecars.get(`${repo}/${commit}/${rest.join("/")}`);
        return content === undefined
          ? new Response("not found", { status: 404 })
          : new Response(content);
      }
      return new Response("not found", { status: 404 });
    },
  });
});

afterAll(() => {
  server.stop(true);
});

let db: Database;
let savedWarn: typeof console.warn;

beforeEach(() => {
  db = freshDb();
  indexes.clear();
  sidecars.clear();
  // The sweep warns on unparseable sidecars and invalid metadata, which two of
  // the fixtures are built to produce; keep the test output readable.
  savedWarn = console.warn;
  console.warn = () => {};
});

afterEach(() => {
  console.warn = savedWarn;
});

function env(): Bindings {
  return {
    DB: realD1(db),
    S3_BUCKET: "test-bucket",
    AWS_REGION: "us-east-1",
    AWS_ACCESS_KEY_ID: "test",
    AWS_SECRET_ACCESS_KEY: "test",
    ENVIRONMENT: "test",
  } as Bindings;
}

function channelsTsv(n: number): string {
  const lines = ["name\ttype"];
  for (let i = 0; i < n; i++) lines.push(`Ch${i}\tEEG`);
  return lines.join("\n");
}

function eegJson(samplingFrequency: number, recordingDuration: number): string {
  return JSON.stringify({
    SamplingFrequency: samplingFrequency,
    RecordingDuration: recordingDuration,
  });
}

interface Fixture {
  /** The index's single store, minus its path. */
  store: Record<string, unknown>;
  /** Sidecar bodies keyed by repo-relative path. */
  files: Record<string, string>;
  /** Overrides the index's `source_commit`. */
  sourceCommit?: string;
}

const EEG = (n: number, duration = 120, rate = 250) => ({
  groups: [{ modality: "eeg", n_channels: n, duration_s: duration, rate }],
});

/** One dataset per verdict shape the sweep distinguishes. Keys sort in the
 *  order the sweep visits them (dataset_id). */
const FIXTURES: Record<string, Fixture> = {
  // Every check agrees.
  on800501_verified: {
    store: EEG(19),
    files: { [CHANNELS]: channelsTsv(19), [SIDECAR]: eegJson(250, 120) },
  },
  // The store serves fewer channels than channels.tsv lists, with no disclosure.
  on800502_channel_shortfall: {
    store: EEG(10),
    files: { [CHANNELS]: channelsTsv(19), [SIDECAR]: eegJson(250, 120) },
  },
  // Short of channels.tsv, but the converter disclosed that the sidecar
  // over-declares and the store serves every channel its file header holds.
  on800503_disclosed_overcount: {
    store: {
      ...EEG(75),
      channels_tsv_count_mismatch: { channels_tsv: 404, in_file: 75, in_store: 75 },
    },
    files: { [CHANNELS]: channelsTsv(404), [SIDECAR]: eegJson(250, 120) },
  },
  // The store is 20 s shorter than RecordingDuration.
  on800504_duration_mismatch: {
    store: EEG(19, 100),
    files: { [CHANNELS]: channelsTsv(19), [SIDECAR]: eegJson(250, 120) },
  },
  // The served rate is not the sidecar's rate under the EEG cap.
  on800505_rate_mismatch: {
    store: EEG(19, 120, 500),
    files: { [CHANNELS]: channelsTsv(19), [SIDECAR]: eegJson(250, 120) },
  },
  // Both sidecars are reachable and neither parses.
  on800506_unreadable_sidecar: {
    store: EEG(19),
    files: { [CHANNELS]: "name\ttype", [SIDECAR]: "{not json" },
  },
  // The index names no fetchable commit, so nothing can be checked.
  on800507_unverifiable_store: {
    store: EEG(19),
    files: {},
    sourceCommit: "",
  },
  // A group with no channel count: the store's metadata cannot be trusted.
  on800508_metadata_invalid: {
    store: { groups: [{ modality: "eeg", duration_s: 120, rate: 250 }] },
    files: { [CHANNELS]: channelsTsv(19), [SIDECAR]: eegJson(250, 120) },
  },
};

/**
 * The pinned vector. When this fails:
 * - If you changed a verdict rule, tolerance, sample size or what counts as
 *   checked ON PURPOSE, bump `ZARR_FIDELITY_SWEEP_LOGIC_VERSION` in
 *   `src/services/zarr-fidelity-sweep.ts` and update this literal, version and
 *   outcomes together, in the same commit.
 * - If you did not mean to change a verdict, the change is the bug.
 */
const PINNED = {
  version: 2,
  outcomes: {
    on800501_verified: { status: "verified", mismatches: 0 },
    on800502_channel_shortfall: { status: "failed", mismatches: 1 },
    on800503_disclosed_overcount: { status: "verified", mismatches: 0 },
    on800504_duration_mismatch: { status: "failed", mismatches: 1 },
    on800505_rate_mismatch: { status: "failed", mismatches: 1 },
    on800506_unreadable_sidecar: { status: "unverifiable", mismatches: 0 },
    on800507_unverifiable_store: { status: "unverifiable", mismatches: 0 },
    on800508_metadata_invalid: { status: "unverifiable", mismatches: 0 },
  },
};

describe("the fidelity verdict vector is pinned to the sweep logic version (#1567)", () => {
  test("every verdict shape, through the real sweep, matches the pinned vector", async () => {
    const ids = Object.keys(FIXTURES);
    for (const id of ids) {
      const fixture = FIXTURES[id];
      db.query(
        `INSERT INTO datasets (dataset_id, owner_user_id, name, visibility, status, is_sandbox,
                               zarr_status, zarr_store_count, zarr_source_commit, github_repo)
         VALUES (?, -1, ?, 'public', 'active', 0, 'ready', 1, ?, ?)`,
      ).run(id, id, COMMIT, `${ORG_NAME}/${id}`);
      indexes.set(id, {
        source_commit: fixture.sourceCommit ?? COMMIT,
        store_count: 1,
        stores: [{ path: REC, zarr: "z", ...fixture.store }],
      });
      for (const [path, body] of Object.entries(fixture.files)) {
        sidecars.set(`${id}/${COMMIT}/${path}`, body);
      }
    }

    const result = await runZarrFidelitySweep(env(), {
      s3Options: { endpointUrl: `http://127.0.0.1:${server.port}` },
      githubRawBase: `http://127.0.0.1:${server.port}`,
    });
    // Every fixture reached a verdict; an infra error here would make the
    // vector below say nothing about the rules.
    expect(result.errors).toEqual([]);
    expect(result.results.length).toBe(ids.length);

    const outcomes: Record<string, { status: unknown; mismatches: unknown }> = {};
    const versions = new Set<unknown>();
    for (const id of ids) {
      const r = db
        .query(
          `SELECT json_extract(sweep_stamps, '$.zarr_verify_status') AS status,
                  json_extract(sweep_stamps, '$.zarr_verify_mismatch_count') AS mismatches,
                  json_extract(sweep_stamps, '${ZARR_VERIFY_LOGIC_PATH}') AS logic
           FROM datasets WHERE dataset_id = ?`,
        )
        .get(id) as { status: unknown; mismatches: unknown; logic: unknown };
      outcomes[id] = { status: r.status, mismatches: r.mismatches };
      versions.add(r.logic);
    }

    // Every verdict carries the version that wrote it.
    expect([...versions]).toEqual([ZARR_FIDELITY_SWEEP_LOGIC_VERSION]);

    const actual = { version: ZARR_FIDELITY_SWEEP_LOGIC_VERSION, outcomes };
    if (!Bun.deepEquals(actual, PINNED)) {
      throw new Error(
        [
          "The fidelity verdict vector no longer matches its pin.",
          "If a verdict rule changed on purpose, bump ZARR_FIDELITY_SWEEP_LOGIC_VERSION in " +
            "src/services/zarr-fidelity-sweep.ts and update PINNED in this file, both in the " +
            "same commit: without the bump, datasets already stamped under the old rule keep " +
            "their old verdict until their source commit moves.",
          `expected: ${JSON.stringify(PINNED, null, 2)}`,
          `actual:   ${JSON.stringify(actual, null, 2)}`,
        ].join("\n"),
      );
    }
  });
});
