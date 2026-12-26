/**
 * The authenticated NEMAR data hosts: the only origins, besides the NEMAR API, that this CLI
 * will ever send its API key to (ADR 0114).
 *
 * A data host serves a dataset's git repository and its annexed objects behind the same access
 * check as the API. Three things use this list, and nothing else decides where a key may go:
 *
 *   - `git-annex-remote-nemar` (the special remote) checks the `host` it is configured with;
 *   - `nemar auth git-credential` answers a git request only for a host on the list;
 *   - the backend resolver (`src/lib/backends.ts`), which every command that reads a dataset from a
 *     data host goes through, lists these hosts as backends after the API. Its `apiKeyFor` checks
 *     this list again, and gives a listed host the key only if the host's own descriptor says that
 *     it takes one: a descriptor can narrow where the key goes, and never widen it.
 *
 * The list is built from the API URL in use and the process environment and from nothing else. A
 * repository's remote configuration, its `.git/config` and its `git-annex` branch are
 * writable by anyone who can push, so none of them can add a host: a configuration that names
 * a host not on this list is refused before any request is made.
 *
 * The default data host derives from the API host this CLI sends its key to ({@link
 * dataHostForApi}): the production API gives `https://private.nemar.org`, the staging API gives
 * `https://private-test.nemar.org`, and any other API (a loopback stand-in, a self-hosted
 * backend, an unreadable URL or config) gives no default at all. The API host is what
 * `getApiUrl()` resolves (`TEST_API_URL`, then a dev build's own API, then the stored account),
 * so a run whose effective API (the override, a dev build's own, or the stored account's) is not
 * production never offers its key to the production data host (the ADR "The default data host
 * derives from the API host", which supersedes ADR 0114's build default). A known limit: a login
 * made from source under the override stores the default API URL (`upsertAccount`), so a later
 * run of that config without the override is a production run and derives the production host;
 * the API client already sends that key to `api.nemar.org` there, so it is not a new path.
 *
 * `NEMAR_DATA_HOSTS` adds origins (comma-separated), for staging and for the tests that run a
 * data host on this machine. It cannot add a production host ({@link isProductionHostname})
 * unless the API is production too: such an entry is refused and reported like a malformed one.
 * Each entry must be a bare origin (scheme, host and optional port; no path, query, fragment or
 * credentials) and an `https` one, with one exception: `http` is
 * accepted for a loopback address only (`127.0.0.1`, `localhost`, `[::1]`), so a test can run
 * a plain-HTTP data host on its own machine. A non-loopback `http` origin is refused, so the
 * key can never travel in clear text over a network.
 *
 * `NEMAR_DATA_HOSTS_ONLY=1` drops the default, so the list is exactly the origins in
 * `NEMAR_DATA_HOSTS`. It can only narrow the list; the tests use it to keep a lookup from
 * reaching the real hosts.
 *
 * Origins are compared exactly, as `URL.origin` writes them: scheme, lower-cased host and the
 * port when it is not the scheme's default.
 */

import { getApiUrl } from "./api/client.js";
import { isProductionHostname, normalizeHostname } from "./production-hosts.js";

export const DATA_HOSTS_ENV = "NEMAR_DATA_HOSTS";
export const DATA_HOSTS_ONLY_ENV = "NEMAR_DATA_HOSTS_ONLY";
export const PRODUCTION_DATA_HOST = "https://private.nemar.org";
export const DEV_DATA_HOST = "https://private-test.nemar.org";

/** Two or three lower-case letters and six digits. */
export const DATA_HOST_DATASET_ID = /^[a-z]{2,3}[0-9]{6}$/;

/**
 * A check of syntax alone, for the special remote's `dataset` setting: that setting is written in
 * the repository, by anyone who can push, and becomes a segment of an address the API key is sent
 * to, and git-annex starts the remote too often for it to fetch a descriptor each time. Passing it
 * says nothing about which backend holds the id: that is the resolver's to find out, from what the
 * backends say of themselves (`resolveDataset`, src/lib/backends.ts).
 */
export function isDataHostDatasetId(value: string): boolean {
  return DATA_HOST_DATASET_ID.test(value);
}

declare const vettedBrand: unique symbol;

/**
 * An origin that has been checked against the allow-list. The only producers are
 * {@link allowedDataHosts} and {@link vetDataHostOrigin}, so a function that takes one is
 * handed an origin the list admitted and not a string a caller made up. Code that sends the API
 * key takes this type and, as a second line, checks the list again.
 */
export type VettedOrigin = string & { readonly [vettedBrand]: true };

function vetted(origin: string): VettedOrigin {
  return origin as VettedOrigin;
}

export interface DataHostOptions {
  /** The environment to read `NEMAR_DATA_HOSTS` from; the process environment by default. */
  env?: Record<string, string | undefined>;
  /**
   * The API URL the key is sent to, which decides the default data host
   * ({@link dataHostForApi}); `getApiUrl()` by default.
   */
  apiUrl?: string;
}

/** The API hosts that have a data host, and that host. Every other API host has none. */
const DATA_HOST_BY_API_HOST: Readonly<Record<string, string>> = {
  "api.nemar.org": PRODUCTION_DATA_HOST,
  "nemar-api.sccn-org.workers.dev": PRODUCTION_DATA_HOST,
  "api-test.nemar.org": DEV_DATA_HOST,
  "nemar-api-dev.sccn-org.workers.dev": DEV_DATA_HOST,
};

/**
 * The data host that goes with the API at `apiUrl`, or null when it has none.
 *
 * Only the host decides: the path (the `/nemar` mount, a trailing slash) is ignored. A URL that
 * does not parse, is not `https`, carries credentials or names a port other than 443 has none,
 * and so does every host but the four known API names.
 */
export function dataHostForApi(apiUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(apiUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.port !== "") return null;
  const host = normalizeHostname(url.hostname);
  return Object.hasOwn(DATA_HOST_BY_API_HOST, host) ? DATA_HOST_BY_API_HOST[host] : null;
}

/** The default data host for these options: the API's, or null (an unreadable config too). */
function defaultDataHost(options: DataHostOptions): string | null {
  if (options.apiUrl !== undefined) return dataHostForApi(options.apiUrl);
  try {
    return dataHostForApi(getApiUrl());
  } catch {
    return null;
  }
}

/** True for the loopback names a local test data host is reached at. */
export function isLoopbackHostname(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/**
 * `value` as a URL when it is a bare origin of any scheme, else null: a path other than `/`, a
 * query, a fragment and embedded credentials make it null.
 */
export function parseBareOrigin(value: string): URL | null {
  const text = value.trim();
  if (text === "" || /[?#@]/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  return url.username === "" && url.password === "" && url.pathname === "/" ? url : null;
}

/**
 * `text` with any user name and password of the address it may be replaced by `***`, for a message
 * that repeats what a person typed. Everything up to the last `@` goes, so that a password that
 * holds a `/` or an `@` goes too.
 */
export function maskUserinfo(text: string): string {
  return text.replace(/^(.*?:\/\/)?.*@/s, "$1***@");
}

/**
 * The normalized origin of `value` when it is a bare origin a data host may have, else null:
 * `https` always; `http` only for a loopback host.
 */
export function parseDataHostOrigin(value: string): string | null {
  const url = parseBareOrigin(value);
  if (url === null) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) return url.origin;
  return null;
}

/** The `NEMAR_DATA_HOSTS` entries, split into the origins that parse and the texts that do not. */
export function parseDataHostList(raw: string | undefined): {
  origins: string[];
  rejected: string[];
} {
  const origins: string[] = [];
  const rejected: string[] = [];
  for (const entry of (raw ?? "").split(",")) {
    const text = entry.trim();
    if (text === "") continue;
    const origin = parseDataHostOrigin(text);
    if (origin === null) rejected.push(text);
    else if (!origins.includes(origin)) origins.push(origin);
  }
  return { origins, rejected };
}

function envOf(options: DataHostOptions): Record<string, string | undefined> {
  return options.env ?? process.env;
}

/**
 * The `NEMAR_DATA_HOSTS` entries split by whether they may be used with this API: a production
 * host is usable only when the API's own data host is the production one.
 */
function environmentDataHosts(options: DataHostOptions): {
  derived: string | null;
  origins: string[];
  rejected: string[];
} {
  const derived = defaultDataHost(options);
  const productionApi = derived === PRODUCTION_DATA_HOST;
  const origins: string[] = [];
  const rejected: string[] = [];
  for (const entry of (envOf(options)[DATA_HOSTS_ENV] ?? "").split(",")) {
    const text = entry.trim();
    if (text === "") continue;
    const origin = parseDataHostOrigin(text);
    if (origin === null || (!productionApi && isProductionHostname(new URL(origin).hostname))) {
      rejected.push(text);
    } else if (!origins.includes(origin)) {
      origins.push(origin);
    }
  }
  return { derived, origins, rejected };
}

/** The origins this CLI may send its key to, the default first, without duplicates. */
export function allowedDataHosts(options: DataHostOptions = {}): VettedOrigin[] {
  const { derived, origins } = environmentDataHosts(options);
  const defaults = envOf(options)[DATA_HOSTS_ONLY_ENV] === "1" || derived === null ? [] : [derived];
  return [...defaults, ...origins.filter((origin) => !defaults.includes(origin))].map(vetted);
}

/**
 * `NEMAR_DATA_HOSTS` entries that were ignored, for a command to tell the user about: those
 * that are not a usable origin, and a production host named under a non-production API.
 */
export function rejectedDataHostEntries(options: DataHostOptions = {}): string[] {
  return environmentDataHosts(options).rejected;
}

/**
 * The vetted origin for `value`: a bare origin that is exactly one of {@link allowedDataHosts},
 * or null. Parses once.
 */
export function vetDataHostOrigin(
  value: string,
  options: DataHostOptions = {},
): VettedOrigin | null {
  const origin = parseDataHostOrigin(value);
  if (origin === null) return null;
  return allowedDataHosts(options).find((allowed) => allowed === origin) ?? null;
}

/** True when `value` is a bare origin that is exactly one of {@link allowedDataHosts}. */
export function isAllowedDataHost(value: string, options: DataHostOptions = {}): boolean {
  return vetDataHostOrigin(value, options) !== null;
}

/**
 * The allow-listed origin a full URL belongs to (a repository's remote URL, say), or null.
 * Unlike {@link isAllowedDataHost} the URL may carry a path.
 */
export function dataHostOriginOfUrl(
  url: string,
  options: DataHostOptions = {},
): VettedOrigin | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") return null;
  return vetDataHostOrigin(parsed.origin, options);
}

/**
 * Whether a redirect target may be fetched while a data host `origin` is being read.
 *
 * Always `https`. `http` only when the data host itself is a loopback `http` origin, which
 * only `NEMAR_DATA_HOSTS` can produce, and the target is loopback too: a plain-HTTP address is
 * never followed in a real setup.
 */
export function isPermittedTransport(target: URL, origin: string): boolean {
  if (target.protocol === "https:") return true;
  return (
    target.protocol === "http:" &&
    isLoopbackHostname(target.hostname) &&
    new URL(origin).protocol === "http:"
  );
}

export const DATA_HOST_TIMEOUT_ENV = "NEMAR_DATA_HOST_TIMEOUT_MS";

/**
 * How long a data host request may go without progress: `defaultMs`, or the whole number of
 * milliseconds in `NEMAR_DATA_HOST_TIMEOUT_MS` when that is smaller. It can only shorten the
 * default (the tests use it to see a host that never answers without waiting a minute); a value
 * that is not a positive whole number is ignored.
 */
export function dataHostTimeoutMs(
  defaultMs: number,
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[DATA_HOST_TIMEOUT_ENV];
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return defaultMs;
  const value = Number(raw);
  return value > 0 && value < defaultMs ? value : defaultMs;
}

/**
 * The detail of a failed request that is safe to show: the error's class and, when it has one
 * that looks like an operating-system or TLS code (`ECONNREFUSED`, `ENOTFOUND`,
 * `CERT_HAS_EXPIRED`, `ENOSPC`), that code. Never the message, which can hold the URL.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "error";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]+$/.test(code)
    ? `${error.name} ${code}`
    : error.name;
}
