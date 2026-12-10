/**
 * Where a job's output or a derivative's file lives, and the one way to read it (derivative-store-direct, card
 * D1). Every reader of the backend that names such an object asks this module for its `StoreRef` (a store and a
 * key) and reads it with `readStoreObject` or `headStoreObject`, which reach the ref's store through its own
 * binding or, for the public bucket, its own signer; none builds a key by hand. A writer takes the binding from
 * `storeBucket`, a server-side copy the bucket's name from `computeBucketOf`, and an upload or a result link is
 * signed only for a results ref (`resultsKeyOf`).
 *
 * THE FOUR STORES:
 *   `results`  the R2 results bucket (`COMPUTE_RESULTS`): a job's launcher files and, for a job that uploaded
 *              there, its outputs at `jobs/{id}/outputs/{path}` (`resultsOutputKey`)
 *   `records`  the private R2 records bucket (`COMPUTE_RECORDS`): a direct derivative's full files that carry the
 *              runner's hardware facts, at `derivative-records/{dataset}/{folder}/{path}`
 *   `legacy`   the R2 derivative bucket (`COMPUTE_DERIVATIVES`): a derivative row copied there, at its row's
 *              `location` (`d/{key}/`) and the file's path
 *   `public`   the public S3 bucket (`S3_BUCKET`): a direct derivative's public files, at
 *              `{dataset}/nemar-derivatives/{folder}/{path}`, beside the Zarr serving copy's `{dataset}/zarr/`
 * The folder grammar and the two prefixes are the shared contract's (`derivativeFolder`,
 * `derivativePublicPrefix`, `derivativeRecordsPrefix`).
 *
 * TODAY NOTHING IS DIRECT. No caller passes a product location to `jobOutputRef`, and every derivative row has its
 * `location`: migration 0196 set it on every row, the store's insert writes it, and the migration's trigger
 * (`compute_derivatives_legacy_location`) writes it on any row inserted without one whose stamp's product was not
 * signed direct (`product_signed_until` NULL), which covers a row an older Worker makes during a deploy. So every ref
 * is `results` or `legacy` at the key each reader built before, and a row reads as stored direct only when its
 * stamp's product went direct. Whether a product file is one of the full private files is
 * `isPrivateFull`, a predicate the caller passes; until the redaction contract defines it, every caller passes
 * `NO_PRIVATE_FULL`.
 *
 * A STORE THAT CANNOT BE REACHED IS `later`. An R2 binding that is absent, or an S3 configuration that is
 * incomplete, reads as `later` (try again), never as a refusal or an absence. A store that answers with an error
 * throws, as an R2 binding throws: each caller already treats a throw as a transient fault.
 */

import { RECIPE_PRODUCT_OUTPUT_PREFIX } from "../../../shared/compute-recipes.js";
import { resultsLauncherKey, resultsOutputKey } from "../../../shared/contract/compute-launch.js";
import { LAUNCHER_FILES } from "../../../shared/contract/compute.js";
import {
  type DerivativeLocationFields,
  derivativePublicPrefix,
  derivativeRecordsPrefix,
} from "../../../shared/contract/derivatives.js";
import type { Bindings } from "../types/bindings.js";
import { DERIVATIVE_OBJECT_PREFIX } from "./compute-derivative-constants.js";
import type { ComputeBucket } from "./compute-s3.js";
import { fetchS3Object, s3OptionsFromEnv } from "./s3.js";

/** The four stores an output or a derivative file can be in (see the header). */
export type StoreName = "results" | "records" | "legacy" | "public";

/** Where one object is: its store and its key in that store. */
export interface StoreRef {
  store: StoreName;
  key: string;
}

/**
 * What a reader may reach: the three R2 bindings and the public bucket's S3 configuration. A Worker's `Bindings`
 * is one; a reader that holds a single bucket passes that binding alone (`{ COMPUTE_RESULTS: bucket }`).
 */
export type StoreEnv = Partial<
  Pick<
    Bindings,
    | "COMPUTE_RESULTS"
    | "COMPUTE_RECORDS"
    | "COMPUTE_DERIVATIVES"
    | "S3_BUCKET"
    | "AWS_REGION"
    | "AWS_ACCESS_KEY_ID"
    | "AWS_SECRET_ACCESS_KEY"
    | "S3_ENDPOINT_URL"
    | "ENVIRONMENT"
  >
>;

/** Whether a product file (its path under `product/`) is one of the full files kept private in the records bucket. */
export type IsPrivateFull = (path: string) => boolean;

/** No product file is private: the predicate every caller passes until the redaction contract defines one. */
export const NO_PRIVATE_FULL: IsPrivateFull = () => false;

// --- Locations ------------------------------------------------------------------------------------------------

/**
 * Where a job's declared output is. `product` is the derivative location of a job whose product goes direct, or
 * null for a job that uploaded to the results bucket. A null product, or an output outside `product/`, is in
 * `results` at `resultsOutputKey(job.id, outputPath)`; a direct job's `product/{p}` is in `records` under the
 * records prefix when `isPrivateFull(p)`, else in `public` under the public prefix. A product whose job is not
 * this job, an unsafe path, or a field outside the contract's rule throws.
 */
export function jobOutputRef(
  job: { id: string },
  product: DerivativeLocationFields | null,
  outputPath: string,
  isPrivateFull: IsPrivateFull,
): StoreRef {
  const results: StoreRef = { store: "results", key: resultsOutputKey(job.id, outputPath) };
  if (product === null || !outputPath.startsWith(RECIPE_PRODUCT_OUTPUT_PREFIX)) return results;
  if (product.job_id !== job.id) throw new RangeError("the product location is another job's");
  return directRef(product, outputPath.slice(RECIPE_PRODUCT_OUTPUT_PREFIX.length), isPrivateFull);
}

/** A direct derivative's file `path` (relative to its folder): in `records` when it is a private full file, else `public`. */
function directRef(
  fields: DerivativeLocationFields,
  path: string,
  isPrivateFull: IsPrivateFull,
): StoreRef {
  return isPrivateFull(path)
    ? { store: "records", key: `${derivativeRecordsPrefix(fields)}${path}` }
    : { store: "public", key: `${derivativePublicPrefix(fields)}${path}` };
}

/** The columns of a derivative row that say where its files are. */
export interface LocatedDerivative {
  dataset_id: string;
  version: string;
  recipe: string;
  recipe_version: string;
  input: string;
  job_id: string;
  /**
   * Set for a row whose files were copied to the R2 derivative bucket (`d/{key}/`); null for a row stored direct,
   * whose files are under its folder's prefixes.
   */
  location: string | null;
}

/** The location fields of a row stored direct, from its own columns. */
const locationFieldsOf = (row: LocatedDerivative): DerivativeLocationFields => ({
  dataset: row.dataset_id,
  recipe: row.recipe,
  recipe_version: row.recipe_version,
  version: row.version,
  input: row.input,
  job_id: row.job_id,
});

/**
 * Where a derivative's file is, `path` relative to the derivative (as `product/{path}` was in its job): `legacy`
 * at `${location}${path}` for a row whose `location` is set; otherwise `records` or `public` as `jobOutputRef`
 * says for a direct job, from the row's own columns. An empty `path` is the prefix the derivative's files are under.
 */
export function derivativeFileRef(
  row: LocatedDerivative,
  path: string,
  isPrivateFull: IsPrivateFull,
): StoreRef {
  if (row.location !== null) return { store: "legacy", key: `${row.location}${path}` };
  return directRef(locationFieldsOf(row), path, isPrivateFull);
}

/** Where a job's outputs are listed in the results bucket: `jobs/{id}/outputs/`. A malformed job id throws. */
export function resultsOutputsPrefix(jobId: string): string {
  return resultsOutputKey(jobId, "x").slice(0, -1);
}

/** Where a job's launcher files are listed in the results bucket: `jobs/{id}/launcher/`. */
export function resultsLauncherPrefix(jobId: string): string {
  return resultsLauncherKey(jobId, LAUNCHER_FILES.result).slice(0, -LAUNCHER_FILES.result.length);
}

/** The location a row copied to the R2 derivative bucket has: `d/{key}/`. */
export function legacyDerivativeLocation(key: string): string {
  return `${DERIVATIVE_OBJECT_PREFIX}${key}/`;
}

/** The same location as SQL, for a statement that writes it from a key expression (`?1`, `key`). */
export function legacyDerivativeLocationSql(keyExpression: string): string {
  return `'${DERIVATIVE_OBJECT_PREFIX}' || ${keyExpression} || '/'`;
}

/**
 * The location an administrator reads for a row: its `location` when it was copied to the R2 derivative bucket,
 * else the public prefix of its folder (its private full files, when the predicate names any, are under the
 * records prefix).
 */
export function effectiveDerivativeLocation(row: LocatedDerivative): string {
  return row.location ?? derivativePublicPrefix(locationFieldsOf(row));
}

// --- Stores ---------------------------------------------------------------------------------------------------

/** The R2 binding of an R2 store, or null for the public bucket or a binding that is absent. */
export function storeBucket(env: StoreEnv, store: StoreName): R2Bucket | null {
  if (store === "results") return env.COMPUTE_RESULTS ?? null;
  if (store === "records") return env.COMPUTE_RECORDS ?? null;
  if (store === "legacy") return env.COMPUTE_DERIVATIVES ?? null;
  return null;
}

/** The name the compute S3 interface (server-side copies) gives an R2 store, or null for the public bucket. */
export function computeBucketOf(store: StoreName): ComputeBucket | null {
  if (store === "results") return "results";
  if (store === "records") return "records";
  if (store === "legacy") return "derivatives";
  return null;
}

/**
 * The key of a ref in the results bucket, the one bucket a result link or an upload address is signed for here.
 * Any other store throws: an address into another store is a separate, reviewed path, never this one.
 */
export function resultsKeyOf(ref: StoreRef): string {
  if (ref.store !== "results") throw new RangeError("no address is signed here for that store");
  return ref.key;
}

const present = (value: string | undefined): boolean =>
  typeof value === "string" && value.trim() !== "";

/** The public bucket's read options, or null when any of the four settings is absent. */
function publicOptions(env: StoreEnv) {
  if (
    !present(env.S3_BUCKET) ||
    !present(env.AWS_REGION) ||
    !present(env.AWS_ACCESS_KEY_ID) ||
    !present(env.AWS_SECRET_ACCESS_KEY)
  ) {
    return null;
  }
  // `s3OptionsFromEnv` reads only these four and the test-only endpoint override (with `ENVIRONMENT`).
  return s3OptionsFromEnv(env as Bindings);
}

/** The public bucket answered something other than the object or its absence. */
export class StoreReadError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`the public bucket answered ${status}`);
    this.name = "StoreReadError";
    this.status = status;
  }
}

/** An S3 entity tag without its quotes, as R2's `etag` is. */
const bareEtag = (value: string | null): string => (value ?? "").replace(/^"|"$/g, "");

/** A byte range of an object: `length` bytes from `offset`. */
export interface StoreRange {
  offset: number;
  length: number;
}

/**
 * One object's bytes, at most `maxBytes`: `ok` with the bytes, the object's size and its entity tag; `absent`;
 * `too_large` (its body is never read into memory); or `later` when the store cannot be reached. With `range`
 * only those bytes are read and `maxBytes` bounds them (a longer range is `too_large` with `size` the range's
 * length, and nothing is read); `size` is otherwise still the whole object's.
 */
export type StoreRead =
  | { kind: "ok"; bytes: Uint8Array; size: number; etag: string }
  | { kind: "absent" }
  | { kind: "too_large"; size: number }
  | { kind: "later" };

/** One object's size and entity tag, `absent`, or `later` when the store cannot be reached. */
export type StoreHead =
  | { kind: "ok"; size: number; etag: string }
  | { kind: "absent" }
  | { kind: "later" };

/**
 * Release a body that is not read. Best effort: one that cannot be cancelled is released by the runtime. The body
 * is reached inside the guard (`() => object.body`): a proxied R2 body can throw on cancel, and that must not
 * escape.
 */
async function release(body: () => ReadableStream | null | undefined): Promise<void> {
  try {
    await body()?.cancel();
  } catch {
    /* the runtime releases it */
  }
}

/**
 * Read one object through the store's own binding, or, for `public`, a GET signed with `s3OptionsFromEnv`. A
 * larger object than `maxBytes` is `too_large` and its body is never read; the bytes read are checked again,
 * because the object may change under the read.
 */
export async function readStoreObject(
  env: StoreEnv,
  ref: StoreRef,
  maxBytes: number,
  range?: StoreRange,
): Promise<StoreRead> {
  // A range longer than the bound is refused before anything is read: its bytes would be buffered first.
  if (range !== undefined && range.length > maxBytes)
    return { kind: "too_large", size: range.length };
  if (ref.store === "public") return readPublic(env, ref.key, maxBytes, range);
  const bucket = storeBucket(env, ref.store);
  if (bucket === null) return { kind: "later" };
  const object = await bucket.get(ref.key, range === undefined ? undefined : { range });
  if (object === null) return { kind: "absent" };
  if (range === undefined && object.size > maxBytes) {
    await release(() => object.body);
    return { kind: "too_large", size: object.size };
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.byteLength > maxBytes) return { kind: "too_large", size: bytes.byteLength };
  return { kind: "ok", bytes, size: object.size, etag: object.etag };
}

/** A public object's bytes, read at most `maxBytes` (a body that runs past them is cancelled, `too_large`). */
async function readPublic(
  env: StoreEnv,
  key: string,
  maxBytes: number,
  range?: StoreRange,
): Promise<StoreRead> {
  const options = publicOptions(env);
  if (options === null) return { kind: "later" };
  const response = await fetchS3Object(options, key, {
    method: "GET",
    range:
      range === undefined
        ? undefined
        : `bytes=${range.offset}-${range.offset + Math.max(range.length, 1) - 1}`,
  });
  if (response.status === 404) {
    await release(() => response.body);
    return { kind: "absent" };
  }
  if (!response.ok) {
    await release(() => response.body);
    throw new StoreReadError(response.status);
  }
  const size = objectSizeOf(response);
  if (range === undefined && size !== null && size > maxBytes) {
    await release(() => response.body);
    return { kind: "too_large", size };
  }
  const bytes = await boundedBody(response.body, maxBytes);
  if (bytes === null) return { kind: "too_large", size: size ?? maxBytes + 1 };
  return {
    kind: "ok",
    bytes,
    size: size ?? bytes.byteLength,
    etag: bareEtag(response.headers.get("ETag")),
  };
}

/** The whole object's size an S3 answer states: a range's total, else its length; null when it states none. */
function objectSizeOf(response: Response): number | null {
  const total = /\/([0-9]+)$/.exec(response.headers.get("Content-Range") ?? "")?.[1];
  const text = total ?? response.headers.get("Content-Length");
  if (text === null || text === undefined || !/^[0-9]+$/.test(text)) return null;
  return Number(text);
}

/** A body's bytes, or null (and the body cancelled) once more than `maxBytes` have arrived. */
async function boundedBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/** One object's size and entity tag, through the store's own binding or, for `public`, a signed HEAD. */
export async function headStoreObject(env: StoreEnv, ref: StoreRef): Promise<StoreHead> {
  if (ref.store === "public") {
    const options = publicOptions(env);
    if (options === null) return { kind: "later" };
    const response = await fetchS3Object(options, ref.key, { method: "HEAD" });
    await release(() => response.body);
    if (response.status === 404) return { kind: "absent" };
    if (!response.ok) throw new StoreReadError(response.status);
    const size = objectSizeOf(response);
    if (size === null) throw new StoreReadError(response.status);
    return { kind: "ok", size, etag: bareEtag(response.headers.get("ETag")) };
  }
  const bucket = storeBucket(env, ref.store);
  if (bucket === null) return { kind: "later" };
  const head = await bucket.head(ref.key);
  if (head === null) return { kind: "absent" };
  return { kind: "ok", size: head.size, etag: head.etag };
}
