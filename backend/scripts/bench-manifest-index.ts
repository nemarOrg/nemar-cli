/**
 * Receipts for the data-file path index decision (#2635): what a file request
 * on data.nemar.org costs today under Bun, and what a sharded path index would
 * cost instead. Every number it prints is MEASURED on the machine that runs it;
 * the ADR labels the conversions it makes from them as computed.
 *
 * Not a `bun:test` file on purpose, like `bench-git-file-cache.ts`: it prints
 * a report, its wall-clock numbers depend on the machine, and nothing here
 * gates CI. The shard builder below is a prototype for measurement only; the
 * module that ships is step S3's, proven against `ResolvePathQuery` there.
 *
 * Run with:
 *   bun run backend/scripts/bench-manifest-index.ts
 *   bun run backend/scripts/bench-manifest-index.ts --runs=9 --requests=2000
 *   bun run backend/scripts/bench-manifest-index.ts --manifests=<dir> --weights=<file>
 *
 * `--manifests` names a directory of downloaded version manifests named
 * `<dataset>-<version>.json`; `--weights` a file of `<dataset> <requests>`
 * lines (the sampled request counts). Both are optional; without them the
 * real-manifest section is skipped.
 *
 * Sections:
 *  1. The scan a file request runs today (`ResolvePathQuery` over a stream),
 *     for the committed nm000132 fixture and the generated 149,979-entry
 *     manifest in nm000281's shape.
 *  2. The index: building contiguous shards in one scan, the shard count, the
 *     header size, and one lookup (parse one shard, binary search) at four
 *     shard sizes, checked against `JSON.parse`'s entries.
 *  3. Real manifests (optional): size, entries, whether keys strictly ascend,
 *     scan time, shard count, and the request-weighted shares.
 *  4. The floor: CPU per file request on an answer-memo hit through the real
 *     `dataRoutes` app (real D1 schema on bun:sqlite, an S3 stand-in in a
 *     child process so its CPU is not counted), and the SigV4 HEAD signing
 *     and presign on their own.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AwsClient } from "aws4fetch";
import { Hono } from "hono";
import { dataRoutes } from "../src/routes/data";
import { ResolvePathQuery } from "../src/services/manifest-queries";
import { type FilesVisitor, scanManifestStream } from "../src/services/manifest-scan";
import { resetManifestAnswerMemo } from "../src/services/manifest-source";
import { generatePresignedGetUrl } from "../src/services/s3";
import type { Bindings, Variables } from "../src/types/bindings";
import { DrainingCache } from "../test/helpers/cache";
import { freshDb, realD1 } from "../test/helpers/d1";
import { largeManifestEntryCount, largeManifestText } from "../test/helpers/large-manifest";
import { startS3ManifestStandin } from "../test/helpers/s3-manifest-standin";

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
  }),
);
const RUNS = Number(args.get("runs") ?? 7);
const REQUESTS = Number(args.get("requests") ?? 1000);
const LOOKUPS = Number(args.get("lookups") ?? 2000);
const SHARD_MAX_BYTES = 256 * 1024;
const SHARD_SIZES = [128, 256, 512, 1024];
const CHOSEN_SHARD_ENTRIES = 512;

const FIXTURE_PATH = join(import.meta.dir, "../test/fixtures/manifest-nm000132-v1.1.1.json");
const LARGE_OPTS = { subjects: 374, runsPerSession: 50, datasetId: "nm000281" };

// ---- helpers ---------------------------------------------------------------

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

function ms(x: number): string {
  return `${x.toFixed(3)} ms`;
}

/** The body as S3 would deliver it: 64 KiB chunks. */
function chunked(bytes: Uint8Array, size = 64 * 1024): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + size));
      offset += size;
    },
  });
}

async function scanMs(bytes: Uint8Array, visitor: FilesVisitor): Promise<number> {
  const t0 = performance.now();
  const result = await scanManifestStream(chunked(bytes), visitor);
  const dt = performance.now() - t0;
  if (result.kind !== "ok") throw new Error(`scan did not accept the manifest: ${result.kind}`);
  return dt;
}

/** Median of `RUNS` timed scans after two untimed warm-up scans. */
async function medianScanMs(bytes: Uint8Array, makeVisitor: () => FilesVisitor): Promise<number> {
  for (let i = 0; i < 2; i++) await scanMs(bytes, makeVisitor());
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) times.push(await scanMs(bytes, makeVisitor()));
  return median(times);
}

// ---- the index prototype ---------------------------------------------------

/**
 * Cuts the entries, in document order, into contiguous shards of at most
 * `maxEntries` entries or `maxBytes` bytes of JSON, whichever comes first,
 * each a JSON array of `[path, entry]` pairs. Refuses (and stops building)
 * on a second `files` member, a key not strictly greater than the one before
 * (UTF-16 code-unit order, JavaScript's `<`), or an entry that is not a JSON
 * object. Shards are kept here only to measure them; the real builder puts
 * each one as it fills and keeps none.
 */
class ShardBuilder implements FilesVisitor {
  readonly shards: string[] = [];
  readonly firsts: string[] = [];
  refused: string | null = null;
  entries = 0;
  private parts: string[] = [];
  private bytes = 2;
  private previous: string | null = null;
  private resets = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
  ) {}

  reset(): void {
    this.resets++;
    if (this.resets > 1) this.refused ??= "a second files member";
  }

  key(path: string): boolean {
    if (this.refused !== null) return false;
    if (this.previous !== null && !(this.previous < path)) {
      this.refused = "keys not strictly ascending";
      return false;
    }
    this.previous = path;
    return true;
  }

  value(path: string, value: unknown): void {
    if (this.refused !== null) return;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      this.refused = "an entry that is not an object";
      return;
    }
    const pair = JSON.stringify([path, value]);
    const pairBytes = Buffer.byteLength(pair);
    if (
      this.parts.length > 0 &&
      (this.parts.length >= this.maxEntries || this.bytes + pairBytes + 1 > this.maxBytes)
    ) {
      this.cut();
    }
    if (this.parts.length === 0) this.firsts.push(path);
    this.parts.push(pair);
    this.bytes += pairBytes + 1;
    this.entries++;
  }

  finish(): void {
    if (this.parts.length > 0) this.cut();
  }

  private cut(): void {
    this.shards.push(`[${this.parts.join(",")}]`);
    this.parts = [];
    this.bytes = 2;
  }
}

/** Only checks what the builder checks, building nothing. */
class OrderCheck implements FilesVisitor {
  refused: string | null = null;
  entries = 0;
  private previous: string | null = null;
  private resets = 0;

  reset(): void {
    this.resets++;
    if (this.resets > 1) this.refused ??= "a second files member";
  }

  key(path: string): boolean {
    this.entries++;
    if (this.refused === null && this.previous !== null && !(this.previous < path)) {
      this.refused = "keys not strictly ascending";
    }
    this.previous = path;
    return this.refused === null;
  }

  value(_path: string, value: unknown): void {
    if (this.refused !== null) return;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      this.refused = "an entry that is not an object";
    }
  }
}

/** The last shard whose first path is at or before `path`, or -1. */
function shardFor(firsts: string[], path: string): number {
  let lo = 0;
  let hi = firsts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (firsts[mid] <= path) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Parse one shard and find `path` by exact string match (never a property lookup). */
function lookupInShard(shardJson: string, path: string): unknown {
  const pairs = JSON.parse(shardJson) as [string, unknown][];
  let lo = 0;
  let hi = pairs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const key = pairs[mid][0];
    if (key === path) return pairs[mid][1];
    if (key < path) lo = mid + 1;
    else hi = mid - 1;
  }
  return undefined;
}

function headerJson(builder: ShardBuilder): string {
  return JSON.stringify({
    format: "v1",
    etag: '"0123456789abcdef0123456789abcdef-12"',
    entries: builder.entries,
    header: {
      dataset_id: "nm000281",
      version: "1.0.3",
      doi: "10.82901/nemar.nm000281.v1.0.3",
      concept_doi: "10.82901/nemar.nm000281",
      created: "2026-08-31T00:21:32.972Z",
    },
    firsts: builder.firsts,
  });
}

/** A deterministic sample of `n` paths. */
function samplePaths(paths: string[], n: number): string[] {
  const out: string[] = [];
  let x = 2635;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out.push(paths[x % paths.length]);
  }
  return out;
}

// ---- the S3 stand-in, run as a child process -------------------------------

if (args.get("standin") === "true") {
  const s3 = startS3ManifestStandin();
  s3.put("/nm000132/version/v1.1.1.json", readFileSync(FIXTURE_PATH));
  const key = args.get("annex-key") ?? "";
  const size = Number(args.get("annex-size") ?? 0);
  s3.put(`/nm000132/objects/${key}`, new Uint8Array(size));
  console.log(JSON.stringify({ url: s3.url }));
  await Bun.stdin.text();
  s3.stop();
  process.exit(0);
}

async function startStandinProcess(
  annexKey: string,
  annexSize: number,
): Promise<{ url: string; stop: () => void }> {
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      import.meta.path,
      "--standin",
      `--annex-key=${annexKey}`,
      `--annex-size=${annexSize}`,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  );
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { done, value } = await reader.read();
    if (done) throw new Error("the S3 stand-in exited before printing its URL");
    text += decoder.decode(value, { stream: true });
  }
  reader.releaseLock();
  const { url } = JSON.parse(text.slice(0, text.indexOf("\n"))) as { url: string };
  return {
    url,
    stop: () => {
      child.stdin.end();
    },
  };
}

// ---- 1. the scan -----------------------------------------------------------

const fixtureBytes = readFileSync(FIXTURE_PATH);
const fixture = JSON.parse(fixtureBytes.toString("utf8")) as {
  files: Record<string, { key: string; size: number; checksum: string }>;
};
const fixturePaths = Object.keys(fixture.files);
const largeText = largeManifestText(LARGE_OPTS);
const largeBytes = new TextEncoder().encode(largeText);
const largeFiles = (JSON.parse(largeText) as { files: Record<string, unknown> }).files;
const largePaths = Object.keys(largeFiles);
const deepLarge = largePaths[largePaths.length >> 1];
const deepFixture = fixturePaths[fixturePaths.length >> 1];

console.log("# 1. The scan a file request runs today (ResolvePathQuery, 64 KiB chunks)");
console.log(`runs per measurement: ${RUNS} (median), after 2 warm-up runs`);
const fixtureScan = await medianScanMs(fixtureBytes, () => new ResolvePathQuery(deepFixture));
console.log(
  `nm000132 fixture: ${fixtureBytes.length} bytes, ${fixturePaths.length} entries, scan ${ms(fixtureScan)}`,
);
const largeScan = await medianScanMs(largeBytes, () => new ResolvePathQuery(deepLarge));
console.log(
  `generated manifest: ${largeBytes.length} bytes, ${largeManifestEntryCount(LARGE_OPTS)} entries, scan ${ms(largeScan)}`,
);

// ---- 2. the index ----------------------------------------------------------

console.log("\n# 2. The index over the generated manifest (shards cut at N entries or 256 KiB)");
console.log(
  "entries/shard | shards | largest shard B | header B | build scan | header parse | lookup p50 | lookup p99",
);
const lookups = samplePaths(largePaths, LOOKUPS);
let chosenBuildMs = 0;
for (const maxEntries of SHARD_SIZES) {
  let builder = new ShardBuilder(maxEntries, SHARD_MAX_BYTES);
  const buildTimes: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    builder = new ShardBuilder(maxEntries, SHARD_MAX_BYTES);
    buildTimes.push(await scanMs(largeBytes, builder));
    builder.finish();
  }
  if (builder.refused !== null)
    throw new Error(`the generated manifest was refused: ${builder.refused}`);
  const buildMs = median(buildTimes);
  if (maxEntries === CHOSEN_SHARD_ENTRIES) chosenBuildMs = buildMs;
  const header = headerJson(builder);
  const headerTimes: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    JSON.parse(header);
    headerTimes.push(performance.now() - t0);
  }
  // Warm the lookup path, then time each lookup on its own.
  for (const path of lookups.slice(0, 200)) {
    lookupInShard(builder.shards[shardFor(builder.firsts, path)], path);
  }
  const lookupTimes: number[] = [];
  for (const path of lookups) {
    const t0 = performance.now();
    const index = shardFor(builder.firsts, path);
    const entry = lookupInShard(builder.shards[index], path);
    lookupTimes.push(performance.now() - t0);
    if (JSON.stringify(entry) !== JSON.stringify(largeFiles[path])) {
      throw new Error(`lookup of ${path} does not equal JSON.parse's entry`);
    }
  }
  const largest = Math.max(...builder.shards.map((s) => Buffer.byteLength(s)));
  console.log(
    `${maxEntries} | ${builder.shards.length} | ${largest} | ${Buffer.byteLength(header)} | ${ms(buildMs)} | ${ms(median(headerTimes))} | ${ms(median(lookupTimes))} | ${ms(quantile(lookupTimes, 0.99))}`,
  );
}
console.log(
  `every lookup (${LOOKUPS} sampled paths per size) equals JSON.parse's entry; build at ${CHOSEN_SHARD_ENTRIES} costs ${(chosenBuildMs / largeScan).toFixed(2)}x the plain scan`,
);

// ---- 3. real manifests -----------------------------------------------------

const manifestDir = args.get("manifests");
const weightsFile = args.get("weights");
if (manifestDir && weightsFile) {
  console.log("\n# 3. Real manifests (latest versions), weighted by sampled requests");
  const weights = new Map<string, number>();
  for (const line of readFileSync(weightsFile, "utf8").split("\n")) {
    const [id, count] = line.trim().split(/\s+/);
    if (id && count) weights.set(id, Number(count));
  }
  console.log("dataset | version | bytes | entries | order | scan | shards@512");
  let total = 0;
  let ascendingWeight = 0;
  let weightedScan = 0;
  let largestShards = 0;
  for (const name of readdirSync(manifestDir).sort()) {
    const match = /^([a-z]{2}\d{6})-(v[^/]+)\.json$/.exec(name);
    if (!match) continue;
    const [, id, version] = match;
    const weight = weights.get(id);
    if (weight === undefined) continue;
    const bytes = readFileSync(join(manifestDir, name));
    const parsed = JSON.parse(bytes.toString("utf8")) as { files?: unknown };
    const check = new OrderCheck();
    const result = await scanManifestStream(chunked(bytes), check);
    if (result.kind !== "ok") throw new Error(`${name} did not scan: ${result.kind}`);
    const verdict = Array.isArray(parsed.files)
      ? "refused: files is an array"
      : check.refused === null
        ? "ascending"
        : `refused: ${check.refused}`;
    const anyPath = Object.keys(parsed.files as object)[0] ?? "";
    const scan = await medianScanMs(bytes, () => new ResolvePathQuery(anyPath));
    const builder = new ShardBuilder(CHOSEN_SHARD_ENTRIES, SHARD_MAX_BYTES);
    await scanManifestStream(chunked(bytes), builder);
    builder.finish();
    largestShards = Math.max(largestShards, builder.shards.length);
    total += weight;
    if (verdict === "ascending") ascendingWeight += weight;
    weightedScan += weight * scan;
    console.log(
      `${id} | ${version} | ${bytes.length} | ${check.entries} | ${verdict} | ${ms(scan)} | ${builder.refused === null ? builder.shards.length : "-"}`,
    );
  }
  console.log(
    `request-weighted: ${((100 * ascendingWeight) / total).toFixed(1)}% of ${total} sampled requests read a manifest whose keys strictly ascend; mean scan per request ${ms(weightedScan / total)} (Bun); most shards for one manifest ${largestShards}`,
  );
}

// ---- 4. the floor ----------------------------------------------------------

console.log("\n# 4. The floor: a GET for an annexed file through dataRoutes (302)");
const annexPath =
  fixturePaths.find((p) => p.startsWith("sub-") && !fixture.files[p].key.startsWith("git:")) ?? "";
const annex = fixture.files[annexPath];
const standin = await startStandinProcess(annex.key, annex.size);

const db = freshDb();
db.prepare(
  `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
   VALUES ('nm000132', 'nm000132', 1, 'active', 'public', 0)`,
).run();
for (const [version, createdAt] of [
  ["1.0.0", "2026-03-14 12:20:43"],
  ["1.1.1", "2026-04-04 06:05:15"],
]) {
  db.prepare(
    `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
     VALUES ('nm000132', ?, ?, 'ezid', ?)`,
  ).run(version, `10.5072/FK2nm000132${version}`, createdAt);
}
const env = {
  DB: realD1(db),
  ENVIRONMENT: "test",
  DATA_BASE_URL: "https://data.nemar.org",
  S3_ENDPOINT_URL: standin.url,
  S3_BUCKET: "nemar",
  AWS_REGION: "us-east-2",
  AWS_ACCESS_KEY_ID: "AKIATEST",
  AWS_SECRET_ACCESS_KEY: "secret",
} as Bindings;
const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
app.route("/", dataRoutes);
const cache = new DrainingCache();
(globalThis as { caches?: unknown }).caches = { default: cache };

const encodedPath = annexPath.split("/").map(encodeURIComponent).join("/");

async function measureRequests(label: string, version: string, forgetMemo: boolean): Promise<void> {
  const url = `https://data.nemar.org/nm000132/${version}/${encodedPath}`;
  for (let i = 0; i < 20; i++) {
    if (forgetMemo) resetManifestAnswerMemo();
    await app.request(url, {}, env);
  }
  const descs = new Map<string, number>();
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  for (let i = 0; i < REQUESTS; i++) {
    if (forgetMemo) resetManifestAnswerMemo();
    const res = await app.request(url, {}, env);
    if (res.status !== 302) throw new Error(`${label}: expected 302, got ${res.status}`);
    const desc = /manifest;dur=[\d.]+;desc="(\w+)"/.exec(res.headers.get("Server-Timing") ?? "");
    const d = desc?.[1] ?? "none";
    descs.set(d, (descs.get(d) ?? 0) + 1);
  }
  const wall = (performance.now() - t0) / REQUESTS;
  const cpu = process.cpuUsage(cpu0);
  const cpuPer = (cpu.user + cpu.system) / 1000 / REQUESTS;
  console.log(
    `${label}: CPU ${ms(cpuPer)} per request, wall ${ms(wall)}, manifest desc ${JSON.stringify(Object.fromEntries(descs))}, ${REQUESTS} requests`,
  );
}

await measureRequests("memo hit, explicit version v1.1.1", "v1.1.1", false);
await measureRequests("memo hit, version latest (one more D1 query)", "latest", false);
await measureRequests("scan of the 341 KB fixture each request (memo cleared)", "v1.1.1", true);
standin.stop();

const options = {
  bucket: "nemar",
  region: "us-east-2",
  accessKeyId: "AKIATEST",
  secretAccessKey: "secret",
};
const client = new AwsClient({ ...options, service: "s3" });
const objectUrl = `https://nemar.s3.us-east-2.amazonaws.com/nm000132/objects/${annex.key}`;
for (let i = 0; i < 50; i++) await client.sign(objectUrl, { method: "HEAD" });
let t0 = performance.now();
for (let i = 0; i < REQUESTS; i++) await client.sign(objectUrl, { method: "HEAD" });
console.log(`SigV4 signing of the HEAD alone: ${ms((performance.now() - t0) / REQUESTS)}`);
for (let i = 0; i < 50; i++) {
  await generatePresignedGetUrl(options, `nm000132/objects/${annex.key}`, 3600, "attachment");
}
t0 = performance.now();
for (let i = 0; i < REQUESTS; i++) {
  await generatePresignedGetUrl(options, `nm000132/objects/${annex.key}`, 3600, "attachment");
}
console.log(`presigning the redirect alone: ${ms((performance.now() - t0) / REQUESTS)}`);

// ---- 5. the scan under local workerd (optional) ----------------------------

/**
 * The same scan inside workerd, through Miniflare (a devDependency), because
 * Bun is not the runtime that is billed. Each round times one dispatch that
 * scans the body 21 times and one that scans it once; the difference over 20
 * is one scan in a warm isolate, without the dispatch and body transfer. The
 * worker is bundled from an in-memory entry, so nothing is written to disk.
 */
if (args.get("workerd") === "true") {
  console.log("\n# 5. The scan under local workerd (Miniflare, warm isolate)");
  const { Miniflare } = await import("miniflare");
  const services = join(import.meta.dir, "../src/services");
  const entry = `
    import { ResolvePathQuery } from ${JSON.stringify(join(services, "manifest-queries.ts"))};
    import { scanManifestStream } from ${JSON.stringify(join(services, "manifest-scan.ts"))};
    function chunked(bytes, size = 65536) {
      let offset = 0;
      return new ReadableStream({
        pull(controller) {
          if (offset >= bytes.length) { controller.close(); return; }
          controller.enqueue(bytes.subarray(offset, offset + size));
          offset += size;
        },
      });
    }
    export default {
      async fetch(req) {
        const url = new URL(req.url);
        const n = Number(url.searchParams.get("n"));
        const path = url.searchParams.get("path");
        const bytes = new Uint8Array(await req.arrayBuffer());
        let kind = "";
        for (let i = 0; i < n; i++) {
          kind = (await scanManifestStream(chunked(bytes), new ResolvePathQuery(path))).kind;
        }
        return new Response(kind);
      },
    };`;
  const built = await Bun.build({
    entrypoints: ["bench-scan-worker"],
    target: "browser",
    format: "esm",
    plugins: [
      {
        name: "bench-scan-worker",
        setup(build) {
          build.onResolve({ filter: /^bench-scan-worker$/ }, (a) => ({
            path: a.path,
            namespace: "bench",
          }));
          build.onLoad({ filter: /.*/, namespace: "bench" }, () => ({
            contents: entry,
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new Error(`bundling the scan worker failed: ${built.logs.join("\n")}`);
  const mf = new Miniflare({
    modules: true,
    script: await built.outputs[0].text(),
    compatibilityDate: "2024-12-01",
  });
  const workerdScanMs = async (bytes: Uint8Array, path: string): Promise<number> => {
    const dispatch = async (n: number): Promise<number> => {
      const start = performance.now();
      const res = await mf.dispatchFetch(`http://bench/?n=${n}&path=${encodeURIComponent(path)}`, {
        method: "POST",
        body: bytes,
      });
      const kind = await res.text();
      if (kind !== "ok") throw new Error(`workerd scan answered ${kind}`);
      return performance.now() - start;
    };
    await dispatch(3);
    const per: number[] = [];
    for (let round = 0; round < 5; round++) {
      const one = await dispatch(1);
      per.push(((await dispatch(21)) - one) / 20);
    }
    return median(per);
  };
  const targets: [string, Uint8Array, string][] = [
    ["nm000132 fixture", fixtureBytes, deepFixture],
    ["generated manifest", largeBytes, deepLarge],
  ];
  if (manifestDir) {
    for (const name of (args.get("workerd-manifests") ?? "").split(",").filter(Boolean)) {
      const bytes = readFileSync(join(manifestDir, name));
      const paths = Object.keys((JSON.parse(bytes.toString("utf8")) as { files: object }).files);
      targets.push([name, bytes, paths[paths.length >> 1]]);
    }
  }
  for (const [label, bytes, path] of targets) {
    console.log(`${label}: ${bytes.length} bytes, scan ${ms(await workerdScanMs(bytes, path))}`);
  }
  await mf.dispose();
}
