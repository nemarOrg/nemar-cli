/**
 * Finalize requests publication and never approves it (ADR 0152, superseding ADR 0089's wait),
 * driven through the real `finalizeImport`.
 *
 * `--skip-data` with an in-memory manifest keeps the run to the API alone, so the only thing
 * replaced is the API itself: a local HTTP server answering each route in the backend's response
 * shape, with scripted answers for the request route. Everything the importer decides runs for
 * real, including the CLI's own API client and its error parsing.
 *
 * The account config is written to a scratch config directory, and TEST_API_URL, which the API
 * client prefers over any config, is pointed at this file's server for the file's duration and
 * restored after. The URL is checked before every test, so nothing here can reach a live backend.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getApiUrl } from "../src/lib/api/client";
import { REPORT_ATTEMPTS, finalizeImport, reportDataVerified } from "../src/lib/import-openneuro";
import {
  IMPORTER_HOLD_REASONS,
  REQUEST_ATTEMPTS,
  recordImporterHold,
  requestImportPublication,
} from "../src/lib/import-publication";
import type { ImportManifest } from "../src/lib/s3-server-copy";

const NEMAR_ID = "on999999";
const UPSTREAM_ID = "ds999999";

interface Answer {
  status: number;
  body: unknown;
}

interface Script {
  /** Answers of the request route, in order; the last repeats. */
  request: Answer[];
  /** The request status the status route reports; `none` answers 404. */
  requestStatus?: string | "none";
  visibility?: "public" | "private";
  /** The deny route answers with this status. */
  denyStatus?: number;
}

let script: Script;
const calls: string[] = [];
const denyBodies: string[] = [];
let requestCalls = 0;
const importStates: { token: string | null; body: unknown }[] = [];
let importStateStatus = 200;

const SUBMITTED: Answer = {
  status: 200,
  body: { message: "Publication request submitted", dataset_id: NEMAR_ID, status: "requested" },
};
const SERVER_ERROR: Answer = {
  status: 500,
  body: { error: "Internal Server Error", message: "An unexpected error occurred" },
};
const exists = (status: string): Answer => ({
  status: 409,
  body: { error: "A publication request already exists", status, message: "x" },
});
const IN_PROGRESS: Answer = {
  status: 422,
  body: {
    status: "blocked",
    block_reason: "bids_validation_in_progress",
    message:
      "BIDS validation is currently running. Your request is recorded and continues automatically once validation passes.",
    dataset_id: NEMAR_ID,
    anonymous: false,
  },
};

let server: ReturnType<typeof Bun.serve>;
let configDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const route = `${req.method} ${url.pathname}`;
      calls.push(route);
      switch (route) {
        case "POST /webhooks/import-state":
          importStates.push({ token: req.headers.get("x-webhook-token"), body: await req.json() });
          return Response.json(
            { ok: importStateStatus === 200, dataset_id: NEMAR_ID },
            { status: importStateStatus },
          );
        case `POST /admin/publish/${NEMAR_ID}/deny`:
          denyBodies.push(await req.text());
          return script.denyStatus
            ? Response.json({ error: "boom" }, { status: script.denyStatus })
            : Response.json({ message: "Publication request denied", dataset_id: NEMAR_ID });
        case `POST /admin/datasets/${NEMAR_ID}/ci`:
          return Response.json({ message: "deployed", dataset_id: NEMAR_ID });
        case `GET /datasets/${NEMAR_ID}/ci/status`:
          return Response.json({ bids_validation: { present: true, status: "success" } });
        case `GET /datasets/${NEMAR_ID}`:
          return Response.json({
            dataset: {
              dataset_id: NEMAR_ID,
              status: "active",
              visibility: script.visibility ?? "private",
            },
          });
        case `POST /datasets/${NEMAR_ID}/publish/request`: {
          const answer = script.request[Math.min(requestCalls, script.request.length - 1)];
          requestCalls++;
          return Response.json(answer?.body, {
            status: answer?.status ?? 500,
            headers: { "cf-ray": "8f0a1b2c3d4e5f60-SJC" },
          });
        }
        case `GET /datasets/${NEMAR_ID}/publish/status`:
          if (script.requestStatus === "none") {
            return Response.json({ error: "No publication request found" }, { status: 404 });
          }
          return Response.json({
            dataset_id: NEMAR_ID,
            status: script.requestStatus ?? "requested",
          });
        case `POST /admin/datasets/${NEMAR_ID}/reindex`:
          return Response.json({
            enrichment: { status: "ok" },
            sync: { metadata_columns_written: true },
          });
        default:
          return Response.json(
            { error: "Not Found", message: `Route ${route} not found` },
            { status: 404 },
          );
      }
    },
  });
  configDir = mkdtempSync(join(tmpdir(), "nemar-finalize-request-"));
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      activeAccount: "importer",
      accounts: { importer: { apiKey: "k", apiUrl: `http://localhost:${server.port}` } },
    }),
  );
  savedEnv.NEMAR_CONFIG_DIR = process.env.NEMAR_CONFIG_DIR;
  process.env.NEMAR_CONFIG_DIR = configDir;
  savedEnv.TEST_API_URL = process.env.TEST_API_URL;
  process.env.TEST_API_URL = `http://localhost:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  rmSync(configDir, { recursive: true, force: true });
  if (savedEnv.NEMAR_CONFIG_DIR === undefined)
    Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
  else process.env.NEMAR_CONFIG_DIR = savedEnv.NEMAR_CONFIG_DIR;
  // Reflect.deleteProperty, never `= undefined`, which stores the string "undefined".
  if (savedEnv.TEST_API_URL === undefined) Reflect.deleteProperty(process.env, "TEST_API_URL");
  else process.env.TEST_API_URL = savedEnv.TEST_API_URL;
});

beforeEach(() => {
  calls.length = 0;
  denyBodies.length = 0;
  requestCalls = 0;
  importStates.length = 0;
  importStateStatus = 200;
  // Refuse to run against anything but this file's server.
  expect(getApiUrl()).toBe(`http://localhost:${server.port}`);
});

const SCRUBBED = { version: 1 as const, historyHoldsOriginals: false };

/** `"no-record"` writes a manifest without the field, the way an older prepare did. */
async function finalize(privacy: ImportManifest["privacy"] | "no-record" = SCRUBBED) {
  return finalizeImport(
    UPSTREAM_ID,
    // finalize makes its work directory here; with --skip-data it never clones into it.
    { skipData: true, trustUpstream: true, workDir: configDir },
    {
      openneuroId: UPSTREAM_ID,
      nemarId: NEMAR_ID,
      nemarUuid: "",
      items: [],
      ...(privacy === "no-record" ? {} : { privacy }),
    },
  );
}

const approveCalls = () =>
  calls.filter((c) => c.startsWith(`POST /admin/publish/${NEMAR_ID}/approve`));
const requests = () => calls.filter((c) => c === `POST /datasets/${NEMAR_ID}/publish/request`);
const screenCalls = () => calls.filter((c) => c.includes("/identifier-screen"));

describe("finalize requests publication and never approves it", () => {
  test("a fresh request is the end of finalize: no approval, no wait, no screen re-run", async () => {
    script = { request: [SUBMITTED] };
    expect(await finalize()).toEqual({ outcome: "requested", requestStatus: "requested" });
    expect(requests()).toHaveLength(1);
    expect(approveCalls()).toEqual([]);
    expect(screenCalls()).toEqual([]);
    expect(calls).not.toContain(`GET /datasets/${NEMAR_ID}/publish/status`);
  }, 30_000);

  test("a duplicate request call is success: the open request is the server's to release", async () => {
    for (const status of ["requested", "approving"]) {
      calls.length = 0;
      requestCalls = 0;
      script = { request: [exists(status)] };
      expect(await finalize()).toEqual({ outcome: "requested", requestStatus: status });
      expect(approveCalls()).toEqual([]);
    }
  }, 30_000);

  test("a request held while BIDS validation runs is success, and finalize does not wait on it", async () => {
    script = { request: [IN_PROGRESS] };
    const started = Date.now();
    expect(await finalize()).toEqual({
      outcome: "requested",
      requestStatus: "blocked",
      blockReason: "bids_validation_in_progress",
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(requests()).toHaveLength(1);
    expect(approveCalls()).toEqual([]);
  }, 30_000);

  test("a 5xx followed by a status read showing a request in force is success, and the 5xx is logged", async () => {
    script = { request: [SERVER_ERROR], requestStatus: "requested" };
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    let decision: Awaited<ReturnType<typeof finalize>>;
    try {
      decision = await finalize();
    } finally {
      spy.mockRestore();
    }
    expect(decision).toEqual({ outcome: "requested", requestStatus: "requested" });
    // One request: the status, not a retry, settled it.
    expect(requests()).toHaveLength(1);
    expect(approveCalls()).toEqual([]);
    const logged = lines.join("\n");
    expect(logged).toContain("Request publication answered HTTP 500");
    expect(logged).toContain("cf-ray 8f0a1b2c3d4e5f60-SJC");
    expect(logged).toContain('"error":"Internal Server Error"');
    expect(logged).toContain("A request is in force after that answer (status requested)");
  }, 30_000);

  test("a 5xx with no request in force is retried, and fails when none appears", async () => {
    script = { request: [SERVER_ERROR], requestStatus: "denied" };
    const lines: string[] = [];
    await expect(
      requestImportPublication(NEMAR_ID, { retryMs: 1, log: (l) => lines.push(l) }),
    ).rejects.toThrow("Internal Server Error");
    expect(requests()).toHaveLength(REQUEST_ATTEMPTS);
    expect(lines.filter((l) => l.includes("answered HTTP 500"))).toHaveLength(REQUEST_ATTEMPTS);
  }, 30_000);

  test("a 5xx whose retry is recorded is success on the retry", async () => {
    script = { request: [SERVER_ERROR, SUBMITTED], requestStatus: "none" };
    expect(await requestImportPublication(NEMAR_ID, { retryMs: 1, log: () => {} })).toEqual({
      outcome: "requested",
      requestStatus: "requested",
    });
    expect(requests()).toHaveLength(2);
  }, 30_000);

  test("a refusal that is not a server failure is not success", async () => {
    script = {
      request: [{ status: 403, body: { error: "Only the dataset owner can request publication" } }],
    };
    await expect(requestImportPublication(NEMAR_ID, { retryMs: 1 })).rejects.toThrow(
      "Only the dataset owner can request publication",
    );
    expect(requests()).toHaveLength(1);
  }, 30_000);
});

describe("the importer's own holds", () => {
  test("a scrub that left originals in the pushed history is held, and the hold is written on the request", async () => {
    script = { request: [SUBMITTED] };
    expect(await finalize({ version: 1, historyHoldsOriginals: true })).toEqual({
      outcome: "review",
      reason: "history-holds-originals",
    });
    expect(approveCalls()).toEqual([]);
    expect(denyBodies.map((b) => JSON.parse(b).reason)).toEqual([
      IMPORTER_HOLD_REASONS["history-holds-originals"],
    ]);
  }, 30_000);

  test("a manifest with no scrub record (an older prepare) is held, and the hold written", async () => {
    script = { request: [SUBMITTED] };
    expect(await finalize("no-record")).toEqual({ outcome: "review", reason: "no-scrub-record" });
    expect(denyBodies.map((b) => JSON.parse(b).reason)).toEqual([
      IMPORTER_HOLD_REASONS["no-scrub-record"],
    ]);
  }, 30_000);

  test("a record that is not exactly version 1 with a boolean is no record at all", async () => {
    // Inert values: a cast from S3 JSON, so `{}` or a missing field would otherwise read as false.
    for (const bad of [{}, { version: 1 }, { version: 2, historyHoldsOriginals: false }]) {
      calls.length = 0;
      denyBodies.length = 0;
      requestCalls = 0;
      script = { request: [SUBMITTED] };
      expect(await finalize(bad as ImportManifest["privacy"])).toEqual({
        outcome: "review",
        reason: "no-scrub-record",
      });
      expect(denyBodies).toHaveLength(1);
    }
  }, 30_000);

  test("a hold that cannot be written fails loudly rather than leave a releasable request", async () => {
    script = { request: [SUBMITTED], denyStatus: 500 };
    await expect(
      recordImporterHold(NEMAR_ID, { version: 1, historyHoldsOriginals: true }, { retryMs: 1 }),
    ).rejects.toThrow("could not record the importer's hold");
    expect(denyBodies).toHaveLength(3);
  }, 30_000);
});

describe("a dataset that was already public", () => {
  test("is not requested again", async () => {
    script = { request: [SUBMITTED], visibility: "public" };
    expect(await finalize()).toEqual({ outcome: "already-published" });
    expect(requests()).toEqual([]);
    expect(approveCalls()).toEqual([]);
  }, 30_000);
});

describe("the data check finalize reports (ADR 0152)", () => {
  const VERIFIED = { commit: "0123456789abcdef0123456789abcdef01234567", keys: 184 };
  const withToken = async <T>(token: string | undefined, fn: () => Promise<T>): Promise<T> => {
    const saved = process.env.NEMAR_WEBHOOK_TOKEN;
    if (token === undefined) Reflect.deleteProperty(process.env, "NEMAR_WEBHOOK_TOKEN");
    else process.env.NEMAR_WEBHOOK_TOKEN = token;
    try {
      return await fn();
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, "NEMAR_WEBHOOK_TOKEN");
      else process.env.NEMAR_WEBHOOK_TOKEN = saved;
    }
  };

  test("is posted to the import-state callback with the webhook token", async () => {
    await withToken("wh-token", () => reportDataVerified(UPSTREAM_ID, NEMAR_ID, VERIFIED));
    expect(importStates).toEqual([
      {
        token: "wh-token",
        body: {
          dataset_id: NEMAR_ID,
          source: "openneuro",
          source_id: UPSTREAM_ID,
          stage: "finalize",
          status: "finalizing",
          data_verified_commit: VERIFIED.commit,
          data_verified_keys: VERIFIED.keys,
        },
      },
    ]);
  }, 30_000);

  test("a refused report is tried three times, each failure logged with its answer, then fails the run", async () => {
    importStateStatus = 500;
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const pauses: number[] = [];
    try {
      await expect(
        withToken("wh-token", () =>
          reportDataVerified(UPSTREAM_ID, NEMAR_ID, VERIFIED, {
            retryMs: 5,
            sleep: async (ms) => {
              pauses.push(ms);
            },
          }),
        ),
      ).rejects.toThrow(
        `the data check could not be recorded (HTTP 500 {"ok":false,"dataset_id":"${NEMAR_ID}"}). Run finalize again: nemar admin import openneuro ${UPSTREAM_ID} --phase finalize.`,
      );
    } finally {
      spy.mockRestore();
    }
    expect(importStates).toHaveLength(REPORT_ATTEMPTS);
    expect(pauses).toEqual([5, 10]);
    expect(lines.filter((l) => l.includes("Reporting the data check failed"))).toHaveLength(
      REPORT_ATTEMPTS,
    );
    expect(lines.join("\n")).not.toContain("an admin approves it");
  }, 30_000);

  test("without the token it is not reported, and the run is told to run again with it", async () => {
    await expect(
      withToken(undefined, () => reportDataVerified(UPSTREAM_ID, NEMAR_ID, VERIFIED)),
    ).rejects.toThrow("no NEMAR_WEBHOOK_TOKEN");
    expect(importStates).toEqual([]);
  }, 30_000);

  test("--skip-data proves nothing, so a finalize that copied nothing reports no check", async () => {
    script = { request: [SUBMITTED] };
    await withToken("wh-token", () => finalize());
    expect(importStates).toEqual([]);
  }, 30_000);
});
