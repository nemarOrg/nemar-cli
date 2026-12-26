/**
 * The backends this CLI reads NEMAR datasets from, and the one place that decides which of them a
 * dataset is read from and whether the API key may go there (ADR 0197, ADR 0114).
 *
 * A backend is an origin that describes itself at `/.well-known/nemar-backend`
 * (`shared/contract/backend.ts`). The list is the CLI's own and no descriptor adds to it: the NEMAR
 * API in use first, then the data hosts of `src/lib/data-hosts.ts`, in their order. What a backend
 * is called, which dataset ids may be its own, which routes it has and which credentials it takes
 * are its descriptor's to say, and every address is one of the descriptor's paths on the backend's
 * own origin.
 *
 * WHEN A DESCRIPTOR IS READ. At most once per process for each origin, with no credential, when a
 * command first needs it, and never written to disk. A data host's is read only for a signed-in run
 * that needs that backend: for an id that is not one of the API's, for `--backend` naming it, or for
 * a command that reads every backend. A signed-out run sends a data host nothing at all (ADR 0114).
 *
 * WHEN IT CANNOT BE READ. A descriptor that cannot be read never takes away what the CLI knows
 * without one (ADR 0197, decision 4). Which datasets a data host holds is not among that, so a data
 * host is then unavailable for a lookup, with the reason. The NEMAR API's address and routes are, so
 * a dataset is still asked for there through the API client ({@link askApi}). What is missing is
 * which ids are the API's own, so no data host is asked in its place on a guess. A backend of
 * another major of the contract, the API included, stops the command with the contract's own
 * sentence.
 *
 * Every body is read up to a bound (`src/lib/bounded-body.ts`).
 */

import {
  BACKEND_DESCRIPTOR_MAX_BYTES,
  BACKEND_DESCRIPTOR_PATH,
  type BackendDescriptor,
  type BackendPath,
  expandBackendRoute,
  matchesDatasetId,
  parseBackendDescriptor,
  resolveJsonPointer,
  unsupportedContractSentence,
} from "../../shared/contract/backend.js";
import { getApiUrl, retryAfterSecondsOf, transientRetryWaitSeconds } from "./api/client.js";
import { getDatasetAnswer } from "./api/datasets.js";
import { ApiError, MaintenanceError } from "./api/errors.js";
import { BodyTooLongError, readBoundedText } from "./bounded-body.js";
import { getConfig, isAuthenticated } from "./config.js";
import {
  type DataHostOptions,
  allowedDataHosts,
  dataHostTimeoutMs,
  describeError,
  isAllowedDataHost,
  maskUserinfo,
  parseBareOrigin,
} from "./data-hosts.js";
import { recordHttpExchange } from "./debug-log.js";
import { clip, plain } from "./terminal-text.js";

/** What the NEMAR API's backend is called when its descriptor gives no name. */
const API_LABEL = "nemar";

/** How long a backend may take to answer with its whole descriptor. */
const DESCRIPTOR_TIMEOUT_MS = 10_000;

/** How long a backend may take to give a whole answer of its catalog. */
const ANSWER_TIMEOUT_MS = 15_000;

/** The longest answer of a backend's catalog, a list page or an item, in bytes. */
export const BACKEND_ANSWER_MAX_BYTES = 16 * 1024 * 1024;

/** How much is read of an answer that is not a 200, for the server's own words. */
const REFUSAL_MAX_BYTES = 65_536;

const SIGN_IN_HINT = "Run 'nemar auth login' first.";
const ASK_ONE_BACKEND = "--backend <name or origin> asks one backend.";

/** A stop that is a backend's answer or the lack of one, in a sentence that names the backend. */
export class BackendError extends Error {
  constructor(
    message: string,
    /** What else is known, and what the person can do about it, a line each. */
    readonly hints: readonly string[] = [],
  ) {
    super(message);
    this.name = "BackendError";
  }
}

/** A {@link BackendError} for a backend that gave no answer at all: the network, or the deadline. */
export class BackendSilentError extends BackendError {}

/** A wait a server asked for, short enough to be waited out (ADR 0153). */
export interface BackendWait {
  readonly status: number;
  readonly seconds: number;
}

/** Why this run cannot use a backend. */
export interface BackendRefusal {
  readonly kind: "signed_out" | "unavailable" | "unsupported_contract" | "no_known_credential";
  /** One sentence, which names the backend. */
  readonly sentence: string;
  /** The wait it asked for in place of its descriptor. */
  readonly wait?: BackendWait;
}

interface BackendBase {
  readonly origin: string;
  /** On the CLI's own list, as every backend is today. */
  readonly firstParty: boolean;
  /** The NEMAR API in use, whose datasets are cloned from GitHub. */
  readonly api: boolean;
}

/** A backend whose descriptor was read. */
export interface DescribedBackend extends BackendBase {
  readonly name: string;
  readonly descriptor: BackendDescriptor;
  /** The descriptor as it was received, with what this client does not know. */
  readonly received: unknown;
}

interface NamelessBackend extends BackendBase {
  readonly name: null;
  readonly descriptor: null;
}

/** A backend this run can use. */
export interface UsableBackend extends DescribedBackend {
  readonly refusal: null;
}

/** A backend this run cannot use; it has a name and a descriptor only if one could be read. */
export type RefusedBackend = (DescribedBackend | NamelessBackend) & {
  readonly refusal: BackendRefusal;
};

export type Backend = UsableBackend | RefusedBackend;

/**
 * What a person is told a backend is called: the name its descriptor gives, else `nemar` for the
 * NEMAR API, else the host of its origin. Never a name that a descriptor which did not parse
 * claims: nobody checked that text, and a host is something a person can act on.
 */
export function backendLabel(backend: Pick<Backend, "name" | "api" | "origin">): string {
  return backend.name ?? (backend.api ? API_LABEL : new URL(backend.origin).host);
}

/** `host-b (https://...)`. */
const labelAndOrigin = (backend: Pick<Backend, "name" | "api" | "origin">): string =>
  `${backendLabel(backend)} (${backend.origin})`;

/** The start of a sentence about a backend. */
const theBackend = (backend: Pick<Backend, "name" | "api" | "origin">): string =>
  `The backend ${backendLabel(backend)} at ${backend.origin}`;

/** The NEMAR API's origin, without the path that `getApiUrl()` may end in. */
function apiOrigin(options: DataHostOptions): string {
  const address = options.apiUrl ?? getApiUrl();
  let url: URL | null = null;
  try {
    url = new URL(address.trim());
  } catch {
    // Refused below, as any other address that is not on the web.
  }
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new BackendError(
      `The NEMAR API address ${clip(maskUserinfo(address), 100)} is not a web address.`,
    );
  }
  return url.origin;
}

/** The backends of the CLI's own list, in order, before anything is asked. */
function firstPartyBackends(options: DataHostOptions): [BackendBase, ...BackendBase[]] {
  const api = apiOrigin(options);
  return [
    { origin: api, firstParty: true, api: true },
    ...allowedDataHosts(options)
      .filter((origin) => origin !== api)
      .map((origin) => ({ origin, firstParty: true, api: false })),
  ];
}

/**
 * The API key for a request to `backend`, or null when it gets none. It goes only to the NEMAR API
 * in use and to a data host on the CLI's list, checked here again whatever the caller believes it
 * holds, and only when the backend's descriptor says that it takes one. Nobody signed in is null too.
 */
export function apiKeyFor(backend: Backend, options: DataHostOptions = {}): string | null {
  const listed =
    backend.origin === apiOrigin(options) || isAllowedDataHost(backend.origin, options);
  if (!backend.firstParty || !listed) return null;
  if (backend.descriptor?.auth.methods.includes("api_key") !== true) return null;
  return getConfig().apiKey || null;
}

/**
 * Whether the NEMAR API is ever sent the key: unless its descriptor says that it takes none. One
 * that gave no descriptor has taken it all along.
 */
export function apiTakesKey(api: Backend): boolean {
  return api.descriptor?.auth.methods.includes("api_key") ?? true;
}

/** An answer of a backend, whole. */
export interface BackendAnswer {
  readonly status: number;
  /** The body of a 200; of a refusal, what could be read of it, for the server's own words. */
  readonly text: string;
  /** The answer's `Retry-After`, when it is a number of seconds. */
  readonly retryAfterSeconds: number | undefined;
  /** The wait before asking again, when the server asked for one that this CLI waits out. */
  readonly wait: BackendWait | undefined;
}

/** One `GET`, whole within `timeoutMs` and `maxBytes`. Throws when there is no such answer. */
async function get(
  url: string,
  asked: {
    headers: Record<string, string>;
    redirect: "error" | "manual";
    timeoutMs: number;
    maxBytes: number;
  },
): Promise<BackendAnswer> {
  const startedAt = Date.now();
  // The body stays out of the debug log, which people attach to public issues: a data host's
  // answers are about datasets that not everyone may see.
  const record = (status: number | null, error?: string): void =>
    recordHttpExchange({
      method: "GET",
      url,
      status,
      durationMs: Date.now() - startedAt,
      requestHeaders: asked.headers,
      ...(error === undefined ? {} : { error }),
    });
  let status: number | null = null;
  try {
    const response = await fetch(url, {
      headers: asked.headers,
      redirect: asked.redirect,
      signal: AbortSignal.timeout(asked.timeoutMs),
    });
    status = response.status;
    const text =
      status === 200
        ? await readBoundedText(response, asked.maxBytes)
        : await readBoundedText(response, REFUSAL_MAX_BYTES).catch(() => "");
    record(status);
    const seconds = transientRetryWaitSeconds(response, text, true);
    return {
      status,
      text,
      retryAfterSeconds: retryAfterSecondsOf(response),
      wait: seconds === null ? undefined : { status, seconds },
    };
  } catch (error) {
    record(status, describeFailure(error));
    throw error;
  }
}

/** Why a request gave no whole answer, in words that hold no address. */
function describeFailure(error: unknown): string {
  if (error instanceof BodyTooLongError) return error.message;
  if ((error as { code?: unknown } | null)?.code === "UnexpectedRedirect") {
    return "a redirect, which is not followed";
  }
  return describeError(error);
}

type DescriptorReading =
  | { readonly ok: true; readonly descriptor: BackendDescriptor; readonly received: unknown }
  | {
      readonly ok: false;
      readonly reason: "unavailable";
      readonly detail: string;
      readonly wait?: BackendWait;
    }
  | { readonly ok: false; readonly reason: "unsupported_contract"; readonly major: number };

const unavailable = (detail: string, wait?: BackendWait): DescriptorReading => ({
  ok: false,
  reason: "unavailable",
  detail,
  ...(wait === undefined ? {} : { wait }),
});

async function fetchDescriptor(
  origin: string,
  options: DataHostOptions,
): Promise<DescriptorReading> {
  let answer: BackendAnswer;
  try {
    // No credential, and no redirect: what another origin says is not this backend's description.
    answer = await get(`${origin}${BACKEND_DESCRIPTOR_PATH}`, {
      headers: { Accept: "application/json" },
      redirect: "error",
      timeoutMs: dataHostTimeoutMs(DESCRIPTOR_TIMEOUT_MS, options.env),
      maxBytes: BACKEND_DESCRIPTOR_MAX_BYTES,
    });
  } catch (error) {
    return unavailable(`its descriptor could not be read (${describeFailure(error)})`);
  }
  if (answer.status !== 200) {
    // Only a 404 says that there is none: a server that is busy or failing says nothing about it.
    const what = answer.status === 404 ? "it has no descriptor" : "it did not give its descriptor";
    return unavailable(`${what} (status ${answer.status})`, answer.wait);
  }
  let received: unknown;
  try {
    received = JSON.parse(answer.text);
  } catch {
    return unavailable("its descriptor is not JSON");
  }
  const parsed = parseBackendDescriptor(received);
  if (parsed.ok) return { ok: true, descriptor: parsed.descriptor, received };
  if (parsed.reason === "unsupported_contract") {
    return { ok: false, reason: parsed.reason, major: parsed.major };
  }
  return unavailable(`its descriptor is not valid (${parsed.reason})`);
}

/** Each origin's descriptor, asked for once in the life of this process. */
const readings = new Map<string, Promise<DescriptorReading>>();

function readDescriptor(origin: string, options: DataHostOptions): Promise<DescriptorReading> {
  let reading = readings.get(origin);
  if (reading === undefined) {
    reading = fetchDescriptor(origin, options);
    readings.set(origin, reading);
  }
  return reading;
}

/** A backend of the list as this run finds it. A signed-out run asks a data host nothing. */
async function readBackend(base: BackendBase, options: DataHostOptions): Promise<Backend> {
  const unnamed: NamelessBackend = { ...base, name: null, descriptor: null };
  if (!base.api && !isAuthenticated()) {
    const sentence = `${theBackend(unnamed)} needs your NEMAR API key, and you are not signed in.`;
    return { ...unnamed, refusal: { kind: "signed_out", sentence } };
  }
  const reading = await readDescriptor(base.origin, options);
  if (!reading.ok) {
    const sentence =
      reading.reason === "unsupported_contract"
        ? unsupportedContractSentence(backendLabel(unnamed), base.origin, reading.major)
        : `${theBackend(unnamed)} is unavailable: ${reading.detail}.`;
    const wait = reading.reason === "unavailable" ? reading.wait : undefined;
    return {
      ...unnamed,
      refusal: { kind: reading.reason, sentence, ...(wait === undefined ? {} : { wait }) },
    };
  }
  const { descriptor, received } = reading;
  const backend: UsableBackend = {
    ...base,
    name: descriptor.name,
    descriptor,
    received,
    refusal: null,
  };
  // A data host reads nothing without a credential, and the key is the only one this CLI has.
  if (!base.api && apiKeyFor(backend, options) === null) {
    const sentence = `${theBackend(backend)} takes no credential that this version of the CLI knows; a newer version may.`;
    return { ...backend, refusal: { kind: "no_known_credential", sentence } };
  }
  return backend;
}

/**
 * The stop for a name that more than one backend goes by. A person who gives it could mean each of
 * two data hosts, so it means neither; the NEMAR API keeps its own name, whoever else takes it
 * ({@link selectBackend}).
 */
function sharedName(name: string, backends: readonly Backend[]): BackendError {
  const two = backends.length === 2;
  const origins = backends.map(({ origin }) => origin).join(two ? " and " : ", ");
  const clash = `${two ? "Two" : backends.length} backends are called ${name}, ${origins}`;
  const api = backends.find((backend) => backend.api);
  if (api === undefined) {
    return new BackendError(
      `${clash}, so this CLI uses ${two ? "neither" : "none"} by that name.`,
      ["Give --backend one of the origins instead."],
    );
  }
  const others = backends.filter((backend) => backend !== api).map(({ origin }) => origin);
  return new BackendError(`${clash}; the name means the NEMAR API at ${api.origin}.`, [
    `Give --backend the origin to reach the other: ${others.join(", ")}.`,
  ]);
}

/** One stop for each name that several of `backends` go by, for a command that shows them all. */
export function sharedNames(backends: readonly Backend[]): BackendError[] {
  const byName = new Map<string, Backend[]>();
  for (const backend of backends) {
    if (backend.name === null && !backend.api) continue;
    const name = backendLabel(backend);
    byName.set(name, [...(byName.get(name) ?? []), backend]);
  }
  return [...byName].flatMap(([name, named]) =>
    named.length > 1 ? [sharedName(name, named)] : [],
  );
}

/**
 * Every backend of the CLI's list, in order, each with its descriptor or the reason this run cannot
 * use it: the NEMAR API, then the data hosts. For a command that reads them all. Two of them may go
 * by one name ({@link sharedNames}), which matters only to what names a backend.
 */
export async function resolveBackends(options: DataHostOptions = {}): Promise<Backend[]> {
  return Promise.all(firstPartyBackends(options).map((base) => readBackend(base, options)));
}

/**
 * The one backend that `--backend` names: by the name its descriptor gives, or by its origin. It may
 * be one this run cannot use, which its `refusal` says. An origin that is not on the CLI's list is
 * refused before anything is asked, and so is never sent anything; a name is refused once every
 * backend that this run may ask has said what it is called.
 */
export async function selectBackend(
  value: string,
  options: DataHostOptions = {},
): Promise<Backend> {
  const listed = firstPartyBackends(options);
  // What a person typed, repeated without a password they may have typed with it.
  const typed = maskUserinfo(value);
  if (value.includes("://")) {
    const origin = parseBareOrigin(value)?.origin;
    const base = listed.find((candidate) => candidate.origin === origin);
    if (base !== undefined) return readBackend(base, options);
    throw new BackendError(
      `${clip(typed, 100)} is not a backend of this CLI, which sends your API key only to those on its own list: ${listed
        .map((candidate) =>
          candidate.api ? `${API_LABEL} (${candidate.origin})` : candidate.origin,
        )
        .join(", ")}.`,
      ["NEMAR_DATA_HOSTS adds https origins (for staging)."],
    );
  }
  const api = await readBackend(listed[0], options);
  if (backendLabel(api) === value) return api;
  const backends = await resolveBackends(options);
  const [named, ...others] = backends.filter((backend) => backend.name === value);
  if (named !== undefined && others.length > 0) throw sharedName(value, [named, ...others]);
  if (named !== undefined) return named;

  const known = backends.filter((backend) => backend.name !== null || backend.api);
  const signedOut = signedOutSentences(backends);
  const clauses = [
    `No backend is called ${clip(typed, 40)}`,
    `the known names are ${known.map(backendLabel).join(", ")}`,
    ...backends
      .filter((backend) => !known.includes(backend) && backend.refusal?.kind !== "signed_out")
      .map(
        ({ origin }) =>
          `${origin} gave no name that this CLI could read, and --backend takes that origin too`,
      ),
  ];
  throw new BackendError(
    [`${clauses.join("; ")}.`, ...signedOut].join(" "),
    signedOut.length > 0 ? [SIGN_IN_HINT] : [],
  );
}

/** Why each backend that a signed-out run did not ask was not asked. */
function signedOutSentences(backends: readonly Backend[]): string[] {
  return backends.flatMap(({ refusal }) =>
    refusal?.kind === "signed_out" ? [refusal.sentence] : [],
  );
}

/** The stop for a backend that this run cannot use. */
const refused = ({ kind, sentence }: BackendRefusal): BackendError =>
  new BackendError(sentence, kind === "signed_out" ? [SIGN_IN_HINT] : []);

/** `backend`, or a {@link BackendError} with the reason this run cannot use it. */
export function requireUsable(backend: Backend): UsableBackend {
  if (backend.refusal === null) return backend;
  throw refused(backend.refusal);
}

const noUsableAnswer = (backend: Backend, why: string): string =>
  `${theBackend(backend)} gave no usable answer (${why}).`;

/**
 * The whole answer of `backend` to a `GET` of `path`, one of its descriptor's routes: with the API
 * key when {@link apiKeyFor} gives it one, within a deadline and {@link BACKEND_ANSWER_MAX_BYTES},
 * and never of another origin, since a redirect is an answer like any other here. Throws a
 * {@link BackendError} that names the backend when there is no whole answer, a
 * {@link BackendSilentError} when there is none at all.
 */
export async function readFromBackend(
  backend: UsableBackend,
  path: BackendPath,
  options: DataHostOptions = {},
): Promise<BackendAnswer> {
  const key = apiKeyFor(backend, options);
  try {
    return await get(`${backend.origin}${path}`, {
      headers: {
        Accept: "application/json",
        ...(key === null ? {} : { Authorization: `Bearer ${key}` }),
      },
      redirect: "manual",
      timeoutMs: dataHostTimeoutMs(ANSWER_TIMEOUT_MS, options.env),
      maxBytes: BACKEND_ANSWER_MAX_BYTES,
    });
  } catch (error) {
    const sentence = noUsableAnswer(backend, describeFailure(error));
    throw error instanceof BodyTooLongError
      ? new BackendError(sentence)
      : new BackendSilentError(sentence);
  }
}

/** What a refusal's body says in words, cleaned and short, or nothing. */
function serverWords(text: string): string {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return "";
  }
  const words = [resolveJsonPointer(body, "/error"), resolveJsonPointer(body, "/message")].find(
    (word) => typeof word === "string" && word !== "",
  );
  return clip(plain(words), 200).replace(/\.$/, "");
}

/** The stop for an answer that neither gives what was asked for nor says that it is not there. */
export function refusedAnswer(
  backend: Backend,
  answer: Pick<BackendAnswer, "status" | "text" | "retryAfterSeconds">,
  options: DataHostOptions = {},
): BackendError {
  const { status, text, retryAfterSeconds } = answer;
  const signIn = isAuthenticated() ? [] : [SIGN_IN_HINT];
  if (status === 403) {
    const sentence = `${theBackend(backend)} does not let you read this dataset (status 403).`;
    return new BackendError(sentence, signIn);
  }
  if (status === 401) {
    const keySent =
      backend.descriptor === null ? isAuthenticated() : apiKeyFor(backend, options) !== null;
    return keySent
      ? new BackendError(`${theBackend(backend)} did not accept your API key (status 401).`, [
          "Run 'nemar auth login' to sign in again.",
        ])
      : new BackendError(
          `${theBackend(backend)} wants a credential, and none was sent (status 401).`,
          signIn,
        );
  }
  const words = serverWords(text);
  const said = words === "" ? "" : `: ${words}`;
  const later = retryAfterSeconds === undefined ? "" : `; try again in ${retryAfterSeconds} s`;
  return new BackendError(`${theBackend(backend)} answered status ${status}${said}${later}.`);
}

/**
 * Nobody has said yet that the dataset exists: the NEMAR API gave no descriptor, asked for a short
 * wait or was silent, and is still to be asked, by {@link askApi}.
 */
export interface ApiToAsk {
  readonly kind: "ask_api";
  readonly api: Backend;
  readonly wait: BackendWait | undefined;
  /** The person named the API with `--backend`, so no other backend is part of the answer. */
  readonly named: boolean;
}

/** Which backend a dataset is read from. */
export type DatasetHome =
  | {
      /** The backend answered for the dataset at its catalog item route. */
      readonly kind: "held";
      readonly backend: UsableBackend;
      /** That answer, parsed. */
      readonly item: unknown;
    }
  | ApiToAsk;

/**
 * Whether a catalog item answer is about `datasetId`. The contract does not say where an item holds
 * its id; both backends hold it in `dataset`, under the name that their list's entries give it.
 */
function isAbout(item: unknown, datasetId: string, idPointer: string): boolean {
  return resolveJsonPointer(item, `/dataset${idPointer}`) === datasetId;
}

/**
 * The NEMAR API's answer about a dataset, asked for as the CLI does without a descriptor: through
 * the API client, which knows the route, waits out a short `Retry-After` and reports NEMAR's
 * maintenance mode. The answer is bounded as every other here, and is the API's own, never one that
 * a redirect leads to. The key goes with it unless the API's descriptor says that it takes none.
 * Anything but the dataset is a {@link BackendError}, which claims no more than the API said.
 */
export async function askApi(
  datasetId: string,
  { api, wait, named }: ApiToAsk,
  options: DataHostOptions = {},
): Promise<unknown> {
  if (wait !== undefined) {
    process.stderr.write(`NEMAR answered ${wait.status}; asking again in ${wait.seconds} s.\n`);
    await Bun.sleep(wait.seconds * 1000);
  }
  let item: unknown;
  try {
    item = await getDatasetAnswer(datasetId, {
      sendKey: apiTakesKey(api),
      maxBodyBytes: BACKEND_ANSWER_MAX_BYTES,
      timeoutMs: dataHostTimeoutMs(ANSWER_TIMEOUT_MS, options.env),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw apiRefusal(datasetId, api, error, named, options);
  }
  if (isAbout(item, datasetId, api.descriptor?.datasets.list?.id ?? "/dataset_id")) return item;
  throw new BackendError(noUsableAnswer(api, `it is not about ${clip(datasetId, 40)}`));
}

/** The stop for the API client's error, with what else can be tried where that can help. */
function apiRefusal(
  datasetId: string,
  api: Backend,
  error: ApiError,
  named: boolean,
  options: DataHostOptions,
): BackendError {
  const { statusCode: status, message, retryAfterSeconds } = error;
  const why = api.refusal === null ? [] : [api.refusal.sentence];
  // Without its descriptor nothing says that the id is not another backend's.
  const others = api.descriptor === null && !named && firstPartyBackends(options).length > 1;
  const askAnother = others && isAuthenticated() ? [ASK_ONE_BACKEND] : [];
  if (status === 404 || status === 400) {
    const id = clip(datasetId, 40);
    const signIn = `If your account may read it,${others ? " or it is on a data host," : ""} sign in: run 'nemar auth login'.`;
    return new BackendError(
      others
        ? `The NEMAR API does not have ${id}, or your account may not read it; other backends were not checked.`
        : `${labelAndOrigin(api)} does not have ${id}, or your account may not read it.`,
      [...why, ...askAnother, ...(isAuthenticated() || !apiTakesKey(api) ? [] : [signIn])],
    );
  }
  // No answer, or one that says nothing: the API client words a 2xx that is not JSON as a refusal.
  const silent = error.cause instanceof Error && error.cause.name === "TimeoutError";
  const unusable =
    status === 0
      ? silent
        ? "it did not answer in time"
        : plain(message)
      : status >= 200 && status < 300
        ? "it is not JSON"
        : null;
  if (unusable !== null) {
    return new BackendError(noUsableAnswer(api, unusable), [...why, ...askAnother]);
  }
  const body = error instanceof MaintenanceError ? { message } : (error.rawBody ?? null);
  const refusal = refusedAnswer(
    api,
    { status, text: JSON.stringify(body), retryAfterSeconds },
    options,
  );
  const helps = status === 401 || status === 403 ? [] : askAnother;
  return new BackendError(refusal.message, [...refusal.hints, ...why, ...helps]);
}

/**
 * The stop when no backend has the dataset. Only a backend that was asked can have refused it as not
 * this account's, so an id that fits none of them is said to fit none, and no more.
 */
function notHeld(
  datasetId: string,
  backends: readonly Backend[],
  asked: readonly Backend[],
  named: boolean,
): BackendError {
  const id = clip(datasetId, 40);
  const list = (some: readonly Backend[]): string => some.map(labelAndOrigin).join(", ");
  if (asked.length === 0) {
    const notAsked = backends.some(({ refusal }) => refusal?.kind === "signed_out");
    return new BackendError(
      `${id} is not an id of ${list(backends.filter(({ refusal }) => refusal === null))}.`,
      notAsked ? ["If it is on a data host, sign in: run 'nemar auth login'."] : [],
    );
  }
  const helps = !isAuthenticated() && asked.every(apiTakesKey);
  return new BackendError(
    named
      ? `${list(asked)} does not have ${id}, or your account may not read it.`
      : `No backend holds ${id}, or your account may not read it. Asked: ${list(asked)}.`,
    helps ? ["If your account may read it, sign in: run 'nemar auth login'."] : [],
  );
}

/**
 * The backend that holds `datasetId`: the one `backend` names (`--backend`), else the NEMAR API for
 * an id that may be its own, else the first data host that answers for it. An id that fits a
 * backend's `datasets.ids` is only a reason to ask it; a 200 of its catalog item route that is about
 * the id is the proof.
 *
 * A 404 moves on to the next backend, and so does a 400 (the NEMAR API's answer to an id it does not
 * accept). Anything else, and a data host that is unavailable, stops with that backend named, because
 * it may hold the dataset and the same id elsewhere would be another one; the stop then says which
 * backends it left unasked.
 */
export async function resolveDataset(
  datasetId: string,
  options: DataHostOptions & { backend?: string } = {},
): Promise<DatasetHome> {
  const named = options.backend !== undefined;
  let backends: Backend[];
  if (options.backend !== undefined) {
    backends = [await selectBackend(options.backend, options)];
  } else {
    const api = await readBackend(firstPartyBackends(options)[0], options);
    const mayBeElsewhere = api.refusal === null && !matchesDatasetId(api.descriptor, datasetId);
    backends = mayBeElsewhere ? await resolveBackends(options) : [api];
  }

  const asked: Backend[] = [];
  for (const [at, backend] of backends.entries()) {
    const stop = (error: BackendError): BackendError => {
      const left = backends
        .slice(at + 1)
        .filter((later) => later.refusal !== null || matchesDatasetId(later.descriptor, datasetId));
      if (left.length === 0) return error;
      const unasked = `Not asked: ${left.map(labelAndOrigin).join(", ")}; ${ASK_ONE_BACKEND}`;
      return new BackendError(error.message, [...error.hints, unasked]);
    };
    if (backend.refusal !== null) {
      if (backend.api && backend.refusal.kind === "unavailable") {
        return { kind: "ask_api", api: backend, wait: backend.refusal.wait, named };
      }
      const error = refused(backend.refusal);
      if (named || backend.api) throw error;
      if (backend.refusal.kind === "signed_out") continue;
      // The first of the list is the API, and this is not one of its ids: hence the data hosts.
      const why = `${clip(datasetId, 40)} cannot be a dataset id of ${backends.slice(0, 1).map(labelAndOrigin)}.`;
      throw stop(new BackendError(`${why} ${error.message}`, error.hints));
    }
    if (!matchesDatasetId(backend.descriptor, datasetId)) continue;
    const { list } = backend.descriptor.datasets;
    const template = backend.descriptor.routes.catalog_item;
    const route = template && expandBackendRoute(template, { id: datasetId });
    if (!route || list === undefined) {
      throw stop(
        new BackendError(`${theBackend(backend)} has no catalog to look a dataset up in.`),
      );
    }
    let answer: BackendAnswer;
    try {
      answer = await readFromBackend(backend, route, options);
    } catch (error) {
      if (!(error instanceof BackendError)) throw error;
      if (!backend.api || !(error instanceof BackendSilentError)) throw stop(error);
      return { kind: "ask_api", api: backend, wait: undefined, named };
    }
    asked.push(backend);
    const { status, wait } = answer;
    if (status === 404 || status === 400) continue;
    // A 429 with no wait that this CLI waits out is the answer: asking again would only add to it.
    if (backend.api && (status === 503 || (status === 429 && wait !== undefined))) {
      return { kind: "ask_api", api: backend, wait, named };
    }
    if (status !== 200) throw stop(refusedAnswer(backend, answer, options));
    let item: unknown;
    try {
      item = JSON.parse(answer.text);
    } catch {
      throw stop(new BackendError(noUsableAnswer(backend, "it is not JSON")));
    }
    if (!isAbout(item, datasetId, list.id)) {
      throw stop(new BackendError(noUsableAnswer(backend, `it is not about ${datasetId}`)));
    }
    return { kind: "held", backend, item };
  }
  throw notHeld(datasetId, backends, asked, named);
}
