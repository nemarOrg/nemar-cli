/**
 * The catalogs of the backends, read whole and shown safely, for the commands that list, search and
 * describe datasets (ADR 0197). Which backends there are, and whether the API key may go to one, are
 * the resolver's to say (`src/lib/backends.ts`); how a catalog list is paged and read is the
 * contract's (`shared/contract/backend.ts`, "THE CATALOG LIST").
 *
 * The NEMAR API pages, sorts, filters and searches its own catalog, so it is read through the API
 * client, one answer for one command. Every other backend's list is read to its end.
 *
 * NOTHING PARTIAL PASSES FOR THE WHOLE. A backend that could not be read, or whose list was not read
 * to its end, comes back with an error that names it, beside whatever was read. A backend that was
 * left out on purpose is a note, not an error: a signed-out run asks a data host nothing (ADR 0114),
 * and the filters and the later pages are the NEMAR API's alone.
 */

import {
  BACKEND_LIST_PAGES_MAX,
  type BackendCatalogEntry,
  type BackendPath,
  catalogListPath,
  readCatalogListPage,
} from "../../shared/contract/backend.js";
import { getApiUrl } from "./api/client.js";
import type { CatalogReadLimits } from "./api/datasets.js";
import { ApiError, MaintenanceError } from "./api/errors.js";
import {
  BACKEND_ANSWER_MAX_BYTES,
  type Backend,
  type BackendAnswer,
  BackendError,
  type UsableBackend,
  apiTakesKey,
  backendLabel,
  readFromBackend,
  refusedAnswer,
  requireUsable,
  resolveBackends,
  selectBackend,
  sharedNames,
} from "./backends.js";
import { isAuthenticated } from "./config.js";
import { allowedDataHosts, dataHostTimeoutMs } from "./data-hosts.js";
import { clip, plain } from "./terminal-text.js";

/** How long the NEMAR API may take to give a page of its list, or a search that it ranks. */
const API_CATALOG_TIMEOUT_MS = 60_000;

/** What is shown for a display name with nothing in it that can be shown. */
const NO_NAME = "(no name)";

/**
 * Text of a server on one line, for a terminal: white space, line breaks included, becomes one
 * space, and what {@link plain} takes out is gone.
 */
export function shownText(value: unknown): string {
  return typeof value === "string" ? plain(value.replace(/\s+/gu, " ")).trim() : "";
}

/** A dataset's display name for a terminal: text that nobody vetted, and possibly empty. */
export function shownName(value: unknown): string {
  return shownText(value) || NO_NAME;
}

/** Whether `query` is in the id or the display name of `entry`, in any case. */
export function matchesQuery(entry: BackendCatalogEntry, query: string): boolean {
  const wanted = shownText(query).toLowerCase();
  return (
    wanted !== "" &&
    [entry.id, shownText(entry.name)].some((text) => text.toLowerCase().includes(wanted))
  );
}

const nameAndOrigin = (backend: Backend): string =>
  `The backend ${backendLabel(backend)} at ${backend.origin}`;

/** The stop for a refusal of the catalog, which is not about any one dataset. */
function refusedCatalog(
  backend: Backend,
  answer: Pick<BackendAnswer, "status" | "text" | "retryAfterSeconds">,
): BackendError {
  if (answer.status !== 403) return refusedAnswer(backend, answer);
  return new BackendError(
    `${nameAndOrigin(backend)} does not let you read its catalog (status 403).`,
    isAuthenticated() ? [] : ["Run 'nemar auth login' first."],
  );
}

/** What was read of one backend's catalog list, and why that is not all of it, if it is not. */
export interface CatalogReading {
  readonly backend: Backend;
  /** In the backend's own order, the first of each id. */
  readonly entries: readonly BackendCatalogEntry[];
  readonly error: BackendError | null;
}

/**
 * The catalog list of `backend`, every page of it, at the largest page it gives. The pages that were
 * read whole before one that failed are kept, and the error says so. A backend this run cannot use is
 * asked nothing, and its reason is the error.
 */
export async function readCatalog(backend: Backend): Promise<CatalogReading> {
  const entries = new Map<string, BackendCatalogEntry>();
  const reading = (error: BackendError | null): CatalogReading => ({
    backend,
    entries: [...entries.values()],
    error,
  });
  const failed = (error: BackendError): CatalogReading => {
    const kept =
      entries.size === 0 ? [] : [`${entries.size} of its datasets were read before that.`];
    return reading(new BackendError(error.message, [...error.hints, ...kept]));
  };
  const unusable = (why: string): CatalogReading =>
    failed(new BackendError(`${nameAndOrigin(backend)} gave no usable answer (${why}).`));

  let usable: UsableBackend;
  try {
    usable = requireUsable(backend);
  } catch (error) {
    if (!(error instanceof BackendError)) throw error;
    return failed(error);
  }
  const { descriptor } = usable;
  let path: BackendPath | null = catalogListPath(descriptor);
  if (path === null) {
    return failed(new BackendError(`${nameAndOrigin(backend)} has no catalog to read.`));
  }
  const asked = new Set<string>();
  const missing: string[] = [];
  let read = 0;
  let dropped = 0;
  while (path !== null) {
    if (asked.has(path)) {
      missing.push("its next page is one that it gave already");
      break;
    }
    if (asked.size >= BACKEND_LIST_PAGES_MAX) {
      missing.push(`it goes on after ${BACKEND_LIST_PAGES_MAX} pages`);
      break;
    }
    asked.add(path);
    let answer: BackendAnswer;
    try {
      answer = await readFromBackend(usable, path);
    } catch (error) {
      if (!(error instanceof BackendError)) throw error;
      return failed(error);
    }
    if (answer.status !== 200) return failed(refusedCatalog(backend, answer));
    let body: unknown;
    try {
      body = JSON.parse(answer.text);
    } catch {
      return unusable("it is not JSON");
    }
    const page = readCatalogListPage(descriptor, body, read);
    if (!page.ok) return unusable("it is not a list that its descriptor describes");
    for (const entry of page.entries) if (!entries.has(entry.id)) entries.set(entry.id, entry);
    read += page.read;
    dropped += page.dropped;
    path = page.next;
  }
  if (dropped > 0) {
    missing.push(
      `${dropped} of its entries ${dropped === 1 ? "has an id that is" : "have ids that are"} not one of its own`,
    );
  }
  return reading(
    missing.length === 0
      ? null
      : new BackendError(
          `The list of ${backendLabel(backend)} at ${backend.origin} is incomplete: ${missing.join(", and ")}.`,
        ),
  );
}

/** What a command asks of the catalogs. */
export interface CatalogRequest {
  /** `--backend`, as it was given. */
  readonly backend?: string;
  /** The flags given that only the NEMAR API can filter by. */
  readonly filters: readonly string[];
  /** A page of the NEMAR API's list after its first. */
  readonly laterPage?: boolean;
}

/** Which backends a command reads, in order, and what it says of those it does not. */
export interface CatalogPlan {
  readonly backends: readonly Backend[];
  readonly notes: readonly string[];
}

/** The NEMAR API's backend, with no data host asked anything. */
function apiBackend(): Promise<Backend> {
  let origin = "";
  try {
    origin = new URL(getApiUrl().trim()).origin;
  } catch {
    // The resolver refuses an address that is none, in its own words.
  }
  return selectBackend(origin);
}

/**
 * Whether a command that reads every backend reads this one: not a data host of a signed-out run, nor
 * one that says it has no catalog. One that this run cannot use counts, because its reason is part
 * of the answer.
 */
const isRead = (backend: Backend): boolean =>
  backend.api ||
  (backend.refusal?.kind !== "signed_out" &&
    (backend.descriptor === null || backend.descriptor.capabilities.includes("catalog")));

/** Decides what is read. Throws a {@link BackendError} for a request that no backend can answer. */
export async function planCatalogRead(request: CatalogRequest): Promise<CatalogPlan> {
  const { filters } = request;
  const flags = filters.join(", ");
  const verb = filters.length === 1 ? "filters" : "filter";
  if (request.backend !== undefined) {
    const backend = await selectBackend(request.backend);
    if (!backend.api && filters.length > 0) {
      throw new BackendError(
        `${flags} ${verb} the NEMAR API's datasets only, and --backend names ${backendLabel(backend)}.`,
      );
    }
    return { backends: [backend], notes: [] };
  }
  if (filters.length > 0 || request.laterPage) {
    const api = await apiBackend();
    const others = allowedDataHosts().filter((origin) => origin !== api.origin);
    if (others.length === 0) return { backends: [api], notes: [] };
    const why =
      filters.length > 0
        ? `${flags} ${verb} the NEMAR API's datasets only`
        : `their datasets are on the first page${isAuthenticated() ? "" : ", for a signed-in account"}`;
    return {
      backends: [api],
      notes: [`The other backends were not read (${others.join(", ")}): ${why}.`],
    };
  }
  const backends = await resolveBackends();
  const signedOut = backends.filter(({ refusal }) => refusal?.kind === "signed_out");
  const notes =
    signedOut.length === 0
      ? []
      : [
          `The data hosts need sign-in and were not read (${signedOut.map(({ origin }) => origin).join(", ")}): run 'nemar auth login'.`,
        ];
  return { backends: backends.filter(isRead), notes };
}

/** What the NEMAR API answered, or why there is no answer. */
export type ApiReading<Answer> =
  | { readonly backend: Backend; readonly answer: Answer; readonly error: null }
  | { readonly backend: Backend; readonly answer: null; readonly error: BackendError };

/** The stop for an error of the API client, which claims no more than the API said. */
function apiStop(api: Backend, error: unknown): BackendError {
  const unusable = (why: string): BackendError =>
    new BackendError(`${nameAndOrigin(api)} gave no usable answer (${clip(why, 200)}).`);
  // The answer was JSON, and not of the shape that the client reads.
  if (!(error instanceof ApiError)) return unusable("it is not a list that this CLI can read");
  const { statusCode: status, message, rawBody, retryAfterSeconds } = error;
  if (status === 0) {
    const silent = error.cause instanceof Error && error.cause.name === "TimeoutError";
    return unusable(silent ? "it did not answer in time" : message);
  }
  if (status >= 200 && status < 300) {
    return unusable(error.details === undefined ? "it is not JSON" : message);
  }
  // The client has the API's sentence already; without a body its message is the client's own.
  const said = rawBody === undefined && !(error instanceof MaintenanceError) ? {} : { message };
  return refusedCatalog(api, { status, text: JSON.stringify(said), retryAfterSeconds });
}

/**
 * The NEMAR API's part, through the API client, which knows the routes with no descriptor: a
 * descriptor that could not be read is no failure here, and another major of the contract is.
 */
async function readApi<Answer>(
  api: Backend,
  ask: (limits: CatalogReadLimits) => Promise<Answer>,
): Promise<ApiReading<Answer>> {
  try {
    if (api.refusal?.kind !== "unavailable") requireUsable(api);
    const wait = api.refusal?.wait;
    if (wait !== undefined) {
      process.stderr.write(`NEMAR answered ${wait.status}; asking again in ${wait.seconds} s.\n`);
      await Bun.sleep(wait.seconds * 1000);
    }
    const answer = await ask({
      sendKey: apiTakesKey(api),
      maxBodyBytes: BACKEND_ANSWER_MAX_BYTES,
      timeoutMs: dataHostTimeoutMs(API_CATALOG_TIMEOUT_MS),
    });
    return { backend: api, answer, error: null };
  } catch (error) {
    const stop = error instanceof BackendError ? error : apiStop(api, error);
    return { backend: api, answer: null, error: stop };
  }
}

/** The catalogs of one plan, as far as each could be read. */
export interface CatalogRead<Answer> {
  /** Null when the plan leaves the NEMAR API out. */
  readonly api: ApiReading<Answer> | null;
  /** The other backends, in order. */
  readonly others: readonly CatalogReading[];
  readonly errors: readonly BackendError[];
  /** The plan's notes, and one for each name that two of the backends go by. */
  readonly notes: readonly string[];
}

/** Reads every backend of `plan` at the same time: the NEMAR API with `ask`, the others whole. */
export async function readCatalogs<Answer>(
  plan: CatalogPlan,
  ask: (limits: CatalogReadLimits) => Promise<Answer>,
): Promise<CatalogRead<Answer>> {
  const api = plan.backends.find((backend) => backend.api);
  const [apiReading, ...others] = await Promise.all([
    api === undefined ? null : readApi(api, ask),
    ...plan.backends.filter((backend) => !backend.api).map(readCatalog),
  ]);
  return {
    api: apiReading,
    others,
    errors: [apiReading, ...others].flatMap((reading) => reading?.error ?? []),
    notes: [
      ...plan.notes,
      ...sharedNames(plan.backends).map(({ message, hints }) => [message, ...hints].join(" ")),
    ],
  };
}

/** One backend of a `--json` answer: how many of its datasets are in it, or why it is not whole. */
export type BackendSummary = {
  /** Null when its descriptor could not be read. */
  readonly name: string | null;
  readonly origin: string;
} & ({ readonly count: number } | { readonly error: string });

export function summarize(
  { backend, error }: { readonly backend: Backend; readonly error: BackendError | null },
  count: number,
): BackendSummary {
  const { name, origin } = backend;
  return error === null ? { name, origin, count } : { name, origin, error: error.message };
}
