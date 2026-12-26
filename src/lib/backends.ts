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
 * WHEN IT CANNOT BE READ. A data host is then unavailable for the run, with the reason. The NEMAR
 * API is not: the CLI has always known its address and its routes, so a dataset is still asked for
 * there through the API client ({@link DatasetHome}, `proven: false`). What is missing is which ids
 * are the API's own, so no data host is asked in its place on a guess. A backend of another major of
 * the contract, the API included, stops the command with the contract's own sentence.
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
  unsupportedContractSentence,
} from "../../shared/contract/backend.js";
import { getApiUrl } from "./api/client.js";
import { BodyTooLongError, readBoundedText } from "./bounded-body.js";
import { getConfig, isAuthenticated } from "./config.js";
import {
  type DataHostOptions,
  allowedDataHosts,
  dataHostTimeoutMs,
  describeError,
  isAllowedDataHost,
} from "./data-hosts.js";
import { recordHttpExchange } from "./debug-log.js";
import { clip } from "./terminal-text.js";

/** What the NEMAR API's backend is called when its descriptor gives no name. */
const API_LABEL = "nemar";

/** How long a backend may take to answer with its whole descriptor. */
const DESCRIPTOR_TIMEOUT_MS = 10_000;

/** How long a backend may take to answer with a whole catalog item. */
const ITEM_TIMEOUT_MS = 15_000;

/** The longest catalog item, in bytes. */
export const BACKEND_ITEM_MAX_BYTES = 16 * 1024 * 1024;

const SIGN_IN_HINT = "Run 'nemar auth login' first.";

/** A stop that is a backend's answer or the lack of one, in a sentence that names the backend. */
export class BackendError extends Error {
  constructor(
    message: string,
    /** What the person can do about it. */
    readonly hint?: string,
  ) {
    super(message);
    this.name = "BackendError";
  }
}

/** Why this run cannot use a backend. */
export interface BackendRefusal {
  readonly kind: "signed_out" | "unavailable" | "unsupported_contract" | "no_known_credential";
  /** One sentence, which names the backend. */
  readonly sentence: string;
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
    throw new BackendError(`The NEMAR API address ${clip(address, 100)} is not a web address.`);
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

interface Answer {
  readonly status: number;
  /** The body of a 200, whole; empty for any other status. */
  readonly text: string;
}

/** One `GET`, whole within `timeoutMs` and `maxBytes`. Throws when there is no such answer. */
async function get(
  url: string,
  request: {
    headers: Record<string, string>;
    redirect: "error" | "manual";
    timeoutMs: number;
    maxBytes: number;
  },
): Promise<Answer> {
  const startedAt = Date.now();
  // The body stays out of the debug log, which people attach to public issues: a data host's
  // answers are about datasets that not everyone may see.
  const record = (status: number | null, error?: string): void =>
    recordHttpExchange({
      method: "GET",
      url,
      status,
      durationMs: Date.now() - startedAt,
      requestHeaders: request.headers,
      ...(error === undefined ? {} : { error }),
    });
  let status: number | null = null;
  try {
    const response = await fetch(url, {
      headers: request.headers,
      redirect: request.redirect,
      signal: AbortSignal.timeout(request.timeoutMs),
    });
    status = response.status;
    let text = "";
    if (status === 200) text = await readBoundedText(response, request.maxBytes);
    else await response.body?.cancel().catch(() => {});
    record(status);
    return { status, text };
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
  | { readonly ok: false; readonly reason: "unavailable"; readonly detail: string }
  | { readonly ok: false; readonly reason: "unsupported_contract"; readonly major: number };

const unavailable = (detail: string): DescriptorReading => ({
  ok: false,
  reason: "unavailable",
  detail,
});

async function fetchDescriptor(
  origin: string,
  options: DataHostOptions,
): Promise<DescriptorReading> {
  let answer: Answer;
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
    return unavailable(`it has no descriptor (status ${answer.status})`);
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
    return { ...unnamed, refusal: { kind: reading.reason, sentence } };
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

/** Two backends of one name are refused: a person who gives the name could mean either. */
function refuseSharedNames(backends: readonly Backend[]): void {
  const named = new Map<string, Backend>();
  for (const backend of backends) {
    if (backend.name === null && !backend.api) continue;
    const name = backendLabel(backend);
    const other = named.get(name);
    if (other !== undefined) {
      throw new BackendError(
        `Two backends are called ${name}, ${other.origin} and ${backend.origin}, so this CLI uses neither by that name.`,
        "Give --backend one of the two origins instead.",
      );
    }
    named.set(name, backend);
  }
}

/**
 * Every backend of the CLI's list, in order, each with its descriptor or the reason this run cannot
 * use it: the NEMAR API, then the data hosts. For a command that reads them all.
 */
export async function resolveBackends(options: DataHostOptions = {}): Promise<Backend[]> {
  const backends = await Promise.all(
    firstPartyBackends(options).map((base) => readBackend(base, options)),
  );
  refuseSharedNames(backends);
  return backends;
}

/** The bare origin that `value` is, or null. */
function bareOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const bare = url.pathname === "/" && !/[?#@]/.test(value);
  return bare ? url.origin : null;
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
  if (value.includes("://")) {
    const origin = bareOrigin(value);
    const base = listed.find((candidate) => candidate.origin === origin);
    if (base !== undefined) return readBackend(base, options);
    throw new BackendError(
      `${clip(value, 100)} is not a backend of this CLI, which sends your API key only to those on its own list: ${listed
        .map((candidate) =>
          candidate.api ? `${API_LABEL} (${candidate.origin})` : candidate.origin,
        )
        .join(", ")}.`,
      "NEMAR_DATA_HOSTS adds https origins (for staging).",
    );
  }
  const api = await readBackend(listed[0], options);
  if (backendLabel(api) === value) return api;
  const backends = await resolveBackends(options);
  const named = backends.find((backend) => backend.name === value);
  if (named !== undefined) return named;

  const known = backends.filter((backend) => backend.name !== null || backend.api);
  const signedOut = signedOutSentences(backends);
  const clauses = [
    `No backend is called ${clip(value, 40)}`,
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
    signedOut.length > 0 ? SIGN_IN_HINT : undefined,
  );
}

/** Why each backend that a signed-out run did not ask was not asked. */
function signedOutSentences(backends: readonly Backend[]): string[] {
  return backends.flatMap(({ refusal }) =>
    refusal?.kind === "signed_out" ? [refusal.sentence] : [],
  );
}

/** `backend`, or a {@link BackendError} with the reason this run cannot use it. */
export function requireUsable(backend: Backend): UsableBackend {
  if (backend.refusal === null) return backend;
  throw new BackendError(
    backend.refusal.sentence,
    backend.refusal.kind === "signed_out" ? SIGN_IN_HINT : undefined,
  );
}

/** Which backend a dataset is read from. */
export type DatasetHome =
  | {
      /** The backend answered 200 for the dataset at its catalog item route. */
      readonly proven: true;
      readonly backend: UsableBackend;
      /** That answer, parsed. */
      readonly item: unknown;
    }
  | {
      /**
       * The NEMAR API, not asked here or not settled: it gave no descriptor, or told this client to
       * wait. The caller asks it through the API client (`getDataset`), which knows its routes
       * without a descriptor, waits out a short `Retry-After` and reports NEMAR's maintenance mode.
       */
      readonly proven: false;
      readonly backend: Backend;
    };

/** The answer of the backend's catalog item route for an id that may be its own. */
async function askForItem(
  backend: UsableBackend,
  route: BackendPath,
  options: DataHostOptions,
): Promise<Answer> {
  const key = apiKeyFor(backend, options);
  try {
    return await get(`${backend.origin}${route}`, {
      headers: {
        Accept: "application/json",
        ...(key === null ? {} : { Authorization: `Bearer ${key}` }),
      },
      redirect: "manual",
      timeoutMs: dataHostTimeoutMs(ITEM_TIMEOUT_MS, options.env),
      maxBytes: BACKEND_ITEM_MAX_BYTES,
    });
  } catch (error) {
    throw new BackendError(
      `${theBackend(backend)} gave no usable answer (${describeFailure(error)}).`,
    );
  }
}

/** The stop for an answer that neither has the dataset nor says that it is not there. */
function unsettled(backend: UsableBackend, status: number, options: DataHostOptions): BackendError {
  const signIn = apiKeyFor(backend, options) === null ? SIGN_IN_HINT : undefined;
  if (status === 403) {
    return new BackendError(
      `${theBackend(backend)} does not let you read this dataset (status 403).`,
      signIn,
    );
  }
  if (status !== 401) {
    return new BackendError(`${theBackend(backend)} answered status ${status}.`);
  }
  return signIn === undefined
    ? new BackendError(
        `${theBackend(backend)} did not accept your API key (status 401).`,
        "Run 'nemar auth login' to sign in again.",
      )
    : new BackendError(
        `${theBackend(backend)} wants a credential, and none was sent (status 401).`,
        signIn,
      );
}

function noBackendHolds(
  datasetId: string,
  backends: readonly Backend[],
  asked: readonly Backend[],
): BackendError {
  const signedOut = signedOutSentences(backends);
  const unfit = backends.filter((backend) => backend.refusal === null);
  const sentences = [
    `No backend holds ${clip(datasetId, 40)}.`,
    asked.length > 0
      ? `Asked: ${asked.map(labelAndOrigin).join(", ")}.`
      : `It cannot be a dataset id of ${unfit.map(labelAndOrigin).join(", ")}.`,
    ...signedOut,
  ];
  return new BackendError(sentences.join(" "), signedOut.length > 0 ? SIGN_IN_HINT : undefined);
}

/**
 * The backend that holds `datasetId`: the one `backend` names (`--backend`), else the NEMAR API for
 * an id that may be its own, else the first data host that answers for it. An id that fits a
 * backend's `datasets.ids` is only a reason to ask it; a 200 of its catalog item route is the proof.
 *
 * A 404 moves on to the next backend, and so does a 400 (the NEMAR API's answer to an id it does not
 * accept). Anything else that is not a 200, and a data host that is unavailable, stops with that
 * backend named, because it may hold the dataset and the same id elsewhere would be another one.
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
  for (const candidate of backends) {
    if (candidate.api && candidate.refusal?.kind === "unavailable") {
      return { proven: false, backend: candidate };
    }
    if (!named && candidate.refusal?.kind === "signed_out") continue;
    const backend = requireUsable(candidate);
    if (!matchesDatasetId(backend.descriptor, datasetId)) continue;
    const template = backend.descriptor.routes.catalog_item;
    const route = template && expandBackendRoute(template, { id: datasetId });
    if (!route) {
      throw new BackendError(`${theBackend(backend)} has no catalog to look a dataset up in.`);
    }
    const { status, text } = await askForItem(backend, route, options);
    asked.push(backend);
    if (status === 404 || status === 400) continue;
    if (backend.api && (status === 429 || status === 503)) return { proven: false, backend };
    if (status !== 200) throw unsettled(backend, status, options);
    try {
      return { proven: true, backend, item: JSON.parse(text) };
    } catch {
      throw new BackendError(`${theBackend(backend)} gave no usable answer (it is not JSON).`);
    }
  }
  throw noBackendHolds(datasetId, backends, asked);
}
