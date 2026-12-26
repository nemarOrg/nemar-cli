/**
 * The backend conformance suite itself (`shared/contract/backend-conformance/`, ADR 0197): does each
 * case fail when a backend does not do what the case asks, and only then?
 *
 * `host-b` is a whole backend of the authenticated data host's shape (ADR 0114), under a neutral name,
 * which this file serves on loopback: descriptor, catalog, manifest, git, objects and files, behind
 * sign-in. As it stands it passes every case. ONE TABLE then changes one thing of it a row, and says
 * which cases fail; every case of the suite is in at least one row, which a test counts. The suite is
 * meant for a backend that nobody here wrote, so a scripted one is the only thing that can be wrong on
 * purpose. nemar-api's own run, through the real Worker, is `backend/test/backend-conformance.test.ts`.
 *
 * Every run here goes through `conform`, which searches every detail for the credentials, for the
 * bodies the backend answered with and for an address.
 *
 * CI TIER: unit-pure. Offline: servers on loopback, and files read from disk.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { main } from "../scripts/backend-conformance";
import {
  BACKEND_CONTRACT_NAME,
  BACKEND_CONTRACT_VERSION,
  BACKEND_DESCRIPTOR_MAX_BYTES,
  BACKEND_DESCRIPTOR_PATH,
} from "../shared/contract/backend";
import {
  type CaseResult,
  type ConformanceCredential,
  runBackendConformance,
} from "../shared/contract/backend-conformance/run";
import { dataPlaneManifestEntrySchema } from "../shared/contract/data-plane";

const SUITE = join(import.meta.dir, "../shared/contract/backend-conformance");

/** A JSON object a test changes one part of. */
type Json = Record<string, unknown>;

const READER_KEY = "reader-key-0123456789abcdef";
const STRANGER_KEY = "stranger-key-0123456789abcdef";
const bearer = (key: string): ConformanceCredential => ({
  header: "Authorization",
  value: `Bearer ${key}`,
});

const DATASET = "hb000001";
const UNKNOWN = "hb099900";
const COMMIT = "c".repeat(40);
const GIT_FILE = "sub-01/eeg/sub-01_task-a b_events.tsv";
const GIT_BYTES = "onset\tduration\n0\t1\n";
const KEY = `SHA256E-s7--${"ab".repeat(32)}.edf`;
const EMPTY_KEY = `SHA256E-s0--${"cd".repeat(32)}.edf`;
const ANNEXED: Readonly<Record<string, string>> = { [KEY]: "1234567", [EMPTY_KEY]: "" };
/** Text of the backend's own answers that no detail may repeat. */
const NOT_FOUND = "nothing-of-yours-is-here";

const DESCRIPTOR: Json = {
  contract: BACKEND_CONTRACT_NAME,
  contract_version: BACKEND_CONTRACT_VERSION,
  name: "host-b",
  api_version: "2.4.0",
  openapi: { path: "/api/openapi.json", auth: "required" },
  auth: { methods: ["api_key", "session"] },
  datasets: {
    ids: { prefix_lengths: [2, 3], excluded_prefixes: ["nm", "xx", "on", "ds"], digits: 6 },
    list: {
      items: "/datasets",
      id: "/id",
      name: "/name",
      paging: {
        style: "cursor",
        param: "cursor",
        next: "/nextCursor",
        limit: { param: "limit", max: 200 },
      },
    },
  },
  capabilities: ["catalog", "git", "objects", "manifest"],
  routes: {
    catalog_list: "/api/datasets",
    catalog_item: "/api/datasets/{id}",
    manifest: "/api/datasets/{id}/manifest?ref={ref}",
    git: "/git/{id}.git",
    objects: "/o/{id}/{key}",
    files: "/f/{id}/{ref}/{path}",
  },
  agreements: [],
};

const ONE_MEBIBYTE = new Uint8Array(1024 * 1024).fill(32);

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** The manifest of `DATASET`: an annexed file with no bytes in it comes before the one that has some. */
const ENTRIES: readonly Json[] = [
  {
    path: GIT_FILE,
    size: GIT_BYTES.length,
    checksum_algorithm: "git",
    checksum: "d".repeat(40),
    bytes_url: `/f/${DATASET}/${COMMIT}/${encodePath(GIT_FILE)}`,
  },
  ...Object.entries(ANNEXED)
    .reverse()
    .map(([key, bytes]) => ({
      path: `sub-01/eeg/${bytes.length}.edf`,
      size: bytes.length,
      checksum_algorithm: "sha256",
      checksum: key.split("--")[1]?.slice(0, 64),
      bytes_url: `/o/${DATASET}/${key}`,
    })),
];

type Caller = "reader" | "stranger" | "anyone";

interface Asked {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly caller: Caller;
  readonly headers: Headers;
}

/** Answers a request in host-b's place, or nothing to let host-b answer it. */
type Change = (asked: Asked) => Response | undefined;

interface HostB {
  readonly base: string;
  readonly log: Asked[];
}

const servers: { stop(force?: boolean): unknown }[] = [];
afterAll(() => {
  for (const server of servers) server.stop(true);
});

function serve(answer: (request: Request) => Response): string {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: answer });
  servers.push(server);
  return `http://127.0.0.1:${server.port}`;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

const absent = () => json({ error: NOT_FOUND }, 404);

function bytes(asked: Asked, body: string): Response {
  const headers = { "Content-Type": "application/octet-stream" };
  if (asked.method === "HEAD") {
    return new Response(null, { headers: { ...headers, "Content-Length": String(body.length) } });
  }
  if (asked.headers.get("Range") !== "bytes=0-0") return new Response(body, { headers });
  return body === ""
    ? new Response(null, { status: 416 })
    : new Response(body.slice(0, 1), { status: 206, headers });
}

/** What host-b answers when nothing is changed. */
function hostB(asked: Asked, descriptor: Json): Response {
  const { path, query, caller } = asked;
  if (path === BACKEND_DESCRIPTOR_PATH) {
    return json(descriptor, 200, {
      "Cache-Control": "public, max-age=300",
      "X-Nemar-Api-Version": "2.4.0",
    });
  }
  if (query.includes("git-receive-pack")) return json({ error: "forbidden" }, 403);
  if (caller === "anyone") {
    const headers: Record<string, string> = path.startsWith("/git/")
      ? { "WWW-Authenticate": 'Basic realm="host-b"' }
      : {};
    return json({ error: "unauthenticated" }, 401, headers);
  }
  const mine = caller === "reader";
  if (path === "/api/datasets") {
    return json({ datasets: mine ? [{ id: DATASET, name: "Oddball" }] : [], nextCursor: null });
  }
  if (!mine) return absent();
  if (path === `/api/datasets/${DATASET}`) return json({ id: DATASET, name: "Oddball" });
  if (path === `/api/datasets/${DATASET}/manifest`) return json(ENTRIES);
  if (path === `/git/${DATASET}.git/info/refs` && query === "?service=git-upload-pack") {
    return new Response("001e# service=git-upload-pack\n", {
      headers: { "Content-Type": "application/x-git-upload-pack-advertisement" },
    });
  }
  if (path === `/f/${DATASET}/${COMMIT}/${encodePath(GIT_FILE)}`) return bytes(asked, GIT_BYTES);
  const object = ANNEXED[path.slice(`/o/${DATASET}/`.length)];
  if (path.startsWith(`/o/${DATASET}/`) && object !== undefined) return bytes(asked, object);
  return absent();
}

function startHostB(change: Change = () => undefined, descriptor: Json = DESCRIPTOR): HostB {
  const log: Asked[] = [];
  const callers: Readonly<Record<string, Caller>> = {
    [`Bearer ${READER_KEY}`]: "reader",
    [`Bearer ${STRANGER_KEY}`]: "stranger",
  };
  const base = serve((request) => {
    const { pathname, search } = new URL(request.url);
    const asked: Asked = {
      method: request.method,
      path: pathname,
      query: search,
      caller: callers[request.headers.get("Authorization") ?? ""] ?? "anyone",
      headers: request.headers,
    };
    log.push(asked);
    return change(asked) ?? hostB(asked, descriptor);
  });
  return { base, log };
}

interface Callers {
  readonly credential?: ConformanceCredential;
  readonly otherCredential?: ConformanceCredential;
}

const BOTH: Callers = { credential: bearer(READER_KEY), otherCredential: bearer(STRANGER_KEY) };

/** No line of a run may repeat a key, a body or an address: they go into public logs. */
function expectQuiet(text: string): void {
  for (const secret of [READER_KEY, STRANGER_KEY, NOT_FOUND, GIT_BYTES]) {
    expect(text).not.toContain(secret);
  }
  expect(text).not.toMatch(/https?:|127\.0\.0\.1|\?/i);
}

async function conform(
  { base }: HostB,
  callers: Callers = BOTH,
  unknown = UNKNOWN,
  send: (request: Request) => Promise<Response> = (request) => fetch(request),
): Promise<CaseResult[]> {
  const results = await runBackendConformance({
    base,
    dataset: DATASET,
    unknown,
    fetch: send,
    ...callers,
  });
  for (const { detail } of results) expectQuiet(detail);
  return results;
}

const idsOf = (results: readonly CaseResult[], outcome: CaseResult["outcome"]) =>
  results.filter((result) => result.outcome === outcome).map(({ id }) => id);

const detailOf = (results: readonly CaseResult[], id: string) =>
  results.find((result) => result.id === id)?.detail;

/** A copy of the descriptor with the members at dotted paths set. */
function describedWith(parts: Record<string, unknown>): Json {
  const copy = structuredClone(DESCRIPTOR);
  for (const [path, value] of Object.entries(parts)) {
    const keys = path.split(".");
    const last = keys.pop() as string;
    let parent = copy;
    for (const key of keys) parent = parent[key] as Json;
    parent[last] = value;
  }
  return copy;
}

/** The manifest with one entry changed, answered to a reader. */
const manifestWith =
  (index: number, change: Json): Change =>
  ({ path, caller }) =>
    path.endsWith("/manifest") && caller === "reader"
      ? json(ENTRIES.map((entry, at) => (at === index ? { ...entry, ...change } : entry)))
      : undefined;

const whenPath =
  (matches: (asked: Asked) => boolean, answer: (asked: Asked) => Response): Change =>
  (asked) =>
    matches(asked) ? answer(asked) : undefined;

const isDescriptor = ({ path }: Asked) => path === BACKEND_DESCRIPTOR_PATH;
const isList = ({ path, caller }: Asked) => path === "/api/datasets" && caller === "reader";
const isItem = ({ path }: Asked) => /^\/api\/datasets\/[^/]+$/.test(path);
const isManifest = ({ path, caller }: Asked) => path.endsWith("/manifest") && caller === "reader";
const isFetch = ({ query }: Asked) => query === "?service=git-upload-pack";
const isPush = ({ query }: Asked) => query === "?service=git-receive-pack";
const isObject = ({ path }: Asked) => path.startsWith("/o/");
const isFile = ({ path }: Asked) => path.startsWith("/f/");
const fromStranger =
  (matches: (asked: Asked) => boolean) =>
  (asked: Asked): boolean =>
    asked.caller === "stranger" && matches(asked) && asked.path.includes(DATASET);

/** An answer with the same status and another body: it names the dataset it hides. */
const hidden = () => json({ error: NOT_FOUND, dataset: DATASET }, 404);

const DEPEND_ON_PARSE = [
  "descriptor.version",
  "descriptor.words",
  "descriptor.capabilities",
  "descriptor.headers",
];
const DEPEND_ON_ANSWER = [
  "descriptor.parses",
  "descriptor.version",
  "descriptor.words",
  "descriptor.capabilities",
  "descriptor.paths",
  "descriptor.headers",
  "descriptor.open",
];
const DEPEND_ON_ENTRIES = [
  "manifest.git-tracked",
  "manifest.annexed",
  "objects.range",
  "objects.unknown",
  "errors.object",
  "errors.file",
];

interface Row {
  readonly what: string;
  /** What host-b's descriptor says instead, at dotted paths. */
  readonly described?: Record<string, unknown>;
  readonly change?: Change;
  /** The cases that fail, in the suite's order, each with what its detail says. */
  readonly fails: Readonly<Record<string, RegExp>>;
  /** The cases that are skipped because of it. */
  readonly skips?: readonly string[];
}

const ROWS: readonly Row[] = [
  // descriptor
  {
    what: "no descriptor",
    change: whenPath(isDescriptor, absent),
    fails: { "descriptor.answers": /^404 at/ },
    skips: DEPEND_ON_ANSWER,
  },
  {
    what: "a page where the descriptor should be",
    change: whenPath(isDescriptor, () => new Response("<html>")),
    fails: { "descriptor.answers": /not JSON/ },
    skips: DEPEND_ON_ANSWER,
  },
  {
    what: "a descriptor longer than a client reads",
    change: whenPath(
      isDescriptor,
      () => new Response(" ".repeat(BACKEND_DESCRIPTOR_MAX_BYTES + 1)),
    ),
    fails: { "descriptor.answers": /longer than the 65536 bytes/ },
    skips: DEPEND_ON_ANSWER,
  },
  {
    what: "a descriptor a client refuses",
    described: { name: "Host B" },
    fails: { "descriptor.parses": /invalid_name/ },
    skips: DEPEND_ON_PARSE,
  },
  {
    what: "a contract version this suite does not judge",
    described: { contract_version: "1.7.0" },
    fails: { "descriptor.version": /1\.7\.0/ },
  },
  {
    what: "an extra top-level key",
    described: { motto: "none" },
    fails: { "descriptor.words": /top-level keys motto$/ },
  },
  {
    what: "a route the contract does not name",
    described: { "routes.zarr_index": "/z/{id}" },
    fails: { "descriptor.words": /routes zarr_index$/ },
  },
  {
    what: "a capability the contract does not name",
    described: { capabilities: ["catalog", "git", "objects", "manifest", "zar"] },
    fails: { "descriptor.words": /capabilities zar$/ },
  },
  {
    what: "an auth method the contract does not name",
    described: { "auth.methods": ["api_key", "sesion"] },
    fails: { "descriptor.words": /auth\.methods sesion$/ },
  },
  {
    what: "no auth method the contract names",
    described: { "auth.methods": ["passkey"] },
    fails: { "descriptor.words": /auth\.methods passkey$/ },
  },
  {
    what: "a name that is more than a word, which is not repeated",
    described: { "\u001b[2J https://x/?key": 1 },
    fails: {
      "descriptor.words": /top-level keys \(a name that is no plain word\)$/,
    },
  },
  {
    what: "a capability with no case in this version",
    described: { capabilities: ["catalog", "git", "objects", "manifest", "zarr"] },
    fails: { "descriptor.capabilities": /zarr$/ },
  },
  {
    what: "an absolute address where a client does not look",
    described: { "openapi.docs": " https://docs.example.org/" },
    fails: { "descriptor.paths": /at \/openapi\/docs$/ },
  },
  {
    what: "an absolute address in a place a client reads",
    described: { agreements: ["HTTP://agreements.example.org/1"] },
    fails: { "descriptor.paths": /at \/agreements\/0$/ },
  },
  {
    what: "an absolute address under a key that is more than a word",
    described: { "openapi.\u001b[2J": "https://docs.example.org/" },
    fails: { "descriptor.paths": /at \/openapi\/\(a name that is no plain word\)$/ },
  },
  {
    what: "an absolute address as a key",
    described: { "openapi.mirrors": { "https://mirror.example.org": true } },
    fails: { "descriptor.paths": /a key of \/openapi\/mirrors\/$/ },
  },
  {
    what: "an absolute address for a route: a client refuses it too",
    described: { "routes.git": "https://git.example.org/{id}.git" },
    fails: { "descriptor.parses": /invalid_route/, "descriptor.paths": /at \/routes\/git$/ },
    skips: DEPEND_ON_PARSE,
  },
  {
    what: "no Cache-Control",
    change: whenPath(isDescriptor, () => json(DESCRIPTOR, 200, { "X-Nemar-Api-Version": "2.4.0" })),
    fails: { "descriptor.headers": /Cache-Control/ },
  },
  {
    what: "no version header",
    change: whenPath(isDescriptor, () => json(DESCRIPTOR, 200, { "Cache-Control": "no-store" })),
    fails: { "descriptor.headers": /^no X-Nemar-Api-Version/ },
  },
  {
    what: "a version header that is not api_version",
    described: { api_version: "2.5.0" },
    fails: { "descriptor.headers": /is not api_version/ },
  },
  {
    what: "a descriptor that says something else to a reader, in as many bytes",
    change: whenPath(
      (asked) => isDescriptor(asked) && asked.caller === "reader",
      () => json({ ...DESCRIPTOR, name: "host-r" }),
    ),
    fails: { "descriptor.open": /other bytes/ },
  },
  {
    what: "a descriptor that is refused to a reader",
    change: whenPath(
      (asked) => isDescriptor(asked) && asked.caller === "reader",
      () => json(DESCRIPTOR, 403),
    ),
    fails: { "descriptor.open": /^403 at/ },
  },
  // catalog
  {
    what: "ids the backend's own dataset does not match",
    described: { "datasets.ids": { prefixes: ["hc"], digits: 6 } },
    fails: {
      "catalog.ids": /does not match dataset$/,
      "catalog.list": /does not match 1 of 1 entries/,
      "manifest.entries": /invalid_id/,
      "errors.manifest": /invalid_id/,
    },
    skips: DEPEND_ON_ENTRIES,
  },
  {
    what: "a list with an entry of another backend's",
    change: whenPath(isList, () =>
      json({
        datasets: [
          { id: DATASET, name: "Oddball" },
          { id: "nm000104", name: "Another" },
        ],
      }),
    ),
    fails: { "catalog.list": /does not match 1 of 2 entries/ },
  },
  {
    what: "a list that is not where the descriptor says",
    described: { "datasets.list.items": "/items" },
    fails: { "catalog.list": /invalid_list_answer/ },
  },
  {
    what: "a list with nothing in it, which shows nothing",
    change: whenPath(isList, () => json({ datasets: [], nextCursor: null })),
    fails: {},
    skips: ["catalog.list"],
  },
  {
    what: "a list that is not UTF-8",
    change: whenPath(
      isList,
      () => new Response(Buffer.from(`{"datasets":[{"id":"${DATASET}","name":"\xe9"}]}`, "latin1")),
    ),
    fails: { "catalog.list": /not JSON/ },
  },
  {
    what: "a list that never ends",
    change: whenPath(
      isList,
      () => new Response(new ReadableStream({ pull: (stream) => stream.enqueue(ONE_MEBIBYTE) })),
    ),
    fails: { "catalog.list": /longer than the 16777216 bytes/ },
  },
  {
    what: "no item for a dataset it holds",
    change: whenPath((asked) => isItem(asked) && asked.caller === "reader", absent),
    fails: { "catalog.item": /^404 at catalog_item, not 200$/ },
  },
  {
    what: "an unknown id that is a bad request",
    change: whenPath(
      (asked) => isItem(asked) && asked.path.endsWith(UNKNOWN) && asked.caller === "reader",
      () => json({ error: NOT_FOUND }, 400),
    ),
    fails: { "catalog.unknown": /^400 at/ },
  },
  // manifest
  {
    what: "a manifest in an envelope",
    change: whenPath(isManifest, () => json({ files: ENTRIES })),
    fails: { "manifest.entries": /not a bare array/ },
    skips: DEPEND_ON_ENTRIES,
  },
  {
    what: "an empty manifest, where the contract says 404",
    change: whenPath(isManifest, () => json([])),
    fails: { "manifest.entries": /404 is due/ },
    skips: DEPEND_ON_ENTRIES,
  },
  {
    what: "a manifest too large for one answer, which the contract allows",
    change: whenPath(isManifest, () => json({ error: "too many files" }, 413)),
    fails: {},
    skips: ["manifest.entries", ...DEPEND_ON_ENTRIES],
  },
  {
    what: "a manifest that is cut short",
    change: whenPath(isManifest, () => new Response('[{"path":"a"')),
    fails: { "manifest.entries": /not JSON/ },
    skips: DEPEND_ON_ENTRIES,
  },
  {
    what: "a size that is not the file's",
    change: manifestWith(0, { size: 5 }),
    fails: { "manifest.git-tracked": /Content-Length is not size/ },
  },
  {
    what: "an annexed file whose address is no HTTP address",
    change: manifestWith(1, { bytes_url: "file:///etc/hosts" }),
    fails: {
      "manifest.annexed": /no HTTP address/,
      "objects.unknown": /not an address of the objects route/,
      "errors.object": /not an address of the objects route/,
    },
  },
  {
    what: "an annexed file whose address is longer than the objects route",
    change: manifestWith(1, { bytes_url: `/o/${DATASET}/${EMPTY_KEY}/more` }),
    fails: {
      "manifest.annexed": /^404 at/,
      "objects.unknown": /not an address of the objects route/,
      "errors.object": /not an address of the objects route/,
    },
  },
  {
    what: "a file whose HEAD has no Content-Length",
    change: whenPath(
      (asked) => isFile(asked) && asked.method === "HEAD",
      () => new Response(new ReadableStream({ pull: (stream) => stream.enqueue(ONE_MEBIBYTE) })),
    ),
    fails: { "manifest.git-tracked": /^no Content-Length header/ },
  },
  {
    what: "a file whose HEAD redirects",
    change: whenPath(
      (asked) => isFile(asked) && asked.method === "HEAD",
      () => Response.redirect(`/o/${DATASET}/${KEY}`, 302),
    ),
    fails: { "manifest.git-tracked": /^302 at/ },
  },
  {
    what: "a git-tracked file whose address is not of the files route",
    described: { "routes.files": "/files/{id}/{ref}/{path}" },
    fails: { "errors.file": /not an address of the files route/ },
  },
  // git
  {
    what: "a repository that is a page",
    change: whenPath(
      (asked) => isFetch(asked) && asked.caller === "reader",
      () => new Response("<html>", { headers: { "Content-Type": "text/html" } }),
    ),
    fails: { "git.advertisement": /Content-Type/ },
  },
  {
    what: "a repository anyone reads",
    change: whenPath(
      (asked) => isFetch(asked) && asked.caller === "anyone",
      () => new Response("001e# service=git-upload-pack\n"),
    ),
    fails: { "git.sign-in": /^200 at .*, not 401$/ },
  },
  {
    what: "a 401 that does not make git ask for a credential",
    change: whenPath(
      (asked) => isFetch(asked) && asked.caller === "anyone",
      () => json({}, 401),
    ),
    fails: { "git.sign-in": /WWW-Authenticate/ },
  },
  {
    what: "a repository that takes a push",
    change: whenPath(isPush, () => new Response("001f# service=git-receive-pack\n")),
    fails: { "git.no-push": /^200 at/, "git.no-push-anonymous": /^200 at/ },
  },
  {
    what: "a push that is refused only for want of a credential",
    change: whenPath(
      (asked) => isPush(asked) && asked.caller === "anyone",
      () => json({}, 401),
    ),
    fails: { "git.no-push-anonymous": /^401 at/ },
  },
  {
    what: "upload declared, whose cases a later version holds",
    described: { capabilities: ["catalog", "git", "objects", "manifest", "upload"] },
    change: whenPath(isPush, () => new Response("001f# service=git-receive-pack\n")),
    fails: { "descriptor.capabilities": /upload$/ },
    skips: ["git.no-push", "git.no-push-anonymous"],
  },
  // objects
  {
    what: "an object that is refused",
    change: whenPath(
      (asked) => isObject(asked) && asked.path.endsWith(KEY) && asked.method === "GET",
      () => json({}, 503),
    ),
    fails: { "objects.range": /^503 at objects/ },
  },
  {
    what: "an object that redirects for ever",
    change: whenPath(
      (asked) => isObject(asked) && asked.path.endsWith(KEY) && asked.method === "GET",
      ({ path }) => Response.redirect(path, 302),
    ),
    fails: { "objects.range": /more than 5 redirects/ },
  },
  {
    what: "an object that redirects to something that is not served over HTTP",
    change: whenPath(
      (asked) => isObject(asked) && asked.path.endsWith(KEY) && asked.method === "GET",
      () => new Response(null, { status: 302, headers: { Location: "file:///etc/hosts" } }),
    ),
    fails: { "objects.range": /^302 at objects to no HTTP address$/ },
  },
  {
    what: "an unknown key that is a bad request",
    change: whenPath(
      (asked) => isObject(asked) && asked.path.includes("--000000") && asked.caller === "reader",
      () => json({}, 400),
    ),
    fails: { "objects.unknown": /^400 at/ },
  },
  // errors
  {
    what: "an item that tells a stranger it is there",
    change: whenPath(fromStranger(isItem), () => json({ error: NOT_FOUND }, 403)),
    fails: { "errors.item": /^403 at catalog_item of dataset, 404 of unknown$/ },
  },
  {
    what: "an item that tells a stranger it is there, by saying nothing",
    change: whenPath(fromStranger(isItem), () => new Response(null, { status: 404 })),
    fails: { "errors.item": /another body/ },
  },
  {
    what: "a manifest that tells a stranger it is there, in the body alone",
    change: whenPath(
      fromStranger(({ path }) => path.endsWith("/manifest")),
      hidden,
    ),
    fails: { "errors.manifest": /another body/ },
  },
  {
    what: "an object that tells a stranger it is there",
    change: whenPath(fromStranger(isObject), hidden),
    fails: { "errors.object": /another body/ },
  },
  {
    what: "a file that tells a stranger it is there",
    change: whenPath(fromStranger(isFile), hidden),
    fails: { "errors.file": /another body/ },
  },
  {
    what: "a repository that tells a stranger it is there",
    change: whenPath(fromStranger(isFetch), hidden),
    fails: { "errors.git": /another body/ },
  },
  {
    what: "one answer to everything a stranger asks, which says nothing of who may read what",
    change: ({ caller, path }) =>
      caller === "stranger" && path !== BACKEND_DESCRIPTOR_PATH ? json({}, 429) : undefined,
    fails: {
      "errors.item": /^429 at catalog_item of both/,
      "errors.manifest": /^429/,
      "errors.object": /^429/,
      "errors.file": /^429/,
      "errors.git": /^429/,
    },
  },
];

describe("a backend that does what its descriptor says", () => {
  test("passes every case, and the README lists exactly those cases", async () => {
    const results = await conform(startHostB());
    expect(idsOf(results, "pass")).toEqual(results.map(({ id }) => id));
    const readme = readFileSync(join(SUITE, "README.md"), "utf8");
    const listed = [...readme.matchAll(/^\| `([a-z]+\.[a-z-]+)` \| (?:`([a-z-]+)`)? ?\|/gm)];
    expect(listed.map(([, id, capability]) => ({ id, capability }))).toEqual(
      results.map(({ id, capability }) => ({
        id,
        capability: capability === "descriptor" ? undefined : capability,
      })),
    );
  });

  test("the credential and the stranger's are each sent, and never for the open descriptor's own case", async () => {
    const host = startHostB();
    await conform(host);
    expect(host.log[0]).toMatchObject({ path: BACKEND_DESCRIPTOR_PATH, caller: "anyone" });
    expect(new Set(host.log.map(({ caller }) => caller))).toEqual(
      new Set<Caller>(["anyone", "reader", "stranger"]),
    );
    expect(new Set(host.log.map(({ method }) => method))).toEqual(new Set(["GET", "HEAD"]));
    // The largest page the descriptor names, and the file's bytes as they are.
    expect(host.log.find(isList)?.query).toBe("?limit=200");
    for (const asked of host.log.filter(({ method }) => method === "HEAD")) {
      expect(asked.headers.get("Accept-Encoding")).toBe("identity");
    }
    // One byte of a file that may be of any size.
    const object = host.log.find((asked) => isObject(asked) && asked.method === "GET");
    expect(object?.path).toBe(`/o/${DATASET}/${KEY}`);
    expect(object?.headers.get("Range")).toBe("bytes=0-0");
  });

  /** A run of host-b with `change`, which is another way of doing what its descriptor says. */
  async function expectAllPass(change: Change, descriptor?: Json): Promise<HostB> {
    const host = startHostB(change, descriptor);
    const results = await conform(host);
    expect(results.filter(({ outcome }) => outcome !== "pass")).toEqual([]);
    return host;
  }

  test("may answer a range with the whole object, as HTTP allows", async () => {
    await expectAllPass(
      whenPath(
        (asked) => isObject(asked) && asked.path.endsWith(KEY) && asked.method === "GET",
        ({ caller }) => (caller === "reader" ? new Response("1234567") : absent()),
      ),
    );
  });

  test("may refuse a stranger with a 403, when it is the same for what is not there", async () => {
    await expectAllPass(({ caller, path }) =>
      caller === "stranger" && path !== BACKEND_DESCRIPTOR_PATH ? json({}, 403) : undefined,
    );
  });

  test("may escape a character of an address that the contract's functions leave as it is", async () => {
    const escaped = `/f/${DATASET}/${COMMIT}/${encodePath(GIT_FILE).replaceAll("-", "%2D")}`;
    const withAddress = manifestWith(0, { bytes_url: escaped });
    const host = await expectAllPass(
      (asked) =>
        withAddress(asked) ??
        (asked.path === escaped && asked.caller === "reader" ? bytes(asked, GIT_BYTES) : undefined),
    );
    expect(host.log.some(({ path }) => path === escaped)).toBe(true);
  });

  test("may put a key beside other text in its address", async () => {
    const described = describedWith({ "routes.objects": "/o/{id}/k-{key}.object" });
    const entries = (address: (key: string) => string) =>
      ENTRIES.map((entry) => {
        const key = /\/o\/[^/]+\/(.+)$/.exec(String(entry.bytes_url))?.[1];
        return key === undefined ? entry : { ...entry, bytes_url: address(key) };
      });
    const serving =
      (manifest: readonly Json[]): Change =>
      (asked) => {
        if (isManifest(asked)) return json(manifest);
        const key = /^\/o\/hb000001\/k-(.+)\.object$/.exec(asked.path)?.[1] ?? "";
        const object = ANNEXED[key];
        return object !== undefined && asked.caller === "reader" ? bytes(asked, object) : undefined;
      };
    await expectAllPass(serving(entries((key) => `/o/${DATASET}/k-${key}.object`)), described);
    // The address without that text, and that text without a key, are not of the route.
    for (const address of [`/o/${DATASET}/${KEY}`, `/o/${DATASET}/k-.object`]) {
      const results = await conform(startHostB(serving(entries(() => address)), described));
      expect(detailOf(results, "objects.unknown")).toMatch(/not an address of the objects route/);
    }
  });

  test("may name an object by a key with no digest in it", async () => {
    const worm = "WORM-s7-m1700000000--recording.edf";
    const { base, log } = await expectAllPass((asked) => {
      if (isManifest(asked)) {
        return json([ENTRIES[0], { ...ENTRIES[2], bytes_url: `/o/${DATASET}/${worm}` }]);
      }
      return asked.path === `/o/${DATASET}/${worm}` && asked.caller === "reader"
        ? bytes(asked, "1234567")
        : undefined;
    });
    expect(log.some(({ path }) => path.includes(`--${"0".repeat(64)}`))).toBe(true);
    // The origin may be written with the slash that a browser puts after it.
    const results = await conform({ base: `${base}/`, log });
    expect(idsOf(results, "fail")).toEqual([]);
  });
});

describe("a backend that does not fails the case that asks, and no other", () => {
  test.each(ROWS.map((row) => [row.what, row] as const))("%s", async (_what, row) => {
    const host = startHostB(row.change, describedWith(row.described ?? {}));
    const results = await conform(host);
    expect(idsOf(results, "fail")).toEqual(Object.keys(row.fails));
    for (const [id, says] of Object.entries(row.fails)) {
      expect(detailOf(results, id), id).toMatch(says);
    }
    expect(idsOf(results, "skipped")).toEqual([...(row.skips ?? [])]);
  });

  test("every case of the suite is made to fail by one of the rows", async () => {
    const failed = new Set(ROWS.flatMap(({ fails }) => Object.keys(fails)));
    const ids = (await conform(startHostB())).map(({ id }) => id);
    expect(ids.filter((id) => !failed.has(id))).toEqual([]);
  });

  test("a redirect that goes nowhere is asked six times, and no more", async () => {
    const isRange = (asked: Asked) =>
      asked.path === `/o/${DATASET}/${KEY}` && asked.headers.has("Range");
    const host = startHostB(whenPath(isRange, ({ path }) => Response.redirect(path, 302)));
    await conform(host);
    expect(host.log.filter(isRange)).toHaveLength(6);
  });

  test("an unknown id of another backend's form is the caller's mistake, and is said", async () => {
    const results = await conform(startHostB(), BOTH, "nm099900");
    expect(detailOf(results, "catalog.ids")).toBe("datasets.ids does not match unknown");
  });

  test("an answer that breaks off part way is a failure, whatever the part says", async () => {
    // In process: a server whose stream fails says so in this file's output.
    const results = await conform(startHostB(), BOTH, UNKNOWN, async (request) => {
      const response = await fetch(request);
      if (!request.url.includes("/manifest")) return response;
      const whole = new Uint8Array(await response.arrayBuffer());
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(stream) {
          if (sent) stream.error(new Error(NOT_FOUND));
          else stream.enqueue(whole);
          sent = true;
        },
      });
      return new Response(body, { status: response.status });
    });
    expect(idsOf(results, "fail")).toEqual(["manifest.entries", "errors.manifest"]);
    expect(detailOf(results, "manifest.entries")).toBe(
      "200 at manifest, and the body broke off (Error)",
    );
  });

  test("a backend that is not there fails, and says so in one word", async () => {
    const results = await conform({ base: "http://127.0.0.1:1", log: [] });
    expect(idsOf(results, "fail")).toEqual(["descriptor.answers"]);
    expect(idsOf(results, "skipped")).toEqual(DEPEND_ON_ANSWER);
    expect(detailOf(results, "descriptor.answers")).toMatch(/^no answer at .* \([\w.-]+\)$/);
  });
});

describe("what a backend does not declare, and what a run was not given", () => {
  test("a capability that is not declared has no result", async () => {
    const { catalog_list, catalog_item } = DESCRIPTOR.routes as Json;
    const results = await conform(
      startHostB(undefined, {
        ...DESCRIPTOR,
        capabilities: ["catalog"],
        routes: { catalog_list, catalog_item },
      }),
    );
    expect(idsOf(results, "pass")).toEqual(results.map(({ id }) => id));
    expect(new Set(results.map(({ capability }) => capability))).toEqual(
      new Set(["descriptor", "catalog"]),
    );
  });

  test("with no credential at all, what needs one is skipped and nothing fails", async () => {
    const results = await conform(startHostB(), {});
    expect(idsOf(results, "fail")).toEqual([]);
    expect(idsOf(results, "pass")).toEqual([
      ...["answers", "parses", "version", "words", "capabilities", "paths", "headers"].map(
        (name) => `descriptor.${name}`,
      ),
      "catalog.ids",
      "git.sign-in",
      "git.no-push-anonymous",
    ]);
    expect(detailOf(results, "catalog.item")).toBe("401 at catalog_item: needs a credential");
  });

  test("a refused credential is a failure, not a missing one", async () => {
    const results = await conform(startHostB(), { credential: bearer("not-a-key") });
    expect(detailOf(results, "catalog.item")).toBe("401 at catalog_item, not 200");
    expect(idsOf(results, "fail")).toContain("catalog.item");
  });

  test("a dataset with no file of one kind skips the cases that need it", async () => {
    const annexedOnly = whenPath(isManifest, () => json(ENTRIES.slice(1)));
    expect(idsOf(await conform(startHostB(annexedOnly)), "skipped")).toEqual([
      "manifest.git-tracked",
      "errors.file",
    ]);
    const gitOnly = whenPath(isManifest, () => json(ENTRIES.slice(0, 1)));
    expect(idsOf(await conform(startHostB(gitOnly)), "skipped")).toEqual([
      "manifest.annexed",
      "objects.range",
      "objects.unknown",
      "errors.object",
    ]);
  });
});

describe("the current state is the one the item names, when the descriptor says that it does", () => {
  const described = describedWith({
    "routes.manifest": "/m/{id}/{ref}",
    "datasets.current_ref": "/latest",
  });
  const item = whenPath(
    (asked) => isItem(asked) && asked.path.endsWith(DATASET) && asked.caller === "reader",
    () => json({ id: DATASET, latest: "v2" }),
  );
  const serveManifest: Change = (asked) =>
    item(asked) ??
    (asked.path === `/m/${DATASET}/v2` && asked.caller === "reader" ? json(ENTRIES) : undefined);

  test("the manifest is asked at that ref, for a stranger and an unknown id too", async () => {
    const host = startHostB(serveManifest, described);
    const results = await conform(host);
    expect(idsOf(results, "pass")).toEqual(results.map(({ id }) => id));
    expect(host.log.filter(({ path }) => path.startsWith("/m/")).map(({ path }) => path)).toEqual([
      `/m/${DATASET}/v2`,
      `/m/${DATASET}/v2`,
      `/m/${UNKNOWN}/v2`,
    ]);
  });

  test("a pointer into the item of a backend with no catalog names nothing", async () => {
    const { manifest } = described.routes as Json;
    const results = await conform(
      startHostB(serveManifest, {
        ...described,
        capabilities: ["manifest"],
        routes: { manifest },
      }),
    );
    expect(idsOf(results, "fail")).toEqual(["manifest.entries", "errors.manifest"]);
    expect(detailOf(results, "manifest.entries")).toMatch(/no catalog to read it from$/);
  });

  test("an item with no ref where the pointer says fails, and an item that was not read skips", async () => {
    const wrong = describedWith({
      "routes.manifest": "/m/{id}/{ref}",
      "datasets.current_ref": "/latest_version",
    });
    const results = await conform(startHostB(serveManifest, wrong));
    expect(idsOf(results, "fail")).toEqual(["manifest.entries", "errors.manifest"]);
    expect(detailOf(results, "manifest.entries")).toMatch(/no_current_ref/);
    const noItem = await conform(startHostB(whenPath(isItem, absent), described));
    expect(idsOf(noItem, "fail")).toEqual(["catalog.item"]);
    expect(detailOf(noItem, "manifest.entries")).toBe("needs catalog.item");
  });
});

describe("a credential goes to the backend's own origin and nowhere else", () => {
  /** Another origin that serves bytes to anyone, and remembers who asked. */
  function startStore(): { base: string; seen: (string | null)[] } {
    const seen: (string | null)[] = [];
    const base = serve((request) => {
      seen.push(request.headers.get("Authorization"));
      return request.method === "HEAD"
        ? new Response(null, { headers: { "Content-Length": "7" } })
        : new Response("1", { status: 206 });
    });
    return { base, seen };
  }

  test("not with an absolute bytes_url of another origin, though it is with one of its own", async () => {
    const store = startStore();
    let own = "";
    const host = startHostB(
      whenPath(isManifest, () =>
        json([
          { ...ENTRIES[0], bytes_url: `${own}${ENTRIES[0]?.bytes_url}` },
          { ...ENTRIES[2], bytes_url: `${store.base}/o/${DATASET}/${KEY}` },
        ]),
      ),
    );
    own = host.base;
    const results = await conform(host);
    expect(store.seen).toEqual([null]);
    expect(detailOf(results, "manifest.annexed")).toBe("200");
    expect(detailOf(results, "manifest.git-tracked")).toBe("200");
    // The path is one of the objects route's, and the origin is not the backend's.
    expect(idsOf(results, "fail")).toEqual(["objects.range", "objects.unknown", "errors.object"]);
  });

  test("not with a redirect to another origin, which is followed without it", async () => {
    const store = startStore();
    const host = startHostB(
      whenPath(
        ({ path, method, caller }) =>
          path === `/o/${DATASET}/${KEY}` && method === "GET" && caller === "reader",
        () => new Response(null, { status: 302, headers: { Location: `${store.base}/signed` } }),
      ),
    );
    const results = await conform(host);
    expect(store.seen).toEqual([null]);
    expect(detailOf(results, "objects.range")).toBe("302, then 206");
    expect(idsOf(results, "fail")).toEqual([]);
  });

  test("a base that is more than an origin is refused before anything is asked", async () => {
    const { base, log } = startHostB();
    for (const wrong of [`${base}/nemar`, base.replace("//", "//user:pass@"), "nemar.org", ""]) {
      const run = runBackendConformance({
        base: wrong,
        dataset: DATASET,
        unknown: UNKNOWN,
        fetch: (request) => fetch(request),
      });
      expect(await run.then(String, (error: Error) => error.name), wrong).toBe("TypeError");
    }
    expect(log).toEqual([]);
  });
});

test("a fault of the suite or of the caller's fetch is thrown, never a verdict", async () => {
  const run = runBackendConformance({
    base: "https://api.example.org",
    dataset: DATASET,
    unknown: UNKNOWN,
    fetch: async () => undefined as unknown as Response,
  });
  expect(await run.then(String, (error: Error) => error.name)).toBe("TypeError");
});

describe("a manifest entry is what the data plane's own schema says", () => {
  const changes: readonly Json[] = [
    {},
    { path: "" },
    { path: undefined },
    { size: -1 },
    { size: 1.5 },
    { size: "20" },
    { size: undefined },
    { bytes_url: "" },
    { bytes_url: null },
    { checksum: 7 },
    { checksum: undefined },
    { checksum_algorithm: null },
    { checksum_algorithm: undefined },
    { url: null },
    { url: 7 },
    { error: "unavailable" },
    { error: false },
    { more: { of: "anything" } },
  ];

  const named = (change: Json) =>
    JSON.stringify(change, (_key, value) => (value === undefined ? "(absent)" : value));

  test.each(changes.map((change) => [named(change), change] as const))(
    "%s",
    async (_what, change) => {
      const entry = JSON.parse(JSON.stringify({ ...ENTRIES[1], ...change }));
      // Serialization drops a member that is undefined, so take it off here as well.
      for (const [key, value] of Object.entries(change)) if (value === undefined) delete entry[key];
      const results = await conform(startHostB(whenPath(isManifest, () => json([entry]))));
      const { success } = dataPlaneManifestEntrySchema.safeParse(entry);
      expect(idsOf(results, "fail").includes("manifest.entries")).toBe(!success);
    },
  );
});

describe("the command", () => {
  async function command(
    argv: readonly string[],
    env: Record<string, string> = {},
  ): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    const code = await main(argv, env, (line) => lines.push(line));
    for (const line of lines) {
      for (const key of [READER_KEY, STRANGER_KEY]) expect(line).not.toContain(key);
    }
    return { code, lines };
  }
  const argvFor = (base: string) => ["--base", base, "--dataset", DATASET, "--unknown", UNKNOWN];
  const KEYS = {
    NEMAR_CONFORMANCE_KEY: READER_KEY,
    NEMAR_CONFORMANCE_OTHER_KEY: STRANGER_KEY,
  };

  test("prints a line for each case and the counts, and exits 0 when none fails", async () => {
    const host = startHostB();
    const { code, lines } = await command(argvFor(host.base), KEYS);
    expect(code).toBe(0);
    const results = await conform(host);
    expect(lines).toHaveLength(results.length + 1);
    for (const [at, { id, detail }] of results.entries()) {
      expect(lines[at]).toMatch(/^pass /);
      expect(lines[at]?.split(/\s+/)[1]).toBe(id);
      expect(lines[at]?.endsWith(detail)).toBe(true);
    }
    expect(lines.at(-1)).toBe(`${results.length} passed, 0 failed, 0 skipped`);
  });

  test("without a key it skips what needs one, and still exits 0", async () => {
    const { code, lines } = await command(argvFor(startHostB().base));
    expect(code).toBe(0);
    expect(lines.at(-1)).toMatch(/^\d+ passed, 0 failed, [1-9]\d* skipped$/);
  });

  test("exits 1 when a case fails", async () => {
    const push = whenPath(isPush, () => new Response("001f# service=git-receive-pack\n"));
    const { code, lines } = await command(argvFor(startHostB(push).base), KEYS);
    expect(code).toBe(1);
    expect(lines.filter((line) => line.startsWith("fail"))).toHaveLength(2);
    expect(lines.at(-1)).toMatch(/ passed, 2 failed, 0 skipped$/);
  });

  test("a redirect is not followed on the way, so no other origin is asked with the key", async () => {
    const seen: string[] = [];
    const other = serve((request) => {
      seen.push(request.url);
      return new Response("[]");
    });
    const host = startHostB(whenPath(isManifest, () => Response.redirect(`${other}/m`, 302)));
    const { lines } = await command(argvFor(host.base), KEYS);
    expect(lines.find((line) => line.includes("manifest.entries"))).toMatch(/^fail .*302 at/);
    expect(seen).toEqual([]);
  });

  test("bad arguments exit 2 and repeat no value", async () => {
    const { base, log } = startHostB();
    const good = argvFor(base);
    const wrong: { argv: string[]; env?: Record<string, string> }[] = [
      { argv: [] },
      { argv: good.slice(2) },
      { argv: good.slice(0, 4) },
      { argv: [...good, "--key", READER_KEY] },
      { argv: [...good, READER_KEY] },
      { argv: argvFor("api.example.org") },
      { argv: argvFor("https://api.example.org/nemar") },
      { argv: argvFor(`https://${READER_KEY}@api.example.org`) },
      { argv: argvFor("http://api.example.org") },
      { argv: argvFor("ftp://127.0.0.1") },
      { argv: good, env: { NEMAR_CONFORMANCE_KEY: `${READER_KEY}\n` } },
      { argv: good, env: { NEMAR_CONFORMANCE_OTHER_KEY: `Bearer ${STRANGER_KEY}` } },
    ];
    for (const { argv, env } of wrong) {
      const { code, lines } = await command(argv, env);
      expect(code, argv.join(" ")).toBe(2);
      expect(lines.at(-1)).toMatch(/^usage: /);
    }
    expect(log).toEqual([]);
  });
});

describe("the suite is copied into other repositories, so it stands alone", () => {
  const RUNNER = join(SUITE, "run.ts");
  const manifest = JSON.parse(readFileSync(join(SUITE, "manifest.json"), "utf8")) as {
    contract: string;
    contract_version: string;
    files: Record<string, string>;
  };

  test("manifest.json has the contract's version and the digest of every file", () => {
    expect(manifest.contract).toBe(BACKEND_CONTRACT_NAME);
    expect(manifest.contract_version).toBe(BACKEND_CONTRACT_VERSION);
    const files = readdirSync(SUITE).filter((name) => name !== "manifest.json");
    const digests = [...files, "../backend.ts"].map((name) => [
      name,
      createHash("sha256")
        .update(readFileSync(join(SUITE, name)))
        .digest("hex"),
    ]);
    expect(manifest.files).toEqual(Object.fromEntries(digests));
  });

  test.each([
    { platform: "a browser's or Bun's", lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], types: [] },
    {
      platform: "the Workers runtime's",
      lib: ["lib.es2022.d.ts"],
      types: [join(import.meta.dir, "../backend/node_modules/@cloudflare/workers-types")],
    },
  ])(
    "run.ts imports the contract module alone and compiles under the strict flags with $platform types",
    ({ lib, types }) => {
      const { importedFiles } = ts.preProcessFile(readFileSync(RUNNER, "utf8"));
      expect(importedFiles.map(({ fileName }) => fileName)).toEqual(["../backend"]);
      const program = ts.createProgram([RUNNER], {
        noEmit: true,
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        skipLibCheck: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        lib: [...lib],
        types: [...types],
      });
      const errors = ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
      expect(errors).toEqual([]);
    },
    30_000,
  );
});
