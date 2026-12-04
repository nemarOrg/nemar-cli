/**
 * The NEMAR backend contract, `nemar-backend` 1.0.0: how a backend that serves NEMAR datasets
 * describes itself, so that one client reads several backends by what each one says (ADR 0197).
 *
 * A backend answers `GET` and `HEAD` at {@link BACKEND_DESCRIPTOR_PATH} on its own origin with a
 * descriptor, a JSON object with exactly these keys at the top level:
 *
 *   contract          "nemar-backend"
 *   contract_version  the version of this contract the backend speaks; a backend writes
 *                     BACKEND_CONTRACT_VERSION from its copy of this module, never a literal of its own
 *   name              the backend's short name, `^[a-z][a-z0-9-]{0,31}$`
 *   api_version       the backend's own version, a semantic version with an optional pre-release;
 *                     the descriptor's answer also carries it in BACKEND_API_VERSION_HEADER
 *   openapi           { path, auth }: where its OpenAPI document is, and whether reading it takes a
 *                     credential ("none" or "required")
 *   auth              { methods }: the credentials it takes, a non-empty subset of BACKEND_AUTH_METHODS
 *   datasets          { id_pattern, list, current_ref }: its dataset ids, and how its catalog reads
 *   capabilities      what it serves, a duplicate-free subset of BACKEND_CAPABILITIES
 *   routes            route name -> path template, for the declared capabilities
 *   agreements        the identifiers of the agreements a read requires: empty on every backend
 *                     today, a slot kept for data use agreements
 *
 * The descriptor is open: a backend reads no credential to build it and answers the same bytes with
 * or without one. Every address in it is a PATH on the backend's own origin, never a scheme or a
 * host, so a descriptor can never send a client, or the credential the client holds for that
 * origin, anywhere else (ADR 0114).
 *
 * DATASET IDS. `datasets.id_pattern` is the source of a regular expression every dataset id of the
 * backend matches, compiled with the `u` flag and anchored: it begins with `^`, ends with an
 * unescaped `$`, and has no `|` outside a group, so it cannot match a part of an id. A client
 * routes an id by the patterns first, and then by asking the catalog item route of each backend
 * whose pattern matched (ADR 0197).
 *
 * ROUTES. A route's value is a path template. It starts with `/`, holds no `//`, no backslash, no
 * scheme, no host and no fragment, uses only RFC 3986 path characters, percent-escapes and the
 * placeholders `{id}`, `{ref}`, `{key}` and `{path}`, each at most once, and holds no `?` except
 * one: the `manifest` route may end in exactly `?ref={ref}`, an optional query (below). The route
 * names, the capability each needs and the placeholders each takes:
 *
 *   catalog_list   catalog    none             the catalog list (below)
 *   catalog_item   catalog    {id}             one dataset: 200 when it is here, 404 when it is not
 *   manifest       manifest   {id}, [{ref}]    a dataset's files at a ref, as a bare JSON array of
 *                                              data-plane manifest entries; 404 when there are none
 *                                              to read here, 413 when one answer cannot hold them
 *   git            git        {id}             the repository base for smart HTTP, as `/git/{id}.git`
 *   objects        objects    {id}, {key}      one annexed object by its git-annex key
 *   files          objects or manifest, optional: {id}, {ref}, {path}, a file git holds at a ref
 *
 * A manifest entry carries the address of its own bytes (`bytes_url`), which is what a client reads
 * them from; `objects` and `files` say where such addresses live. A backend may take only a full
 * commit id as the `{ref}` of `files`. The descriptor says nothing of where a backend keeps its bytes
 * (ADR 0194: a storage place is told by the server when it is needed, never inferred).
 *
 * A declared capability with a route above must give its routes; a route whose capability is not
 * declared is refused; a route name this module does not know is ignored unchecked, so a newer
 * minor's descriptor reads in an older client. A capability with no route here (zarr, groups,
 * grants, upload, mcp, job-grants) gets its routes and its conformance cases in the minor that
 * builds it, and a backend declares a capability only when the conformance suite of the version it
 * declares holds cases for it.
 *
 * THE CURRENT STATE. A client builds the manifest address of a dataset's current state from the
 * descriptor and the catalog item answer alone ({@link currentManifestPath}): when
 * `datasets.current_ref` is given, it is a JSON Pointer (RFC 6901) into the catalog item answer, and
 * the string there fills `{ref}`; a dataset whose item has no string there has no current state to
 * list. Without `current_ref`, `{ref}` may appear only in the optional `?ref={ref}` query, which the
 * client drops, so the route with no query names the current state itself. A manifest route with
 * `{ref}` in its path therefore needs `current_ref`.
 *
 * THE CATALOG LIST. `datasets.list` (required with `catalog`) says how to read the list answer
 * ({@link readCatalogListPage}): `items` is a JSON Pointer into the answer to the array of entries,
 * `id` and `name` are JSON Pointers into each entry to its dataset id and its display name (both
 * strings), and `paging` is one of
 *
 *   { "style": "none" }                               one answer holds the whole list
 *   { "style": "offset", "param": P }                 ask again with `?P=<entries read so far>`;
 *                                                     an empty page ends the list
 *   { "style": "cursor", "param": P, "next": N }      ask again with `?P=<the string at pointer N of
 *                                                     the answer>`; null or nothing there ends it
 *
 * A list that changes while its pages are read may repeat an entry, so a client keeps the first of
 * each id, and it bounds how many pages it follows.
 *
 * READING. {@link parseBackendDescriptor} is the client's rule; the JSON Schema beside this file,
 * `backend-descriptor.schema.json`, says the same for a third party's validator, with two
 * differences: it also refuses an unknown top-level key, which the parser ignores, and of
 * `id_pattern` it cannot see a `|` outside a group nor, in a validator that does not check formats,
 * that it does not compile, both of which the parser refuses. The parser refuses a missing or
 * ill-typed key, a capability or an auth method outside the closed lists, a route that breaks the
 * template rules, a route whose capability is not declared, an `id_pattern` that does not compile
 * or is not anchored, and a `contract` other than "nemar-backend"; a `contract_version` whose major
 * is not BACKEND_CONTRACT_MAJOR is `unsupported_contract`, which a client reports with
 * {@link unsupportedContractSentence}. It ignores unknown top-level keys, unknown keys inside
 * `datasets` and its other objects, and route names it does not know. A word added to a closed list
 * (a capability, an auth method, a paging style) is refused by every older client, so it is a new
 * major.
 *
 * DEPENDENCY-FREE. This module imports nothing and compiles under `strict`,
 * `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, so a backend that is not built from
 * this repository copies it byte for byte, as it copies the conformance suite.
 */

/** The contract's name, the descriptor's `contract`. */
export const BACKEND_CONTRACT_NAME = "nemar-backend";

/** The version of the contract this module defines. A backend's descriptor writes this constant. */
export const BACKEND_CONTRACT_VERSION = "1.0.0";

/** The major of {@link BACKEND_CONTRACT_VERSION}: the only one this module reads. */
export const BACKEND_CONTRACT_MAJOR = 1;

/** Where a backend serves its descriptor, on its own origin. */
export const BACKEND_DESCRIPTOR_PATH = "/.well-known/nemar-backend";

/** The header that carries the backend's `api_version`. */
export const BACKEND_API_VERSION_HEADER = "X-Nemar-Api-Version";

/** What a backend may declare it serves: a closed list. */
export const BACKEND_CAPABILITIES = [
  "catalog",
  "git",
  "objects",
  "manifest",
  "zarr",
  "groups",
  "grants",
  "upload",
  "mcp",
  "job-grants",
] as const;
export type BackendCapability = (typeof BACKEND_CAPABILITIES)[number];

/** The credentials a backend may take: a NEMAR API key, or a NEMAR session. A closed list. */
export const BACKEND_AUTH_METHODS = ["api_key", "session"] as const;
export type BackendAuthMethod = (typeof BACKEND_AUTH_METHODS)[number];

/** The route names this version knows. */
export const BACKEND_ROUTE_NAMES = [
  "catalog_list",
  "catalog_item",
  "manifest",
  "git",
  "objects",
  "files",
] as const;
export type BackendRouteName = (typeof BACKEND_ROUTE_NAMES)[number];

/** The only placeholders a route template may hold. */
export const BACKEND_ROUTE_PLACEHOLDERS = ["{id}", "{ref}", "{key}", "{path}"] as const;
type Placeholder = (typeof BACKEND_ROUTE_PLACEHOLDERS)[number];

/** The one query a template may hold: the manifest route's optional ref. */
export const BACKEND_OPTIONAL_REF_QUERY = "?ref={ref}";

/** Why {@link parseBackendDescriptor} refused a descriptor: a closed list. */
export const BACKEND_DESCRIPTOR_REFUSALS = [
  /** The descriptor is not a JSON object. */
  "not_object",
  /** A required top-level key is absent. */
  "missing_key",
  /** `contract` is not "nemar-backend". */
  "wrong_contract",
  /** `contract_version` is not a semantic version `MAJOR.MINOR.PATCH`. */
  "invalid_contract_version",
  /** `contract_version`'s major is not the one this module reads. */
  "unsupported_contract",
  /** `name` is not `^[a-z][a-z0-9-]{0,31}$`. */
  "invalid_name",
  /** `api_version` is not a semantic version with an optional pre-release. */
  "invalid_api_version",
  /** `openapi` is not `{ path, auth }` with a path by the template rules and no placeholder. */
  "invalid_openapi",
  /** `auth` is not `{ methods }` with a non-empty, duplicate-free list of strings. */
  "invalid_auth",
  /** An auth method is outside BACKEND_AUTH_METHODS. */
  "unknown_auth_method",
  /** `datasets`, its `list` or its `current_ref` is ill-typed. */
  "invalid_datasets",
  /** `id_pattern` is not a string of at most 256 characters that compiles with the `u` flag. */
  "invalid_id_pattern",
  /** `id_pattern` does not begin with `^`, end with an unescaped `$`, or has a top-level `|`. */
  "unanchored_id_pattern",
  /** `capabilities` is not an array of strings, or names one twice. */
  "invalid_capabilities",
  /** A capability is outside BACKEND_CAPABILITIES. */
  "unknown_capability",
  /** `routes` is not an object. */
  "invalid_routes",
  /** A known route is not a string by the template rules of its name. */
  "invalid_route",
  /** A known route is given while its capability is not declared. */
  "undeclared_route",
  /** A declared capability lacks one of its routes. */
  "missing_route",
  /** `catalog` without `datasets.list`, or a manifest route with `{ref}` in its path without `datasets.current_ref`. */
  "incomplete_datasets",
  /** `agreements` is not a duplicate-free array of identifiers. */
  "invalid_agreements",
] as const;
export type BackendDescriptorRefusal = (typeof BACKEND_DESCRIPTOR_REFUSALS)[number];

/** How the catalog list answer is paged. */
export type BackendListPaging =
  | { readonly style: "none" }
  | { readonly style: "offset"; readonly param: string }
  | { readonly style: "cursor"; readonly param: string; readonly next: string };

/** How a client reads the catalog list answer: JSON Pointers, and the paging. */
export interface BackendCatalogList {
  /** Into the answer: the array of entries. */
  readonly items: string;
  /** Into an entry: its dataset id. */
  readonly id: string;
  /** Into an entry: its display name. */
  readonly name: string;
  readonly paging: BackendListPaging;
}

export interface BackendDatasets {
  /** The source of an anchored regular expression, compiled with the `u` flag. */
  readonly id_pattern: string;
  /** Present when `catalog` is declared. */
  readonly list?: BackendCatalogList;
  /** A JSON Pointer into the catalog item answer to the ref of the dataset's current state. */
  readonly current_ref?: string;
}

/** A descriptor as {@link parseBackendDescriptor} returns it: only what this version knows. */
export interface BackendDescriptor {
  readonly contract: typeof BACKEND_CONTRACT_NAME;
  readonly contract_version: string;
  readonly name: string;
  readonly api_version: string;
  readonly openapi: { readonly path: string; readonly auth: "none" | "required" };
  readonly auth: { readonly methods: readonly BackendAuthMethod[] };
  readonly datasets: BackendDatasets;
  readonly capabilities: readonly BackendCapability[];
  readonly routes: Readonly<Partial<Record<BackendRouteName, string>>>;
  readonly agreements: readonly string[];
}

export type BackendDescriptorParse =
  | { readonly ok: true; readonly descriptor: BackendDescriptor }
  | {
      readonly ok: false;
      readonly reason: Exclude<BackendDescriptorRefusal, "unsupported_contract">;
    }
  | { readonly ok: false; readonly reason: "unsupported_contract"; readonly major: number };

/** The top-level keys a descriptor must have. */
const REQUIRED_KEYS = [
  "contract",
  "contract_version",
  "name",
  "api_version",
  "openapi",
  "auth",
  "datasets",
  "capabilities",
  "routes",
  "agreements",
] as const;

/** The longest route template, OpenAPI path, JSON Pointer or `id_pattern` the parser reads. */
const TEXT_MAX_LENGTH = 256;

/** The longest dataset id a client tests against `id_pattern`. */
export const BACKEND_DATASET_ID_MAX_LENGTH = 64;

const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const SEMVER_WITH_PRERELEASE =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const JSON_POINTER = /^(?:\/(?:[^~/]|~[01])*)*$/;
const QUERY_PARAM = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const AGREEMENT = /^[!-~]{1,256}$/;
/** One character a template's path may hold besides a placeholder or a percent-escape: RFC 3986's `pchar`, and `/`. */
const PATH_CHARACTER = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/]$/;
const PERCENT_ESCAPE = /^%[0-9A-Fa-f]{2}$/;

interface RouteRule {
  /** The route may be given only when one of these is declared. */
  readonly capabilities: readonly BackendCapability[];
  readonly required: readonly Placeholder[];
  readonly allowed: readonly Placeholder[];
  /** The route may end in {@link BACKEND_OPTIONAL_REF_QUERY}. */
  readonly refQuery: boolean;
}

const ROUTE_RULES: Readonly<Record<BackendRouteName, RouteRule>> = {
  catalog_list: { capabilities: ["catalog"], required: [], allowed: [], refQuery: false },
  catalog_item: {
    capabilities: ["catalog"],
    required: ["{id}"],
    allowed: ["{id}"],
    refQuery: false,
  },
  manifest: {
    capabilities: ["manifest"],
    required: ["{id}"],
    allowed: ["{id}", "{ref}"],
    refQuery: true,
  },
  git: { capabilities: ["git"], required: ["{id}"], allowed: ["{id}"], refQuery: false },
  objects: {
    capabilities: ["objects"],
    required: ["{id}", "{key}"],
    allowed: ["{id}", "{key}"],
    refQuery: false,
  },
  files: {
    capabilities: ["objects", "manifest"],
    required: ["{id}", "{ref}", "{path}"],
    allowed: ["{id}", "{ref}", "{path}"],
    refQuery: false,
  },
};

/** The routes a declared capability must give. */
const CAPABILITY_ROUTES: Readonly<Partial<Record<BackendCapability, readonly BackendRouteName[]>>> =
  {
    catalog: ["catalog_list", "catalog_item"],
    manifest: ["manifest"],
    git: ["git"],
    objects: ["objects"],
  };

const OPENAPI_RULE: RouteRule = { capabilities: [], required: [], allowed: [], refQuery: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An own member of an object, never one of its prototype's. */
function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function isMember<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

function isPointer(value: unknown): value is string {
  return typeof value === "string" && value.length <= TEXT_MAX_LENGTH && JSON_POINTER.test(value);
}

/**
 * The placeholders of a template's path, in order, or null when the path holds a character outside
 * RFC 3986's path characters, a malformed percent-escape, or a brace that is not one of the four.
 */
function pathPlaceholders(path: string): Placeholder[] | null {
  const found: Placeholder[] = [];
  let at = 0;
  while (at < path.length) {
    const character = path.charAt(at);
    if (character === "{") {
      const placeholder = BACKEND_ROUTE_PLACEHOLDERS.find((p) => path.startsWith(p, at));
      if (placeholder === undefined) return null;
      found.push(placeholder);
      at += placeholder.length;
    } else if (character === "%") {
      if (!PERCENT_ESCAPE.test(path.slice(at, at + 3))) return null;
      at += 3;
    } else if (PATH_CHARACTER.test(character)) {
      at += 1;
    } else {
      return null;
    }
  }
  return found;
}

/** True when `template` is a route template by the rules of `rule` (see the module's comment). */
function isRouteTemplate(template: unknown, rule: RouteRule): template is string {
  if (typeof template !== "string" || template.length > TEXT_MAX_LENGTH) return false;
  let path = template;
  let refInQuery = false;
  const question = template.indexOf("?");
  if (question !== -1) {
    if (!rule.refQuery || template.slice(question) !== BACKEND_OPTIONAL_REF_QUERY) return false;
    path = template.slice(0, question);
    refInQuery = true;
  }
  if (!path.startsWith("/") || path.includes("//")) return false;
  const found = pathPlaceholders(path);
  if (found === null) return false;
  if (refInQuery) found.push("{ref}");
  if (new Set(found).size !== found.length) return false;
  if (!found.every((placeholder) => rule.allowed.includes(placeholder))) return false;
  return rule.required.every((placeholder) => found.includes(placeholder));
}

/**
 * True when `source` begins with `^`, ends with an unescaped `$`, and has no `|` outside a group
 * (a top-level `|` would anchor only its first and last alternatives).
 */
function isAnchored(source: string): boolean {
  if (!source.startsWith("^") || !source.endsWith("$")) return false;
  let depth = 0;
  let inClass = false;
  for (let at = 1; at < source.length; at += 1) {
    const character = source.charAt(at);
    if (character === "\\") {
      if (at === source.length - 2) return false;
      at += 1;
    } else if (inClass) {
      if (character === "]") inClass = false;
    } else if (character === "[") {
      inClass = true;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
    } else if (character === "|" && depth === 0) {
      return false;
    }
  }
  return true;
}

function compiles(source: string): boolean {
  try {
    new RegExp(source, "u");
    return true;
  } catch {
    return false;
  }
}

function parsePaging(value: unknown): BackendListPaging | null {
  if (!isRecord(value)) return null;
  const style = own(value, "style");
  if (style === "none") return { style };
  const param = own(value, "param");
  if (typeof param !== "string" || !QUERY_PARAM.test(param)) return null;
  if (style === "offset") return { style, param };
  const next = own(value, "next");
  if (style === "cursor" && isPointer(next)) return { style, param, next };
  return null;
}

function parseList(value: unknown): BackendCatalogList | null {
  if (!isRecord(value)) return null;
  const items = own(value, "items");
  const id = own(value, "id");
  const name = own(value, "name");
  const paging = parsePaging(own(value, "paging"));
  if (!isPointer(items) || !isPointer(id) || !isPointer(name) || paging === null) return null;
  return { items, id, name, paging };
}

type Refused = {
  readonly ok: false;
  readonly reason: Exclude<BackendDescriptorRefusal, "unsupported_contract">;
};

const refuse = (reason: Refused["reason"]): Refused => ({ ok: false, reason });

/**
 * Reads a descriptor, as a client must: `{ ok: true, descriptor }` with only what this version
 * knows, or `{ ok: false, reason }` (with the contract's `major` for `unsupported_contract`). Unknown
 * top-level keys, unknown keys inside the objects and unknown route names are ignored unchecked.
 */
export function parseBackendDescriptor(value: unknown): BackendDescriptorParse {
  if (!isRecord(value)) return refuse("not_object");

  // The contract and its major first: a descriptor of another major may have any other shape.
  if (!Object.hasOwn(value, "contract")) return refuse("missing_key");
  if (own(value, "contract") !== BACKEND_CONTRACT_NAME) return refuse("wrong_contract");
  if (!Object.hasOwn(value, "contract_version")) return refuse("missing_key");
  const contractVersion = own(value, "contract_version");
  const version = typeof contractVersion === "string" ? SEMVER.exec(contractVersion) : null;
  const major = version === null ? Number.NaN : Number(version[1]);
  if (typeof contractVersion !== "string" || !Number.isSafeInteger(major)) {
    return refuse("invalid_contract_version");
  }
  if (major !== BACKEND_CONTRACT_MAJOR) return { ok: false, reason: "unsupported_contract", major };

  if (!REQUIRED_KEYS.every((key) => Object.hasOwn(value, key))) return refuse("missing_key");

  const name = own(value, "name");
  if (typeof name !== "string" || !NAME.test(name)) return refuse("invalid_name");
  const apiVersion = own(value, "api_version");
  if (typeof apiVersion !== "string" || !SEMVER_WITH_PRERELEASE.test(apiVersion)) {
    return refuse("invalid_api_version");
  }

  const openapi = own(value, "openapi");
  if (!isRecord(openapi)) return refuse("invalid_openapi");
  const openapiPath = own(openapi, "path");
  const openapiAuth = own(openapi, "auth");
  if (!isRouteTemplate(openapiPath, OPENAPI_RULE)) return refuse("invalid_openapi");
  if (openapiAuth !== "none" && openapiAuth !== "required") return refuse("invalid_openapi");

  const auth = own(value, "auth");
  const methods = isRecord(auth) ? own(auth, "methods") : undefined;
  if (!Array.isArray(methods) || methods.length === 0) return refuse("invalid_auth");
  if (!methods.every((method) => typeof method === "string")) return refuse("invalid_auth");
  if (new Set(methods).size !== methods.length) return refuse("invalid_auth");
  if (!methods.every((method) => isMember(BACKEND_AUTH_METHODS, method))) {
    return refuse("unknown_auth_method");
  }

  const datasets = own(value, "datasets");
  if (!isRecord(datasets)) return refuse("invalid_datasets");
  const idPattern = own(datasets, "id_pattern");
  if (typeof idPattern !== "string" || idPattern.length > TEXT_MAX_LENGTH || !compiles(idPattern)) {
    return refuse("invalid_id_pattern");
  }
  if (!isAnchored(idPattern)) return refuse("unanchored_id_pattern");
  const listValue = own(datasets, "list");
  const list = listValue === undefined ? undefined : parseList(listValue);
  if (list === null) return refuse("invalid_datasets");
  const currentRef = own(datasets, "current_ref");
  if (currentRef !== undefined && !isPointer(currentRef)) return refuse("invalid_datasets");

  const capabilities = own(value, "capabilities");
  if (!Array.isArray(capabilities)) return refuse("invalid_capabilities");
  if (!capabilities.every((capability) => typeof capability === "string")) {
    return refuse("invalid_capabilities");
  }
  if (new Set(capabilities).size !== capabilities.length) return refuse("invalid_capabilities");
  if (!capabilities.every((capability) => isMember(BACKEND_CAPABILITIES, capability))) {
    return refuse("unknown_capability");
  }
  const declared: readonly BackendCapability[] = capabilities;

  const routesValue = own(value, "routes");
  if (!isRecord(routesValue)) return refuse("invalid_routes");
  const routes: Partial<Record<BackendRouteName, string>> = {};
  for (const routeName of BACKEND_ROUTE_NAMES) {
    if (!Object.hasOwn(routesValue, routeName)) continue;
    const rule = ROUTE_RULES[routeName];
    if (!rule.capabilities.some((capability) => declared.includes(capability))) {
      return refuse("undeclared_route");
    }
    const template = own(routesValue, routeName);
    if (!isRouteTemplate(template, rule)) return refuse("invalid_route");
    routes[routeName] = template;
  }
  for (const capability of declared) {
    const needed = CAPABILITY_ROUTES[capability] ?? [];
    if (!needed.every((routeName) => routes[routeName] !== undefined)) {
      return refuse("missing_route");
    }
  }
  if (declared.includes("catalog") && list === undefined) return refuse("incomplete_datasets");
  const manifestPath = routes.manifest?.split("?")[0];
  if (manifestPath?.includes("{ref}") && currentRef === undefined) {
    return refuse("incomplete_datasets");
  }

  const agreements = own(value, "agreements");
  if (!Array.isArray(agreements)) return refuse("invalid_agreements");
  if (
    !agreements.every((agreement) => typeof agreement === "string" && AGREEMENT.test(agreement))
  ) {
    return refuse("invalid_agreements");
  }
  if (new Set(agreements).size !== agreements.length) return refuse("invalid_agreements");

  const parsedDatasets: BackendDatasets = {
    id_pattern: idPattern,
    ...(list === undefined ? {} : { list }),
    ...(currentRef === undefined ? {} : { current_ref: currentRef }),
  };
  return {
    ok: true,
    descriptor: {
      contract: BACKEND_CONTRACT_NAME,
      contract_version: contractVersion,
      name,
      api_version: apiVersion,
      openapi: { path: openapiPath, auth: openapiAuth },
      auth: { methods: methods.filter((method) => isMember(BACKEND_AUTH_METHODS, method)) },
      datasets: parsedDatasets,
      capabilities: declared,
      routes,
      agreements: agreements.filter((agreement) => typeof agreement === "string"),
    },
  };
}

/**
 * The one sentence a client prints for a backend whose descriptor speaks a contract major it does
 * not read (`unsupported_contract`). `name` is the backend's name as the client knows it, `origin`
 * its bare origin.
 */
export function unsupportedContractSentence(name: string, origin: string, major: number): string {
  return `The backend ${name} at ${origin} speaks major version ${major} of the ${BACKEND_CONTRACT_NAME} contract, and this client reads only major version ${BACKEND_CONTRACT_MAJOR}; upgrade the client to use this backend.`;
}

/**
 * True when `datasetId` matches the backend's `id_pattern`, compiled with the `u` flag; an id longer
 * than {@link BACKEND_DATASET_ID_MAX_LENGTH} never matches.
 */
export function matchesIdPattern(descriptor: BackendDescriptor, datasetId: string): boolean {
  if (datasetId.length === 0 || datasetId.length > BACKEND_DATASET_ID_MAX_LENGTH) return false;
  return new RegExp(descriptor.datasets.id_pattern, "u").test(datasetId);
}

/** The value a JSON Pointer (RFC 6901) names in `document`, or undefined when it names nothing. */
export function resolveJsonPointer(document: unknown, pointer: string): unknown {
  if (pointer === "") return document;
  let current: unknown = document;
  for (const raw of pointer.slice(1).split("/")) {
    const token = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(token)) return undefined;
      current = current[Number(token)];
    } else if (isRecord(current)) {
      current = own(current, token);
    } else {
      return undefined;
    }
  }
  return current;
}

/** The values a route's placeholders are filled with. */
export interface BackendRouteValues {
  readonly id?: string;
  readonly ref?: string;
  readonly key?: string;
  /** A path of segments joined by `/`; each segment is percent-encoded and the slashes are kept. */
  readonly path?: string;
}

/** `value` percent-encoded, or null for text that is not well formed (a lone surrogate). */
function percentEncode(value: string): string | null {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

/** A value that would make a path segment of its own move the path: empty, `.` or `..`. */
const isDotOrEmpty = (segment: string): boolean =>
  segment === "" || segment === "." || segment === "..";

/**
 * The path a parsed descriptor's route template names for `values`, each value percent-encoded, or
 * null when a placeholder of the path has no value or one that cannot be a path segment: empty, `.`,
 * `..` or not well-formed text (each segment of a `{path}` is judged alone). The manifest route's
 * optional `?ref={ref}` is filled when `values.ref` is given and dropped when it is not.
 */
export function expandBackendRoute(template: string, values: BackendRouteValues): string | null {
  let path = template;
  let query = "";
  if (template.endsWith(BACKEND_OPTIONAL_REF_QUERY)) {
    path = template.slice(0, -BACKEND_OPTIONAL_REF_QUERY.length);
    if (values.ref !== undefined) {
      const ref = percentEncode(values.ref);
      if (ref === null || ref === "") return null;
      query = `?ref=${ref}`;
    }
  }
  let expanded = "";
  let at = 0;
  while (at < path.length) {
    const placeholder = BACKEND_ROUTE_PLACEHOLDERS.find((p) => path.startsWith(p, at));
    if (placeholder === undefined) {
      expanded += path.charAt(at);
      at += 1;
      continue;
    }
    const value =
      placeholder === "{id}"
        ? values.id
        : placeholder === "{ref}"
          ? values.ref
          : placeholder === "{key}"
            ? values.key
            : values.path;
    if (value === undefined) return null;
    const segments: string[] = [];
    for (const segment of placeholder === "{path}" ? value.split("/") : [value]) {
      const encoded = isDotOrEmpty(segment) ? null : percentEncode(segment);
      if (encoded === null) return null;
      segments.push(encoded);
    }
    expanded += segments.join("/");
    at += placeholder.length;
  }
  return expanded + query;
}

export type CurrentManifestPath =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: "no_manifest" | "invalid_id" | "no_current_ref" };

/**
 * The manifest address (a path on the backend's origin) of a dataset's current state, from the
 * descriptor and the catalog item answer alone (see the module's comment, "THE CURRENT STATE").
 */
export function currentManifestPath(
  descriptor: BackendDescriptor,
  datasetId: string,
  catalogItem: unknown,
): CurrentManifestPath {
  const template = descriptor.routes.manifest;
  if (template === undefined) return { ok: false, reason: "no_manifest" };
  if (!matchesIdPattern(descriptor, datasetId)) return { ok: false, reason: "invalid_id" };
  const pointer = descriptor.datasets.current_ref;
  if (pointer === undefined) {
    const path = expandBackendRoute(template, { id: datasetId });
    return path === null ? { ok: false, reason: "invalid_id" } : { ok: true, path };
  }
  const ref = resolveJsonPointer(catalogItem, pointer);
  const path =
    typeof ref === "string" ? expandBackendRoute(template, { id: datasetId, ref }) : null;
  return path === null ? { ok: false, reason: "no_current_ref" } : { ok: true, path };
}

/** One entry of the catalog list: a dataset id and its display name. */
export interface BackendCatalogEntry {
  readonly id: string;
  readonly name: string;
}

export type BackendCatalogPage =
  | {
      readonly ok: true;
      readonly entries: readonly BackendCatalogEntry[];
      /** The path of the next page, or null when this page is the last. */
      readonly next: string | null;
    }
  | { readonly ok: false; readonly reason: "no_catalog" | "invalid_list_answer" };

/**
 * The entries of one catalog list answer and the path of the next page (see the module's comment,
 * "THE CATALOG LIST"). `readBefore` is how many entries the pages before this one held (0 for the
 * first), which offset paging asks from. A client bounds how many pages it follows.
 */
export function readCatalogListPage(
  descriptor: BackendDescriptor,
  answer: unknown,
  readBefore: number,
): BackendCatalogPage {
  const list = descriptor.datasets.list;
  const listPath = descriptor.routes.catalog_list;
  if (list === undefined || listPath === undefined) return { ok: false, reason: "no_catalog" };
  const items = resolveJsonPointer(answer, list.items);
  if (!Array.isArray(items)) return { ok: false, reason: "invalid_list_answer" };
  const entries: BackendCatalogEntry[] = [];
  for (const item of items) {
    const id = resolveJsonPointer(item, list.id);
    const name = resolveJsonPointer(item, list.name);
    if (typeof id !== "string" || id === "" || typeof name !== "string") {
      return { ok: false, reason: "invalid_list_answer" };
    }
    entries.push({ id, name });
  }
  const paging = list.paging;
  if (paging.style === "none") return { ok: true, entries, next: null };
  if (paging.style === "offset") {
    const next =
      entries.length === 0 ? null : `${listPath}?${paging.param}=${readBefore + entries.length}`;
    return { ok: true, entries, next };
  }
  const cursor = resolveJsonPointer(answer, paging.next);
  if (cursor === null || cursor === undefined) return { ok: true, entries, next: null };
  const encoded = typeof cursor === "string" ? percentEncode(cursor) : null;
  if (encoded === null || encoded === "") return { ok: false, reason: "invalid_list_answer" };
  return { ok: true, entries, next: `${listPath}?${paging.param}=${encoded}` };
}
