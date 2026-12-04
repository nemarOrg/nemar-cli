/**
 * NLM and OLS4 MeSH lookups answer found, not found or unavailable, and say whether an
 * unavailable answer is an outage of the source.
 *
 * Every request goes to a local `Bun.serve` stand-in reached through the `baseUrl` option, with
 * bodies recorded from the real services on 2026-12-03 (see the plan pack's P1 card). The real
 * hosts are never contacted.
 *
 * CI TIER: unit-pure. Offline: the only network is loopback.
 */

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import {
  MESH_NLM_DEFAULT_BASE,
  MESH_OLS_DEFAULT_BASE,
  lookupNlm,
  lookupOls,
  resolveMeshBase,
} from "../src/services/mesh/live-sources";

const NLM_EEG_DESCRIPTOR = [
  { resource: "http://id.nlm.nih.gov/mesh/D004569", label: "Electroencephalography" },
];

interface StandIn {
  url: string;
  /** Every request seen, as path plus query. */
  requests: string[];
  stop(): void;
}

const servers: Server[] = [];

/** Start a stand-in whose answer is chosen per request by `answer`. */
function standIn(answer: (url: URL) => Response | Promise<Response>): StandIn {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      requests.push(`${url.pathname}${url.search}`);
      return answer(url);
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, requests, stop: () => server.stop(true) };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterAll(() => {
  for (const s of servers) s.stop(true);
});

describe("lookupNlm", () => {
  let exactBody: Response | (() => Response) = json(200, []);
  let containsBody: Response | (() => Response) = json(200, []);
  const nlm = standIn((url) => {
    const pick = url.searchParams.get("match") === "exact" ? exactBody : containsBody;
    return typeof pick === "function" ? pick() : pick.clone();
  });

  beforeEach(() => {
    nlm.requests.length = 0;
    exactBody = json(200, []);
    containsBody = json(200, []);
  });

  test("an exact hit is found with matched label, and contains is not asked", async () => {
    exactBody = json(200, NLM_EEG_DESCRIPTOR);
    const r = await lookupNlm("electroencephalography", { baseUrl: nlm.url });
    expect(r).toEqual({
      status: "found",
      label: "Electroencephalography",
      uri: "http://id.nlm.nih.gov/mesh/D004569",
      matched: "label",
    });
    expect(nlm.requests).toEqual([
      "/mesh/lookup/descriptor?label=electroencephalography&match=exact&limit=1",
    ]);
  });

  test("an exact miss then a contains hit is found with matched contains", async () => {
    containsBody = json(200, NLM_EEG_DESCRIPTOR);
    const r = await lookupNlm("EEG", { baseUrl: `${nlm.url}/` });
    expect(r).toEqual({
      status: "found",
      label: "Electroencephalography",
      uri: "http://id.nlm.nih.gov/mesh/D004569",
      matched: "contains",
    });
    // The trailing slash on the base is tolerated.
    expect(nlm.requests).toEqual([
      "/mesh/lookup/descriptor?label=EEG&match=exact&limit=1",
      "/mesh/lookup/descriptor?label=EEG&match=contains&limit=1",
    ]);
  });

  test("both missing is not_found", async () => {
    expect(await lookupNlm("BrainWaveStuff123NotReal", { baseUrl: nlm.url })).toEqual({
      status: "not_found",
    });
    expect(nlm.requests).toHaveLength(2);
  });

  const outages: Array<[string, () => Response, string]> = [
    ["HTTP 503", () => new Response("down", { status: 503 }), "HTTP 503"],
    ["HTTP 429", () => new Response("slow down", { status: 429 }), "HTTP 429"],
    [
      "a 200 that is not JSON",
      () => new Response("<html>maintenance</html>", { status: 200 }),
      "response is not JSON",
    ],
    ["a 200 JSON of the wrong shape", () => json(200, { error: "x" }), "unexpected response shape"],
    // An array whose first item is unreadable is not an empty result: reading it as not_found
    // would strip a correct tag.
    ["a 200 array holding an empty object", () => json(200, [{}]), "unexpected response shape"],
    ["a 200 array holding null", () => json(200, [null]), "unexpected response shape"],
  ];
  for (const [name, respond, reason] of outages) {
    test(`${name} on exact is an outage, and contains is not asked`, async () => {
      exactBody = respond;
      const r = await lookupNlm("EEG", { baseUrl: nlm.url });
      expect(r).toEqual({ status: "unavailable", reason, outage: true });
      expect(nlm.requests).toHaveLength(1);
    });
  }

  test("an HTTP 400 is unavailable but not an outage", async () => {
    exactBody = () => new Response("bad label", { status: 400 });
    expect(await lookupNlm("EEG", { baseUrl: nlm.url })).toEqual({
      status: "unavailable",
      reason: "HTTP 400",
      outage: false,
    });
    expect(nlm.requests).toHaveLength(1);
  });

  test("an outage on contains makes the whole lookup unavailable", async () => {
    containsBody = () => new Response("down", { status: 503 });
    expect(await lookupNlm("EEG", { baseUrl: nlm.url })).toEqual({
      status: "unavailable",
      reason: "HTTP 503",
      outage: true,
    });
    expect(nlm.requests).toHaveLength(2);
  });

  test("a refused connection is an outage", async () => {
    const closed = standIn(() => json(200, []));
    closed.stop();
    const r = await lookupNlm("EEG", { baseUrl: closed.url });
    expect(r.status).toBe("unavailable");
    if (r.status !== "unavailable") return;
    expect(r.outage).toBe(true);
    expect(r.reason).toStartWith("network error: ");
  });

  test("a server that never answers is a timeout outage", async () => {
    const hang = standIn(() => new Promise<Response>(() => {}));
    const started = Date.now();
    const r = await lookupNlm("EEG", { baseUrl: hang.url, timeoutMs: 200 });
    expect(r).toEqual({ status: "unavailable", reason: "timeout", outage: true });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(hang.requests).toHaveLength(1);
    hang.stop();
  });
});

describe("lookupOls", () => {
  let docs: Response | (() => Response) = json(200, {});
  const ols = standIn(() => (typeof docs === "function" ? docs() : docs.clone()));

  beforeEach(() => {
    ols.requests.length = 0;
    docs = json(200, { response: { docs: [], numFound: 0, start: 0 } });
  });

  const olsBody = (d: unknown[]) =>
    json(200, { response: { docs: d, numFound: d.length, start: 0 } });

  test("a descriptor hit with the same label is found with matched label", async () => {
    docs = olsBody([
      { iri: "http://id.nlm.nih.gov/mesh/D004569", label: "Electroencephalography" },
    ]);
    expect(await lookupOls("electroencephalography", { baseUrl: ols.url })).toEqual({
      status: "found",
      label: "Electroencephalography",
      uri: "http://id.nlm.nih.gov/mesh/D004569",
      matched: "label",
    });
    expect(ols.requests).toEqual([
      "/api/search?q=electroencephalography&ontology=mesh&exact=true&rows=10&fieldList=iri,label,is_obsolete",
    ]);
  });

  test("a descriptor hit under another label is a synonym match", async () => {
    docs = olsBody([
      { iri: "http://id.nlm.nih.gov/mesh/D004569", label: "Electroencephalography" },
    ]);
    const r = await lookupOls("EEG", { baseUrl: `${ols.url}/` });
    expect(r).toEqual({
      status: "found",
      label: "Electroencephalography",
      uri: "http://id.nlm.nih.gov/mesh/D004569",
      matched: "synonym",
    });
  });

  test("a non-descriptor IRI is skipped for the next descriptor", async () => {
    docs = olsBody([
      { iri: "http://id.nlm.nih.gov/mesh/Q000032", label: "analysis" },
      { iri: "http://id.nlm.nih.gov/mesh/C000657245", label: "EEG thing" },
      { iri: "http://id.nlm.nih.gov/mesh/D004569", label: "Electroencephalography" },
    ]);
    const r = await lookupOls("EEG", { baseUrl: ols.url });
    expect(r.status === "found" && r.uri).toBe("http://id.nlm.nih.gov/mesh/D004569");
  });

  test("only non-descriptor IRIs is not_found", async () => {
    docs = olsBody([{ iri: "http://id.nlm.nih.gov/mesh/Q000032", label: "analysis" }]);
    expect(await lookupOls("analysis", { baseUrl: ols.url })).toEqual({ status: "not_found" });
  });

  test("an obsolete descriptor is skipped", async () => {
    docs = olsBody([
      { iri: "http://id.nlm.nih.gov/mesh/D000001", label: "Old Term", is_obsolete: true },
    ]);
    expect(await lookupOls("Old Term", { baseUrl: ols.url })).toEqual({ status: "not_found" });
  });

  const olsMalformed: Array<[string, () => Response, string]> = [
    ["a 200 empty object", () => json(200, {}), "unexpected response shape"],
    ["a 200 with no docs", () => json(200, { response: {} }), "unexpected response shape"],
    [
      "a 200 that is not JSON",
      () => new Response("<html>", { status: 200 }),
      "response is not JSON",
    ],
  ];
  for (const [name, respond, reason] of olsMalformed) {
    test(`${name} is an outage, not not_found`, async () => {
      docs = respond;
      expect(await lookupOls("EEG", { baseUrl: ols.url })).toEqual({
        status: "unavailable",
        reason,
        outage: true,
      });
    });
  }

  test("numFound 0 is not_found", async () => {
    expect(await lookupOls("BrainWaveStuff123NotReal", { baseUrl: ols.url })).toEqual({
      status: "not_found",
    });
  });

  test("HTTP 503 is an outage", async () => {
    docs = () => new Response("down", { status: 503 });
    expect(await lookupOls("EEG", { baseUrl: ols.url })).toEqual({
      status: "unavailable",
      reason: "HTTP 503",
      outage: true,
    });
  });
});

describe("resolveMeshBase", () => {
  test("an empty or blank binding falls back to the default, like an unset one", () => {
    for (const configured of [undefined, "", "  ", "/"]) {
      expect(resolveMeshBase(configured, MESH_NLM_DEFAULT_BASE)).toBe(MESH_NLM_DEFAULT_BASE);
      expect(resolveMeshBase(configured, MESH_OLS_DEFAULT_BASE)).toBe(MESH_OLS_DEFAULT_BASE);
    }
  });

  test("a configured base is used without its trailing slashes", () => {
    expect(resolveMeshBase("http://127.0.0.1:9/", MESH_NLM_DEFAULT_BASE)).toBe(
      "http://127.0.0.1:9",
    );
  });
});
