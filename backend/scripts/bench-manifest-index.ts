/**
 * Receipts for ADR 0150 (#2635): what a file request on data.nemar.org costs
 * today, and what a sharded path index would cost instead. Every number it
 * prints is MEASURED on the machine that runs it; the ADR labels what it
 * computes from them.
 *
 * Not a `bun:test` file on purpose, like `bench-git-file-cache.ts`: it prints
 * a report, its numbers depend on the machine, and nothing here gates CI. The
 * shard builder below is a prototype for measurement only; the module that
 * ships is the index phase's, proven against `ResolvePathQuery` there.
 *
 * Run with (from the repository root):
 *   bun run backend/scripts/bench-manifest-index.ts
 *       sections 1, 2 and 4
 *   bun run backend/scripts/bench-manifest-index.ts --manifests=<dir> --weights=<file>
 *       adds section 3
 *   bun run backend/scripts/bench-manifest-index.ts --workerd
 *       adds section 5; with --manifests=<dir> --workerd-manifests=<a.json,b.json>
 *       it also scans and builds those manifests under workerd
 * Other flags: --runs=N (default 7), --requests=N (default 1000),
 * --lookups=N (default 2000).
 *
 * `--manifests` names a directory of version manifests named
 * `<dataset>-<version>.json`; `--weights` a file of `<dataset> <requests>`
 * lines (sampled request counts).
 *
 * Sections:
 *  1. CPU time of the scan a file request runs today (`ResolvePathQuery` over
 *     a stream) and of a build of the index from the same bytes, interleaved
 *     run by run, for the nm000132 fixture and the generated 149,979-entry
 *     manifest in nm000281's shape.
 *  2. The index at four shard sizes: shard count, sizes, header, and one
 *     lookup (parse one shard held as a string, binary search), each lookup
 *     compared strictly with `JSON.parse`'s entry; and the builder's refusals.
 *  3. Real manifests: size, entries, whether keys strictly ascend, scan CPU,
 *     shard count, and the request-weighted shares.
 *  4. The floor: CPU per file request on an answer-memo hit through the real
 *     `dataRoutes` app (the production D1 schema on bun:sqlite, an S3 stand-in
 *     in a child process so its CPU is not counted), and the SigV4 HEAD
 *     signing and the presign on their own.
 *  5. Under local workerd (Miniflare): the scan beside Bun's for the same
 *     bytes; Workers Cache API put, match and read of a 512-entry shard and of
 *     a per-path entry; and a build that stores its shards with real puts.
 *     Wall time per operation, and the workerd process's CPU time per
 *     operation (which also counts the local cache's own storage work, and
 *     comes from `ps`, whose CPU time has a 10 ms resolution per reading).
 */

import { execFileSync } from "node:child_process";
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

/** CPU milliseconds (user and system) this process spends in `fn`. */
async function cpuMs(fn: () => Promise<unknown>): Promise<number> {
  const start = process.cpuUsage();
  await fn();
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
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

async function scanOk(bytes: Uint8Array, visitor: FilesVisitor): Promise<void> {
  const result = await scanManifestStream(chunked(bytes), visitor);
  if (result.kind !== "ok") throw new Error(`scan did not accept the manifest: ${result.kind}`);
}

// ---- the index prototype ---------------------------------------------------
//
// Self-contained on purpose: section 5 ships these to workerd as source text
// (`toString()`), so they may use nothing but the language and each other.

/**
 * Cuts the entries, in document order, into contiguous shards of at most
 * `maxEntries` entries or `maxBytes` bytes of UTF-8 JSON, whichever comes
 * first, each a JSON array of `[path, entry]` pairs, handed to `onShard` as a
 * string as soon as it is cut; nothing is kept but the first paths. Refuses
 * (and stops building) on a second `files` member, a key not strictly greater
 * than the one before (UTF-16 code-unit order, JavaScript's `<`), an entry
 * that is not a JSON object, an entry larger than a shard, or a number
 * `JSON.stringify` cannot write back as the same value (an infinity from
 * `1e999`, or negative zero). The real
 * builder also refuses an array `files`, which the scanner must report.
 */
class ShardBuilder {
  firsts: string[] = [];
  refused: string | null = null;
  entries = 0;
  shards = 0;
  largest = 0;
  parts: string[] = [];
  bytes = 2;
  previous: string | null = null;
  resets = 0;
  maxEntries: number;
  maxBytes: number;
  onShard: (json: string, bytes: number) => void;

  constructor(
    maxEntries: number,
    maxBytes: number,
    onShard: (json: string, bytes: number) => void = () => {},
  ) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.onShard = onShard;
  }

  reset(): void {
    this.resets++;
    if (this.resets > 1 && this.refused === null) this.refused = "a second files member";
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
    if (this.lossy(value)) {
      this.refused = "a number JSON cannot write back (an infinity or negative zero)";
      return;
    }
    const pair = JSON.stringify([path, value]);
    // UTF-8 length: the string's length when it is ASCII, which paths are.
    const pairBytes = /[\u0080-\uffff]/.test(pair)
      ? new TextEncoder().encode(pair).length
      : pair.length;
    if (pairBytes + 2 > this.maxBytes) {
      this.refused = "an entry larger than a shard";
      return;
    }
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

  /** Does `value` hold a number `JSON.stringify` would not write back as itself? */
  lossy(value: unknown): boolean {
    if (typeof value === "number") return !Number.isFinite(value) || Object.is(value, -0);
    if (value === null || typeof value !== "object") return false;
    for (const member of Object.values(value)) {
      if (this.lossy(member)) return true;
    }
    return false;
  }

  cut(): void {
    const json = `[${this.parts.join(",")}]`;
    this.shards++;
    if (this.bytes > this.largest) this.largest = this.bytes;
    this.onShard(json, this.bytes);
    this.parts = [];
    this.bytes = 2;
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

// ---- 1. scan and build, interleaved ----------------------------------------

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

/**
 * Median CPU of a scan and of a build of the same bytes, measured in turn in
 * each run (after one untimed run of each), and the median of the per-run
 * ratios. The build's shards are dropped as they are cut, as the real
 * builder's are once stored.
 */
async function scanAndBuild(
  bytes: Uint8Array,
  path: string,
): Promise<{ scan: number; build: number; ratio: number }> {
  const scan = () => scanOk(bytes, new ResolvePathQuery(path));
  const build = async () => {
    const builder = new ShardBuilder(CHOSEN_SHARD_ENTRIES, SHARD_MAX_BYTES);
    await scanOk(bytes, builder);
    builder.finish();
    if (builder.refused !== null) throw new Error(`refused: ${builder.refused}`);
  };
  await scan();
  await build();
  const scans: number[] = [];
  const builds: number[] = [];
  const ratios: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const s = await cpuMs(scan);
    const b = await cpuMs(build);
    scans.push(s);
    builds.push(b);
    ratios.push(b / s);
  }
  return { scan: median(scans), build: median(builds), ratio: median(ratios) };
}

console.log("# 1. Scan and build CPU, interleaved (process CPU time, 64 KiB chunks)");
console.log(`runs: ${RUNS} of each, medians, after one untimed run of each`);
const fixtureCost = await scanAndBuild(fixtureBytes, deepFixture);
console.log(
  `nm000132 fixture: ${fixtureBytes.length} bytes, ${fixturePaths.length} entries: scan ${ms(fixtureCost.scan)}, build ${ms(fixtureCost.build)}, build/scan ${fixtureCost.ratio.toFixed(2)}`,
);
const largeCost = await scanAndBuild(largeBytes, deepLarge);
console.log(
  `generated manifest: ${largeBytes.length} bytes, ${largeManifestEntryCount(LARGE_OPTS)} entries: scan ${ms(largeCost.scan)}, build ${ms(largeCost.build)}, build/scan ${largeCost.ratio.toFixed(2)}`,
);

// ---- 2. the index ----------------------------------------------------------

console.log("\n# 2. The index over the generated manifest (shards cut at N entries or 256 KiB)");
console.log(
  "entries/shard | shards | largest shard B | header B | header parse | lookup p50 | lookup p99 | lookup mean CPU",
);
const lookups = samplePaths(largePaths, LOOKUPS);
let sampleShard = "";
for (const maxEntries of SHARD_SIZES) {
  const shards: string[] = [];
  const builder = new ShardBuilder(maxEntries, SHARD_MAX_BYTES, (json) => shards.push(json));
  await scanOk(largeBytes, builder);
  builder.finish();
  if (builder.refused !== null)
    throw new Error(`the generated manifest was refused: ${builder.refused}`);
  if (maxEntries === CHOSEN_SHARD_ENTRIES) sampleShard = shards[shards.length >> 1];
  const header = headerJson(builder);
  const headerTimes: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now();
    JSON.parse(header);
    headerTimes.push(performance.now() - t0);
  }
  for (const path of lookups.slice(0, 200)) {
    lookupInShard(shards[shardFor(builder.firsts, path)], path);
  }
  const lookupTimes: number[] = [];
  const lookupCpu = await cpuMs(async () => {
    for (const path of lookups) {
      const t0 = performance.now();
      lookupInShard(shards[shardFor(builder.firsts, path)], path);
      lookupTimes.push(performance.now() - t0);
    }
  });
  for (const path of lookups) {
    const entry = lookupInShard(shards[shardFor(builder.firsts, path)], path);
    if (!Bun.deepEquals(entry, largeFiles[path], true)) {
      throw new Error(`lookup of ${path} does not equal JSON.parse's entry`);
    }
  }
  console.log(
    `${maxEntries} | ${builder.shards} | ${builder.largest} | ${Buffer.byteLength(header)} | ${ms(median(headerTimes))} | ${ms(median(lookupTimes))} | ${ms(quantile(lookupTimes, 0.99))} | ${ms(lookupCpu / LOOKUPS)}`,
  );
}
console.log(
  `every lookup (${LOOKUPS} sampled paths per size) equals JSON.parse's entry under Bun.deepEquals(strict)`,
);
const refusals: [string, string][] = [
  ["size 1e999", '{"files":{"a":{"key":"k","size":1e999}}}'],
  ["size -0", '{"files":{"a":{"key":"k","size":-0}}}'],
  ["keys out of order", '{"files":{"b":{"size":1},"a":{"size":1}}}'],
  ["a repeated key", '{"files":{"a":{"size":1},"a":{"size":2}}}'],
  ["two files members", '{"files":{"a":{"size":1}},"files":{"b":{"size":1}}}'],
  ["a non-object entry", '{"files":{"a":7}}'],
  ["an entry over 256 KiB", `{"files":{"a":{"key":"${"x".repeat(SHARD_MAX_BYTES)}"}}}`],
];
for (const [label, text] of refusals) {
  const builder = new ShardBuilder(CHOSEN_SHARD_ENTRIES, SHARD_MAX_BYTES);
  await scanOk(new TextEncoder().encode(text), builder);
  console.log(`builder on ${label}: ${builder.refused ?? "NOT REFUSED"}`);
}

// ---- 3. real manifests -----------------------------------------------------

const manifestDir = args.get("manifests");
const weightsFile = args.get("weights");
if (manifestDir && weightsFile) {
  console.log("\n# 3. Real manifests, weighted by sampled requests");
  const weights = new Map<string, number>();
  for (const line of readFileSync(weightsFile, "utf8").split("\n")) {
    const [id, count] = line.trim().split(/\s+/);
    if (id && count) weights.set(id, Number(count));
  }
  console.log("dataset | version | bytes | entries | order | scan CPU | shards@512");
  let total = 0;
  let matched = 0;
  let ascendingWeight = 0;
  let weightedScan = 0;
  let largestShards = 0;
  for (const name of readdirSync(manifestDir).sort()) {
    const match = /^([a-z]{2}\d{6})-(v[^/]+)\.json$/.exec(name);
    if (!match) continue;
    const [, id, version] = match;
    const weight = weights.get(id);
    if (weight === undefined) continue;
    matched++;
    const bytes = readFileSync(join(manifestDir, name));
    const parsed = JSON.parse(bytes.toString("utf8")) as { files?: unknown };
    const check = new OrderCheck();
    await scanOk(bytes, check);
    const verdict = Array.isArray(parsed.files)
      ? "refused: files is an array"
      : check.refused === null
        ? "ascending"
        : `refused: ${check.refused}`;
    const anyPath = Object.keys(parsed.files as object)[0] ?? "";
    await scanOk(bytes, new ResolvePathQuery(anyPath));
    const scans: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      scans.push(await cpuMs(() => scanOk(bytes, new ResolvePathQuery(anyPath))));
    }
    const scan = median(scans);
    const builder = new ShardBuilder(CHOSEN_SHARD_ENTRIES, SHARD_MAX_BYTES);
    await scanOk(bytes, builder);
    builder.finish();
    largestShards = Math.max(largestShards, builder.shards);
    total += weight;
    if (verdict === "ascending" && builder.refused === null) ascendingWeight += weight;
    weightedScan += weight * scan;
    console.log(
      `${id} | ${version} | ${bytes.length} | ${check.entries} | ${verdict} | ${ms(scan)} | ${builder.refused === null ? builder.shards : `refused: ${builder.refused}`}`,
    );
  }
  console.log(
    `weights matched: ${matched} of ${weights.size} datasets; ${((100 * ascendingWeight) / total).toFixed(1)}% of ${total} sampled requests read a manifest the builder accepts; request-weighted scan CPU ${ms(weightedScan / total)}; most shards for one manifest ${largestShards}`,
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
const signCpu = await cpuMs(async () => {
  for (let i = 0; i < REQUESTS; i++) await client.sign(objectUrl, { method: "HEAD" });
});
console.log(`SigV4 signing of the HEAD alone: CPU ${ms(signCpu / REQUESTS)}`);
const presign = () =>
  generatePresignedGetUrl(options, `nm000132/objects/${annex.key}`, 3600, "attachment");
for (let i = 0; i < 50; i++) await presign();
const presignCpu = await cpuMs(async () => {
  for (let i = 0; i < REQUESTS; i++) await presign();
});
console.log(`presigning the redirect alone: CPU ${ms(presignCpu / REQUESTS)}`);

// ---- 5. under local workerd (optional) -------------------------------------

/** CPU milliseconds the workerd processes this one started have used so far. */
function workerdCpuMs(): number {
  const out = execFileSync("ps", ["-A", "-o", "ppid=,time=,comm="], { encoding: "utf8" });
  let total = 0;
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m || Number(m[1]) !== process.pid || !m[3].includes("workerd")) continue;
    let seconds = 0;
    for (const p of m[2].split(/[:-]/).map(Number)) seconds = seconds * 60 + p;
    total += seconds * 1000;
  }
  return total;
}

if (args.get("workerd") === "true") {
  console.log("\n# 5. Under local workerd (Miniflare, warm isolate)");
  console.log(
    "each figure: (wall or workerd CPU of a dispatch doing the operation K+1 times) minus (once), over K, median of rounds",
  );
  const { Miniflare } = await import("miniflare");
  const services = join(import.meta.dir, "../src/services");
  const entry = `
    import { ResolvePathQuery } from ${JSON.stringify(join(services, "manifest-queries.ts"))};
    import { scanManifestStream } from ${JSON.stringify(join(services, "manifest-scan.ts"))};
    const ShardBuilder = ${ShardBuilder.toString()};
    ${shardFor.toString()}
    ${lookupInShard.toString()}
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
    async function build(bytes, prefix) {
      const cache = caches.default;
      const queue = [];
      const inflight = new Set();
      let n = 0;
      const start = (json) => {
        const p = cache.put(new Request(prefix + "shard-" + n++ + ".json"), new Response(json, {
          headers: { "Content-Type": "application/json", "Cache-Control": "max-age=604800" },
        })).finally(() => inflight.delete(p));
        inflight.add(p);
      };
      const builder = new ShardBuilder(512, 262144, (json) => queue.push(json));
      const drain = async () => {
        while (queue.length > 0) {
          if (inflight.size >= 2) await Promise.race(inflight);
          start(queue.shift());
        }
      };
      const result = await scanManifestStream(chunked(bytes), builder, drain);
      builder.finish();
      await drain();
      await Promise.all(inflight);
      if (result.kind !== "ok" || builder.refused !== null) return "refused";
      await cache.put(new Request(prefix + "header.json"), new Response(JSON.stringify({ firsts: builder.firsts }), {
        headers: { "Content-Type": "application/json", "Cache-Control": "max-age=604800" },
      }));
      return "ok";
    }
    export default {
      async fetch(req) {
        const url = new URL(req.url);
        const op = url.searchParams.get("op");
        const n = Number(url.searchParams.get("n"));
        const path = url.searchParams.get("path") ?? "";
        const body = new Uint8Array(await req.arrayBuffer());
        const cache = caches.default;
        const key = new Request("https://bench.internal/" + url.searchParams.get("key"));
        const stored = () => new Response(body, {
          headers: { "Content-Type": "application/json", "Cache-Control": "max-age=604800" },
        });
        if (op === "scan") {
          for (let i = 0; i < n; i++) {
            const r = await scanManifestStream(chunked(body), new ResolvePathQuery(path));
            if (r.kind !== "ok") return new Response(r.kind);
          }
        } else if (op === "put") {
          for (let i = 0; i < n; i++) await cache.put(key, stored());
        } else if (op === "read" || op === "lookup") {
          await cache.put(key, stored());
          for (let i = 0; i < n; i++) {
            const hit = await cache.match(key);
            if (!hit) return new Response("miss");
            const text = await hit.text();
            if (op === "lookup" && lookupInShard(text, path) === undefined) return new Response("absent");
          }
        } else if (op === "build") {
          for (let i = 0; i < n; i++) {
            const r = await build(body, "https://bench.internal/index/" + crypto.randomUUID() + "/");
            if (r !== "ok") return new Response(r);
          }
        }
        return new Response("ok");
      },
    };`;
  const built = await Bun.build({
    entrypoints: ["bench-worker"],
    target: "browser",
    format: "esm",
    plugins: [
      {
        name: "bench-worker",
        setup(build) {
          build.onResolve({ filter: /^bench-worker$/ }, (a) => ({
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
  if (!built.success) throw new Error(`bundling the bench worker failed: ${built.logs.join("\n")}`);
  const mf = new Miniflare({
    modules: true,
    script: await built.outputs[0].text(),
    compatibilityDate: "2024-12-01",
  });
  let keyCounter = 0;
  /** Wall and workerd CPU per operation: (K+1 operations) minus (1), over K, median of rounds. */
  const perOp = async (
    op: string,
    body: Uint8Array,
    k: number,
    path = "",
    rounds = 5,
  ): Promise<{ wall: number; cpu: number }> => {
    const dispatch = async (n: number): Promise<{ wall: number; cpu: number }> => {
      const key = `k${keyCounter++}`;
      const cpu0 = workerdCpuMs();
      const t0 = performance.now();
      const res = await mf.dispatchFetch(
        `http://bench/?op=${op}&n=${n}&key=${key}&path=${encodeURIComponent(path)}`,
        { method: "POST", body },
      );
      const answer = await res.text();
      const wall = performance.now() - t0;
      if (answer !== "ok") throw new Error(`workerd ${op} answered ${answer}`);
      return { wall, cpu: workerdCpuMs() - cpu0 };
    };
    await dispatch(Math.min(k, 3));
    const walls: number[] = [];
    const cpus: number[] = [];
    for (let r = 0; r < rounds; r++) {
      const one = await dispatch(1);
      const many = await dispatch(k + 1);
      walls.push((many.wall - one.wall) / k);
      cpus.push((many.cpu - one.cpu) / k);
    }
    return { wall: median(walls), cpu: median(cpus) };
  };
  const show = (x: { wall: number; cpu: number }) => `wall ${ms(x.wall)}, workerd CPU ${ms(x.cpu)}`;

  const named: [string, Uint8Array][] = [];
  if (manifestDir) {
    for (const name of (args.get("workerd-manifests") ?? "").split(",").filter(Boolean)) {
      named.push([name, readFileSync(join(manifestDir, name))]);
    }
  }
  console.log("manifest | bytes | Bun scan CPU | workerd scan | workerd CPU / Bun CPU");
  for (const [label, bytes] of [
    ["nm000132 fixture", fixtureBytes] as [string, Uint8Array],
    ["generated manifest", largeBytes] as [string, Uint8Array],
    ...named,
  ]) {
    const paths = Object.keys(
      (JSON.parse(new TextDecoder().decode(bytes)) as { files: object }).files,
    );
    const path = paths[paths.length >> 1];
    const k = bytes.length > 20_000_000 ? 4 : bytes.length > 2_000_000 ? 20 : 100;
    await scanOk(bytes, new ResolvePathQuery(path));
    const bunScans: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      bunScans.push(await cpuMs(() => scanOk(bytes, new ResolvePathQuery(path))));
    }
    const bunScan = median(bunScans);
    const w = await perOp("scan", bytes, k, path);
    console.log(
      `${label} | ${bytes.length} | ${ms(bunScan)} | ${show(w)} | ${(w.cpu / bunScan).toFixed(2)}`,
    );
  }

  const shardBytes = new TextEncoder().encode(sampleShard);
  const shardPath = (JSON.parse(sampleShard) as [string, unknown][])[255][0];
  const small = new TextEncoder().encode(
    JSON.stringify({
      format: "v1",
      header: { dataset_id: "nm000281", version: "1.0.3", created: "2026-08-31T00:21:32.972Z" },
      entry: largeFiles[shardPath],
    }),
  );
  console.log(
    `Cache API, a 512-entry shard of ${shardBytes.length} bytes and a per-path entry of ${small.length} bytes:`,
  );
  console.log(`  put of the shard: ${show(await perOp("put", shardBytes, 100))}`);
  console.log(`  put of the per-path entry: ${show(await perOp("put", small, 200))}`);
  console.log(`  match and text() of the shard: ${show(await perOp("read", shardBytes, 200))}`);
  console.log(
    `  match, text(), parse and search of the shard: ${show(await perOp("lookup", shardBytes, 200, shardPath))}`,
  );
  console.log(`  match and text() of the per-path entry: ${show(await perOp("read", small, 400))}`);

  console.log("build with real puts (512 entries, two puts in flight, header last):");
  for (const [label, bytes] of [
    ["generated manifest", largeBytes] as [string, Uint8Array],
    ...named,
  ]) {
    const paths = Object.keys(
      (JSON.parse(new TextDecoder().decode(bytes)) as { files: object }).files,
    );
    const k = bytes.length > 20_000_000 ? 2 : bytes.length > 2_000_000 ? 8 : 40;
    const scan = await perOp("scan", bytes, k, paths[0], 3);
    const build = await perOp("build", bytes, k, "", 3);
    console.log(
      `  ${label}: build ${show(build)}; scan ${show(scan)}; build/scan wall ${(build.wall / scan.wall).toFixed(2)}, CPU ${(build.cpu / scan.cpu).toFixed(2)}`,
    );
  }
  await mf.dispose();
}
