/**
 * Verifying a direct product's files in groups (ADR 0175 decision 4): the next files of a row stored direct, checked
 * a few at a time where they are, and one decision for all of them. `storeDirectRow` in `compute-derivatives.ts` is
 * the caller: it owns the row, its budgets and every write.
 *
 * ONE FILE. Its size and SHA-256 must be the manifest's. A signal (`.bzx`) is checked by one HEAD in checksum mode and
 * never read; a public `.json` or `.tsv` file of a `checked` version by one GET, hashed and checked for a runner fact
 * from the same bytes (`checkPublicText`); any other public file by the same HEAD, and read back only when S3 holds no
 * verified digest for it; a private file from the records bucket. An object served under a content encoding is not
 * the manifest's file: a client would read other bytes.
 *
 * ONE GROUP, decided after every file of it, by severity and never by which answer came first:
 *   1. a runner fact in any file: `facts`, whatever else was found;
 *   2. a file that is absent or not the manifest's: `mismatch`;
 *   3. otherwise the unbroken run of verified files at its start. A file that could not be read ends the run there.
 * No file is counted that was not verified, and nothing after an unread file is.
 *
 * A FILE THAT CANNOT BE READ is tried again at once, at most `DIRECT_TRIES` times in all and while the pass has
 * retries left and may read that much more (`DirectReads`), for what may pass (a broken connection, 429 or 5xx). One that still fails is left to a later turn, and
 * `reached` says whether the store answered a request of the same method for another file of the product: only then is
 * the failure this file's own, and only those turns count toward the row's end, so an outage ends no row, not even one
 * of GETs alone. A group in which `DIRECT_UNREAD_STOP` files failed starts no other file: a store that hangs would
 * cost a time limit for each. Such a group is not decided `mismatch`, because a file it never asked for may hold a
 * fact.
 *
 * WHAT IS NOT COVERED. A row that ends for a file nobody could read is looked over once for a runner fact in its other
 * files (`findDirectFacts`), as far as that pass's budget goes. A fact in the unread file itself, in a file past the
 * budget, or in one that also could not be read then is not found: the row ends `upload_mismatch`, not
 * `runner_facts_public`, and the public files stay readable by their address until the orphan sweep deletes them, at
 * least 7 days after the job ended. So does a row that ends for a wrong file: only its own group was looked at.
 */

import { isSignalFile } from "../../../shared/compute-recipes.js";
import { isPrivate } from "../../../shared/contract/derivative-public-view.js";
import {
  type LocatedDerivative,
  type StoreEnv,
  StoreReadError,
  type StoreRef,
  checkPublicText,
  derivativeFileRef,
  hashStoreObject,
  headPublicChecksum,
  publicObjectAnswers,
} from "./compute-product-location.js";
import { DerivativeHeadError } from "./s3.js";

/** The requests in flight at most: a Worker may have six waiting for headers, and ADR 0195 leaves the sixth free. */
export const DIRECT_IN_FLIGHT = 5;

/** The files of a group at most. */
export const DIRECT_GROUP_FILES = 250;

/** The bytes a group reads at most, unless one larger file is a group of its own. Signals are not read. */
export const DIRECT_GROUP_READ_BYTES = 16 * 1024 * 1024;

/**
 * Text over this many bytes is checked one file at a time. A check holds the names of the objects that are open, at most
 * `RUNNER_FACT_HELD_MAX_BYTES`, but never much more than the file has: five small ones at once hold next to nothing.
 */
export const DIRECT_ONE_BY_ONE_BYTES = 64 * 1024;

/** The tries of one request, the first included. */
export const DIRECT_TRIES = 3;

/** The files of a group that may fail to be read before it starts no other. */
export const DIRECT_UNREAD_STOP = 5;

/** The longest pause before a try, times the number of the try that failed. */
const RETRY_PAUSE_MS = 200;

/**
 * The most a checked row's public `.json` or `.tsv` file is read for the runner-fact check. The outputs route sends no
 * job with a larger one direct, so one here is not what the job declared.
 */
export const DIRECT_CHECK_MAX_BYTES = 128 * 1024 * 1024;

/**
 * The public text one pass checks at most, all its rows together: one file of the largest size, so never two over half
 * of it. The check is what a pass spends its CPU on. In a local `workerd`, a 128 MiB file takes about 1.0 s as files are
 * and 1.9 s as the costliest found; text in small files, which the contract's own check reads whole, up to 45 ms a MiB,
 * so 0.4 s for the most that 150 of them hold. The design counts five times that on Cloudflare, where a pass has 30 s.
 */
export const DIRECT_CHECK_BYTES_PER_PASS = DIRECT_CHECK_MAX_BYTES;

/**
 * What a pass has read of direct files, all its rows and every failed read counted, and the most it may. Only what
 * arrives is counted: nothing for a file whose HEAD names its digest.
 */
export interface DirectReads {
  /** Every byte that is hashed. */
  bytes: number;
  readonly bytesMax: number;
  /** Those of them that are checked for a runner fact too. */
  text: number;
  readonly textMax: number;
  /** The requests for its files and listings, those sent again not among them (`retries` counts those). */
  requests: number;
  readonly requestsMax: number;
}

/** A file of the product: its path in the derivative, its size and its SHA-256, as the manifest says. */
export interface DirectFile {
  path: string;
  size: number;
  sha256: string;
}

/** What verifying a group needs to know of its product. */
export interface DirectProduct {
  env: StoreEnv;
  row: LocatedDerivative;
  /** Every file of the product, in the order `copied` counts in. */
  files: readonly DirectFile[];
  /** Whether the version's public text files are checked for runner facts (`directRule`). */
  checked: boolean;
  /** The requests this pass may still send again. */
  retries: { left: number };
  /** What this pass has read, counted as it arrives. */
  reads: DirectReads;
}

export type GroupVerdict =
  /** Files hold a runner fact, or are text the check cannot read: how many facts, an unreadable file as one. */
  | { kind: "facts"; count: number }
  | { kind: "mismatch" }
  /** The files verified in a row from the group's start, and the failure that ended them, if one did. */
  | { kind: "verified"; files: number; unread: { error: unknown; reached: boolean } | null };

const isCheckedText = (path: string): boolean => path.endsWith(".json") || path.endsWith(".tsv");

/** Whether a file is read for the runner-fact check: public text of a checked version. */
const isChecked = (path: string, checked: boolean): boolean =>
  checked && isCheckedText(path) && !isPrivate(path);

/**
 * The requests a file takes at most, without any that is sent again: a signal's HEAD; the GET of public text that is
 * checked; a HEAD and a read for any other file, of either bucket.
 */
const directRequestsOf = (path: string, checked: boolean): number =>
  isSignalFile(path) || isChecked(path, checked) ? 1 : 2;

/**
 * Where the group that starts at `start` ends (exclusive): at most `most` files and `DIRECT_GROUP_FILES`, and at most
 * `DIRECT_GROUP_READ_BYTES` to read, a larger file in a group of its own. A file that would take the pass over what it
 * may read (`reads`) waits for another pass, unless it is the first that is read, and so does one the pass has no
 * requests left for. Every file but a signal is taken for one that is read, because only its HEAD says that it need
 * not be.
 */
export function directGroupEnd(
  files: readonly DirectFile[],
  start: number,
  most: number,
  reads: DirectReads,
  checked: boolean,
): number {
  let end = start;
  let bytes = 0;
  let text = 0;
  let requests = reads.requests;
  for (; end < files.length && end - start < Math.min(most, DIRECT_GROUP_FILES); end++) {
    const file = files[end] as DirectFile;
    requests += directRequestsOf(file.path, checked);
    if (requests > reads.requestsMax) break;
    const signal = isSignalFile(file.path);
    const size = signal ? 0 : file.size;
    const read = reads.bytes + bytes;
    if (!signal && read > 0 && read + size > reads.bytesMax) break;
    const textSize = isChecked(file.path, checked) ? size : 0;
    const textRead = reads.text + text;
    if (textRead > 0 && textRead + textSize > reads.textMax) break;
    if (end > start && bytes + size > DIRECT_GROUP_READ_BYTES) break;
    bytes += size;
    text += textSize;
  }
  return end;
}

/** Whether a request that failed so may succeed if it is sent again now. A time limit that passed is not tried again. */
function mayPass(err: unknown): boolean {
  if (err instanceof StoreReadError || err instanceof DerivativeHeadError) {
    return err.status === 429 || err.status >= 500;
  }
  return !(err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"));
}

/** How a file is asked for: a request to S3 by its method, or a read from the records bucket. */
type Method = "GET" | "HEAD" | "records";

/** A request for a file that stayed unanswered, and how it was asked. */
class UnansweredError extends Error {
  constructor(
    readonly method: Method,
    cause: unknown,
  ) {
    super("a file could not be read", { cause });
    this.name = "UnansweredError";
  }
}

/**
 * `request`, sent again after a short random pause while it may pass, there are tries and the pass has retries, each
 * as many requests as a read of that method takes. Notes the method in `answered` when it is answered.
 * `request` says what arrives, which is counted for the pass, as text too with `text`. A read of `size` bytes that broke
 * is not begun again when that would take the pass over what it may read: the CPU of what it had read is spent.
 */
async function withTries<T>(
  {
    retries,
    answered,
    reads,
  }: { retries: { left: number }; answered: Set<Method>; reads: DirectReads },
  method: Method,
  request: (arrived: (bytes: number) => void) => Promise<T>,
  { size, text }: { size: number; text: boolean } = { size: 0, text: false },
): Promise<T> {
  const cost = method === "records" ? 2 : 1;
  reads.requests += cost;
  for (let attempt = 1; ; attempt++) {
    let lost = 0;
    try {
      const answer = await request((bytes) => {
        lost += bytes;
        reads.bytes += bytes;
        if (text) reads.text += bytes;
      });
      answered.add(method);
      return answer;
    } catch (err) {
      const over =
        lost > 0 &&
        (reads.bytes + size > reads.bytesMax || (text && reads.text + size > reads.textMax));
      if (attempt >= DIRECT_TRIES || retries.left < cost || over || !mayPass(err)) {
        throw new UnansweredError(method, err);
      }
      retries.left -= cost;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * RETRY_PAUSE_MS * attempt));
    }
  }
}

/** One file's finding. A request that could not be answered throws. */
type Finding = { kind: "verified" } | { kind: "mismatch" } | { kind: "facts"; count: number };

const MISMATCH: Finding = { kind: "mismatch" };

const sameFile = (file: DirectFile, found: { size: number; sha256: string }): Finding =>
  found.size === file.size && found.sha256 === file.sha256 ? { kind: "verified" } : MISMATCH;

const notConfigured = (method: Method): Error =>
  new UnansweredError(method, new Error("the store is not configured"));

async function verifyFile(
  { env, checked, ...tries }: DirectProduct & { answered: Set<Method> },
  file: DirectFile,
  ref: StoreRef,
): Promise<Finding> {
  if (ref.store === "public") {
    if (checked && isCheckedText(file.path)) {
      if (file.size > DIRECT_CHECK_MAX_BYTES) return MISMATCH;
      const read = await withTries(
        tries,
        "GET",
        (arrived) => checkPublicText(env, ref, file, arrived),
        { size: file.size, text: true },
      );
      if (read.kind === "later") throw notConfigured("GET");
      if (read.kind !== "checked") return MISMATCH;
      if (read.verdict.kind === "clean") return { kind: "verified" };
      return { kind: "facts", count: read.verdict.kind === "fact" ? read.verdict.count : 1 };
    }
    const head = await withTries(tries, "HEAD", () => headPublicChecksum(env, ref.key));
    if (head.kind === "later") throw notConfigured("HEAD");
    if (head.kind === "absent" || head.encoded) return MISMATCH;
    // S3 verified this digest when the object was uploaded with a signed checksum: it is not read back.
    if (head.sha256 !== null) return sameFile(file, { size: head.size, sha256: head.sha256 });
  }
  // A signal goes direct only with a signed checksum, into the public store: without one it is never read back to
  // make up for it (ADR 0176 decision 8).
  if (isSignalFile(file.path)) return MISMATCH;
  const method = ref.store === "public" ? "GET" : "records";
  const read = await withTries(tries, method, (arrived) => hashStoreObject(env, ref, arrived), {
    size: file.size,
    text: false,
  });
  if (read.kind === "later") throw notConfigured(method);
  return read.kind === "absent" ? MISMATCH : sameFile(file, read);
}

/**
 * Whether S3 answers a request of `method` for a file of the product outside `[start, end)`: one request, for the
 * first one there is. False when there is none, so a product whose every file is unread is never blamed for it.
 */
async function storeAnswers(
  product: DirectProduct,
  start: number,
  end: number,
  method: "GET" | "HEAD",
): Promise<boolean> {
  for (const [index, file] of product.files.entries()) {
    if (index >= start && index < end) continue;
    const ref = derivativeFileRef(product.row, file.path, isPrivate);
    if (ref.store !== "public") continue;
    return publicObjectAnswers(product.env, ref.key, method);
  }
  return false;
}

/**
 * Verify the files `[start, end)` of a product, at most `DIRECT_IN_FLIGHT` at a time, and decide them together (see
 * the header). Text over `DIRECT_ONE_BY_ONE_BYTES` is read one file at a time:
 * what one such check holds is bounded, and an isolate has 128 MB for all of them.
 */
export async function verifyDirectGroup(
  product: DirectProduct,
  start: number,
  end: number,
): Promise<GroupVerdict> {
  const refOf = (index: number): StoreRef =>
    derivativeFileRef(product.row, (product.files[index] as DirectFile).path, isPrivate);
  const streamed: number[] = [];
  const others: number[] = [];
  for (let index = start; index < end; index++) {
    const file = product.files[index] as DirectFile;
    const streams =
      product.checked && isCheckedText(file.path) && file.size > DIRECT_ONE_BY_ONE_BYTES;
    (streams && !isPrivate(file.path) ? streamed : others).push(index);
  }
  const findings = new Map<number, Finding>();
  const failures = new Map<number, unknown>();
  const asking = { ...product, answered: new Set<Method>() };
  let facts = 0;
  // The first lane alone takes the streamed files, before any other.
  const lane = async (takesStreamed: boolean): Promise<void> => {
    while (facts === 0 && failures.size < DIRECT_UNREAD_STOP) {
      const index = (takesStreamed ? streamed.shift() : undefined) ?? others.shift();
      if (index === undefined) return;
      try {
        const finding = await verifyFile(asking, product.files[index] as DirectFile, refOf(index));
        findings.set(index, finding);
        if (finding.kind === "facts") facts += finding.count;
      } catch (err) {
        failures.set(index, err);
      }
    }
  };
  await Promise.all(Array.from({ length: DIRECT_IN_FLIGHT }, (_, i) => lane(i === 0)));
  if (facts > 0) return { kind: "facts", count: facts };
  const unasked = streamed.length + others.length > 0;
  if (!unasked && [...findings.values()].some((f) => f.kind === "mismatch")) return MISMATCH_GROUP;

  let index = start;
  while (index < end && findings.get(index)?.kind === "verified") index++;
  if (index === end) return { kind: "verified", files: end - start, unread: null };
  const [, failure] = [...failures].sort(([a], [b]) => a - b)[0] as [number, unknown];
  const method = failure instanceof UnansweredError ? failure.method : null;
  // The declaration and the manifest of this turn came from R2, so a file of the records bucket fails by itself. S3 is
  // known to answer when it answered so for another file, in this group or else in one more request.
  const reached =
    method === "records" ||
    (method !== null &&
      (asking.answered.has(method) || (await storeAnswers(product, start, end, method))));
  const error = failure instanceof UnansweredError ? failure.cause : failure;
  return { kind: "verified", files: index - start, unread: { error, reached } };
}

/**
 * How many runner facts the public text files from `start` on hold, as the first group that holds one says: each file
 * looked at is one of `budget`, and the pass reads no more than it may. 0 when none was found, which is not that there
 * is none (see the header).
 */
export async function findDirectFacts(
  product: DirectProduct,
  start: number,
  budget: { left: number },
): Promise<number> {
  if (!product.checked) return 0;
  const files = product.files.slice(start).filter((file) => isChecked(file.path, product.checked));
  const rest = { ...product, files };
  for (let at = 0; at < files.length && budget.left > 0; ) {
    const end = directGroupEnd(files, at, budget.left, product.reads, product.checked);
    if (end === at) return 0;
    budget.left -= end - at;
    const verdict = await verifyDirectGroup(rest, at, end);
    if (verdict.kind === "facts") return verdict.count;
    at = end;
  }
  return 0;
}

const MISMATCH_GROUP: GroupVerdict = { kind: "mismatch" };
