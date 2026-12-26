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
 * `fetch` to follow. What it reads of an answer is bounded, as the contract asks of every client, and so
 * is the time it waits: a backend that never answers is a failure, never a run that hangs.
 *
 * WHAT IT SAYS. A `detail` holds statuses, header names, field names, counts and the contract's own
 * words, never a credential, a body or an address: it goes into public CI logs. At most
 * {@link BACKEND_TEXT_MAX} of its characters are the backend's choice.
 *
 * WHAT A PASS MEANS. A case passes only on what it saw. One that could not be asked, or whose answer
 * would be the same from a backend that does it wrong, is `skipped`; and one that a declared capability
 * keeps from being asked, because another is not declared, fails.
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
  BACKEND_LIST_PAGES_MAX,
  type BackendCapability,
  type BackendCatalogPage,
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
export interface ConformanceHeader {
  readonly header: string;
  readonly value: string;
}

/** An account, by what its client sends. */
export interface ConformanceCredential extends ConformanceHeader {
  /**
   * What git sends for the same account: `Basic`, with the API key as the password (ADR 0114). Without
   * it, the cases that ask the git route as this account are skipped.
   */
  readonly git?: ConformanceHeader;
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
  /**
   * The dataset the `errors` cases ask about: one that `credential` may read and `otherCredential` may
   * not. `dataset` when it is not given, which fails those cases when everyone may read `dataset`.
   */
  readonly restricted?: string;
  readonly credential?: ConformanceCredential;
  /** An account that may not read `restricted`. */
  readonly otherCredential?: ConformanceCredential;
  /** The longest one request may take, its body included, in milliseconds. */
  readonly requestTimeoutMs?: number;
  /** The longest the whole run may take, in milliseconds. */
  readonly runTimeoutMs?: number;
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

/**
 * The deadlines when the caller gives none. Two minutes let the largest manifest the suite reads
 * through at just over 1 MiB a second, and ten hold a hundred requests of an ordinary backend many
 * times over.
 */
const REQUEST_TIMEOUT_MS = 120_000;
const RUN_TIMEOUT_MS = 600_000;

/** The longest a timer can be set for; a longer one fires at once. */
const TIMEOUT_MAX_MS = 2 ** 31 - 1;

/** The most redirects followed from a file's address to its bytes. */
const REDIRECTS_MAX = 5;

/** The most characters of one detail that a backend chose, as so many names of so many characters. */
const BACKEND_TEXT_MAX = 200;
const NAMES_MAX = 5;
const NAME_MAX = BACKEND_TEXT_MAX / NAMES_MAX;

/** The media type of git's smart HTTP advertisement of a fetch, which git compares whole. */
const GIT_ADVERTISEMENT = "application/x-git-upload-pack-advertisement";

/** The `checksum_algorithm` of a manifest entry whose bytes git itself holds; any other is annexed. */
const GIT_TRACKED = "git";

/** A git-annex key no backend holds: an object of one byte cannot have the digest zero. */
const ABSENT_KEY = `SHA256E-s1--${"0".repeat(64)}`;

/** A ref no dataset has. */
const ABSENT_REF = "conformance-no-such-ref";

/** Stands in a route for the value to be read out of an address ({@link valueInAddress}). */
const MARK = "conformance-mark";

/** Asks for the bytes as they are: an edge that compresses an answer takes its Content-Length off. */
const AS_IS = { "Accept-Encoding": "identity" };

/**
 * The headers that one of two answers may have alone, by chance. Any other that only one of them has
 * tells a stranger which is which.
 */
const IGNORED_HEADERS: Readonly<Record<string, string>> = {
  date: "the clock, which a server may leave out",
  age: "there only when a cache on the way answered",
  "cf-ray": "an id of the request, given by the edge",
  "x-request-id": "an id of the request",
  "request-id": "an id of the request",
};

/**
 * The headers whose values two refusals must share. The first three can name what is behind the
 * refusal, and a HEAD, which has no body to compare, can give its size away in the last.
 */
const COMPARED_HEADERS = ["ETag", "Location", "WWW-Authenticate", "Content-Length"] as const;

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
  /** The words of the credentials, in lower case, which no detail may repeat. */
  readonly secrets: readonly string[];
  readonly requestTimeoutMs: number;
  readonly runTimeoutMs: number;
  /** When the run ends, on the clock of `performance.now()`. */
  readonly endsAt: number;
  /** The run's deadline has passed: no case is asked any more. */
  over?: boolean;
  /** The descriptor's answer to a caller with no credential. */
  answer?: { readonly headers: Headers; readonly bytes: Uint8Array; readonly document: unknown };
  descriptor?: BackendDescriptor;
  /** How many entries the largest first page of the list held. */
  listed?: number;
  /** The catalog item answer of `target.dataset`. */
  item?: { readonly document: unknown };
  entries?: readonly ManifestEntry[];
  /** The manifest of `target.restricted`, when it is another dataset, as its reader is given it. */
  restrictedEntries?: Promise<readonly ManifestEntry[]>;
}

/** `value`, or the end of a case that cannot go on because the case `id` did not pass. */
function needs<T>(value: T | undefined, id: string): T {
  return value === undefined ? skip(`needs ${id}`) : value;
}

/** A name out of an answer, as a detail may hold it: a plain word, never text that could be more. */
function printable(name: string): string {
  return name.length <= NAME_MAX && /^[\w.-]+$/.test(name) ? name : "(no plain word)";
}

const listOfNames = (names: readonly string[]): string => names.slice(0, NAMES_MAX).join(", ");

// ---------------------------------------------------------------------------------------------------
// Asking and reading
// ---------------------------------------------------------------------------------------------------

/** How much of a body to read, and whether its bytes are wanted or only their number. */
interface Reading {
  readonly max: number;
  readonly keep: boolean;
}

interface Ask {
  readonly method?: "GET" | "HEAD";
  readonly headers?: Readonly<Record<string, string>>;
  readonly credential?: ConformanceHeader | undefined;
  /** What to read of an answer, by its status. A body nobody asks for is let go of. */
  readonly read?: (status: number, headers: Headers) => Reading | undefined;
}

interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly bytes: Uint8Array;
  /** How many bytes were read. */
  readonly length: number;
  /** The body is longer than what was to be read of it, which is this many bytes. */
  readonly longerThan?: number;
}

/** Reads the body of a 200, whole. */
const wholeDocument =
  (max: number) =>
  (status: number): Reading | undefined =>
    status === 200 ? { max, keep: true } : undefined;

/** Reads the body of anything but a success, to compare it. */
const refusalBody = (status: number): Reading | undefined =>
  status >= 200 && status < 300 ? undefined : { max: ANSWER_MAX_BYTES, keep: true };

/** What kept a request from being answered, in one word: the message can hold an address or a header. */
function errorWord(error: unknown): string {
  if (!(error instanceof Error)) return "error";
  const { code } = error as Error & { readonly code?: unknown };
  return printable(typeof code === "string" ? code : error.name);
}

/**
 * One request and its answer. THE CREDENTIAL IS ATTACHED HERE AND NOWHERE ELSE, and only to an address
 * on the backend's own origin (ADR 0114): a manifest or a redirect may name any other.
 *
 * The deadline covers the body too, and does not trust `fetch` to give up when it is told to.
 */
async function ask(run: Run, what: string, url: URL, options: Ask = {}): Promise<Answer> {
  const left = run.endsAt - performance.now();
  const lastOfRun = left <= run.requestTimeoutMs;
  const runIsOver = `the run's ${run.runTimeoutMs} ms were over before ${what} had answered`;
  if (left <= 0) {
    run.over = true;
    return fail(runIsOver);
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => {
        if (lastOfRun) run.over = true;
        const late = `no whole answer at ${what} in ${run.requestTimeoutMs} ms`;
        reject(new CaseEnd("fail", lastOfRun ? runIsOver : late));
        controller.abort();
      },
      Math.min(left, run.requestTimeoutMs),
    );
  });
  try {
    return await Promise.race([exchange(run, what, url, options, controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function exchange(
  run: Run,
  what: string,
  url: URL,
  { method = "GET", headers: given, credential, read }: Ask,
  signal: AbortSignal,
): Promise<Answer> {
  const headers: Record<string, string> = { ...given };
  if (credential !== undefined && url.origin === run.origin) {
    headers[credential.header] = credential.value;
  }
  let response: Response;
  try {
    const request = new Request(url.href, { method, headers, redirect: "manual", signal });
    response = await run.target.fetch(request);
  } catch (error) {
    return fail(`no answer at ${what} (${errorWord(error)})`);
  }
  const { status } = response;
  const reading = read?.(status, response.headers);
  if (reading === undefined) {
    // A body that is broken already has nothing left to let go of, and the case has its status.
    await response.body?.cancel().catch(() => {});
    return { status, headers: response.headers, bytes: new Uint8Array(0), length: 0 };
  }
  return { status, headers: response.headers, ...(await readBody(response, reading, what)) };
}

/** A body up to `max` bytes, and whether there was more. */
async function readBody(
  response: Response,
  { max, keep }: Reading,
  what: string,
): Promise<Pick<Answer, "bytes" | "length" | "longerThan">> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (reader !== undefined) {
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
      return { bytes: new Uint8Array(0), length, longerThan: max };
    }
    if (keep) chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(keep ? length : 0);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return { bytes, length };
}

/**
 * One request as `target.credential`. A 401 to a run that has none is not the backend's failure: the
 * case needs a credential.
 */
async function askAsReader(run: Run, what: string, url: URL, options: Ask = {}): Promise<Answer> {
  const { credential } = run.target;
  const answer = await ask(run, what, url, { ...options, credential });
  return answer.status === 401 && credential === undefined
    ? skip(`401 at ${what}: needs a credential`)
    : answer;
}

/**
 * The same, following a redirect to where the bytes are, as a reader does. Each step is a request of
 * ours, so the credential stays behind when the address is another origin's.
 */
async function askForBytes(
  run: Run,
  what: string,
  url: URL,
  options: Ask,
): Promise<{ readonly answer: Answer; readonly statuses: string }> {
  const statuses: number[] = [];
  let address = url;
  let at = what;
  for (;;) {
    const answer = await askAsReader(run, at, address, options);
    statuses.push(answer.status);
    const location = answer.headers.get("Location");
    if (answer.status < 300 || answer.status > 399 || location === null) {
      return { answer, statuses: statuses.join(", then ") };
    }
    if (statuses.length > REDIRECTS_MAX) return fail(`more than ${REDIRECTS_MAX} redirects`);
    const next = httpAddress(location, address.href);
    if (next === undefined) return fail(`${answer.status} at ${at} to no HTTP address`);
    address = next;
    at = `where ${what} redirects to`;
  }
}

/** Ends the case unless the answer has this status. */
function expectStatus(answer: Answer, status: number, what: string): void {
  if (answer.status !== status) fail(`${answer.status} at ${what}, not ${status}`);
}

/** The bytes of a 200, or the end of the case: part of an answer is never judged. */
function bytesOf(answer: Answer, what: string): Uint8Array {
  expectStatus(answer, 200, what);
  return answer.longerThan === undefined
    ? answer.bytes
    : fail(`200 at ${what}, longer than the ${answer.longerThan} bytes the suite reads`);
}

function textOf(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The JSON document of a 200, or the end of the case. */
function documentOf(answer: Answer, what: string): unknown {
  const text = textOf(bytesOf(answer, what));
  try {
    if (text !== undefined) return JSON.parse(text);
  } catch {
    // Said below, as for bytes that are no text.
  }
  return fail(`200 at ${what}, but the body is not JSON`);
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
  const url = httpAddress(address, run.origin);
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

/** `address` as a reader at `from` resolves it, or undefined unless it is for HTTP. */
function httpAddress(address: string, from: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(address, from);
  } catch {
    return undefined;
  }
  return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
}

// ---------------------------------------------------------------------------------------------------
// descriptor
// ---------------------------------------------------------------------------------------------------

const DESCRIPTOR = "the descriptor's path";

const descriptorAddress = (run: Run): URL => new URL(BACKEND_DESCRIPTOR_PATH, run.origin);

async function descriptorAnswers(run: Run): Promise<string> {
  const read = wholeDocument(BACKEND_DESCRIPTOR_MAX_BYTES);
  const answer = await ask(run, DESCRIPTOR, descriptorAddress(run), { read });
  const document = documentOf(answer, DESCRIPTOR);
  run.answer = { headers: answer.headers, bytes: answer.bytes, document };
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

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * What the parser left out: every key and word of the raw document, at any depth the contract gives a
 * meaning to, that is not in what the parser `kept` of it.
 */
function leftOut(raw: unknown, kept: unknown, at = ""): string[] {
  if (Array.isArray(raw) && Array.isArray(kept)) {
    const words = raw.filter((word) => !kept.includes(word));
    return words.map((word) => `${at}: ${printable(String(word))}`);
  }
  if (!isObject(raw) || !isObject(kept)) return [];
  const inside = at === "" ? "" : `${at}.`;
  return Object.entries(raw).flatMap(([key, value]) =>
    Object.hasOwn(kept, key)
      ? leftOut(value, kept[key], `${inside}${key}`)
      : [`${inside}${printable(key)}`],
  );
}

async function descriptorWords(run: Run): Promise<string> {
  const { document } = needs(run.answer, "descriptor.answers");
  const unknown = leftOut(document, needs(run.descriptor, "descriptor.parses"));
  // No auth method at all is the parser's refusal; none that it knows is a word it left out.
  return unknown.length === 0
    ? "every key and word is the contract's"
    : fail(`not in contract version ${BACKEND_CONTRACT_VERSION}: ${listOfNames(unknown)}`);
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

/** A place in the document, cut off where a detail may hold no more of it. */
const placeIn = (at: string, key: string): string => {
  const place = `${at}/${printable(key)}`;
  return place.length <= BACKEND_TEXT_MAX ? place : `${place.slice(0, BACKEND_TEXT_MAX - 3)}...`;
};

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
      left.push({ at: placeIn(at, key), value: member });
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

async function descriptorHead(run: Run): Promise<string> {
  const { headers } = needs(run.answer, "descriptor.answers");
  const what = `HEAD of ${DESCRIPTOR}`;
  const answer = await ask(run, what, descriptorAddress(run), { method: "HEAD" });
  expectStatus(answer, 200, what);
  for (const name of ["Cache-Control", BACKEND_API_VERSION_HEADER]) {
    if (answer.headers.get(name) !== headers.get(name)) {
      return fail(`the ${name} header at ${what} is not that of a GET`);
    }
  }
  return "200";
}

async function descriptorIsOpen(run: Run): Promise<string> {
  const { credential } = run.target;
  if (credential === undefined) return skip("needs a credential");
  const { bytes } = needs(run.answer, "descriptor.answers");
  const what = `${DESCRIPTOR} with a credential`;
  const read = wholeDocument(BACKEND_DESCRIPTOR_MAX_BYTES);
  const answer = await ask(run, what, descriptorAddress(run), { credential, read });
  return sameBytes(bytes, bytesOf(answer, what))
    ? "the same bytes with a credential"
    : fail("other bytes with a credential than without");
}

/** Whether a text is an OpenAPI document, in either of its two notations, by its version field. */
function isOpenApi(text: string): boolean {
  try {
    return typeof resolveJsonPointer(JSON.parse(text), "/openapi") === "string";
  } catch {
    return /^openapi:\s*["']?[0-9]/m.test(text);
  }
}

async function descriptorOpenApi(run: Run): Promise<string> {
  const { openapi } = needs(run.descriptor, "descriptor.parses");
  const url = new URL(openapi.path, run.origin);
  const read = wholeDocument(ANSWER_MAX_BYTES);
  let answer = await ask(run, "openapi.path", url, { read });
  let said = "200";
  if (openapi.auth === "required") {
    if (answer.status !== 401 && answer.status !== 403) {
      return fail(
        `${answer.status} at openapi.path without a credential, and openapi.auth is required`,
      );
    }
    said = `${answer.status} without a credential`;
    const { credential } = run.target;
    if (credential === undefined) return skip(`${said}, and with one: needs a credential`);
    answer = await ask(run, "openapi.path", url, { credential, read });
    said += ", 200 with one";
  }
  const text = textOf(bytesOf(answer, "openapi.path"));
  return text !== undefined && isOpenApi(text)
    ? said
    : fail("200 at openapi.path, but no OpenAPI document");
}

// ---------------------------------------------------------------------------------------------------
// catalog
// ---------------------------------------------------------------------------------------------------

async function catalogIds(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const { dataset, unknown, restricted = dataset } = run.target;
  for (const [name, id] of Object.entries({ dataset, unknown, restricted })) {
    if (!matchesDatasetId(descriptor, id)) return fail(`datasets.ids does not match ${name}`);
  }
  return "datasets.ids matches each";
}

type ReadPage = Extract<BackendCatalogPage, { readonly ok: true }>;

/** One page of the list as the contract's own function reads it, or the end of the case. */
function pageOf(
  descriptor: BackendDescriptor,
  answer: Answer,
  what: string,
  readBefore: number,
  limit?: number,
): ReadPage {
  const page = readCatalogListPage(descriptor, documentOf(answer, what), readBefore, limit);
  return page.ok ? page : fail(`datasets.list does not read the answer at ${what}: ${page.reason}`);
}

async function catalogList(run: Run, descriptor: BackendDescriptor): Promise<string> {
  // No page size: the largest that the descriptor names.
  const url = addressOf(run, catalogListPath(descriptor), "catalog_list");
  const read = wholeDocument(ANSWER_MAX_BYTES);
  const answer = await askAsReader(run, "catalog_list", url, { read });
  const page = pageOf(descriptor, answer, "catalog_list", 0);
  if (page.dropped > 0) {
    return fail(`datasets.ids does not match ${page.dropped} of ${page.read} entries`);
  }
  run.listed = page.read;
  return page.read === 0 ? skip("the list has no entry to read") : `200, ${page.read} entries`;
}

async function catalogPaging(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const paging = descriptor.datasets.list?.paging;
  const read = wholeDocument(ANSWER_MAX_BYTES);
  const firstUrl = addressOf(run, catalogListPath(descriptor, 1), "catalog_list");
  const first = pageOf(
    descriptor,
    await askAsReader(run, "the first page", firstUrl, { read }),
    "the first page",
    0,
    1,
  );
  if (paging?.style !== "none" && paging?.limit !== undefined && first.read > 1) {
    return fail(`${first.read} entries in a page that was asked to hold 1`);
  }
  if (first.next === null || first.read === 0) return skip("the list has one page");
  const nextUrl = addressOf(run, first.next, "catalog_list");
  const second = pageOf(
    descriptor,
    await askAsReader(run, "the next page", nextUrl, { read }),
    "the next page",
    first.read,
    1,
  );
  const seen = new Set(first.entries.map(({ id }) => id));
  if (second.entries.length > 0 && second.entries.every(({ id }) => seen.has(id))) {
    return fail("the next page holds the entries of the first again");
  }
  // With an offset, a page with no entry ends the list; with a cursor it says nothing.
  if (paging?.style === "offset" && second.read === 0 && (run.listed ?? 0) > first.read) {
    return fail(`the next page is empty, and the list has ${run.listed} entries`);
  }
  return `${first.read} entries, then ${second.read} others`;
}

async function catalogItem(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const url = routeAddress(run, descriptor, "catalog_item", { id: run.target.dataset });
  const read = wholeDocument(ANSWER_MAX_BYTES);
  const answer = await askAsReader(run, "catalog_item", url, { read });
  run.item = { document: documentOf(answer, "catalog_item") };
  return "200";
}

async function catalogUnknown(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const url = routeAddress(run, descriptor, "catalog_item", { id: run.target.unknown });
  expectStatus(
    await askAsReader(run, "catalog_item of unknown", url),
    404,
    "catalog_item of unknown",
  );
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

/** The path of `datasetId`'s manifest at the current state of the dataset whose item this is. */
function manifestAddress(
  run: Run,
  descriptor: BackendDescriptor,
  datasetId: string,
  item: Run["item"],
): URL {
  // Only a backend whose item names the current ref needs the item.
  if (descriptor.datasets.current_ref !== undefined && item === undefined) {
    return descriptor.capabilities.includes("catalog")
      ? skip("needs catalog.item")
      : fail("datasets.current_ref is given, and no catalog to read it from");
  }
  const manifest = currentManifestPath(descriptor, datasetId, item?.document);
  return manifest.ok ? new URL(manifest.path, run.origin) : fail(`no address: ${manifest.reason}`);
}

const readManifest = wholeDocument(MANIFEST_MAX_BYTES);

/** The entries of a manifest answer, or the end of the case. */
function entriesOf(answer: Answer, what: string): readonly ManifestEntry[] {
  if (answer.status === 413) {
    return skip(`413 at ${what}: more files than one answer holds, so give a smaller dataset`);
  }
  const document = documentOf(answer, what);
  if (!Array.isArray(document)) return fail(`200 at ${what}, but the body is not a bare array`);
  if (document.length === 0) return fail(`200 at ${what} with no entry, where a 404 is due`);
  for (const [at, entry] of document.entries()) {
    const field = badEntryField(entry);
    if (field !== undefined) return fail(`entry ${at} of ${document.length} has no valid ${field}`);
  }
  return document;
}

async function manifestEntries(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const url = manifestAddress(run, descriptor, run.target.dataset, run.item);
  const answer = await askAsReader(run, "manifest", url, { read: readManifest });
  run.entries = entriesOf(answer, "manifest");
  return `200, ${run.entries.length} entries`;
}

/** The entries of `target.dataset`, for a case of a capability that is told of its files by them. */
function knownEntries(run: Run, descriptor: BackendDescriptor): readonly ManifestEntry[] {
  // Not skipped: a backend could otherwise keep a route from being asked by not declaring another.
  if (!descriptor.capabilities.includes("manifest")) {
    return fail("manifest is not declared, so no file is known to ask for");
  }
  return needs(run.entries, "manifest.entries");
}

type Tracking = "git-tracked" | "annexed";

/** The first entry whose bytes git holds, or the first whose bytes git-annex names. */
function firstEntry(
  entries: readonly ManifestEntry[],
  tracking: Tracking,
  minSize = 0,
): ManifestEntry {
  const entry = entries.find(
    ({ checksum_algorithm, size }) =>
      (checksum_algorithm === GIT_TRACKED) === (tracking === "git-tracked") && size >= minSize,
  );
  const withBytes = minSize > 0 ? " with bytes in it" : "";
  return entry ?? skip(`the manifest has no ${tracking} file${withBytes}`);
}

/** The address of a file's bytes, which a manifest may give on any origin. */
function bytesAddress(run: Run, { bytes_url }: ManifestEntry, what: string): URL {
  return httpAddress(bytes_url, run.origin) ?? fail(`${what} is no HTTP address`);
}

/** The Content-Length of a HEAD, held to the entry's size. */
function expectLength(answer: Answer, size: number, what: string): void {
  const length = answer.headers.get("Content-Length");
  if (length === null) fail(`no Content-Length header at ${what}`);
  if (length !== String(size)) fail(`Content-Length is not size at ${what}`);
}

const FIRST_TRACKED = "the bytes_url of the first git-tracked file";
const FIRST_ANNEXED = "the bytes_url of the first annexed file";

async function manifestTracked(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const entry = firstEntry(knownEntries(run, descriptor), "git-tracked");
  const url = bytesAddress(run, entry, FIRST_TRACKED);
  const answer = await askAsReader(run, FIRST_TRACKED, url, { method: "HEAD", headers: AS_IS });
  expectStatus(answer, 200, FIRST_TRACKED);
  expectLength(answer, entry.size, FIRST_TRACKED);
  return "200";
}

async function manifestTrackedRead(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const entry = firstEntry(knownEntries(run, descriptor), "git-tracked");
  const url = bytesAddress(run, entry, FIRST_TRACKED);
  // Counted, not believed: the answer to a HEAD comes out of the manifest on both sides.
  const read = (status: number) => (status === 200 ? { max: entry.size, keep: false } : undefined);
  const answer = await askAsReader(run, FIRST_TRACKED, url, { headers: AS_IS, read });
  expectStatus(answer, 200, FIRST_TRACKED);
  if (answer.longerThan !== undefined) return fail(`more bytes than size at ${FIRST_TRACKED}`);
  return answer.length === entry.size
    ? "200, as many bytes as size"
    : fail(`fewer bytes than size at ${FIRST_TRACKED}`);
}

async function manifestAnnexed(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const entry = firstEntry(knownEntries(run, descriptor), "annexed");
  const url = bytesAddress(run, entry, FIRST_ANNEXED);
  const asked = { method: "HEAD", headers: AS_IS } as const;
  const { answer, statuses } = await askForBytes(run, FIRST_ANNEXED, url, asked);
  if (answer.status !== 200) return fail(`${statuses} at ${FIRST_ANNEXED}, not 200`);
  expectLength(answer, entry.size, FIRST_ANNEXED);
  return statuses;
}

/** The ref in a git-tracked file's address, when that is an address of the `files` route. */
function refInAddress(
  run: Run,
  descriptor: BackendDescriptor,
  datasetId: string,
  { path, bytes_url }: ManifestEntry,
): string | undefined {
  const { files } = descriptor.routes;
  if (files === undefined) return undefined;
  const marked = expandBackendRoute(files, { id: datasetId, ref: MARK, path });
  return valueInAddress(run, marked, bytes_url);
}

const listing = (entries: readonly ManifestEntry[]): string =>
  JSON.stringify(entries.map(({ path, size }) => [path, size]).sort());

async function manifestAtRef(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const entries = needs(run.entries, "manifest.entries");
  const { dataset: id } = run.target;
  const { current_ref } = descriptor.datasets;
  const ref =
    current_ref === undefined
      ? refInAddress(run, descriptor, id, firstEntry(entries, "git-tracked"))
      : resolveJsonPointer(run.item?.document, current_ref);
  if (typeof ref !== "string") return skip("no address names the ref of the current state");
  const what = "manifest at the current state's ref";
  const url = routeAddress(run, descriptor, "manifest", { id, ref });
  const named = entriesOf(await askAsReader(run, what, url, { read: readManifest }), what);
  if (listing(named) !== listing(entries)) return fail(`other files at ${what} than without a ref`);
  // A route that ignores its query would have passed so far.
  const absent = routeAddress(run, descriptor, "manifest", { id, ref: ABSENT_REF });
  const nowhere = "manifest at a ref that does not exist";
  expectStatus(await askAsReader(run, nowhere, absent), 404, nowhere);
  return "the same files at its ref, 404 at none";
}

// ---------------------------------------------------------------------------------------------------
// Two answers that must be one
// ---------------------------------------------------------------------------------------------------

function headerNames(headers: Headers): string[] {
  const names: string[] = [];
  headers.forEach((_value, name) => {
    if (!Object.hasOwn(IGNORED_HEADERS, name.toLowerCase())) names.push(name.toLowerCase());
  });
  return names;
}

/** The name of a header of an answer to a credential, which it could repeat. */
const headerWord = ({ secrets }: Run, name: string): string =>
  secrets.some((secret) => secret.includes(name) || name.includes(secret))
    ? "(not named here)"
    : printable(name);

/** How a caller could tell two answers apart, or undefined when it could not. */
function difference(run: Run, a: Answer, b: Answer): string | undefined {
  if (a.status !== b.status) return `the status, ${a.status} and ${b.status}`;
  if (a.longerThan !== undefined || b.longerThan !== undefined) {
    return `a body longer than the ${ANSWER_MAX_BYTES} bytes the suite reads`;
  }
  if (!sameBytes(a.bytes, b.bytes)) return "the body";
  const [ofA, ofB] = [headerNames(a.headers), headerNames(b.headers)];
  const alone = [
    ...ofA.filter((name) => !ofB.includes(name)),
    ...ofB.filter((name) => !ofA.includes(name)),
  ];
  if (alone.length > 0) {
    return `a header only one has: ${listOfNames(alone.map((name) => headerWord(run, name)))}`;
  }
  const changed = COMPARED_HEADERS.filter((name) => a.headers.get(name) !== b.headers.get(name));
  return changed.length > 0 ? `the value of ${changed.join(", ")}` : undefined;
}

/** Fails unless `answer`, which was for a dataset that is here, is also the answer for `unknown`. */
async function expectSameForUnknown(
  run: Run,
  what: string,
  answer: Answer,
  unknown: URL,
  options: Ask,
): Promise<void> {
  const other = await ask(run, `${what} of unknown`, unknown, options);
  const by = difference(run, answer, other);
  if (by !== undefined) fail(`${what} tells a dataset from unknown by ${by}`);
}

// ---------------------------------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------------------------------

function advertisementAddress(
  run: Run,
  descriptor: BackendDescriptor,
  id: string,
  service: "git-upload-pack" | "git-receive-pack" = "git-upload-pack",
): URL {
  const repository = routeAddress(run, descriptor, "git", { id });
  return new URL(`${repository.pathname}/info/refs?service=${service}`, run.origin);
}

async function gitAdvertisement(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const credential = run.target.credential?.git;
  if (credential === undefined) return skip("needs a git credential");
  const url = advertisementAddress(run, descriptor, run.target.dataset);
  const answer = await ask(run, "git-upload-pack", url, { credential });
  expectStatus(answer, 200, "git-upload-pack");
  return answer.headers.get("Content-Type") === GIT_ADVERTISEMENT
    ? "200"
    : fail("the Content-Type header at git-upload-pack is not the advertisement's");
}

/** Whether a `WWW-Authenticate` value, a list of challenges, has one of the scheme git answers. */
const offersBasic = (challenges: string): boolean => /(?:^|,)\s*Basic(?:\s|,|$)/i.test(challenges);

async function gitSignIn(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const { dataset, unknown } = run.target;
  const what = "git-upload-pack without a credential";
  const url = advertisementAddress(run, descriptor, dataset);
  const answer = await ask(run, what, url, { read: refusalBody });
  expectStatus(answer, 401, what);
  const challenges = answer.headers.get("WWW-Authenticate");
  if (challenges === null) {
    return fail(`no WWW-Authenticate header at ${what}, so git asks no credential helper`);
  }
  if (!offersBasic(challenges)) return fail(`WWW-Authenticate at ${what} does not offer Basic`);
  const absent = advertisementAddress(run, descriptor, unknown);
  await expectSameForUnknown(run, what, answer, absent, { read: refusalBody });
  return "401 for both, offering Basic";
}

function gitPush(caller: "reader" | "anyone"): Check {
  return async (run, descriptor) => {
    const { dataset, unknown } = run.target;
    if (descriptor.capabilities.includes("upload")) return skip("upload is declared");
    const credential = caller === "reader" ? run.target.credential?.git : undefined;
    if (caller === "reader" && credential === undefined) return skip("needs a git credential");
    const what = `git-receive-pack with${caller === "reader" ? "" : "out"} a credential`;
    const url = advertisementAddress(run, descriptor, dataset, "git-receive-pack");
    const options = { credential, read: refusalBody };
    const answer = await ask(run, what, url, options);
    expectStatus(answer, 403, what);
    const absent = advertisementAddress(run, descriptor, unknown, "git-receive-pack");
    await expectSameForUnknown(run, what, answer, absent, options);
    return "403 for both";
  };
}

// ---------------------------------------------------------------------------------------------------
// objects
// ---------------------------------------------------------------------------------------------------

/** The git-annex key of an annexed entry, which only its `bytes_url` holds. */
function annexKey(
  run: Run,
  descriptor: BackendDescriptor,
  datasetId: string,
  entry: ManifestEntry,
): string {
  const template = descriptor.routes.objects;
  const marked =
    template === undefined ? null : expandBackendRoute(template, { id: datasetId, key: MARK });
  return (
    valueInAddress(run, marked, entry.bytes_url) ??
    fail(`${FIRST_ANNEXED} is not an address of the objects route`)
  );
}

async function objectRange(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const { dataset: id } = run.target;
  // An empty object has no first byte to ask for.
  const entry = firstEntry(knownEntries(run, descriptor), "annexed", 1);
  const { size } = entry;
  const url = routeAddress(run, descriptor, "objects", {
    id,
    key: annexKey(run, descriptor, id, entry),
  });
  // A 206 is read whole, since it is one byte; a 200 only when no header says how long it is.
  const read = (status: number, headers: Headers): Reading | undefined => {
    if (status === 206) return { max: 1, keep: false };
    return status === 200 && !headers.has("Content-Length")
      ? { max: size, keep: false }
      : undefined;
  };
  const headers = { ...AS_IS, Range: "bytes=0-0" };
  const { answer, statuses } = await askForBytes(run, "objects", url, { headers, read });
  if (answer.status === 206) {
    if (answer.headers.get("Content-Range") !== `bytes 0-0/${size}`) {
      return fail("the Content-Range header at objects is not that of byte 0 of size");
    }
    return answer.length === 1 ? statuses : fail(`206 at objects with ${bodySize(answer)}`);
  }
  if (answer.status !== 200) return fail(`${statuses} at objects, not 206 or 200`);
  const length = answer.headers.get("Content-Length") ?? String(answer.length);
  return length === String(size) ? statuses : fail("200 at objects, and its length is not size");
}

const bodySize = ({ length }: Answer): string => (length === 0 ? "no byte" : "more than one byte");

/** A key of the same kind that nothing has: the same size and extension under the digest zero. */
function absentKey(key: string): string {
  const absent = key.replace(/--[0-9a-f]{32,}/, (digest) => `--${"0".repeat(digest.length - 2)}`);
  return absent === key ? ABSENT_KEY : absent;
}

async function objectUnknown(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const { dataset: id } = run.target;
  const entry = firstEntry(knownEntries(run, descriptor), "annexed");
  const key = absentKey(annexKey(run, descriptor, id, entry));
  const url = routeAddress(run, descriptor, "objects", { id, key });
  const what = "objects of an unknown key";
  expectStatus(await askAsReader(run, what, url), 404, what);
  return "404";
}

// ---------------------------------------------------------------------------------------------------
// errors: "not here" and "not yours" are one answer
// ---------------------------------------------------------------------------------------------------

/** The dataset these cases ask about. */
const restrictedId = ({ target }: Run): string => target.restricted ?? target.dataset;

interface Accounts {
  readonly reader: ConformanceHeader;
  readonly stranger: ConformanceHeader;
}

/**
 * The two accounts an `errors` case needs: the one that may not read `restricted`, and the one that
 * may, without which a refusal could be everybody's and would show nothing.
 */
function accounts({ target }: Run, by: "api" | "git"): Accounts {
  const { credential, otherCredential } = target;
  const reader = by === "git" ? credential?.git : credential;
  const stranger = by === "git" ? otherCredential?.git : otherCredential;
  return reader !== undefined && stranger !== undefined
    ? { reader, stranger }
    : skip(`needs the ${by === "git" ? "git " : ""}credentials of a reader and of another account`);
}

/** Someone who may not read `restricted`, and the statuses that refuse them. */
interface Outsider {
  readonly who: string;
  readonly credential?: ConformanceHeader;
  readonly refusals: readonly number[];
}

/**
 * A credential that is refused is no refusal to read, so another account's 401 shows nothing; to a
 * caller with none, a 401 is the plainest there is.
 */
const outsiders = ({ stranger }: Accounts): readonly Outsider[] => [
  { who: "another account", credential: stranger, refusals: [403, 404] },
  { who: "no credential", refusals: [401, 403, 404] },
];

/**
 * Asks one route as everyone who may not read `restricted`: each must be refused, and when `absent`, the
 * same address for `unknown`, is given, by an answer that does not tell the two apart. Then asks it as
 * the reader, because a route that refuses the reader too has shown nothing.
 */
async function expectRefusals(
  run: Run,
  what: string,
  methods: readonly ("GET" | "HEAD")[],
  known: Accounts,
  hidden: URL,
  absent?: URL,
): Promise<string> {
  const said: string[] = [];
  for (const { who, credential, refusals } of outsiders(known)) {
    for (const method of methods) {
      const at = `${method} ${what} with ${who}`;
      const options = { method, credential, read: refusalBody };
      const answer = await ask(run, at, hidden, options);
      // A route may take no HEAD at all, whoever asks.
      if (!refusals.includes(answer.status) && !(method === "HEAD" && answer.status === 405)) {
        return fail(`${answer.status} at ${at}, which is no refusal`);
      }
      if (absent !== undefined) await expectSameForUnknown(run, at, answer, absent, options);
      if (method === "GET") said.push(`${answer.status} to ${who}`);
    }
  }
  const answer = await ask(run, `${what} with the reader`, hidden, { credential: known.reader });
  expectReader(answer, what);
  // A 413 is what the contract gives a reader whose manifest is too large for one answer.
  if ((answer.status < 200 || answer.status > 399) && answer.status !== 413) {
    return fail(`${answer.status} at ${what} to the reader of restricted`);
  }
  return said.join(", ");
}

const GET_AND_HEAD = ["GET", "HEAD"] as const;

/** Whether a caller's list holds `id`, page by page; or the status that refused them the list. */
async function listHolds(
  run: Run,
  descriptor: BackendDescriptor,
  id: string,
  { who, credential, refusals }: Outsider,
): Promise<boolean | number> {
  const what = `catalog_list with ${who}`;
  const read = wholeDocument(ANSWER_MAX_BYTES);
  const asked = new Set<BackendPath>();
  let readBefore = 0;
  for (let path = catalogListPath(descriptor); path !== null; ) {
    if (asked.has(path)) return fail(`${what} leads back to a page it has shown`);
    if (asked.size === BACKEND_LIST_PAGES_MAX) {
      return fail(`${what} does not end in ${BACKEND_LIST_PAGES_MAX} pages`);
    }
    asked.add(path);
    const answer = await ask(run, what, new URL(path, run.origin), { credential, read });
    if (refusals.includes(answer.status)) return answer.status;
    const page = pageOf(descriptor, answer, what, readBefore);
    if (page.entries.some((entry) => entry.id === id)) return true;
    readBefore += page.read;
    path = page.next;
  }
  return false;
}

async function errorsList(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const known = accounts(run, "api");
  const id = restrictedId(run);
  const said: string[] = [];
  for (const outsider of outsiders(known)) {
    const holds = await listHolds(run, descriptor, id, outsider);
    if (holds === true) return fail(`catalog_list with ${outsider.who} holds restricted`);
    said.push(`${holds === false ? "not in the list of" : `${holds} to`} ${outsider.who}`);
  }
  const reader = { who: "the reader", credential: known.reader, refusals: [] };
  return (await listHolds(run, descriptor, id, reader)) === true
    ? said.join(", ")
    : skip("the reader's own list does not hold restricted, so another's shows nothing");
}

async function errorsItem(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const known = accounts(run, "api");
  const address = (id: string) => routeAddress(run, descriptor, "catalog_item", { id });
  const [hidden, absent] = [address(restrictedId(run)), address(run.target.unknown)];
  return expectRefusals(run, "catalog_item", GET_AND_HEAD, known, hidden, absent);
}

/** Skips a case whose reader is refused as a stranger is: it is not one that shows anything. */
function expectReader({ status }: Answer, what: string): void {
  if (status === 403 || status === 404) {
    skip(`${status} at ${what} to its reader too, so another's refusal shows nothing`);
  }
}

/** The item of `restricted`, which only a backend whose item names the current ref is asked for. */
async function restrictedItem(run: Run, descriptor: BackendDescriptor): Promise<Run["item"]> {
  const { catalog_item } = descriptor.routes;
  const id = restrictedId(run);
  if (id === run.target.dataset) return run.item;
  if (descriptor.datasets.current_ref === undefined || catalog_item === undefined) return undefined;
  const what = "catalog_item of restricted";
  const url = routeAddress(run, descriptor, "catalog_item", { id });
  const answer = await askAsReader(run, what, url, { read: wholeDocument(ANSWER_MAX_BYTES) });
  expectReader(answer, what);
  return { document: documentOf(answer, what) };
}

/** The manifest's address at the current state of `restricted`, for it and for any other id. */
async function restrictedManifest(
  run: Run,
  descriptor: BackendDescriptor,
): Promise<(id: string) => URL> {
  const item = await restrictedItem(run, descriptor);
  if (restrictedId(run) !== run.target.dataset && item !== undefined) {
    const current = currentManifestPath(descriptor, restrictedId(run), item.document);
    // What is wrong with the pointer itself, manifest.entries has said of `dataset`.
    if (!current.ok) return skip("restricted has no current state, so no manifest to refuse");
  }
  return (id) => manifestAddress(run, descriptor, id, item);
}

async function errorsManifest(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const known = accounts(run, "api");
  const address = await restrictedManifest(run, descriptor);
  const [hidden, absent] = [address(restrictedId(run)), address(run.target.unknown)];
  return expectRefusals(run, "manifest", GET_AND_HEAD, known, hidden, absent);
}

/** The manifest of `restricted` as its reader is given it: where its files are. */
function restrictedEntries(
  run: Run,
  descriptor: BackendDescriptor,
): Promise<readonly ManifestEntry[]> {
  run.restrictedEntries ??= (async () => {
    if (restrictedId(run) === run.target.dataset) return knownEntries(run, descriptor);
    // Fails for a backend that declares no manifest, as it does for `dataset`.
    if (!descriptor.capabilities.includes("manifest")) return knownEntries(run, descriptor);
    const address = await restrictedManifest(run, descriptor);
    const what = "manifest of restricted";
    const answer = await askAsReader(run, what, address(restrictedId(run)), { read: readManifest });
    expectReader(answer, what);
    return entriesOf(answer, what);
  })();
  return run.restrictedEntries;
}

/**
 * The address a manifest gives for a file of `restricted`, asked as someone who may not have it. It needs
 * no route: a backend that serves a file and does not say so in its descriptor is asked all the same.
 */
function errorsBytes(tracking: Tracking): Check {
  return async (run, descriptor) => {
    const known = accounts(run, "api");
    const entry = firstEntry(await restrictedEntries(run, descriptor), tracking);
    const what = tracking === "annexed" ? FIRST_ANNEXED : FIRST_TRACKED;
    const url = bytesAddress(run, entry, what);
    if (url.origin !== run.origin) return skip(`${what} is on another origin, which is not judged`);
    return expectRefusals(run, what, GET_AND_HEAD, known, url);
  };
}

async function errorsObject(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const known = accounts(run, "api");
  const entry = firstEntry(await restrictedEntries(run, descriptor), "annexed");
  const key = annexKey(run, descriptor, restrictedId(run), entry);
  const address = (id: string) => routeAddress(run, descriptor, "objects", { id, key });
  const [hidden, absent] = [address(restrictedId(run)), address(run.target.unknown)];
  return expectRefusals(run, "objects", GET_AND_HEAD, known, hidden, absent);
}

async function errorsFile(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const known = accounts(run, "api");
  const entry = firstEntry(await restrictedEntries(run, descriptor), "git-tracked");
  const { path } = entry;
  // A backend may take only a full commit id here, which no other answer has to name.
  const ref =
    refInAddress(run, descriptor, restrictedId(run), entry) ??
    fail(`${FIRST_TRACKED} is not an address of the files route`);
  const address = (id: string) => routeAddress(run, descriptor, "files", { id, ref, path });
  const [hidden, absent] = [address(restrictedId(run)), address(run.target.unknown)];
  return expectRefusals(run, "files", GET_AND_HEAD, known, hidden, absent);
}

async function errorsGit(run: Run, descriptor: BackendDescriptor): Promise<string> {
  const known = accounts(run, "git");
  const address = (id: string) => advertisementAddress(run, descriptor, id);
  const [hidden, absent] = [address(restrictedId(run)), address(run.target.unknown)];
  return expectRefusals(run, "git-upload-pack", ["GET"], known, hidden, absent);
}

// ---------------------------------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------------------------------

/** Answers what a pass says; anything else ends the case ({@link fail}, {@link skip}). */
type Check = (run: Run, descriptor: BackendDescriptor) => Promise<string>;

type Case = { readonly id: string } & (
  | { readonly capability: "descriptor"; readonly check: (run: Run) => Promise<string> }
  | {
      readonly capability: BackendCapability;
      /** What the case asks is optional: a backend whose descriptor does not give it has no such case. */
      readonly when?: (descriptor: BackendDescriptor) => boolean;
      readonly check: Check;
    }
);

/** The contract lets a template hold a `?` in one place alone, the manifest route's optional ref. */
const hasRefQuery = ({ routes }: BackendDescriptor): boolean =>
  routes.manifest?.includes("?") === true;

const hasFiles = ({ routes }: BackendDescriptor): boolean => routes.files !== undefined;

/** Every case, in the order they run: a later one uses what an earlier one read. */
const CASES: readonly Case[] = [
  { id: "descriptor.answers", capability: "descriptor", check: descriptorAnswers },
  { id: "descriptor.parses", capability: "descriptor", check: descriptorParses },
  { id: "descriptor.version", capability: "descriptor", check: descriptorVersion },
  { id: "descriptor.words", capability: "descriptor", check: descriptorWords },
  { id: "descriptor.capabilities", capability: "descriptor", check: descriptorCapabilities },
  { id: "descriptor.paths", capability: "descriptor", check: descriptorPaths },
  { id: "descriptor.headers", capability: "descriptor", check: descriptorHeaders },
  { id: "descriptor.head", capability: "descriptor", check: descriptorHead },
  { id: "descriptor.open", capability: "descriptor", check: descriptorIsOpen },
  { id: "descriptor.openapi", capability: "descriptor", check: descriptorOpenApi },
  { id: "catalog.ids", capability: "catalog", check: catalogIds },
  { id: "catalog.list", capability: "catalog", check: catalogList },
  { id: "catalog.paging", capability: "catalog", check: catalogPaging },
  { id: "catalog.item", capability: "catalog", check: catalogItem },
  { id: "catalog.unknown", capability: "catalog", check: catalogUnknown },
  { id: "manifest.entries", capability: "manifest", check: manifestEntries },
  { id: "manifest.ref", capability: "manifest", when: hasRefQuery, check: manifestAtRef },
  { id: "manifest.git-tracked", capability: "manifest", check: manifestTracked },
  { id: "manifest.git-tracked-read", capability: "manifest", check: manifestTrackedRead },
  { id: "manifest.annexed", capability: "manifest", check: manifestAnnexed },
  { id: "git.advertisement", capability: "git", check: gitAdvertisement },
  { id: "git.sign-in", capability: "git", check: gitSignIn },
  { id: "git.no-push", capability: "git", check: gitPush("reader") },
  { id: "git.no-push-anonymous", capability: "git", check: gitPush("anyone") },
  { id: "objects.range", capability: "objects", check: objectRange },
  { id: "objects.unknown", capability: "objects", check: objectUnknown },
  { id: "errors.list", capability: "catalog", check: errorsList },
  { id: "errors.item", capability: "catalog", check: errorsItem },
  { id: "errors.manifest", capability: "manifest", check: errorsManifest },
  { id: "errors.git-tracked", capability: "manifest", check: errorsBytes("git-tracked") },
  { id: "errors.annexed", capability: "manifest", check: errorsBytes("annexed") },
  { id: "errors.object", capability: "objects", check: errorsObject },
  { id: "errors.file", capability: "manifest", when: hasFiles, check: errorsFile },
  { id: "errors.git", capability: "git", check: errorsGit },
];

/** Runs one case, or answers null when the descriptor does not declare what it asks about. */
async function runCase(
  one: Case,
  run: Run,
): Promise<Pick<CaseResult, "outcome" | "detail"> | null> {
  try {
    const { descriptor } = run;
    if (one.capability !== "descriptor") {
      if (!descriptor?.capabilities.includes(one.capability)) return null;
      if (one.when?.(descriptor) === false) return null;
    }
    if (run.over === true) return skip("not asked: the run's deadline had passed");
    if (one.capability === "descriptor") return { outcome: "pass", detail: await one.check(run) };
    return {
      outcome: "pass",
      detail: await one.check(run, needs(descriptor, "descriptor.parses")),
    };
  } catch (error) {
    // Anything else is a fault of the suite or of the caller's `fetch`, and no verdict on the backend.
    if (!(error instanceof CaseEnd)) throw error;
    return { outcome: error.outcome, detail: error.message };
  }
}

function deadline(name: string, given: number | undefined, otherwise: number): number {
  const ms = given ?? otherwise;
  if (ms > 0 && ms <= TIMEOUT_MAX_MS) return ms;
  throw new TypeError(`${name} must be more than 0 and at most ${TIMEOUT_MAX_MS} milliseconds`);
}

/**
 * Asks a backend every case of the suite, in order, and answers one result for each: the descriptor's
 * always, and a capability's only when the descriptor declares it. It rejects only for a `target` that
 * makes no sense, or a fault of its own; whatever the backend does, or fails to do in time, is a result.
 */
export async function runBackendConformance(target: ConformanceTarget): Promise<CaseResult[]> {
  const { origin } = new URL(target.base);
  if (origin !== target.base.replace(/\/$/, "")) {
    throw new TypeError("base must be a bare origin, as https://api.example.org");
  }
  const requestTimeoutMs = deadline(
    "requestTimeoutMs",
    target.requestTimeoutMs,
    REQUEST_TIMEOUT_MS,
  );
  const runTimeoutMs = deadline("runTimeoutMs", target.runTimeoutMs, RUN_TIMEOUT_MS);
  const endsAt = performance.now() + runTimeoutMs;
  const { credential, otherCredential } = target;
  const secrets = [credential, credential?.git, otherCredential, otherCredential?.git].flatMap(
    (sent) => sent?.value.toLowerCase().match(/\S+/g) ?? [],
  );
  const run: Run = { target, origin, secrets, requestTimeoutMs, runTimeoutMs, endsAt };
  const results: CaseResult[] = [];
  for (const one of CASES) {
    const result = await runCase(one, run);
    if (result !== null) results.push({ id: one.id, capability: one.capability, ...result });
  }
  return results;
}
