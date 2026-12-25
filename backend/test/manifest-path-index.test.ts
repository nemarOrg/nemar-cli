/**
 * Unit and corpus parity tests for the ETag-keyed version manifest path index
 * (ADR 0150, issue #1509, Card 1).
 *
 * Real engines only: the real nm000132 v1.1.1 manifest fixture, the real
 * 1,016- and 149,979-entry generated manifests, `ResolvePathQuery`,
 * `ManifestAnswerMemo`, and `DrainingCache`/`StalledCache`.
 *
 * CI TIER: unit-pure. Offline: no network, no live hosts.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VersionManifest } from "../src/services/manifest";
import { ManifestAnswerMemo } from "../src/services/manifest-answer-memo";
import {
  type BuildStateStatus,
  INDEX_BUILDING_TTL_SECONDS,
  INDEX_CACHE_TTL_SECONDS,
  INDEX_FAILED_TTL_SECONDS,
  INDEX_FORMAT,
  INDEX_MAX_SHARDS,
  INDEX_SHARD_MAX_BYTES,
  INDEX_SHARD_MAX_ENTRIES,
  ManifestIndexBuilder,
  type PathIndexCache,
  type StoredIndexHeader,
  buildManifestPathIndex,
  hasActiveBuildState,
  isIndexBuildInFlight,
  lookupInPairs,
  lookupIndexedFile,
  manifestIndexBuildStateKey,
  manifestIndexHeaderKey,
  manifestIndexPrefix,
  manifestIndexShardKey,
  parseStoredIndexHeader,
  parseStoredShard,
  resetManifestPathIndexState,
  shardFor,
  writeBuildState,
  writesBackAsItself,
} from "../src/services/manifest-path-index";
import { ResolvePathQuery } from "../src/services/manifest-queries";
import {
  type FilesVisitor,
  type ManifestHeader,
  scanManifestStream,
  scanManifestText,
} from "../src/services/manifest-scan";
import { DrainingCache, StalledCache, keyFor } from "./helpers/cache";
import {
  LARGE_MANIFEST_TEST_TIMEOUT_MS,
  type LargeManifestOptions,
  largeManifestEntryCount,
  largeManifestPaths,
  largeManifestStream,
  largeManifestText,
} from "./helpers/large-manifest";
import { measureScan } from "./helpers/manifest-memory-probe";

const FIXTURE_TEXT = readFileSync(
  join(import.meta.dir, "fixtures/manifest-nm000132-v1.1.1.json"),
  "utf8",
);
const FIXTURE_BYTES = new TextEncoder().encode(FIXTURE_TEXT);
const FIXTURE: VersionManifest = JSON.parse(FIXTURE_TEXT);

const ORIGIN = "https://data.nemar.org";
const DATASET = "nm000132";
const VERSION = "v1.1.1";
const ETAG = '"0123456789abcdef-1"';

function bytesStream(bytes: Uint8Array, chunkSize = 64 * 1024): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

function textStream(text: string, chunkSize = 16 * 1024): ReadableStream<Uint8Array> {
  return bytesStream(new TextEncoder().encode(text), chunkSize);
}

/** Real `DrainingCache` that also records the exact order of completed puts. */
class RecordingDrainingCache extends DrainingCache {
  readonly putOrder: string[] = [];
  readonly putStartOrder: string[] = [];
  failOnKey?: (key: string) => Error | null;

  override async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const key = keyFor(request);
    this.putStartOrder.push(key);
    const err = this.failOnKey?.(key) ?? null;
    if (err !== null) {
      await response.body?.cancel().catch(() => {});
      throw err;
    }
    await super.put(request, response);
    this.putOrder.push(key);
  }
}

function resolveWithScan(
  text: string,
  path: string,
): { header: ManifestHeader; entry: Record<string, unknown> } {
  const query = new ResolvePathQuery(path);
  const res = scanManifestText(text, query);
  if (res.kind !== "ok") throw new Error(`expected ok scan, got ${res.kind}`);
  const answer = query.finish();
  if (answer.kind !== "file") throw new Error(`expected file for ${path}, got ${answer.kind}`);
  return {
    header: res.header,
    entry: answer.file as unknown as Record<string, unknown>,
  };
}

beforeEach(() => {
  resetManifestPathIndexState();
});

describe("corpus parity against ResolvePathQuery", () => {
  test("nm000132: all 1,462 files match ResolvePathQuery strictly and 200 absent/dir/invalid paths return absent", async () => {
    const cache = new RecordingDrainingCache();
    const memo = new ManifestAnswerMemo();

    const built = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      readEdgeCopy: async () => ({ etag: ETAG, body: bytesStream(FIXTURE_BYTES, 16 * 1024) }),
      memo,
    });
    expect(built).toBe("built");

    const headerKey = manifestIndexHeaderKey(ORIGIN, DATASET, VERSION, ETAG);
    const buildStateKey = manifestIndexBuildStateKey(ORIGIN, DATASET, VERSION, ETAG);
    // Header must be stored strictly AFTER every shard put (I4).
    const headerPos = cache.putOrder.indexOf(headerKey);
    expect(headerPos).toBeGreaterThan(0);
    const shardPositions = cache.putOrder
      .map((k, i) => (k.includes("/shard-") ? i : -1))
      .filter((i) => i >= 0);
    expect(shardPositions).toHaveLength(3);
    for (const pos of shardPositions) {
      expect(pos).toBeLessThan(headerPos);
    }
    // Final build-state is written as "built" with 600 s backoff after header.
    expect(cache.putOrder[cache.putOrder.length - 1]).toBe(buildStateKey);
    const storedState = cache.store.get(buildStateKey);
    expect(storedState?.headers.get("Cache-Control")).toBe(`max-age=${INDEX_FAILED_TTL_SECONDS}`);
    expect(JSON.parse(new TextDecoder().decode(storedState?.body))).toEqual({ status: "built" });

    // Every single file of nm000132 matches ResolvePathQuery under strict Bun.deepEquals.
    const paths = Object.keys(FIXTURE.files);
    expect(paths).toHaveLength(1462);
    const scanHeader = (() => {
      const q = new ResolvePathQuery(paths[0]);
      const r = scanManifestText(FIXTURE_TEXT, q);
      if (r.kind !== "ok") throw new Error("expected ok");
      return r.header;
    })();
    for (const path of paths) {
      const result = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: DATASET,
        version: VERSION,
        etag: ETAG,
        path,
        memo,
      });
      expect(result.outcome, path).toBe("hit");
      if (result.outcome !== "hit") throw new Error("unreachable");
      expect(Bun.deepEquals(result.entry, FIXTURE.files[path], true)).toBe(true);
      expect(Bun.deepEquals(result.header, scanHeader, true)).toBe(true);
    }

    // Spot-check direct ResolvePathQuery parity on boundary and interior files.
    for (const path of [paths[0], paths[511], paths[512], paths[1023], paths[1024], paths[1461]]) {
      const expected = resolveWithScan(FIXTURE_TEXT, path);
      const got = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: DATASET,
        version: VERSION,
        etag: ETAG,
        path,
        memo,
      });
      expect(got.outcome).toBe("hit");
      if (got.outcome !== "hit") throw new Error("unreachable");
      expect(Bun.deepEquals(got.entry, expected.entry, true)).toBe(true);
      expect(Bun.deepEquals(got.header, expected.header, true)).toBe(true);
    }

    // 200 absent paths across the key space + directories + root + invalid paths.
    const absentPaths: string[] = [
      "",
      "!",
      "000-before-first",
      "zzzz-after-last",
      "sub-001",
      "sub-001/eeg",
      "sub-001/",
      "/sub-001",
      "../etc/passwd",
      "sub-001/../sub-002",
      "a//b",
      "__proto__",
      "constructor",
      "toString",
    ];
    for (let i = 0; absentPaths.length < 214; i++) {
      const base = paths[(i * 7) % paths.length];
      absentPaths.push(`${base}.missing-${i}`);
    }
    for (const absent of absentPaths) {
      const res = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: DATASET,
        version: VERSION,
        etag: ETAG,
        path: absent,
        memo,
      });
      expect(res.outcome, absent).toBe("absent");
    }
  });

  test("generated 1,016-entry manifest: every file matches ResolvePathQuery strictly across shards", async () => {
    const opts: LargeManifestOptions = { subjects: 3, runsPerSession: 42, datasetId: "nm000500" };
    const text = largeManifestText(opts);
    const parsed = JSON.parse(text) as VersionManifest;
    const paths = Object.keys(parsed.files);
    expect(paths).toHaveLength(1016);

    const cache = new DrainingCache();
    const memo = new ManifestAnswerMemo();
    const etag = '"gen-1016-etag"';
    const outcome = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: "nm000500",
      version: "1.0.3",
      etag,
      readEdgeCopy: async () => ({ etag, body: textStream(text, 32 * 1024) }),
      memo,
    });
    expect(outcome).toBe("built");

    for (const path of paths) {
      const got = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: "nm000500",
        version: "v1.0.3",
        etag,
        path,
        memo,
      });
      expect(got.outcome, path).toBe("hit");
      if (got.outcome !== "hit") throw new Error("unreachable");
      expect(Bun.deepEquals(got.entry, parsed.files[path], true)).toBe(true);
    }

    // Verify ResolvePathQuery directly on shard edges and interior paths.
    for (const idx of [0, 511, 512, 1015]) {
      const expected = resolveWithScan(text, paths[idx]);
      const got = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: "nm000500",
        version: "v1.0.3",
        etag,
        path: paths[idx],
        memo,
      });
      expect(got.outcome).toBe("hit");
      if (got.outcome !== "hit") throw new Error("unreachable");
      expect(Bun.deepEquals(got.entry, expected.entry, true)).toBe(true);
      expect(Bun.deepEquals(got.header, expected.header, true)).toBe(true);
    }
  });

  test(
    "generated 149,979-entry manifest (63.1 MB): builds 293 shards and matches ResolvePathQuery on sampled paths",
    async () => {
      const opts: LargeManifestOptions = {
        subjects: 374,
        runsPerSession: 50,
        datasetId: "nm000281",
      };
      expect(largeManifestEntryCount(opts)).toBe(149_979);

      const cache = new DrainingCache();
      const memo = new ManifestAnswerMemo();
      const etag = '"nm000281-large-etag"';
      const built = await buildManifestPathIndex({
        cache,
        origin: ORIGIN,
        datasetId: "nm000281",
        version: "1.0.3",
        etag,
        readEdgeCopy: async () => ({ etag, body: largeManifestStream(opts) }),
        memo,
      });
      expect(built).toBe("built");

      const headerKey = manifestIndexHeaderKey(ORIGIN, "nm000281", "v1.0.3", etag);
      const rawHeader = cache.store.get(headerKey);
      expect(rawHeader).toBeDefined();
      const parsedHeader = parseStoredIndexHeader(new TextDecoder().decode(rawHeader?.body), etag);
      expect(parsedHeader).not.toBeNull();
      if (!parsedHeader || "refused" in parsedHeader) throw new Error("expected ok header");
      expect(parsedHeader.entries).toBe(149_979);
      expect(parsedHeader.firsts).toHaveLength(293);
      expect(parsedHeader.firsts.length).toBeLessThanOrEqual(INDEX_MAX_SHARDS);

      // Verify every shard respects both entry and byte caps.
      for (let i = 0; i < parsedHeader.firsts.length; i++) {
        const stored = cache.store.get(
          manifestIndexShardKey(ORIGIN, "nm000281", "v1.0.3", etag, i),
        );
        expect(stored, `shard-${i}`).toBeDefined();
        expect(stored?.body.byteLength).toBeLessThanOrEqual(INDEX_SHARD_MAX_BYTES);
        const pairs = parseStoredShard(new TextDecoder().decode(stored?.body));
        expect(pairs).not.toBeNull();
        expect(pairs?.length).toBeLessThanOrEqual(INDEX_SHARD_MAX_ENTRIES);
      }

      // Sample 250 paths across all shards and collect reference entries in one streaming pass.
      const sampled = new Set<string>();
      let idx = 0;
      for (const path of largeManifestPaths(opts)) {
        if (idx === 0 || idx === 511 || idx === 512 || idx === 149_978 || idx % 600 === 0) {
          sampled.add(path);
        }
        idx++;
      }
      expect(sampled.size).toBeGreaterThanOrEqual(250);

      const expectedEntries = new Map<string, unknown>();
      let expectedHeader: ManifestHeader | null = null;
      const collector: FilesVisitor = {
        reset() {
          expectedEntries.clear();
        },
        key(path) {
          return sampled.has(path);
        },
        value(path, value) {
          expectedEntries.set(path, value);
        },
      };
      const scan = await scanManifestStream(largeManifestStream(opts), collector);
      if (scan.kind !== "ok") throw new Error(`expected ok, got ${scan.kind}`);
      expectedHeader = scan.header;

      for (const path of sampled) {
        const res = await lookupIndexedFile({
          cache,
          origin: ORIGIN,
          datasetId: "nm000281",
          version: "v1.0.3",
          etag,
          path,
          memo,
        });
        expect(res.outcome, path).toBe("hit");
        if (res.outcome !== "hit") throw new Error("unreachable");
        expect(Bun.deepEquals(res.entry, expectedEntries.get(path), true)).toBe(true);
        expect(Bun.deepEquals(res.header, expectedHeader, true)).toBe(true);
      }

      // Direct ResolvePathQuery parity on first, middle, and last paths.
      for (const path of [
        ".bidsignore",
        "sub-200/ses-01/emg/sub-200_ses-01_task-emg2pose_run-25_recording-left_emg.bdf",
        "task-emg2pose_events.json",
      ]) {
        const q = new ResolvePathQuery(path);
        const r = await scanManifestStream(largeManifestStream(opts), q);
        if (r.kind !== "ok") throw new Error("expected ok");
        const resolved = q.finish();
        if (resolved.kind !== "file") throw new Error("expected file");
        const got = await lookupIndexedFile({
          cache,
          origin: ORIGIN,
          datasetId: "nm000281",
          version: "v1.0.3",
          etag,
          path,
          memo,
        });
        expect(got.outcome).toBe("hit");
        if (got.outcome !== "hit") throw new Error("unreachable");
        expect(Bun.deepEquals(got.entry, resolved.file, true)).toBe(true);
      }
    },
    LARGE_MANIFEST_TEST_TIMEOUT_MS,
  );

  test("empty files object builds cleanly with 0 shards and answers absent", async () => {
    const cache = new DrainingCache();
    const memo = new ManifestAnswerMemo();
    const etag = '"empty-etag"';
    const doc =
      '{"dataset_id":"nm000001","version":"1.0.0","doi":null,"concept_doi":null,"created":"2026-01-01T00:00:00Z","files":{}}';
    const outcome = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: "nm000001",
      version: "v1.0.0",
      etag,
      readEdgeCopy: async () => ({ etag, body: textStream(doc) }),
      memo,
    });
    expect(outcome).toBe("built");
    const lookup = await lookupIndexedFile({
      cache,
      origin: ORIGIN,
      datasetId: "nm000001",
      version: "v1.0.0",
      etag,
      path: "README.md",
      memo,
    });
    expect(lookup.outcome).toBe("absent");
    expect(lookup.timing.reads).toBe(0);
  });
});

describe("refusals (I4, I6, I10)", () => {
  const baseHeader =
    '"dataset_id":"nm000001","version":"1.0.0","doi":null,"concept_doi":null,"created":"2026-01-01T00:00:00Z"';
  const manifestDoc = (files: string, headerOverride = baseHeader) =>
    `{${headerOverride},"files":${files}}`;

  const refusalCases: Array<{
    name: string;
    doc: string;
    options?: { maxEntriesPerShard?: number; maxShards?: number };
    reasonPattern: RegExp;
  }> = [
    {
      name: "keys out of order",
      doc: manifestDoc('{"b":{"size":1},"a":{"size":2}}'),
      reasonPattern: /ascending/i,
    },
    {
      name: "duplicate key",
      doc: manifestDoc('{"a":{"size":1},"a":{"size":2}}'),
      reasonPattern: /duplicate/i,
    },
    {
      name: "second files member",
      doc: `{${baseHeader},"files":{"a":{"size":1}},"files":{"b":{"size":2}}}`,
      reasonPattern: /second files/i,
    },
    {
      name: "array files with <= 10 elements (keys 0..2 ascend as strings)",
      doc: manifestDoc('[{"size":1},{"size":2},{"size":3}]'),
      reasonPattern: /array/i,
    },
    {
      name: "array files with > 10 elements",
      doc: manifestDoc(`[${Array.from({ length: 12 }, () => '{"size":1}').join(",")}]`),
      reasonPattern: /array/i,
    },
    {
      name: "null entry",
      doc: manifestDoc('{"a":null}'),
      reasonPattern: /not an object/i,
    },
    {
      name: "primitive number entry",
      doc: manifestDoc('{"a":7}'),
      reasonPattern: /not an object/i,
    },
    {
      name: "primitive string entry",
      doc: manifestDoc('{"a":"hello"}'),
      reasonPattern: /not an object/i,
    },
    {
      name: "array entry",
      doc: manifestDoc('{"a":[1,2,3]}'),
      reasonPattern: /not an object/i,
    },
    {
      name: "entry larger than 256 KiB",
      doc: manifestDoc(`{"a":{"key":"${"x".repeat(INDEX_SHARD_MAX_BYTES)}"}}`),
      reasonPattern: /larger than a shard/i,
    },
    {
      name: "1e999 infinity in entry",
      doc: manifestDoc('{"a":{"key":"k","size":1e999}}'),
      reasonPattern: /infinity|write back/i,
    },
    {
      name: "-0 in entry",
      doc: manifestDoc('{"a":{"key":"k","size":-0}}'),
      reasonPattern: /negative zero|write back/i,
    },
    {
      name: "nested -0 inside array in entry",
      doc: manifestDoc('{"a":{"meta":[1,-0]}}'),
      reasonPattern: /negative zero|write back/i,
    },
    {
      name: "1e999 in manifest header",
      doc: manifestDoc('{"a":{"size":1}}', '"dataset_id":"nm000001","version":1e999'),
      reasonPattern: /header|write back/i,
    },
    {
      name: "-0 in manifest header",
      doc: manifestDoc('{"a":{"size":1}}', '"dataset_id":"nm000001","version":-0'),
      reasonPattern: /header|write back/i,
    },
    {
      name: "UTF-16 vs code-point order (\\uE000 before \\u{10000} is descending in UTF-16)",
      doc: manifestDoc('{"\uE000":{"size":1},"\u{10000}":{"size":2}}'),
      reasonPattern: /ascending/i,
    },
    {
      name: "more than maxShards",
      doc: manifestDoc(
        '{"a":{"size":1},"b":{"size":2},"c":{"size":3},"d":{"size":4},"e":{"size":5}}',
      ),
      options: { maxEntriesPerShard: 2, maxShards: 2 },
      reasonPattern: /more than 2 shards/i,
    },
  ];

  for (const tc of refusalCases) {
    test(`refuses ${tc.name}, stores refusal header, and memoizes refusal`, async () => {
      const cache = new DrainingCache();
      const memo = new ManifestAnswerMemo();
      const etag = `"refuse-${tc.name.slice(0, 12)}"`;

      const outcome = await buildManifestPathIndex({
        cache,
        origin: ORIGIN,
        datasetId: "nm000001",
        version: "v1.0.0",
        etag,
        readEdgeCopy: async () => ({ etag, body: textStream(tc.doc) }),
        memo,
        ...tc.options,
      });
      expect(outcome).toBe("refused");

      const headerKey = manifestIndexHeaderKey(ORIGIN, "nm000001", "v1.0.0", etag);
      const raw = cache.store.get(headerKey);
      expect(raw).toBeDefined();
      expect(raw?.headers.get("Cache-Control")).toBe(`max-age=${INDEX_CACHE_TTL_SECONDS}`);
      const parsed = parseStoredIndexHeader(new TextDecoder().decode(raw?.body), etag);
      expect(parsed).not.toBeNull();
      if (!parsed || !("refused" in parsed)) throw new Error("expected refusal header");
      expect(parsed.refused).toBe(true);
      expect(parsed.reason).toMatch(tc.reasonPattern);

      // Fresh isolate (empty memo) reads refusal header from Cache API and memoizes it.
      const freshMemo = new ManifestAnswerMemo();
      const first = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: "nm000001",
        version: "v1.0.0",
        etag,
        path: "a",
        memo: freshMemo,
      });
      expect(first.outcome).toBe("refused");
      expect(first.timing.reads).toBe(1);

      const second = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: "nm000001",
        version: "v1.0.0",
        etag,
        path: "a",
        memo: freshMemo,
      });
      expect(second.outcome).toBe("refused");
      expect(second.timing.reads).toBe(0);
    });
  }

  test("accepts UTF-16 ascending order (\\u{10000} before \\uE000) and answers both keys", async () => {
    const cache = new DrainingCache();
    const memo = new ManifestAnswerMemo();
    const etag = '"utf16-ok"';
    const doc = manifestDoc('{"\u{10000}":{"size":1},"\uE000":{"size":2}}');
    expect("\u{10000}" < "\uE000").toBe(true);

    const outcome = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: "nm000001",
      version: "v1.0.0",
      etag,
      readEdgeCopy: async () => ({ etag, body: textStream(doc) }),
      memo,
    });
    expect(outcome).toBe("built");

    for (const [path, size] of [
      ["\u{10000}", 1],
      ["\uE000", 2],
    ] as const) {
      const hit = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: "nm000001",
        version: "v1.0.0",
        etag,
        path,
        memo,
      });
      expect(hit.outcome).toBe("hit");
      if (hit.outcome !== "hit") throw new Error("unreachable");
      expect(hit.entry).toEqual({ size });
    }
  });

  test("exact maxShards boundary (inclusive) succeeds while maxShards + 1 refuses", async () => {
    const cache = new DrainingCache();
    const etag = '"exact-max-shards"';
    const doc = manifestDoc('{"a":{"size":1},"b":{"size":2},"c":{"size":3},"d":{"size":4}}');
    const outcome = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: "nm000001",
      version: "v1.0.0",
      etag,
      readEdgeCopy: async () => ({ etag, body: textStream(doc) }),
      maxEntriesPerShard: 2,
      maxShards: 2,
    });
    expect(outcome).toBe("built");
  });

  test("malformed JSON, truncated body, broken stream, no_files, scalar files, missing copy, and ETag mismatch write NO header (I4)", async () => {
    const cases: Array<{
      name: string;
      readEdgeCopy: () => Promise<{ etag: string; body: ReadableStream<Uint8Array> } | null>;
    }> = [
      {
        name: "malformed trailing garbage",
        readEdgeCopy: async () => ({
          etag: ETAG,
          body: textStream('{"files":{"a":{"size":1}}} garbage'),
        }),
      },
      {
        name: "truncated mid-document",
        readEdgeCopy: async () => ({
          etag: ETAG,
          body: textStream('{"files":{"a":{"size":1},"b":{"size":'),
        }),
      },
      {
        name: "truncated after a refusal trigger (must still write no header)",
        readEdgeCopy: async () => ({
          etag: ETAG,
          body: textStream('{"files":{"b":{"size":1},"a":{"size":2}'),
        }),
      },
      {
        name: "broken stream mid-read",
        readEdgeCopy: async () => ({
          etag: ETAG,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"files":{"a":{"size":1},'));
              controller.error(new Error("connection reset"));
            },
          }),
        }),
      },
      {
        name: "no_files document",
        readEdgeCopy: async () => ({
          etag: ETAG,
          body: textStream('{"dataset_id":"nm000001","version":"1.0.0"}'),
        }),
      },
      {
        name: "scalar files member",
        readEdgeCopy: async () => ({
          etag: ETAG,
          body: textStream('{"files":null}'),
        }),
      },
      {
        name: "missing edge copy",
        readEdgeCopy: async () => null,
      },
      {
        name: "mismatched edge copy ETag",
        readEdgeCopy: async () => ({
          etag: '"different-etag"',
          body: textStream(manifestDoc('{"a":{"size":1}}')),
        }),
      },
    ];

    for (const tc of cases) {
      const cache = new DrainingCache();
      const outcome = await buildManifestPathIndex({
        cache,
        origin: ORIGIN,
        datasetId: DATASET,
        version: VERSION,
        etag: ETAG,
        readEdgeCopy: tc.readEdgeCopy,
      });
      expect(outcome, tc.name).toBe("failed");

      const headerKey = manifestIndexHeaderKey(ORIGIN, DATASET, VERSION, ETAG);
      expect(cache.store.has(headerKey), `${tc.name}: no header`).toBe(false);

      const buildStateKey = manifestIndexBuildStateKey(ORIGIN, DATASET, VERSION, ETAG);
      const state = cache.store.get(buildStateKey);
      expect(state, `${tc.name}: failed build-state`).toBeDefined();
      expect(state?.headers.get("Cache-Control")).toBe(`max-age=${INDEX_FAILED_TTL_SECONDS}`);
      expect(JSON.parse(new TextDecoder().decode(state?.body)).status).toBe("failed");

      // Lookup sees "none" because no header was stored.
      const lookup = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: DATASET,
        version: VERSION,
        etag: ETAG,
        path: "a",
      });
      expect(lookup.outcome, tc.name).toBe("none");
    }
  });
});

describe("keys, special names, faults, isolate slot, and memory (I2, I7, I8, I11, I15)", () => {
  test("keys escape %2F, spaces, NFC/NFD, and quoted ETags distinctly and canonicalize version tag", () => {
    const etags = [
      '"abc"',
      'W/"abc"',
      '"a/b"',
      '"a%2Fb"',
      '"a b"',
      '"caf\u00e9"', // NFC
      '"cafe\u0301"', // NFD
    ];
    const prefixes = etags.map((e) => manifestIndexPrefix(ORIGIN, "nm000132", "1.1.1", e));
    expect(new Set(prefixes).size).toBe(etags.length);
    for (const prefix of prefixes) {
      expect(prefix.startsWith(`${ORIGIN}/__nemar-internal/manifest-index/${INDEX_FORMAT}/`)).toBe(
        true,
      );
      expect(prefix).toContain("/nm000132/v1.1.1/");
      const headerKey = `${prefix}/header.json`;
      expect(new Request(headerKey).url).toBe(headerKey);
    }

    // Bare and v-prefixed versions produce identical keys (I13).
    expect(manifestIndexHeaderKey(ORIGIN, "nm000132", "1.1.1", '"e"')).toBe(
      manifestIndexHeaderKey(ORIGIN, "nm000132", "v1.1.1", '"e"'),
    );
    expect(manifestIndexShardKey(ORIGIN, "nm000132", "1.1.1", '"e"', 7)).toBe(
      `${ORIGIN}/__nemar-internal/manifest-index/v1/nm000132/v1.1.1/%22e%22/shard-7.json`,
    );
  });

  test("own __proto__ property in entry and __proto__ path round-trip without prototype pollution (I7)", async () => {
    const doc =
      '{"dataset_id":"nm000001","version":"1.0.0","doi":null,"concept_doi":null,"created":"2026-01-01T00:00:00Z",' +
      '"files":{"__proto__":{"key":"git:0","size":1},"a/b.tsv":{"__proto__":{"nested":true},"key":"git:1","size":2}}}';
    const cache = new DrainingCache();
    const memo = new ManifestAnswerMemo();
    const etag = '"proto-etag"';

    const built = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: "nm000001",
      version: "v1.0.0",
      etag,
      readEdgeCopy: async () => ({ etag, body: textStream(doc) }),
      memo,
    });
    expect(built).toBe("built");

    const hitEntry = await lookupIndexedFile({
      cache,
      origin: ORIGIN,
      datasetId: "nm000001",
      version: "v1.0.0",
      etag,
      path: "a/b.tsv",
      memo,
    });
    expect(hitEntry.outcome).toBe("hit");
    if (hitEntry.outcome !== "hit") throw new Error("unreachable");
    expect(Object.hasOwn(hitEntry.entry, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(hitEntry.entry)).toBe(Object.prototype);
    expect(hitEntry.entry.__proto__).toEqual({ nested: true });
    expect(hitEntry.entry.size).toBe(2);

    const expectedFromScan = resolveWithScan(doc, "a/b.tsv");
    expect(Bun.deepEquals(hitEntry.entry, expectedFromScan.entry, true)).toBe(true);

    // Own "__proto__" path in pairs is found by array binary search, and Object.prototype names are absent.
    const hitProtoPath = await lookupIndexedFile({
      cache,
      origin: ORIGIN,
      datasetId: "nm000001",
      version: "v1.0.0",
      etag,
      path: "__proto__",
      memo,
    });
    expect(hitProtoPath.outcome).toBe("hit");
    if (hitProtoPath.outcome !== "hit") throw new Error("unreachable");
    expect(hitProtoPath.entry).toEqual({ key: "git:0", size: 1 });

    for (const protoName of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
      const absent = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: "nm000001",
        version: "v1.0.0",
        etag,
        path: protoName,
        memo,
      });
      expect(absent.outcome).toBe("absent");
    }
  });

  test("shard put rejection on 3rd shard stores no header and writes failed (max-age=600)", async () => {
    const shard2Key = manifestIndexShardKey(ORIGIN, DATASET, VERSION, ETAG, 2);
    const cache = new RecordingDrainingCache();
    cache.failOnKey = (key) =>
      key === shard2Key ? new Error("simulated cache put failure") : null;

    const outcome = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      readEdgeCopy: async () => ({ etag: ETAG, body: bytesStream(FIXTURE_BYTES, 16 * 1024) }),
    });
    expect(outcome).toBe("failed");

    const headerKey = manifestIndexHeaderKey(ORIGIN, DATASET, VERSION, ETAG);
    expect(cache.store.has(headerKey)).toBe(false);

    const buildStateKey = manifestIndexBuildStateKey(ORIGIN, DATASET, VERSION, ETAG);
    const state = cache.store.get(buildStateKey);
    expect(state).toBeDefined();
    expect(state?.headers.get("Cache-Control")).toBe(`max-age=${INDEX_FAILED_TTL_SECONDS}`);
    expect(JSON.parse(new TextDecoder().decode(state?.body)).status).toBe("failed");
  });

  test("deleted or corrupt shard and corrupt header return broken (never 404, I11)", async () => {
    const cache = new DrainingCache();
    const memo = new ManifestAnswerMemo();
    const built = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      readEdgeCopy: async () => ({ etag: ETAG, body: bytesStream(FIXTURE_BYTES) }),
      memo,
    });
    expect(built).toBe("built");

    const paths = Object.keys(FIXTURE.files);
    const shard0Path = paths[0];
    const shard1Path = paths[512];
    const shard1Key = manifestIndexShardKey(ORIGIN, DATASET, VERSION, ETAG, 1);

    // 1. Deleted shard -> broken for shard 1, shard 0 still hits.
    cache.store.delete(shard1Key);
    resetManifestPathIndexState();
    const missing = await lookupIndexedFile({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      path: shard1Path,
      memo,
    });
    expect(missing.outcome).toBe("broken");
    expect(missing.timing.reads).toBe(1);

    const stillGood = await lookupIndexedFile({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      path: shard0Path,
      memo,
    });
    expect(stillGood.outcome).toBe("hit");

    // 2. Corrupt shard payloads -> broken.
    for (const badBody of [
      '[["truncated"',
      "{}",
      "[]",
      '[["b",{}],["a",{}]]',
      '[["a",7]]',
      '[["a",null]]',
    ]) {
      resetManifestPathIndexState();
      cache.store.set(shard1Key, {
        body: new TextEncoder().encode(badBody),
        status: 200,
        headers: new Headers({ "Content-Type": "application/json" }),
      });
      const res = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: DATASET,
        version: VERSION,
        etag: ETAG,
        path: shard1Path,
        memo,
      });
      expect(res.outcome, badBody).toBe("broken");
    }

    // 3. Corrupt or mismatched-ETag header -> broken.
    const headerKey = manifestIndexHeaderKey(ORIGIN, DATASET, VERSION, ETAG);
    for (const badHeader of [
      "{not json",
      JSON.stringify({ format: "v2", etag: ETAG, entries: 1, header: {}, firsts: ["a"] }),
      JSON.stringify({ format: "v1", etag: '"other"', entries: 1, header: {}, firsts: ["a"] }),
      JSON.stringify({ format: "v1", etag: ETAG, entries: 1, header: {}, firsts: [] }),
      JSON.stringify({ format: "v1", etag: ETAG, entries: 2, header: {}, firsts: ["b", "a"] }),
    ]) {
      const freshMemo = new ManifestAnswerMemo();
      cache.store.set(headerKey, {
        body: new TextEncoder().encode(badHeader),
        status: 200,
        headers: new Headers({ "Content-Type": "application/json" }),
      });
      const res = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: DATASET,
        version: VERSION,
        etag: ETAG,
        path: shard0Path,
        memo: freshMemo,
      });
      expect(res.outcome, badHeader).toBe("broken");
    }
  });

  test("short deadline aborts scan early, cancels stream, stores no header, and writes failed", async () => {
    const cache = new DrainingCache();
    let chunksEmitted = 0;
    let streamCancelled = false;
    const text = largeManifestText({ subjects: 3, runsPerSession: 42 });
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    const slowBody = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (offset >= bytes.byteLength) {
          controller.close();
          return;
        }
        await Bun.sleep(15);
        chunksEmitted++;
        controller.enqueue(bytes.subarray(offset, offset + 4096));
        offset += 4096;
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const outcome = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      readEdgeCopy: async () => ({ etag: ETAG, body: slowBody }),
      deadlineMs: 50,
    });
    expect(outcome).toBe("failed");
    expect(streamCancelled).toBe(true);
    expect(chunksEmitted).toBeLessThan(Math.ceil(bytes.byteLength / 4096));

    expect(cache.store.has(manifestIndexHeaderKey(ORIGIN, DATASET, VERSION, ETAG))).toBe(false);
    const state = cache.store.get(manifestIndexBuildStateKey(ORIGIN, DATASET, VERSION, ETAG));
    expect(state).toBeDefined();
    expect(state?.headers.get("Cache-Control")).toBe(`max-age=${INDEX_FAILED_TTL_SECONDS}`);
    expect(JSON.parse(new TextDecoder().decode(state?.body)).status).toBe("failed");
  });

  test("stalled cache does not hang past deadline", async () => {
    const cache = new StalledCache();
    const started = performance.now();
    const outcome = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      readEdgeCopy: async () => ({ etag: ETAG, body: bytesStream(FIXTURE_BYTES) }),
      deadlineMs: 40,
    });
    const elapsed = performance.now() - started;
    expect(outcome).toBe("failed");
    expect(elapsed).toBeLessThan(2_000);
  });

  test("afterEdgeCopyPut is awaited before reading edge copy, and inFlightBuilds prevents concurrent duplicate builds", async () => {
    const cache = new DrainingCache();
    let releaseEdgeCopy!: () => void;
    const edgeCopyGate = new Promise<void>((resolve) => {
      releaseEdgeCopy = resolve;
    });
    let readEdgeCopyCalled = false;

    const firstBuild = buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      afterEdgeCopyPut: edgeCopyGate,
      readEdgeCopy: async () => {
        readEdgeCopyCalled = true;
        return { etag: ETAG, body: bytesStream(FIXTURE_BYTES) };
      },
    });

    // Synchronously marked in-flight before the first await resolves.
    expect(isIndexBuildInFlight(ORIGIN, DATASET, VERSION, ETAG)).toBe(true);
    expect(readEdgeCopyCalled).toBe(false);

    // Concurrent second build for the same ETag is skipped immediately.
    const secondBuild = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      readEdgeCopy: async () => {
        throw new Error("second build must not read edge copy");
      },
    });
    expect(secondBuild).toBe("skipped");

    releaseEdgeCopy();
    expect(await firstBuild).toBe("built");
    expect(readEdgeCopyCalled).toBe(true);
    expect(isIndexBuildInFlight(ORIGIN, DATASET, VERSION, ETAG)).toBe(false);
  });

  test("build-state.json honors 60 s TTL for building and 600 s TTL for failed/built", async () => {
    const cache = new DrainingCache();
    let now = 1_000_000;
    cache.getNow = () => now;
    const key = manifestIndexBuildStateKey(ORIGIN, DATASET, VERSION, ETAG);

    const checkTtl = async (status: BuildStateStatus, ttlSeconds: number) => {
      await writeBuildState(cache, key, status);
      expect(await hasActiveBuildState(cache, key)).toBe(true);
      now += (ttlSeconds - 1) * 1000;
      expect(await hasActiveBuildState(cache, key)).toBe(true);
      now += 1_000;
      expect(await hasActiveBuildState(cache, key)).toBe(false);
    };

    await checkTtl("building", INDEX_BUILDING_TTL_SECONDS);
    await checkTtl("failed", INDEX_FAILED_TTL_SECONDS);
    await checkTtl("built", INDEX_FAILED_TTL_SECONDS);
  });

  test("1-shard isolate slot serves 512 consecutive paths with 1 shard read and 0 memo evictions (I8)", async () => {
    const opts: LargeManifestOptions = { subjects: 3, runsPerSession: 42, datasetId: "nm000501" };
    const text = largeManifestText(opts);
    const parsed = JSON.parse(text) as VersionManifest;
    const paths = Object.keys(parsed.files);
    expect(paths.length).toBeGreaterThanOrEqual(1000);

    const cache = new DrainingCache();
    const memo = new ManifestAnswerMemo();
    const etag = '"slot-test-etag"';

    const built = await buildManifestPathIndex({
      cache,
      origin: ORIGIN,
      datasetId: "nm000501",
      version: "v1.0.3",
      etag,
      readEdgeCopy: async () => ({ etag, body: textStream(text) }),
      memo,
    });
    expect(built).toBe("built");

    // Seed unrelated memo entries so any memo eviction would be visible.
    for (let i = 0; i < 10; i++) {
      memo.set(`sentinel-${i}`, { i, payload: "keep-me" });
    }
    const memoEntriesBefore = memo.size;
    const memoBytesBefore = memo.byteSize;
    cache.matches = 0;
    resetManifestPathIndexState();

    // Walk all 512 paths of shard 0 consecutively.
    for (let i = 0; i < INDEX_SHARD_MAX_ENTRIES; i++) {
      const res = await lookupIndexedFile({
        cache,
        origin: ORIGIN,
        datasetId: "nm000501",
        version: "v1.0.3",
        etag,
        path: paths[i],
        memo,
      });
      expect(res.outcome).toBe("hit");
      expect(res.timing.reads).toBe(i === 0 ? 1 : 0);
    }

    // Exactly 1 Cache API read (shard-0) across all 512 consecutive paths, and 0 memo growth/evictions.
    expect(cache.matches).toBe(1);
    expect(memo.size).toBe(memoEntriesBefore);
    expect(memo.byteSize).toBe(memoBytesBefore);
    for (let i = 0; i < 10; i++) {
      expect(memo.get(`sentinel-${i}`)).toEqual({ i, payload: "keep-me" });
    }

    // Crossing into shard 1 does 1 read and swaps the 1-shard slot; remaining paths in shard 1 do 0 reads.
    const shard1First = await lookupIndexedFile({
      cache,
      origin: ORIGIN,
      datasetId: "nm000501",
      version: "v1.0.3",
      etag,
      path: paths[INDEX_SHARD_MAX_ENTRIES],
      memo,
    });
    expect(shard1First.outcome).toBe("hit");
    expect(shard1First.timing.reads).toBe(1);

    const shard1Second = await lookupIndexedFile({
      cache,
      origin: ORIGIN,
      datasetId: "nm000501",
      version: "v1.0.3",
      etag,
      path: paths[INDEX_SHARD_MAX_ENTRIES + 1],
      memo,
    });
    expect(shard1Second.outcome).toBe("hit");
    expect(shard1Second.timing.reads).toBe(0);
    expect(cache.matches).toBe(2);
    expect(memo.size).toBe(memoEntriesBefore);
  });

  test("pure helper edge cases: shardFor, lookupInPairs, writesBackAsItself, ManifestIndexBuilder", () => {
    expect(shardFor([], "a")).toBe(-1);
    expect(shardFor(["b", "e", "m"], "a")).toBe(-1);
    expect(shardFor(["b", "e", "m"], "b")).toBe(0);
    expect(shardFor(["b", "e", "m"], "d")).toBe(0);
    expect(shardFor(["b", "e", "m"], "e")).toBe(1);
    expect(shardFor(["b", "e", "m"], "z")).toBe(2);

    const pairs = [
      ["a", { size: 1 }],
      ["c", { size: 2 }],
      ["z", { size: 3 }],
    ] as const;
    expect(lookupInPairs(pairs, "a")).toEqual({ size: 1 });
    expect(lookupInPairs(pairs, "b")).toBeUndefined();
    expect(lookupInPairs(pairs, "z")).toEqual({ size: 3 });

    expect(writesBackAsItself({ a: 0, b: "ok", c: [true, false, null], d: undefined })).toBe(true);
    expect(writesBackAsItself(-0)).toBe(false);
    expect(writesBackAsItself(Number.POSITIVE_INFINITY)).toBe(false);
    expect(writesBackAsItself(Number.NEGATIVE_INFINITY)).toBe(false);
    expect(writesBackAsItself(Number.NaN)).toBe(false);
    expect(writesBackAsItself([undefined])).toBe(false);

    // A builder without an explicit "object" container kind refuses safely.
    const builder = new ManifestIndexBuilder();
    builder.reset();
    expect(builder.refused).not.toBeNull();
  });

  test(
    "index build peak live heap stays <= 8 MiB and <= +2 MiB over plain scan on 63.1 MB manifest (I8)",
    async () => {
      const large: LargeManifestOptions = { subjects: 374, runsPerSession: 50 };
      const plain = await measureScan({
        manifest: large,
        query: {
          kind: "resolve",
          path: "sub-200/ses-01/emg/sub-200_ses-01_task-emg2pose_run-25_recording-left_emg.json",
        },
        every: 5000,
      });

      // Measure buildManifestPathIndex in a fresh Bun subprocess (matching
      // helpers/manifest-memory-probe.ts without modifying Card 3's scope).
      const probeScript = `
        import { heapStats } from "bun:jsc";
        import { buildManifestPathIndex } from ${JSON.stringify(join(import.meta.dir, "../src/services/manifest-path-index.ts"))};
        import { DrainingCache } from ${JSON.stringify(join(import.meta.dir, "./helpers/cache.ts"))};
        import { largeManifestStream } from ${JSON.stringify(join(import.meta.dir, "./helpers/large-manifest.ts"))};

        function liveBytes() {
          Bun.gc(true);
          const h = heapStats();
          return h.heapSize + h.extraMemorySize;
        }

        const opts = ${JSON.stringify(large)};
        const cache = new DrainingCache({ keepBodies: false });
        const samples = [];
        const baseline = liveBytes();
        let shardCount = 0;
        const origPut = cache.put.bind(cache);
        cache.put = async (req, res) => {
          const url = req instanceof Request ? req.url : String(req);
          if (url.includes("/shard-") && ++shardCount % 10 === 0) {
            samples.push(liveBytes() - baseline);
          }
          return origPut(req, res);
        };
        const outcome = await buildManifestPathIndex({
          cache,
          origin: "https://data.nemar.org",
          datasetId: "nm000281",
          version: "v1.0.3",
          etag: '"mem-probe"',
          readEdgeCopy: async () => ({ etag: '"mem-probe"', body: largeManifestStream(opts) }),
        });
        samples.push(liveBytes() - baseline);
        console.log(JSON.stringify({ outcome, shardCount, samples }));
      `;

      const child = Bun.spawn([process.execPath, "-e", probeScript], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exitCode, stderr).toBe(0);
      const probe = JSON.parse(stdout.trim().split("\n").pop() ?? "") as {
        outcome: string;
        shardCount: number;
        samples: number[];
      };

      expect(probe.outcome).toBe("built");
      expect(probe.shardCount).toBe(293);
      expect(probe.samples.length).toBeGreaterThanOrEqual(25);
      expect(plain.samples.length).toBeGreaterThanOrEqual(25);

      const plainPeak = Math.max(...plain.samples);
      const buildPeak = Math.max(...probe.samples);
      const flatBound = 8 * 1024 * 1024;
      const deltaBound = 2 * 1024 * 1024;

      expect(buildPeak).toBeLessThanOrEqual(flatBound);
      expect(buildPeak - plainPeak).toBeLessThanOrEqual(deltaBound);
    },
    LARGE_MANIFEST_TEST_TIMEOUT_MS,
  );
});

describe("cache match throwing degrades cleanly to broken or active build state", () => {
  test("throwing cache.match returns broken on lookup and true on hasActiveBuildState", async () => {
    const throwingCache: PathIndexCache = {
      async match() {
        throw new Error("cache unavailable");
      },
      async put() {
        throw new Error("cache unavailable");
      },
    };
    const lookup = await lookupIndexedFile({
      cache: throwingCache,
      origin: ORIGIN,
      datasetId: DATASET,
      version: VERSION,
      etag: ETAG,
      path: "participants.tsv",
    });
    expect(lookup.outcome).toBe("broken");
    expect(lookup.timing.reads).toBe(1);

    const active = await hasActiveBuildState(
      throwingCache,
      manifestIndexBuildStateKey(ORIGIN, DATASET, VERSION, ETAG),
    );
    expect(active).toBe(true);
  });

  test("parseStoredIndexHeader and parseStoredShard reject invalid shapes", () => {
    const valid: StoredIndexHeader = {
      format: INDEX_FORMAT,
      etag: ETAG,
      entries: 1,
      header: {
        dataset_id: DATASET,
        version: "1.1.1",
        doi: null,
        concept_doi: null,
        created: "2026-01-01T00:00:00Z",
      },
      firsts: ["a"],
    };
    expect(parseStoredIndexHeader(JSON.stringify(valid), ETAG)).toEqual(valid);
    expect(parseStoredIndexHeader(JSON.stringify({ ...valid, refused: false }))).toBeNull();
    expect(
      parseStoredIndexHeader(JSON.stringify({ format: "v1", etag: ETAG, refused: true })),
    ).toBeNull();
    expect(parseStoredShard(JSON.stringify([["a", { size: 1 }]]))).toEqual([["a", { size: 1 }]]);
    expect(parseStoredShard(JSON.stringify([["a", { size: 1 }, "extra"]]))).toBeNull();
  });
});
