/**
 * The conformance suite of the backend contract, `nemar-backend` 1.0.0 (ADR 0197): does a backend do
 * what its descriptor says? {@link runBackendConformance} asks the backend through the `fetch` it is
 * given and answers one {@link CaseResult} for each case, so the same suite runs in a backend's own
 * tests, in process, and against a live origin. README.md beside this file lists the cases.
 *
 * ONE RULE WITH THE CLIENT. The suite reads a backend only through the functions of the contract
 * module, never through a copy of their rules, so the suite and a client cannot disagree. What a client
 * leaves out in silence, a word it does not know, the suite looks for in the raw document, because
 * nobody else would ever say that it was mistyped.
 *
 * WHAT IT SENDS. Only `GET` and `HEAD`, so a run changes nothing. A credential goes to the backend's own
 * origin and nowhere else ({@link ask}, the one place that attaches it), and no redirect is left to
 * `fetch` to follow. What it reads of an answer is bounded, as the contract asks of every client.
 *
 * WHAT IT SAYS. A `detail` holds statuses, header names, field names, counts and the contract's own
 * words, never a credential, a body or an address: it goes into public CI logs.
 *
 * It imports the contract module and nothing else and compiles under `strict`,
 * `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, so a backend that is not built from this
 * repository copies the directory and the module byte for byte and holds them to `manifest.json`.
 */

import {
  BACKEND_API_VERSION_HEADER,
  BACKEND_CONTRACT_VERSION,
  BACKEND_DESCRIPTOR_MAX_BYTES,
  BACKEND_DESCRIPTOR_PATH,
  type BackendCapability,
  type BackendDescriptor,
  type BackendPath,
  type BackendRouteName,
  type BackendRouteValues,
  catalogListPath,
  currentManifestPath,
  expandBackendRoute,
  matchesDatasetId,
  parseBackendDescriptor,
  readCatalogListPage,
  resolveJsonPointer,
} from "../backend";

/** One request header that signs a caller in, as `{ header: "Authorization", value: "Bearer ..." }`. */
export interface ConformanceCredential {
  readonly header: string;
  readonly value: string;
}

/** The backend a run asks, and what only the caller can know about it. */
export interface ConformanceTarget {
  /** The backend's bare origin, as `https://api.example.org`. */
  readonly base: string;
  /** Sends one request. It leaves a redirect alone when `request.redirect` is "manual". */
  readonly fetch: (request: Request) => Promise<Response>;
  /**
   * A dataset the backend holds and `credential` (or, without one, anyone) may read, with a current
   * state that has a file git tracks and an annexed one.
   */
  readonly dataset: string;
  /** An id that matches the backend's `datasets.ids` and that it never holds. */
  readonly unknown: string;
  readonly credential?: ConformanceCredential;
  /** The credential of an account that may not read `dataset`. */
  readonly otherCredential?: ConformanceCredential;
}

export interface CaseResult {
  /** Stable: a case keeps its id for as long as it asks the same question. */
  readonly id: string;
  readonly capability: "descriptor" | BackendCapability;
  /** "skipped" is a case that could not be asked, and why is in `detail`: it is not a pass. */
  readonly outcome: "pass" | "fail" | "skipped";
  readonly detail: string;
}

/** The most the suite reads of a manifest, in bytes; of any other answer but the descriptor. */
const MANIFEST_MAX_BYTES = 128 * 1024 * 1024;
const ANSWER_MAX_BYTES = 16 * 1024 * 1024;

/** The most redirects followed from an object's address to its bytes. */
const REDIRECTS_MAX = 5;

/** The most names one detail lists. */
const NAMES_MAX = 5;

/** The media type of git's smart HTTP advertisement of a fetch. */
const GIT_ADVERTISEMENT = "application/x-git-upload-pack-advertisement";

/** The `checksum_algorithm` of a manifest entry whose bytes git itself holds; any other is annexed. */
const GIT_TRACKED = "git";

/** A git-annex key no backend holds: an object of one byte cannot have the digest zero. */
const ABSENT_KEY = `SHA256E-s1--${"0".repeat(64)}`;

/** Stands in a route for the value to be read out of an address ({@link valueInAddress}). */
const MARK = "conformance-mark";

/** Ends a case that does not pass. Thrown, so that a case reads as the steps of its question. */
class CaseEnd extends Error {
  readonly outcome: "fail" | "skipped";

  constructor(outcome: "fail" | "skipped", detail: string) {
    super(detail);
    this.outcome = outcome;
  }
}

function fail(detail: string): never {
  throw new CaseEnd("fail", detail);
}

function skip(detail: string): never {
  throw new CaseEnd("skipped", detail);
}

/** What the suite reads of a manifest entry; {@link badEntryField} is the whole rule. */
interface ManifestEntry {
  readonly path: string;
  readonly size: number;
  readonly bytes_url: string;
  readonly checksum_algorithm?: string;
}

/** What the cases of one run have learned so far; a case that lacks something is skipped. */
interface Run {
  readonly target: ConformanceTarget;
  readonly origin: string;
  /** The descriptor's answer to a caller with no credential. */
  answer?: { readonly headers: Headers; readonly bytes: Uint8Array; readonly document: unknown };
  descriptor?: BackendDescriptor;
  /** The catalog item answer of `target.dataset`. */
  item?: { readonly document: unknown };
  entries?: readonly ManifestEntry[];
}

/** `value`, or the end of a case that cannot go on because the case `id` did not pass. */
function needs<T>(value: T | undefined, id: string): T {
  return value === undefined ? skip(`needs ${id}`) : value;
}

/** A name out of an answer, as a detail may hold it: a plain word, never text that could be more. */
function printable(name: string): string {
  return /^[\w.-]{1,64}$/.test(name) ? name : "(a name that is no plain word)";
}

// ---------------------------------------------------------------------------------------------------
// Asking and reading
// ---------------------------------------------------------------------------------------------------

interface Ask {
  readonly method?: "GET" | "HEAD";
  readonly headers?: Readonly<Record<string, string>>;
  readonly credential?: ConformanceCredential | undefined;
}

/** What kept a request from being answered, in one word: the message can hold an address or a header. */
function errorWord(error: unknown): string {
  if (!(error instanceof Error)) return "error";
  const { code } = error as Error & { readonly code?: unknown };
  return printable(typeof code === "string" ? code : error.name);
}

/**
 * One request. THE CREDENTIAL IS ATTACHED HERE AND NOWHERE ELSE, and only to an address on the
 * backend's own origin (ADR 0114): a manifest or a redirect may name any other.
 */
async function ask(run: Run, what: string, url: URL, options: Ask = {}): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers };
  const { method = "GET", credential } = options;
  if (credential !== undefined && url.origin === run.origin) {
    headers[credential.header] = credential.value;
  }
  try {
    return await run.target.fetch(new Request(url.href, { method, headers, redirect: "manual" }));
  } catch (error) {
    return fail(`no answer at ${what} (${errorWord(error)})`);
  }
}

/**
 * One request as `target.credential`. A 401 to a run that has none is not the backend's failure: the
 * case needs a credential.
 */
async function askAsReader(run: Run, what: string, url: URL, options: Ask = {}): Promise<Response> {
  const { credential } = run.target;
  const response = await ask(run, what, url, { ...options, credential });
  if (response.status === 401 && credential === undefined) {
    await discard(response);
    return skip(`401 at ${what}: needs a credential`);
  }
  return response;
}

/** Ends the case unless the answer has this status. */
async function expectStatus(response: Response, status: number, what: string): Promise<void> {
  if (response.status === status) return;
  await discard(response);
  fail(`${response.status} at ${what}, not ${status}`);
}

/** Lets go of a body nobody reads. */
async function discard(response: Response): Promise<void> {
  // A body that is broken already has nothing left to let go of, and the case has its status.
  await response.body?.cancel().catch(() => {});
}

/** The body's bytes. A longer one than `max` fails the case: part of an answer is never judged. */
async function readBytes(response: Response, max: number, what: string): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    let chunk: { readonly done: boolean; readonly value?: Uint8Array | undefined };
    try {
      chunk = await reader.read();
    } catch (error) {
      return fail(`${response.status} at ${what}, and the body broke off (${errorWord(error)})`);
    }
    if (chunk.done || chunk.value === undefined) break;
    length += chunk.value.byteLength;
    if (length > max) {
      await reader.cancel().catch(() => {});
      return fail(`${response.status} at ${what}, longer than the ${max} bytes the suite reads`);
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

function parseJson(bytes: Uint8Array, what: string): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return fail(`200 at ${what}, but the body is not JSON`);
  }
}

/** The JSON document of a 200 answer, or the end of the case. */
async function readDocument(response: Response, what: string, max: number): Promise<unknown> {
  await expectStatus(response, 200, what);
  return parseJson(await readBytes(response, max, what), what);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, at) => byte === b[at]);
}

/** The address of a path the contract's functions built; null is a value that cannot be in a path. */
function addressOf(run: Run, path: BackendPath | null, what: string): URL {
  return path === null ? fail(`no address can be built for ${what}`) : new URL(path, run.origin);
}

/** The address of a declared route for `values`. The parser made sure that the route is there. */
function routeAddress(
  run: Run,
  descriptor: BackendDescriptor,
  name: BackendRouteName,
  values: BackendRouteValues,
): URL {
  const template = descriptor.routes[name];
  return addressOf(run, template === undefined ? null : expandBackendRoute(template, values), name);
}

function pathSegments(path: string): string[] | undefined {
  try {
    return path.split("/").map(decodeURIComponent);
  } catch {
    return undefined;
  }
}

/**
 * What an address on the backend's origin holds where `marked`, a path of the same route, holds
 * {@link MARK}; undefined for an address that is not of that route. The segments are compared decoded,
 * because a backend may escape a character that `expandBackendRoute` leaves as it is, or the reverse.
 */
function valueInAddress(run: Run, marked: BackendPath | null, address: string): string | undefined {
  const url = httpAddress(run, address);
  if (marked === null || url?.origin !== run.origin) return undefined;
  const wanted = pathSegments(marked);
  const given = pathSegments(url.pathname);
  if (wanted === undefined || given?.length !== wanted.length) return undefined;
  let value: string | undefined;
  for (const [at, segment] of wanted.entries()) {
    const actual = given[at] ?? "";
    const mark = segment.indexOf(MARK);
    if (mark === -1) {
      if (actual !== segment) return undefined;
      continue;
    }
    const before = segment.slice(0, mark);
    const after = segment.slice(mark + MARK.length);
    if (actual.length <= before.length + after.length) return undefined;
    if (!actual.startsWith(before) || !actual.endsWith(after)) return undefined;
    value = actual.slice(before.length, actual.length - after.length);
  }
  return value;
}

/** `address`, relative to the backend's origin when it is a path, or undefined unless it is for HTTP. */
function httpAddress(run: Run, address: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(address, run.origin);
  } catch {
    return undefined;
  }
  return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
}

// ---------------------------------------------------------------------------------------------------
// descriptor
// ---------------------------------------------------------------------------------------------------

const DESCRIPTOR = "the descriptor's path";

async function descriptorAnswers(run: Run): Promise<string> {
  const response = await ask(run, DESCRIPTOR, new URL(BACKEND_DESCRIPTOR_PATH, run.origin));
  await expectStatus(response, 200, DESCRIPTOR);
  const bytes = await readBytes(response, BACKEND_DESCRIPTOR_MAX_BYTES, DESCRIPTOR);
  run.answer = { headers: response.headers, bytes, document: parseJson(bytes, DESCRIPTOR) };
  return "200";
}

async function descriptorParses(run: Run): Promise<string> {
  const { document } = needs(run.answer, "descriptor.answers");
  const parsed = parseBackendDescriptor(document);
  if (!parsed.ok) return fail(`a client refuses it: ${parsed.reason}`);
  run.descriptor = parsed.descriptor;
  return "a client reads it";
}

async function descriptorVersion(run: Run): Promise<string> {
  const { contract_version: version } = needs(run.descriptor, "descriptor.parses");
  return version === BACKEND_CONTRACT_VERSION
    ? version
    : fail(`contract_version is ${version}, and this suite judges ${BACKEND_CONTRACT_VERSION}`);
}

/** The words at `pointer` of the raw document that the parser left out of `kept`. */
function wordsLeftOut(document: unknown, pointer: string, kept: readonly string[]): string[] {
  const value = resolveJsonPointer(document, pointer);
  const words = Array.isArray(value) ? value.map(String) : Object.keys(Object(value));
  return words.filter((word) => !kept.includes(word));
}

async function descriptorWords(run: Run): Promise<string> {
  const { document } = needs(run.answer, "descriptor.answers");
  const descriptor = needs(run.descriptor, "descriptor.parses");
  const { auth, capabilities, routes } = descriptor;
  const unknown = [
    { of: "top-level keys", words: wordsLeftOut(document, "", Object.keys(descriptor)) },
    { of: "routes", words: wordsLeftOut(document, "/routes", Object.keys(routes)) },
    { of: "capabilities", words: wordsLeftOut(document, "/capabilities", capabilities) },
    { of: "auth.methods", words: wordsLeftOut(document, "/auth/methods", auth.methods) },
  ].filter(({ words }) => words.length > 0);
  if (unknown.length > 0) {
    const named = unknown.map(
      ({ of, words }) => `${of} ${words.slice(0, NAMES_MAX).map(printable).join(", ")}`,
    );
    return fail(`not in contract version ${BACKEND_CONTRACT_VERSION}: ${named.join("; ")}`);
  }
  // No method at all is the parser's refusal; none that it knows is a word it left out, above.
  return "every word is the contract's";
}

async function descriptorCapabilities(run: Run): Promise<string> {
  const { capabilities } = needs(run.descriptor, "descriptor.parses");
  const without = capabilities.filter((word) => !CASES.some((c) => c.capability === word));
  return without.length === 0
    ? `${capabilities.length} declared, each with cases`
    : fail(`declared with no case in suite ${BACKEND_CONTRACT_VERSION}: ${without.join(", ")}`);
}

/** Whether a string would be an address of its own: a URL parser drops the white space before it. */
const isAbsoluteAddress = (text: string): boolean => /^\s*https?:/i.test(text);

async function descriptorPaths(run: Run): Promise<string> {
  const { document } = needs(run.answer, "descriptor.answers");
  // A list of what is left to look at, not a recursion: the document may be nested to any depth.
  const left: { readonly at: string; readonly value: unknown }[] = [{ at: "", value: document }];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    const { at, value } = next;
    if (typeof value === "string" && isAbsoluteAddress(value)) {
      return fail(`an absolute address at ${at === "" ? "the top" : at}`);
    }
    if (typeof value !== "object" || value === null) continue;
    for (const [key, member] of Object.entries(value)) {
      if (isAbsoluteAddress(key)) return fail(`an absolute address as a key of ${at}/`);
      left.push({ at: `${at}/${printable(key)}`, value: member });
    }
  }
  return "no absolute address";
}

async function descriptorHeaders(run: Run): Promise<string> {
  const { headers } = needs(run.answer, "descriptor.answers");
  const descriptor = needs(run.descriptor, "descriptor.parses");
  if (!headers.get("Cache-Control")) return fail("no Cache-Control header");
  const version = headers.get(BACKEND_API_VERSION_HEADER);
  if (version === null) return fail(`no ${BACKEND_API_VERSION_HEADER} header`);
  return version === descriptor.api_version
    ? `Cache-Control, ${BACKEND_API_VERSION_HEADER}`
    : fail(`the ${BACKEND_API_VERSION_HEADER} header is not api_version`);
}

async function descriptorIsOpen(run: Run): Promise<string> {
  const { credential } = run.target;
  if (credential === undefined) return skip("needs a credential");
  const { bytes } = needs(run.answer, "descriptor.answers");
  const what = `${DESCRIPTOR} with a credential`;
  const url = new URL(BACKEND_DESCRIPTOR_PATH, run.origin);
  const response = await ask(run, what, url, { credential });
  await expectStatus(response, 200, what);
  return sameBytes(bytes, await readBytes(response, BACKEND_DESCRIPTOR_MAX_BYTES, what))
    ? "the same bytes with a credential"
    : fail("other bytes with a credential than without");
}

// ---------------------------------------------------------------------------------------------------
// catalog
// ---------------------------------------------------------------------------------------------------

async function catalogIds(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const { dataset, unknown } = run.target;
  if (!matchesDatasetId(descriptor, dataset)) return fail("datasets.ids does not match dataset");
  if (!matchesDatasetId(descriptor, unknown)) return fail("datasets.ids does not match unknown");
  return "datasets.ids matches both";
}

async function catalogList(run: Run, descriptor: BackendDescriptor): Promise<string> {
  // No page size: the largest that the descriptor names.
  const url = addressOf(run, catalogListPath(descriptor), "catalog_list");
  const response = await askAsReader(run, "catalog_list", url);
  const document = await readDocument(response, "catalog_list", ANSWER_MAX_BYTES);
  const page = readCatalogListPage(descriptor, document, 0);
  if (!page.ok) return fail(`datasets.list does not read the answer: ${page.reason}`);
  if (page.dropped > 0) {
    return fail(`datasets.ids does not match ${page.dropped} of ${page.read} entries`);
  }
  return page.read === 0 ? skip("the list has no entry to read") : `200, ${page.read} entries`;
}

async function catalogItem(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const url = routeAddress(run, descriptor, "catalog_item", { id: run.target.dataset });
  const response = await askAsReader(run, "catalog_item", url);
  run.item = { document: await readDocument(response, "catalog_item", ANSWER_MAX_BYTES) };
  return "200";
}

async function catalogUnknown(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const url = routeAddress(run, descriptor, "catalog_item", { id: run.target.unknown });
  const response = await askAsReader(run, "catalog_item of unknown", url);
  await expectStatus(response, 404, "catalog_item of unknown");
  await discard(response);
  return "404";
}

// ---------------------------------------------------------------------------------------------------
// manifest
// ---------------------------------------------------------------------------------------------------

const isText = (value: unknown): boolean => typeof value === "string" && value !== "";
const isOptionalText = (value: unknown): boolean =>
  value === undefined || typeof value === "string";

/**
 * The fields of a data-plane manifest entry, `dataPlaneManifestEntrySchema` of nemar-cli's
 * `shared/contract/data-plane.ts` said again without its library; any other field is allowed.
 */
const ENTRY_FIELDS: readonly (readonly [string, (value: unknown) => boolean])[] = [
  ["path", isText],
  ["size", (value) => Number.isSafeInteger(value) && (value as number) >= 0],
  ["bytes_url", isText],
  ["checksum", isOptionalText],
  ["checksum_algorithm", isOptionalText],
  ["url", (value) => value === null || isOptionalText(value)],
  ["error", isOptionalText],
];

/** The first field of a value that keeps it from being a manifest entry, or undefined for an entry. */
function badEntryField(value: unknown): string | undefined {
  return ENTRY_FIELDS.find(([name, holds]) => !holds(resolveJsonPointer(value, `/${name}`)))?.[0];
}

/** The path of `datasetId`'s manifest at the current state of `target.dataset`. */
function manifestAddress(run: Run, descriptor: BackendDescriptor, datasetId: string): URL {
  // Only a backend whose item names the current ref needs the item.
  if (descriptor.datasets.current_ref !== undefined && run.item === undefined) {
    return descriptor.capabilities.includes("catalog")
      ? skip("needs catalog.item")
      : fail("datasets.current_ref is given, and no catalog to read it from");
  }
  const manifest = currentManifestPath(descriptor, datasetId, run.item?.document);
  return manifest.ok ? new URL(manifest.path, run.origin) : fail(`no address: ${manifest.reason}`);
}

async function manifestEntries(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const url = manifestAddress(run, descriptor, run.target.dataset);
  const response = await askAsReader(run, "manifest", url);
  if (response.status === 413) {
    await discard(response);
    return skip("413 at manifest: more files than one answer holds, so give a smaller dataset");
  }
  const document = await readDocument(response, "manifest", MANIFEST_MAX_BYTES);
  if (!Array.isArray(document)) return fail("200 at manifest, but the body is not a bare array");
  if (document.length === 0) return fail("200 at manifest with no entry, where a 404 is due");
  for (const [at, entry] of document.entries()) {
    const field = badEntryField(entry);
    if (field !== undefined) return fail(`entry ${at} of ${document.length} has no valid ${field}`);
  }
  run.entries = document;
  return `200, ${document.length} entries`;
}

type Tracking = "git-tracked" | "annexed";

/** The first entry of the manifest whose bytes git holds, or the first whose bytes git-annex names. */
function firstEntry(run: Run, tracking: Tracking, min = 0): ManifestEntry {
  const entry = needs(run.entries, "manifest.entries").find(
    ({ checksum_algorithm, size }) =>
      (checksum_algorithm === GIT_TRACKED) === (tracking === "git-tracked") && size >= min,
  );
  return entry ?? skip(`the manifest has no ${tracking} file${min > 0 ? " with bytes in it" : ""}`);
}

function manifestBytes(tracking: Tracking): (run: Run) => Promise<string> {
  return async (run) => {
    const { bytes_url, size } = firstEntry(run, tracking);
    const what = `the bytes_url of the first ${tracking} file`;
    const url = httpAddress(run, bytes_url);
    if (url === undefined) return fail(`${what} is no HTTP address`);
    // An edge that compresses an answer takes its Content-Length off, so ask for the bytes as they are.
    const headers = { "Accept-Encoding": "identity" };
    const response = await askAsReader(run, what, url, { method: "HEAD", headers });
    await expectStatus(response, 200, what);
    await discard(response);
    const length = response.headers.get("Content-Length");
    if (length === null) return fail(`no Content-Length header at ${what}`);
    return length === String(size) ? "200" : fail(`Content-Length is not size at ${what}`);
  };
}

// ---------------------------------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------------------------------

function advertisementAddress(
  run: Run,
  descriptor: BackendDescriptor,
  id: string,
  service: "git-upload-pack" | "git-receive-pack",
): URL {
  const repository = routeAddress(run, descriptor, "git", { id });
  return new URL(`${repository.pathname}/info/refs?service=${service}`, run.origin);
}

async function gitAdvertisement(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const { credential, dataset } = run.target;
  if (credential === undefined) return skip("needs a credential");
  const url = advertisementAddress(run, descriptor, dataset, "git-upload-pack");
  const response = await ask(run, "git-upload-pack", url, { credential });
  await expectStatus(response, 200, "git-upload-pack");
  await discard(response);
  return response.headers.get("Content-Type") === GIT_ADVERTISEMENT
    ? "200"
    : fail("the Content-Type header at git-upload-pack is not the advertisement's");
}

async function gitSignIn(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const what = "git-upload-pack without a credential";
  const url = advertisementAddress(run, descriptor, run.target.dataset, "git-upload-pack");
  const response = await ask(run, what, url);
  await expectStatus(response, 401, what);
  await discard(response);
  return response.headers.get("WWW-Authenticate")
    ? "401"
    : fail(`no WWW-Authenticate header at ${what}, so git asks no credential helper`);
}

function gitPush(caller: "reader" | "anyone"): Check {
  return async (run, descriptor) => {
    const { credential, dataset } = run.target;
    if (descriptor.capabilities.includes("upload")) return skip("upload is declared");
    if (caller === "reader" && credential === undefined) return skip("needs a credential");
    const what = `git-receive-pack with${caller === "reader" ? "" : "out"} a credential`;
    const url = advertisementAddress(run, descriptor, dataset, "git-receive-pack");
    const response = await ask(run, what, url, caller === "reader" ? { credential } : {});
    await expectStatus(response, 403, what);
    await discard(response);
    return "403";
  };
}

// ---------------------------------------------------------------------------------------------------
// objects
// ---------------------------------------------------------------------------------------------------

/** The git-annex key of an annexed entry, which only its `bytes_url` holds. */
function annexKey(run: Run, descriptor: BackendDescriptor, entry: ManifestEntry): string {
  const template = descriptor.routes.objects;
  const marked =
    template === undefined
      ? null
      : expandBackendRoute(template, { id: run.target.dataset, key: MARK });
  return (
    valueInAddress(run, marked, entry.bytes_url) ??
    fail("the bytes_url of the first annexed file is not an address of the objects route")
  );
}

async function objectRange(run: Run, descriptor: BackendDescriptor): Promise<string> {
  // An empty object has no first byte to ask for.
  const key = annexKey(run, descriptor, firstEntry(run, "annexed", 1));
  let url = routeAddress(run, descriptor, "objects", { id: run.target.dataset, key });
  let what = "objects";
  const statuses: number[] = [];
  for (;;) {
    const response = await askAsReader(run, what, url, { headers: { Range: "bytes=0-0" } });
    await discard(response);
    statuses.push(response.status);
    if (response.status === 206 || response.status === 200) return statuses.join(", then ");
    // A backend may send a reader on to where the bytes are. The next request is one of ours, so the
    // credential stays behind when the address is another origin's.
    const location = response.headers.get("Location");
    const redirected = response.status >= 300 && response.status < 400 && location !== null;
    if (!redirected) return fail(`${statuses.join(", then ")} at ${what}, not 206 or 200`);
    if (statuses.length > REDIRECTS_MAX) return fail(`more than ${REDIRECTS_MAX} redirects`);
    let next: URL | undefined;
    try {
      next = httpAddress(run, new URL(location, url).href);
    } catch {
      next = undefined;
    }
    if (next === undefined) return fail(`${response.status} at ${what} to no HTTP address`);
    url = next;
    what = "the address objects redirects to";
  }
}

/** A key of the same kind that nothing has: the same size and extension under the digest zero. */
function absentKey(key: string): string {
  const absent = key.replace(/--[0-9a-f]{32,}/, (digest) => `--${"0".repeat(digest.length - 2)}`);
  return absent === key ? ABSENT_KEY : absent;
}

async function objectUnknown(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const key = absentKey(annexKey(run, descriptor, firstEntry(run, "annexed")));
  const url = routeAddress(run, descriptor, "objects", { id: run.target.dataset, key });
  const response = await askAsReader(run, "objects of an unknown key", url);
  await expectStatus(response, 404, "objects of an unknown key");
  await discard(response);
  return "404";
}

// ---------------------------------------------------------------------------------------------------
// errors: "not here" and "not yours" are one answer
// ---------------------------------------------------------------------------------------------------

/**
 * A case that asks one route for `dataset` and for `unknown` as an account that may read neither. The
 * two answers must be one, or the route tells a stranger which datasets exist. `addressFor` builds the
 * route's address for an id, everything else in it the same.
 */
function oneAnswer(
  what: string,
  addressFor: (run: Run, descriptor: BackendDescriptor) => (id: string) => URL,
): Check {
  return async (run, descriptor) => {
    const { otherCredential, dataset, unknown } = run.target;
    if (otherCredential === undefined) return skip("needs another account's credential");
    const address = addressFor(run, descriptor);
    const answerFor = async (id: string) => {
      const response = await ask(run, what, address(id), { credential: otherCredential });
      return { status: response.status, body: await readBytes(response, ANSWER_MAX_BYTES, what) };
    };
    const notYours = await answerFor(dataset);
    const notHere = await answerFor(unknown);
    if (notYours.status !== notHere.status) {
      return fail(`${notYours.status} at ${what} of dataset, ${notHere.status} of unknown`);
    }
    // One answer to a refused credential, a limit or a fault says nothing of who may read what.
    if (notYours.status !== 404 && notYours.status !== 403) {
      return fail(`${notYours.status} at ${what} of both, not 404 or 403`);
    }
    return sameBytes(notYours.body, notHere.body)
      ? `${notYours.status} for both`
      : fail(`${notYours.status} at ${what} of both, with another body for each`);
  };
}

const errorsItem = oneAnswer(
  "catalog_item",
  (run, descriptor) => (id) => routeAddress(run, descriptor, "catalog_item", { id }),
);

const errorsManifest = oneAnswer(
  "manifest",
  (run, descriptor) => (id) => manifestAddress(run, descriptor, id),
);

const errorsGit = oneAnswer(
  "git-upload-pack",
  (run, descriptor) => (id) => advertisementAddress(run, descriptor, id, "git-upload-pack"),
);

const errorsObject = oneAnswer("objects", (run, descriptor) => {
  const key = annexKey(run, descriptor, firstEntry(run, "annexed"));
  return (id) => routeAddress(run, descriptor, "objects", { id, key });
});

const errorsFile = oneAnswer("files", (run, descriptor) => {
  const { path, bytes_url } = firstEntry(run, "git-tracked");
  const { files } = descriptor.routes;
  // A backend may take only a full commit id here, which no other answer has to name.
  const marked =
    files === undefined
      ? null
      : expandBackendRoute(files, { id: run.target.dataset, ref: MARK, path });
  const ref =
    valueInAddress(run, marked, bytes_url) ??
    fail("the bytes_url of the first git-tracked file is not an address of the files route");
  return (id) => routeAddress(run, descriptor, "files", { id, ref, path });
});

// ---------------------------------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------------------------------

/** Answers what a pass says; anything else ends the case ({@link fail}, {@link skip}). */
type Check = (run: Run, descriptor: BackendDescriptor) => Promise<string>;

type Case = { readonly id: string } & (
  | { readonly capability: "descriptor"; readonly check: (run: Run) => Promise<string> }
  | {
      readonly capability: BackendCapability;
      /** An optional route the case asks: a backend that does not give it has no such case. */
      readonly route?: BackendRouteName;
      readonly check: Check;
    }
);

/** Every case, in the order they run: a later one uses what an earlier one read. */
const CASES: readonly Case[] = [
  { id: "descriptor.answers", capability: "descriptor", check: descriptorAnswers },
  { id: "descriptor.parses", capability: "descriptor", check: descriptorParses },
  { id: "descriptor.version", capability: "descriptor", check: descriptorVersion },
  { id: "descriptor.words", capability: "descriptor", check: descriptorWords },
  { id: "descriptor.capabilities", capability: "descriptor", check: descriptorCapabilities },
  { id: "descriptor.paths", capability: "descriptor", check: descriptorPaths },
  { id: "descriptor.headers", capability: "descriptor", check: descriptorHeaders },
  { id: "descriptor.open", capability: "descriptor", check: descriptorIsOpen },
  { id: "catalog.ids", capability: "catalog", check: catalogIds },
  { id: "catalog.list", capability: "catalog", check: catalogList },
  { id: "catalog.item", capability: "catalog", check: catalogItem },
  { id: "catalog.unknown", capability: "catalog", check: catalogUnknown },
  { id: "manifest.entries", capability: "manifest", check: manifestEntries },
  { id: "manifest.git-tracked", capability: "manifest", check: manifestBytes("git-tracked") },
  { id: "manifest.annexed", capability: "manifest", check: manifestBytes("annexed") },
  { id: "git.advertisement", capability: "git", check: gitAdvertisement },
  { id: "git.sign-in", capability: "git", check: gitSignIn },
  { id: "git.no-push", capability: "git", check: gitPush("reader") },
  { id: "git.no-push-anonymous", capability: "git", check: gitPush("anyone") },
  { id: "objects.range", capability: "objects", check: objectRange },
  { id: "objects.unknown", capability: "objects", check: objectUnknown },
  { id: "errors.item", capability: "catalog", check: errorsItem },
  { id: "errors.manifest", capability: "manifest", check: errorsManifest },
  { id: "errors.object", capability: "objects", check: errorsObject },
  { id: "errors.file", capability: "manifest", route: "files", check: errorsFile },
  { id: "errors.git", capability: "git", check: errorsGit },
];

/** Runs one case, or answers null when the descriptor does not declare what it asks about. */
async function runCase(
  one: Case,
  run: Run,
): Promise<Pick<CaseResult, "outcome" | "detail"> | null> {
  try {
    if (one.capability === "descriptor") return { outcome: "pass", detail: await one.check(run) };
    const { descriptor } = run;
    if (!descriptor?.capabilities.includes(one.capability)) return null;
    if (one.route !== undefined && descriptor.routes[one.route] === undefined) return null;
    return { outcome: "pass", detail: await one.check(run, descriptor) };
  } catch (error) {
    // Anything else is a fault of the suite itself, and no verdict on the backend.
    if (!(error instanceof CaseEnd)) throw error;
    return { outcome: error.outcome, detail: error.message };
  }
}

/**
 * Asks a backend every case of the suite, in order, and answers one result for each: the descriptor's
 * always, and a capability's only when the descriptor declares it. It rejects only for a `base` that is
 * no bare origin, or a fault of its own; whatever the backend does is a result.
 */
export async function runBackendConformance(target: ConformanceTarget): Promise<CaseResult[]> {
  const { origin } = new URL(target.base);
  if (origin !== target.base.replace(/\/$/, "")) {
    throw new TypeError("base must be a bare origin, as https://api.example.org");
  }
  const run: Run = { target, origin };
  const results: CaseResult[] = [];
  for (const one of CASES) {
    const result = await runCase(one, run);
    if (result !== null) results.push({ id: one.id, capability: one.capability, ...result });
  }
  return results;
}
