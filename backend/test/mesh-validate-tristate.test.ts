/**
 * `validateMeshTerms` strips a MeSH tag only when NLM says the descriptor does not exist.
 *
 * When NLM cannot answer, OLS4 is asked; it may confirm or correct, but its miss never strips, and
 * a keyword no source could decide is kept exactly as given with the action `unchecked`. A source
 * that had an outage is not asked again for the rest of the call.
 *
 * NLM and OLS4 are local `Bun.serve` stand-ins reached through the `nlmBaseUrl` and `olsBaseUrl`
 * options, answering with bodies recorded from the real services on 2026-12-03.
 *
 * CI TIER: unit-pure. Offline: the only network is loopback.
 */

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { NemarMetadataV2 } from "../../shared/datacite-constants";
import { validateMeshTerms } from "../src/services/llm-enrich";

type Answer = () => Response;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const down: Answer = () => new Response("down", { status: 503 });

const EEG_IRI = "http://id.nlm.nih.gov/mesh/D004569";
const nlmEeg: Answer = () => json(200, [{ resource: EEG_IRI, label: "Electroencephalography" }]);
const nlmEmpty: Answer = () => json(200, []);
const olsEeg: Answer = () =>
  json(200, {
    response: { docs: [{ iri: EEG_IRI, label: "Electroencephalography" }], numFound: 1, start: 0 },
  });
const olsEmpty: Answer = () => json(200, { response: { docs: [], numFound: 0, start: 0 } });

let nlmAnswer: Answer = nlmEmpty;
let olsAnswer: Answer = olsEmpty;
const nlmRequests: string[] = [];
const olsRequests: string[] = [];

const nlmServer = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    nlmRequests.push(`${u.pathname}${u.search}`);
    return nlmAnswer();
  },
});
const olsServer = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    olsRequests.push(`${u.pathname}${u.search}`);
    return olsAnswer();
  },
});
const opts = {
  nlmBaseUrl: `http://127.0.0.1:${nlmServer.port}`,
  olsBaseUrl: `http://127.0.0.1:${olsServer.port}`,
};

afterAll(() => {
  nlmServer.stop(true);
  olsServer.stop(true);
});

beforeEach(() => {
  nlmRequests.length = 0;
  olsRequests.length = 0;
  nlmAnswer = nlmEmpty;
  olsAnswer = olsEmpty;
});

function meta(...keywords: NonNullable<NemarMetadataV2["keywords"]>): NemarMetadataV2 {
  return { version: "2.0", keywords };
}

describe("validateMeshTerms with NLM answering", () => {
  test("NLM not_found strips the scheme, with source nlm", async () => {
    const { metadata, log } = await validateMeshTerms(
      meta({ term: "BrainWaveStuff123NotReal", subject_scheme: "MeSH" }),
      opts,
    );
    expect(metadata.keywords).toEqual([{ term: "BrainWaveStuff123NotReal" }]);
    expect(log).toEqual([
      {
        term: "BrainWaveStuff123NotReal",
        original_scheme: "MeSH",
        action: "scheme_removed",
        source: "nlm",
      },
    ]);
    // A definite NLM answer leaves OLS4 alone.
    expect(olsRequests).toEqual([]);
  });

  test("NLM found with the same label confirms, keeping the keyword's other fields", async () => {
    nlmAnswer = nlmEeg;
    const { metadata, log } = await validateMeshTerms(
      meta({ term: "electroencephalography", subject_scheme: "MeSH", scheme_uri: "x" }),
      opts,
    );
    expect(metadata.keywords).toEqual([
      {
        term: "Electroencephalography",
        subject_scheme: "MeSH",
        scheme_uri: "x",
        value_uri: EEG_IRI,
      },
    ]);
    expect(log[0]).toEqual({
      term: "electroencephalography",
      original_scheme: "MeSH",
      action: "confirmed",
      mesh_label: "Electroencephalography",
      mesh_uri: EEG_IRI,
      source: "nlm",
    });
  });
});

describe("validateMeshTerms when NLM is down", () => {
  test("an unreadable NLM item keeps the keyword instead of stripping it", async () => {
    nlmAnswer = () => json(200, [{}]);
    const input = { term: "Electroencephalography", subject_scheme: "MeSH" };
    const { metadata, log } = await validateMeshTerms(meta({ ...input }), opts);
    expect(metadata.keywords).toEqual([input]);
    expect(log).toEqual([
      {
        term: "Electroencephalography",
        original_scheme: "MeSH",
        action: "unchecked",
        reason: "nlm: unexpected response shape; ols4: not found",
      },
    ]);
  });

  test("OLS4 found under another label corrects, with source ols4", async () => {
    nlmAnswer = down;
    olsAnswer = olsEeg;
    const { metadata, log } = await validateMeshTerms(
      meta({ term: "EEG", subject_scheme: "MeSH" }),
      opts,
    );
    expect(metadata.keywords).toEqual([
      {
        term: "Electroencephalography",
        subject_scheme: "MeSH",
        scheme_uri: "https://id.nlm.nih.gov/mesh/",
        value_uri: EEG_IRI,
      },
    ]);
    expect(log).toEqual([
      {
        term: "EEG",
        original_scheme: "MeSH",
        action: "corrected",
        mesh_label: "Electroencephalography",
        mesh_uri: EEG_IRI,
        source: "ols4",
      },
    ]);
  });

  test("OLS4 found with the same label confirms, with source ols4", async () => {
    nlmAnswer = down;
    olsAnswer = olsEeg;
    const { log } = await validateMeshTerms(
      meta({ term: "Electroencephalography", subject_scheme: "MeSH" }),
      opts,
    );
    expect(log[0]?.action).toBe("confirmed");
    expect(log[0]?.source).toBe("ols4");
  });

  test("OLS4 numFound 0 keeps the keyword exactly as given, unchecked", async () => {
    nlmAnswer = down;
    const input = { term: "Theta Rhythm", subject_scheme: "MeSH", scheme_uri: "kept" };
    const { metadata, log } = await validateMeshTerms(meta({ ...input }), opts);
    expect(metadata.keywords).toEqual([input]);
    expect(log).toEqual([
      {
        term: "Theta Rhythm",
        original_scheme: "MeSH",
        action: "unchecked",
        reason: "nlm: HTTP 503; ols4: not found",
      },
    ]);
  });

  test("both down keeps the keyword, with a reason naming both sources", async () => {
    nlmAnswer = down;
    olsAnswer = () => new Response("busy", { status: 429 });
    const input = { term: "Electroencephalography", subject_scheme: "MeSH" };
    const { metadata, log } = await validateMeshTerms(meta({ ...input }), opts);
    expect(metadata.keywords).toEqual([input]);
    expect(log[0]?.action).toBe("unchecked");
    expect(log[0]?.reason).toBe("nlm: HTTP 503; ols4: HTTP 429");
  });

  test("NLM dropping connections is asked once for three MeSH keywords", async () => {
    // A TCP listener that closes every connection it accepts, the way NLM was resetting
    // connections; unlike a closed port it can count how often it was dialed.
    let dials = 0;
    const dropper = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          dials++;
          socket.end();
        },
        data() {},
      },
    });
    // OLS4 is up and answers for every keyword, so each one is corrected from OLS4.
    olsAnswer = olsEeg;
    const { log } = await validateMeshTerms(
      meta(
        { term: "EEG", subject_scheme: "MeSH" },
        { term: "electroencephalogram", subject_scheme: "MeSH" },
        { term: "brain waves", subject_scheme: "MeSH" },
      ),
      { ...opts, nlmBaseUrl: `http://127.0.0.1:${dropper.port}` },
    );
    dropper.stop(true);
    expect(dials).toBe(1);
    expect(log.map((e) => [e.action, e.source])).toEqual([
      ["corrected", "ols4"],
      ["corrected", "ols4"],
      ["corrected", "ols4"],
    ]);
    expect(olsRequests).toHaveLength(3);
  });

  test("after an NLM outage the later keywords say NLM was skipped", async () => {
    nlmAnswer = down;
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    const { log } = await validateMeshTerms(
      meta(
        { term: "A", subject_scheme: "MeSH" },
        { term: "B", subject_scheme: "MeSH" },
        { term: "C", subject_scheme: "MeSH" },
      ),
      opts,
    ).finally(() => {
      console.warn = originalWarn;
    });
    expect(nlmRequests).toHaveLength(1);
    // Each source that trips is reported once, so an outage OLS4 covers still shows in the logs.
    expect(warnings).toEqual([
      "[mesh] nlm outage (HTTP 503); skipping it for the rest of this run",
    ]);
    expect(log.map((e) => e.reason)).toEqual([
      "nlm: HTTP 503; ols4: not found",
      "nlm: skipped after an outage in this run; ols4: not found",
      "nlm: skipped after an outage in this run; ols4: not found",
    ]);
  });

  test("an OLS4 non-JSON 200 trips its breaker too", async () => {
    nlmAnswer = down;
    olsAnswer = () => new Response("<html>maintenance</html>", { status: 200 });
    const { log } = await validateMeshTerms(
      meta({ term: "A", subject_scheme: "MeSH" }, { term: "B", subject_scheme: "MeSH" }),
      opts,
    );
    expect(olsRequests).toHaveLength(1);
    expect(log.map((e) => e.reason)).toEqual([
      "nlm: HTTP 503; ols4: response is not JSON",
      "nlm: skipped after an outage in this run; ols4: skipped after an outage in this run",
    ]);
  });

  test("an OLS4 outage is not asked again either", async () => {
    nlmAnswer = down;
    olsAnswer = down;
    const { log } = await validateMeshTerms(
      meta({ term: "A", subject_scheme: "MeSH" }, { term: "B", subject_scheme: "MeSH" }),
      opts,
    );
    expect(olsRequests).toHaveLength(1);
    expect(log[1]?.reason).toBe(
      "nlm: skipped after an outage in this run; ols4: skipped after an outage in this run",
    );
  });

  test("an outage-free refusal (HTTP 400) does not trip the breaker", async () => {
    nlmAnswer = () => new Response("bad", { status: 400 });
    await validateMeshTerms(
      meta({ term: "A", subject_scheme: "MeSH" }, { term: "B", subject_scheme: "MeSH" }),
      opts,
    );
    expect(nlmRequests).toHaveLength(2);
  });
});

describe("the non-MeSH strip is unchanged", () => {
  test("an LCSH or FAST scheme is removed without asking any source", async () => {
    const { metadata, log } = await validateMeshTerms(
      meta(
        { term: "Brain", subject_scheme: "LCSH", scheme_uri: "http://id.loc.gov/authorities" },
        { term: "Neuroscience", subject_scheme: "FAST" },
        { term: "plain keyword" },
      ),
      opts,
    );
    expect(metadata.keywords).toEqual([
      { term: "Brain" },
      { term: "Neuroscience" },
      { term: "plain keyword" },
    ]);
    expect(log).toEqual([
      { term: "Brain", original_scheme: "LCSH", action: "scheme_removed" },
      { term: "Neuroscience", original_scheme: "FAST", action: "scheme_removed" },
    ]);
    expect(nlmRequests).toEqual([]);
    expect(olsRequests).toEqual([]);
  });
});
