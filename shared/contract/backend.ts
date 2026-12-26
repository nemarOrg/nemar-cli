/**
 * The NEMAR backend contract, `nemar-backend` 1.1.0: how a backend that serves NEMAR datasets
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
 *   auth              { methods }: the credentials it takes, at least one word, none twice
 *   datasets          { ids, list, current_ref }: its dataset ids, and how its catalog reads
 *   capabilities      what it serves, words of BACKEND_CAPABILITIES, none twice
 *   routes            route name -> path template, for the declared capabilities
 *   agreements        the identifiers of the agreements a read requires: empty on every backend
 *                     today, a slot kept for data use agreements
 *
 * The descriptor is open: a backend reads no credential to build it and answers the same bytes with
 * or without one. Every address in it is a PATH on the backend's own origin, never a scheme or a
 * host, so a descriptor can never send a client, or the credential the client holds for that
 * origin, anywhere else (ADR 0114). It is at most BACKEND_DESCRIPTOR_MAX_BYTES long, which is as much
 * as a client reads, and every string this contract gives a meaning to is ASCII.
 *
 * DATASET IDS. `datasets.ids` says which ids may be this backend's: a prefix of lower-case letters,
 * then exactly `digits` digits. It names the prefixes in exactly one of two forms:
 *
 *   { "prefixes": ["nm", "xx"], "digits": 6 }     one of these
 *   { "prefix_lengths": [2, 3], "excluded_prefixes": ["nm"], "digits": 6 }
 *                                                 any letters, as many as one of these lengths, but
 *                                                 none of the excluded ones (optional), which are
 *                                                 compared whole: excluding "nm" leaves "nma"
 *
 * A match ({@link matchesDatasetId}) says only that the backend may be asked for the id. Only a 200 of
 * its catalog item route proves that it holds it (ADR 0197).
 *
 * ROUTES. A route's value is a path template. It starts with `/` and holds only the letters, digits
 * and `-._~!$&'()*+,;=:@/` of a plain path, and the placeholders `{id}`, `{ref}`, `{key}`, `{path}`,
 * `{group}`, `{team}`, `{user}`, `{kind}` and `{principal}`, each at most once: so no scheme, no host,
 * no `%`, no backslash and no fragment. It has no `//`, no segment that is `.` or `..`, and no `?`
 * except one: the `manifest` route may end in exactly `?ref={ref}`, an optional query (below). The route
 * names, the capability each needs and the placeholders each takes:
 *
 *   catalog_list   catalog    none             the catalog list (below)
 *   catalog_item   catalog    {id}             one dataset: 200 when it is here
 *   manifest       manifest   {id}, [{ref}]    a dataset's files at a ref, as a bare JSON array of
 *                                              data-plane manifest entries; 404 when there are none
 *                                              to read here, 413 when one answer cannot hold them
 *   git            git        {id}             the repository base for smart HTTP, as `/git/{id}.git`
 *   objects        objects    {id}, {key}      one annexed object by its git-annex key
 *   files          objects or manifest, optional: {id}, {ref}, {path}, a file git holds at a ref
 *
 *   group_list         groups   none                         the caller's groups
 *   group_item         groups   {group}                      one group, its members and its teams
 *   group_invitations  groups   {group}                      POST invites a person to the group
 *   group_teams        groups   {group}                      POST makes a team of the group
 *   team_item          groups   {group}, {team}              one team; DELETE ends it
 *   team_member        groups   {group}, {team}, {user}      PUT adds a person to the team, DELETE
 *                                                            takes them out of it
 *   grant_list         grants   {id}                         who may do what with a dataset; PUT gives
 *   grant_item         grants   {id}, {kind}, {principal}    DELETE revokes what one of them was given
 *
 * What those eight answer and take is below, "GROUPS AND GRANTS".
 *
 * A 404 of the catalog item route is "not here" and "not yours" alike. A 401 is neither: no credential
 * was sent, or the one that was sent was refused.
 *
 * A manifest entry carries the address of its own bytes (`bytes_url`), which is what a client reads
 * them from; `objects` and `files` say where such addresses live. A backend may take only a full
 * commit id as the `{ref}` of `files`. The descriptor says nothing of where a backend keeps its bytes
 * (ADR 0194: a storage place is told by the server when it is needed, never inferred).
 *
 * ANSWERS. What these routes answer, beyond the table above:
 *
 *   Descriptor. The answer has a `Cache-Control`. `HEAD` has the same one, and the same
 *   BACKEND_API_VERSION_HEADER.
 *
 *   OpenAPI. With `openapi.auth` "required", a caller with no credential gets a 401 or a 403.
 *
 *   Item. A 200 of the catalog item route is an object whose `dataset` is the dataset as an entry of
 *   the list: the pointers `datasets.list.id` and `datasets.list.name`, read from there, give its id and
 *   its display name ({@link readCatalogItem}). `datasets.current_ref` is a pointer into the whole answer.
 *
 *   Pages. A page asked for with `paging.limit` holds no more entries than were asked for.
 *
 *   Refs. A manifest at a ref the dataset does not have is a 404; a text that can be no ref may be a
 *   400. The ref in an address of the `files` route is one that `?ref={ref}` takes.
 *
 *   Bytes. `bytes_url` of a file the backend can serve answers `HEAD` with a 200 and the entry's
 *   `size` as `Content-Length`, and `GET` with a 200 of that many bytes. A file that is listed and
 *   cannot be served is an error to `GET`, and may be one to `HEAD`. `objects` answers a range of
 *   bytes with a 206 and its `Content-Range`, or with a 200 of the whole object, and a key the dataset
 *   does not have with a 404. Each may redirect first. An address on another origin must answer without
 *   the credential, because a client never sends it there.
 *
 *   Git. The `git` route takes HTTP Basic with a NEMAR API key as the password and any user name. With
 *   no credential, `git-upload-pack` is a 401 whose `WWW-Authenticate` offers Basic, so that git asks
 *   its credential helper, for a dataset that not everyone may read and for an id the backend does not
 *   hold alike. Unless `upload` is declared, `git-receive-pack` is a 403, or a 401 to a caller with no
 *   credential, the same for every id.
 *
 *   Refusals. A dataset the caller may not read is a 404 or a 403, or a 401 when no credential was
 *   sent; a route that takes no `HEAD` may answer one with a 405. The answer is exactly the one for an
 *   id the backend could hold and does not: the same status, body, and headers with their values, but
 *   for what also differs between two identical requests: a header's value, or whether it is there at
 *   all. The catalog list leaves the dataset out. One exception: a credential that the backend refuses
 *   may get a 401 for a dataset that is here and a 404 for an id that is not.
 *
 * A declared capability with a route above must give its routes, and a route above must have its
 * capability declared. A capability with no route here (zarr, upload, mcp, job-grants) gets its routes
 * and its conformance cases in the minor that builds it, and a backend declares a capability only when
 * the conformance suite of the version it declares holds cases for it. So no backend of 1.0.0 declares
 * `groups` or `grants`, whose routes came with 1.1.0, and a descriptor that does is refused for the
 * routes it lacks (`missing_route`).
 *
 * THE CURRENT STATE. A client builds the manifest address of a dataset's current state from the
 * descriptor and the catalog item answer alone ({@link currentManifestPath}): when
 * `datasets.current_ref` is given, it is a JSON Pointer (RFC 6901) into the catalog item answer, and
 * the string there fills `{ref}`; a dataset whose item has no string there, or one of more than 1,024
 * characters, has no current state to list. Without `current_ref`, `{ref}` may appear only in the
 * optional `?ref={ref}` query, which the client drops, so the route with no query names the current
 * state itself. So a manifest route with `{ref}` in its path needs `current_ref`, and one with no
 * `{ref}` at all may not have it.
 *
 * THE CATALOG LIST. `datasets.list` (required with `catalog`) says how to read the list answer
 * ({@link readCatalogListPage}): `items` is a JSON Pointer into the answer to the array of entries,
 * `id` and `name` are JSON Pointers into each entry to its dataset id and its display name (both
 * strings), and `paging` is one of
 *
 *   { "style": "none" }                               one answer holds the whole list
 *   { "style": "offset", "param": P }                 ask again with `?P=<entries read so far>`;
 *                                                     an answer with no entry ends the list
 *   { "style": "cursor", "param": P, "next": N }      ask again with `?P=<the string at pointer N of
 *                                                     the answer>`; null or nothing there ends it
 *
 * Beside `offset` and `cursor`, an optional `"limit": { "param": L, "max": M }` says how to ask for a
 * page size: `L=<n>`, n from 1 to M, before the paging parameter ({@link catalogListPath}). A page with
 * fewer entries than were asked for is not the end of the list.
 *
 * An entry whose id does not match `datasets.ids` is left out of the entries and counted in `dropped`,
 * so that a client can say so; "entries read so far" counts it. `name` is text nobody vetted for a
 * client: it may be empty or hold any character, and a client sanitizes it before printing it.
 *
 * A number in the answer that counts datasets counts only those the caller may read: a total over every
 * dataset says how many there are that the caller may not. A number at the top of the answer whose key has
 * the word `count` or `total`, as `total_count` and `datasetCount` have, counts datasets and nothing else.
 *
 * A list can change while its pages are read: an entry may come twice, so a client keeps the first of
 * each id, and with offset paging one may be missed when another leaves the list. A client stops after
 * BACKEND_LIST_PAGES_MAX pages, and when `next` is an address it has asked for already. What it holds
 * then is an INCOMPLETE list, which it reports as one, never as the catalog. That bounds the pages, not
 * their size, which is the client's own to bound (READING, below).
 *
 * GROUPS AND GRANTS. A group is people who share datasets, a team is some of the people of one group, and
 * a grant gives a person or a team a permission on one dataset. What a caller may do is the backend's to
 * decide, never the client's. The id of a group, of a team and of a person is a whole number from 1 to
 * BACKEND_ACCESS_ID_MAX, which a path holds in decimal digits. No group is ever given that largest one,
 * so a client can ask with it what the backend answers for a group that is not there.
 *
 *   Group list. `{ "groups": [{ "id", "name", "role" }] }`: the groups the caller belongs to, and the
 *   caller's role in each. A caller with no credential gets a 401. The rule for a number that counts
 *   datasets (THE CATALOG LIST) holds here for one that counts groups: it counts the caller's own.
 *
 *   Group. `{ "group": { "id", "name" }, "members": [member], "teams": [team] }`, with every member and
 *   every team of the group. A member is `{ "userId", "role", "account" }`: the role is one of
 *   BACKEND_GROUP_ROLES, and `account` is optional, as is the person's `name` in it; null is none.
 *
 *   Team. `{ "team": team }`, where a team is `{ "id", "name", "memberIds" }` here and in a group:
 *   `memberIds` are the ids of the people in it. No two teams have one id, in whatever groups they are,
 *   because a grant names a team by its id alone.
 *
 *   Grant list. `{ "entries": [grant] }`: every entry by which somebody has access to the dataset,
 *   however they came by it. A grant is
 *   `{ "principal": { "kind", "id" }, "permission", "source", "expiresAt" }`: the kind is one of
 *   BACKEND_GRANT_KINDS and the permission one of BACKEND_GRANT_PERMISSIONS. `source` is optional and
 *   one of BACKEND_GRANT_SOURCES: `holder` is who holds the dataset, which for a group is its owners and
 *   admins; `grant` is what was given on this dataset, for a group to everybody in it; `group-wide` is
 *   what a group gives everybody in it on each dataset it holds. An entry for a group that has no source
 *   does not say which of its people it is for. `expiresAt` is a time in UTC, as `2027-01-31T23:59:59Z`;
 *   null, or none at all, is no end. A grant whose end has passed gives nothing, and may still be listed.
 *   A caller who may read the dataset and not its grants gets a 403.
 *
 *   A list, of groups or of grants, that the backend cut short has `"truncated": true`, and a client
 *   reports it as an incomplete one.
 *
 *   Refusals. A group that is not there, and the grants of a dataset that is not here, are a 404 to a
 *   caller with a credential. A group the caller may not read gets the answer of a group that is not
 *   there, at every route with its id, by the rule for datasets under "ANSWERS". A team that is not of
 *   the group in the path gets the answer of a team that is not there: a 404. An error of these eight
 *   routes is a JSON object whose `error` is a short code, `^[a-z][a-z0-9_-]{0,63}$`, as `not_found`
 *   ({@link readErrorCode}).
 *
 *   Writes. A body is JSON, and says so in its `Content-Type`. What was asked for is done when the answer
 *   is a 200 or a 201 that is a JSON object with no `error` in it and with no `ok` but true
 *   ({@link saysDone}). It is not done when the answer is a 4xx. Any other answer, or none, says neither.
 *
 *     group_invitations  POST    { "target": { "kind": "orcid", "id": "0000-0002-1825-0097" }, "role" },
 *                                the role `admin` or `member`. The person is a member once they accept.
 *     group_teams        POST    { "name" }. The answer holds the new `team`.
 *     team_item          DELETE  ends the team, with its memberships and what it was given.
 *     team_member        PUT and DELETE, with no body. The answer holds the `team` as it then is.
 *     grant_list         PUT     { "principal": { "kind", "id" }, "permission", "expiresAt" }, the kind
 *                                `user` or `team`, the permission `read` or `write`, `expiresAt`
 *                                optional. It takes the place of what the principal was given on the
 *                                dataset before, the end included. The answer holds the `grant` as it
 *                                then is.
 *     grant_item         DELETE  ends what the principal, a `user` or a `team`, was given.
 *
 *   The conformance suite changes nothing, so it asks for none of these.
 *
 * READING. {@link parseBackendDescriptor} is the client's rule, and BACKEND_DESCRIPTOR_REFUSALS says
 * what it refuses. What a newer minor adds is ignored, so that its descriptor reads in an older client:
 * unknown top-level keys, unknown keys inside the objects, unknown route names, and unknown words in
 * `capabilities` and `auth.methods`, which are dropped in silence. A minor's new capability
 * therefore brings route names of its own, and never changes what a known word or a known route means.
 * An unknown `paging.style` or `openapi.auth` is refused. A client left with no auth method it knows
 * sends that backend no credential, ever. Another major is `unsupported_contract`, which a client
 * reports with {@link unsupportedContractSentence}. A member or a grant whose role, kind, permission or
 * source is a word the client does not know is shown with that word and never left out: the list would
 * otherwise say that fewer people have access than do. For the same reason an entry of a grant list that
 * it cannot read, as one whose `expiresAt` is no such time, hides neither the others nor itself:
 * {@link readGrantList} gives those it can read, and for whom the rest are, and a client says so.
 *
 * The functions here take answers that have been read already, and this contract caps the size of the
 * descriptor alone. So the caller bounds the bytes it reads of every answer, the list, the item and the
 * manifest included, and when it reaches its bound it stops with an error, never with a partial answer.
 * No number is given, because the manifest of a large dataset is rightly large: the bound is the client's.
 *
 * THE SCHEMA beside this file, `backend-descriptor.schema.json`, judges a descriptor against its own
 * version, for a third party's validator. It gives the parser's verdict except in three places. It
 * refuses an unknown top-level key, and an unknown capability or auth method, all of which the parser
 * ignores; and it cannot see that `paging.limit.param` equals `paging.param`, which the parser refuses.
 *
 * DEPENDENCY-FREE. This module imports nothing and compiles under `strict`,
 * `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, so a backend that is not built from
 * this repository copies it byte for byte, as it copies the conformance suite.
 */

/** The contract's name, the descriptor's `contract`. */
export const BACKEND_CONTRACT_NAME = "nemar-backend";

/** The version of the contract this module defines. A backend's descriptor writes this constant. */
export const BACKEND_CONTRACT_VERSION = "1.1.0";

/** The major of {@link BACKEND_CONTRACT_VERSION}: the only one this module reads. */
export const BACKEND_CONTRACT_MAJOR = 1;

/** Where a backend serves its descriptor, on its own origin. */
export const BACKEND_DESCRIPTOR_PATH = "/.well-known/nemar-backend";

/** The header that carries the backend's `api_version`. */
export const BACKEND_API_VERSION_HEADER = "X-Nemar-Api-Version";

/** The longest descriptor, in bytes. A client reads no more and refuses a longer answer. */
export const BACKEND_DESCRIPTOR_MAX_BYTES = 65_536;

/** The most pages of one catalog list a client follows; stopping there is an incomplete list. */
export const BACKEND_LIST_PAGES_MAX = 1_000;

/** What a backend may declare it serves: the words this version knows. */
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

/** What a member of a group may be: the words this version knows. */
export const BACKEND_GROUP_ROLES = ["owner", "admin", "member"] as const;

/** Who an entry of a dataset's grants may be for: the words this version knows. */
export const BACKEND_GRANT_KINDS = ["user", "team", "group"] as const;

/** What an entry of a dataset's grants may allow: the words this version knows. */
export const BACKEND_GRANT_PERMISSIONS = ["read", "write", "admin"] as const;

/** Where an entry of a dataset's grants may come from: the words this version knows. */
export const BACKEND_GRANT_SOURCES = ["holder", "grant", "group-wide"] as const;

/** The largest id of a group, a team or a person, of fifteen digits; no group ever has it. */
export const BACKEND_ACCESS_ID_MAX = 999_999_999_999_999;

/** The credentials a backend may take, a NEMAR API key or a NEMAR session: the words this version knows. */
export const BACKEND_AUTH_METHODS = ["api_key", "session"] as const;
export type BackendAuthMethod = (typeof BACKEND_AUTH_METHODS)[number];

/** The route names this version knows. */
const ROUTE_NAMES = [
  "catalog_list",
  "catalog_item",
  "manifest",
  "git",
  "objects",
  "files",
  "group_list",
  "group_item",
  "group_invitations",
  "group_teams",
  "team_item",
  "team_member",
  "grant_list",
  "grant_item",
] as const;
export type BackendRouteName = (typeof ROUTE_NAMES)[number];

/** The only placeholders a route template may hold. */
const PLACEHOLDERS = [
  "{id}",
  "{ref}",
  "{key}",
  "{path}",
  "{group}",
  "{team}",
  "{user}",
  "{kind}",
  "{principal}",
] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

/** The one query a template may hold: the manifest route's optional ref. */
const OPTIONAL_REF_QUERY = "?ref={ref}";

/** Why {@link parseBackendDescriptor} refused a descriptor: a closed list. */
export const BACKEND_DESCRIPTOR_REFUSALS = [
  /** The descriptor is not a JSON object. */
  "not_object",
  /** A required top-level key is absent. */
  "missing_key",
  /** `contract` is not "nemar-backend". */
  "wrong_contract",
  /** `contract_version` is not a semantic version `MAJOR.MINOR.PATCH` of at most 64 characters. */
  "invalid_contract_version",
  /** `contract_version`'s major is not the one this module reads. */
  "unsupported_contract",
  /** `name` is not `^[a-z][a-z0-9-]{0,31}$`. */
  "invalid_name",
  /** `api_version` is not a semantic version, with an optional pre-release, of at most 64 characters. */
  "invalid_api_version",
  /** `openapi` is not `{ path, auth }`: a path by the template rules with no placeholder, and a known word. */
  "invalid_openapi",
  /** `auth` is not `{ methods }` with a non-empty list of strings, none twice. */
  "invalid_auth",
  /** `datasets`, its `list` or its `current_ref` is ill-typed. */
  "invalid_datasets",
  /** `datasets.ids` is absent, or is not exactly one of its two forms within their limits. */
  "invalid_ids",
  /** `capabilities` is not a list of strings, or names one twice. */
  "invalid_capabilities",
  /** `routes` is not an object. */
  "invalid_routes",
  /** A known route is not a string by the template rules of its name. */
  "invalid_route",
  /** A known route is given while none of the capabilities it belongs to is declared. */
  "undeclared_route",
  /** A declared capability lacks one of its routes. */
  "missing_route",
  /**
   * `datasets` does not fit the routes: `catalog` without `list`, `{ref}` in the manifest route's path
   * without `current_ref`, or `current_ref` with a manifest route that has no `{ref}`.
   */
  "mismatched_datasets",
  /** `agreements` is not a list of at most 32 identifiers of at most 128 characters, none twice. */
  "invalid_agreements",
] as const;
export type BackendDescriptorRefusal = (typeof BACKEND_DESCRIPTOR_REFUSALS)[number];

/**
 * A path on a backend's own origin, or a template of one. The type says only that it starts with `/`,
 * which `//host.example` does too: trust one only as {@link parseBackendDescriptor}, or a function here
 * that was given a parsed descriptor, returned it.
 */
export type BackendPath = `/${string}`;

/** Which ids may be a backend's: a prefix of lower-case letters, then `digits` digits. */
export type BackendDatasetIds =
  | { readonly prefixes: readonly string[]; readonly digits: number }
  | {
      readonly prefix_lengths: readonly number[];
      readonly excluded_prefixes?: readonly string[];
      readonly digits: number;
    };

/** How a client asks for a page size: the query parameter, and the largest size there is. */
export interface BackendPageLimit {
  readonly param: string;
  readonly max: number;
}

/** How the catalog list answer is paged. */
export type BackendListPaging =
  | { readonly style: "none" }
  | { readonly style: "offset"; readonly param: string; readonly limit?: BackendPageLimit }
  | {
      readonly style: "cursor";
      readonly param: string;
      readonly next: string;
      readonly limit?: BackendPageLimit;
    };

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
  readonly ids: BackendDatasetIds;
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
  readonly openapi: { readonly path: BackendPath; readonly auth: "none" | "required" };
  /** Empty when the backend takes only credentials this version does not know: send it none. */
  readonly auth: { readonly methods: readonly BackendAuthMethod[] };
  readonly datasets: BackendDatasets;
  readonly capabilities: readonly BackendCapability[];
  readonly routes: Readonly<Partial<Record<BackendRouteName, BackendPath>>>;
  readonly agreements: readonly string[];
}

type PlainRefusal = Exclude<BackendDescriptorRefusal, "unsupported_contract">;

export type BackendDescriptorParse =
  | { readonly ok: true; readonly descriptor: BackendDescriptor }
  | { readonly ok: false; readonly reason: PlainRefusal }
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

// The limits, each also in the JSON Schema.
/** The longest route template, OpenAPI path or JSON Pointer. */
const TEXT_MAX_LENGTH = 256;
const VERSION_MAX_LENGTH = 64;
const AGREEMENTS_MAX = 32;
const PREFIXES_MAX = 64;
const PREFIX_LENGTH_MAX = 8;
const PREFIX_LENGTHS_MAX = 8;
const DIGITS_MAX = 12;
const PAGE_LIMIT_MAX = 1_000;

/**
 * The longest text of an answer that goes into the next address: a list's cursor, or the ref of a
 * dataset's current state. No part of the descriptor.
 */
const ADDRESS_TEXT_MAX_LENGTH = 1_024;

const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const SEMVER_WITH_PRERELEASE =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const ID_PREFIX = /^[a-z]{1,8}$/;
/** RFC 6901, over printable ASCII: any character but `/` and `~`, or one of the two escapes. */
const JSON_POINTER = /^(?:\/(?:[ -.0-}]|~[01])*)*$/;
const QUERY_PARAM = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const AGREEMENT = /^[!-~]{1,128}$/;
/** One character a template may hold besides a placeholder: RFC 3986's `pchar` without `%`, and `/`. */
const PATH_CHARACTER = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/]$/;
/** A role, a kind, a permission or a source. */
const ACCESS_WORD = /^[a-z][a-z0-9_-]{0,31}$/;
const ERROR_CODE = /^[a-z][a-z0-9_-]{0,63}$/;
const UTC_SECONDS = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;

interface RouteRule {
  /** The route may be given only when one of these is declared. */
  readonly capabilities: readonly BackendCapability[];
  readonly required: readonly Placeholder[];
  readonly allowed: readonly Placeholder[];
  /** The route may end in {@link OPTIONAL_REF_QUERY}. */
  readonly refQuery: boolean;
}

/** The rule of a route that takes exactly these placeholders, and no query. */
const takes = (capability: BackendCapability, ...placeholders: Placeholder[]): RouteRule => ({
  capabilities: [capability],
  required: placeholders,
  allowed: placeholders,
  refQuery: false,
});

const ROUTE_RULES: Readonly<Record<BackendRouteName, RouteRule>> = {
  catalog_list: takes("catalog"),
  catalog_item: takes("catalog", "{id}"),
  manifest: {
    capabilities: ["manifest"],
    required: ["{id}"],
    allowed: ["{id}", "{ref}"],
    refQuery: true,
  },
  git: takes("git", "{id}"),
  objects: takes("objects", "{id}", "{key}"),
  files: {
    capabilities: ["objects", "manifest"],
    required: ["{id}", "{ref}", "{path}"],
    allowed: ["{id}", "{ref}", "{path}"],
    refQuery: false,
  },
  group_list: takes("groups"),
  group_item: takes("groups", "{group}"),
  group_invitations: takes("groups", "{group}"),
  group_teams: takes("groups", "{group}"),
  team_item: takes("groups", "{group}", "{team}"),
  team_member: takes("groups", "{group}", "{team}", "{user}"),
  grant_list: takes("grants", "{id}"),
  grant_item: takes("grants", "{id}", "{kind}", "{principal}"),
};

/** The routes a declared capability must give. */
const CAPABILITY_ROUTES: Readonly<Partial<Record<BackendCapability, readonly BackendRouteName[]>>> =
  {
    catalog: ["catalog_list", "catalog_item"],
    manifest: ["manifest"],
    git: ["git"],
    objects: ["objects"],
    groups: [
      "group_list",
      "group_item",
      "group_invitations",
      "group_teams",
      "team_item",
      "team_member",
    ],
    grants: ["grant_list", "grant_item"],
  };

const OPENAPI_RULE: RouteRule = { capabilities: [], required: [], allowed: [], refQuery: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An own member of an object, never one of its prototype's; undefined when there is none. */
function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function isMember<T extends string>(list: readonly T[], value: string): value is T {
  return (list as readonly string[]).includes(value);
}

/** A list of strings, none twice. */
function isWordList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((word) => typeof word === "string") &&
    new Set(value).size === value.length
  );
}

function isIntegerWithin(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** True for a number that may be the id of a group, a team or a person. */
export function isAccessId(value: unknown): value is number {
  return isIntegerWithin(value, 1, BACKEND_ACCESS_ID_MAX);
}

function isPointer(value: unknown): value is string {
  return typeof value === "string" && value.length <= TEXT_MAX_LENGTH && JSON_POINTER.test(value);
}

function isQueryParam(value: unknown): value is string {
  return typeof value === "string" && QUERY_PARAM.test(value);
}

/**
 * The placeholders of a template's path, in order, or null when the path holds a character a template
 * may not, or a brace that is not a placeholder's.
 */
function pathPlaceholders(path: string): Placeholder[] | null {
  const found: Placeholder[] = [];
  let at = 0;
  while (at < path.length) {
    const placeholder = PLACEHOLDERS.find((p) => path.startsWith(p, at));
    if (placeholder !== undefined) {
      found.push(placeholder);
      at += placeholder.length;
    } else if (PATH_CHARACTER.test(path.charAt(at))) {
      at += 1;
    } else {
      return null;
    }
  }
  return found;
}

const isDotSegment = (segment: string): boolean => segment === "." || segment === "..";

/** True when `template` is a route template by the rules of `rule` (see the module's comment). */
function isRouteTemplate(template: unknown, rule: RouteRule): template is BackendPath {
  if (typeof template !== "string" || template.length > TEXT_MAX_LENGTH) return false;
  let path = template;
  const refInQuery = rule.refQuery && template.endsWith(OPTIONAL_REF_QUERY);
  if (refInQuery) path = template.slice(0, -OPTIONAL_REF_QUERY.length);
  if (!path.startsWith("/") || path.includes("//")) return false;
  if (path.split("/").some(isDotSegment)) return false;
  const found = pathPlaceholders(path);
  if (found === null) return false;
  if (refInQuery) found.push("{ref}");
  if (new Set(found).size !== found.length) return false;
  if (!found.every((placeholder) => rule.allowed.includes(placeholder))) return false;
  return rule.required.every((placeholder) => found.includes(placeholder));
}

function isPrefixList(value: unknown): value is string[] {
  return (
    isWordList(value) &&
    value.length <= PREFIXES_MAX &&
    value.every((prefix) => ID_PREFIX.test(prefix))
  );
}

function isPrefixLengths(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= PREFIX_LENGTHS_MAX &&
    value.every((length) => isIntegerWithin(length, 1, PREFIX_LENGTH_MAX)) &&
    new Set(value).size === value.length
  );
}

function parseIds(value: unknown): BackendDatasetIds | null {
  if (!isRecord(value)) return null;
  const digits = own(value, "digits");
  if (!isIntegerWithin(digits, 1, DIGITS_MAX)) return null;
  const prefixes = own(value, "prefixes");
  const lengths = own(value, "prefix_lengths");
  const excluded = own(value, "excluded_prefixes");
  if (prefixes !== undefined) {
    if (lengths !== undefined || excluded !== undefined) return null;
    return isPrefixList(prefixes) && prefixes.length >= 1 ? { prefixes, digits } : null;
  }
  if (!isPrefixLengths(lengths)) return null;
  if (excluded === undefined) return { prefix_lengths: lengths, digits };
  if (!isPrefixList(excluded)) return null;
  return { prefix_lengths: lengths, excluded_prefixes: excluded, digits };
}

function parsePaging(value: unknown): BackendListPaging | null {
  if (!isRecord(value)) return null;
  const style = own(value, "style");
  const limitValue = own(value, "limit");
  if (style === "none") return limitValue === undefined ? { style } : null;
  const param = own(value, "param");
  if (!isQueryParam(param)) return null;
  let limited: { readonly limit?: BackendPageLimit } = {};
  if (limitValue !== undefined) {
    if (!isRecord(limitValue)) return null;
    const limitParam = own(limitValue, "param");
    const max = own(limitValue, "max");
    if (!isQueryParam(limitParam) || limitParam === param) return null;
    if (!isIntegerWithin(max, 1, PAGE_LIMIT_MAX)) return null;
    limited = { limit: { param: limitParam, max } };
  }
  if (style === "offset") return { style, param, ...limited };
  const next = own(value, "next");
  return style === "cursor" && isPointer(next) ? { style, param, next, ...limited } : null;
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

const refuse = (reason: PlainRefusal): BackendDescriptorParse => ({ ok: false, reason });

/**
 * Reads a descriptor, as a client must: `{ ok: true, descriptor }` with only what this version
 * knows, or `{ ok: false, reason }` (with the contract's `major` for `unsupported_contract`). What it
 * does not know, it leaves out in silence (see the module's comment, "READING").
 */
export function parseBackendDescriptor(value: unknown): BackendDescriptorParse {
  if (!isRecord(value)) return refuse("not_object");

  // The contract and its major first: a descriptor of another major may have any other shape.
  if (!Object.hasOwn(value, "contract")) return refuse("missing_key");
  if (own(value, "contract") !== BACKEND_CONTRACT_NAME) return refuse("wrong_contract");
  if (!Object.hasOwn(value, "contract_version")) return refuse("missing_key");
  const contractVersion = own(value, "contract_version");
  if (typeof contractVersion !== "string" || contractVersion.length > VERSION_MAX_LENGTH) {
    return refuse("invalid_contract_version");
  }
  const major = Number(SEMVER.exec(contractVersion)?.[1] ?? Number.NaN);
  if (!Number.isSafeInteger(major)) return refuse("invalid_contract_version");
  if (major !== BACKEND_CONTRACT_MAJOR) return { ok: false, reason: "unsupported_contract", major };

  if (!REQUIRED_KEYS.every((key) => Object.hasOwn(value, key))) return refuse("missing_key");

  const name = own(value, "name");
  if (typeof name !== "string" || !NAME.test(name)) return refuse("invalid_name");
  const apiVersion = own(value, "api_version");
  if (
    typeof apiVersion !== "string" ||
    apiVersion.length > VERSION_MAX_LENGTH ||
    !SEMVER_WITH_PRERELEASE.test(apiVersion)
  ) {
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
  if (!isWordList(methods) || methods.length === 0) return refuse("invalid_auth");

  const datasets = own(value, "datasets");
  if (!isRecord(datasets)) return refuse("invalid_datasets");
  const ids = parseIds(own(datasets, "ids"));
  if (ids === null) return refuse("invalid_ids");
  const listValue = own(datasets, "list");
  const list = listValue === undefined ? undefined : parseList(listValue);
  if (list === null) return refuse("invalid_datasets");
  const currentRef = own(datasets, "current_ref");
  if (currentRef !== undefined && !isPointer(currentRef)) return refuse("invalid_datasets");

  const capabilities = own(value, "capabilities");
  if (!isWordList(capabilities)) return refuse("invalid_capabilities");
  const declared = capabilities.filter((word): word is BackendCapability =>
    isMember(BACKEND_CAPABILITIES, word),
  );

  const routesValue = own(value, "routes");
  if (!isRecord(routesValue)) return refuse("invalid_routes");
  const routes: Partial<Record<BackendRouteName, BackendPath>> = {};
  for (const routeName of ROUTE_NAMES) {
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

  if (declared.includes("catalog") && list === undefined) return refuse("mismatched_datasets");
  const { manifest } = routes;
  if (manifest !== undefined) {
    const refInPath = manifest.split("?")[0]?.includes("{ref}") === true;
    if (refInPath && currentRef === undefined) return refuse("mismatched_datasets");
    if (!manifest.includes("{ref}") && currentRef !== undefined) {
      return refuse("mismatched_datasets");
    }
  }

  const agreements = own(value, "agreements");
  if (
    !isWordList(agreements) ||
    agreements.length > AGREEMENTS_MAX ||
    !agreements.every((agreement) => AGREEMENT.test(agreement))
  ) {
    return refuse("invalid_agreements");
  }

  return {
    ok: true,
    descriptor: {
      contract: BACKEND_CONTRACT_NAME,
      contract_version: contractVersion,
      name,
      api_version: apiVersion,
      openapi: { path: openapiPath, auth: openapiAuth },
      auth: {
        methods: methods.filter((word): word is BackendAuthMethod =>
          isMember(BACKEND_AUTH_METHODS, word),
        ),
      },
      datasets: {
        ids,
        ...(list === undefined ? {} : { list }),
        ...(currentRef === undefined ? {} : { current_ref: currentRef }),
      },
      capabilities: declared,
      routes,
      agreements,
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

const isWithin = (code: number, first: string, last: string): boolean =>
  code >= first.charCodeAt(0) && code <= last.charCodeAt(0);

/**
 * True when `datasetId` may be an id of this backend, by `datasets.ids`: its leading lower-case letters
 * are a prefix the backend names, whole, and exactly `digits` digits follow. It is a reason to ask the
 * backend, not a proof that the backend holds the id. Nothing is folded or trimmed.
 */
export function matchesDatasetId(descriptor: BackendDescriptor, datasetId: string): boolean {
  const { ids } = descriptor.datasets;
  let letters = 0;
  while (isWithin(datasetId.charCodeAt(letters), "a", "z")) letters += 1;
  if (datasetId.length - letters !== ids.digits) return false;
  for (let at = letters; at < datasetId.length; at += 1) {
    if (!isWithin(datasetId.charCodeAt(at), "0", "9")) return false;
  }
  const prefix = datasetId.slice(0, letters);
  if ("prefixes" in ids) return ids.prefixes.includes(prefix);
  return ids.prefix_lengths.includes(letters) && ids.excluded_prefixes?.includes(prefix) !== true;
}

/** The value a JSON Pointer (RFC 6901) names in `document`, or undefined when it names nothing. */
export function resolveJsonPointer(document: unknown, pointer: string): unknown {
  if (pointer === "") return document;
  let current: unknown = document;
  for (const raw of pointer.slice(1).split("/")) {
    // `~1` before `~0`, as RFC 6901 says, so that `~01` is the two characters `~1`.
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
  /** This and the other numbers are ids of the group and grant routes ({@link isAccessId}). */
  readonly group?: number;
  readonly team?: number;
  readonly user?: number;
  readonly kind?: string;
  readonly principal?: number;
}

/** `value` percent-encoded, or null for text that is not well formed (a lone surrogate). */
function percentEncode(value: string): string | null {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * The path a parsed descriptor's route template names for `values`, each value percent-encoded, or
 * null when a placeholder of the path has no value or one that cannot be a path segment: empty, `.`,
 * `..` or not well-formed text (each segment of a `{path}` is judged alone), or a number that is no id
 * of a group, a team or a person. The manifest route's optional `?ref={ref}` is filled when `values.ref`
 * is given and dropped when it is not.
 */
export function expandBackendRoute(
  template: BackendPath,
  values: BackendRouteValues,
): BackendPath | null {
  let path: string = template;
  let query = "";
  if (template.endsWith(OPTIONAL_REF_QUERY)) {
    path = template.slice(0, -OPTIONAL_REF_QUERY.length);
    if (values.ref !== undefined) {
      const ref = percentEncode(values.ref);
      if (ref === null || ref === "") return null;
      query = `?ref=${ref}`;
    }
  }
  let rest = "";
  let at = 1;
  while (at < path.length) {
    const placeholder = PLACEHOLDERS.find((p) => path.startsWith(p, at));
    if (placeholder === undefined) {
      rest += path.charAt(at);
      at += 1;
      continue;
    }
    const given = values[placeholder.slice(1, -1) as keyof BackendRouteValues];
    if (given === undefined || (typeof given === "number" && !isAccessId(given))) return null;
    const value = String(given);
    const segments: string[] = [];
    for (const segment of placeholder === "{path}" ? value.split("/") : [value]) {
      const encoded = segment === "" || isDotSegment(segment) ? null : percentEncode(segment);
      if (encoded === null) return null;
      segments.push(encoded);
    }
    rest += segments.join("/");
    at += placeholder.length;
  }
  return `/${rest}${query}`;
}

export type CurrentManifestPath =
  | { readonly ok: true; readonly path: BackendPath }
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
  if (!matchesDatasetId(descriptor, datasetId)) return { ok: false, reason: "invalid_id" };
  const pointer = descriptor.datasets.current_ref;
  let path: BackendPath | null = null;
  if (pointer === undefined) {
    path = expandBackendRoute(template, { id: datasetId });
  } else {
    const ref = resolveJsonPointer(catalogItem, pointer);
    if (typeof ref === "string" && ref.length <= ADDRESS_TEXT_MAX_LENGTH) {
      path = expandBackendRoute(template, { id: datasetId, ref });
    }
  }
  return path === null ? { ok: false, reason: "no_current_ref" } : { ok: true, path };
}

/** `L=<n>`, or nothing when the list takes no page size. Anything but a positive integer asks for `max`. */
function pageSizeQuery(paging: BackendListPaging, limit: number | undefined): string[] {
  if (paging.style === "none" || paging.limit === undefined) return [];
  const { param, max } = paging.limit;
  const asked = limit !== undefined && Number.isInteger(limit) && limit >= 1 ? limit : max;
  return [`${param}=${Math.min(asked, max)}`];
}

/**
 * The path of the first page of the catalog list, or null for a backend with no catalog. Where the list
 * takes a page size, it asks for `limit` entries, or for as many as there can be. Give the same `limit`
 * to {@link readCatalogListPage}.
 */
export function catalogListPath(descriptor: BackendDescriptor, limit?: number): BackendPath | null {
  const path = descriptor.routes.catalog_list;
  const paging = descriptor.datasets.list?.paging;
  if (path === undefined || paging === undefined) return null;
  const [size] = pageSizeQuery(paging, limit);
  return size === undefined ? path : `${path}?${size}`;
}

/** One entry of the catalog list: a dataset id that matches the backend's, and its display name. */
export interface BackendCatalogEntry {
  readonly id: string;
  /** Text nobody vetted, possibly empty: sanitize it before printing it. */
  readonly name: string;
}

export type BackendCatalogPage =
  | {
      readonly ok: true;
      readonly entries: readonly BackendCatalogEntry[];
      /** How many entries the answer held, the dropped ones included: what an offset counts. */
      readonly read: number;
      /** How many of them have an id that cannot be this backend's, and are not in `entries`. */
      readonly dropped: number;
      /** The path of the next page, or null when the list has ended. */
      readonly next: BackendPath | null;
    }
  | { readonly ok: false; readonly reason: "no_catalog" | "invalid_list_answer" };

/**
 * The entries of one catalog list answer and the path of the next page (see the module's comment,
 * "THE CATALOG LIST"). `readBefore` is the sum of `read` over the pages before this one (0 for the
 * first), which offset paging asks from. An answer with an entry whose id or name is not a string is
 * refused whole. The caller follows `next` for at most BACKEND_LIST_PAGES_MAX pages and never to an
 * address it has asked for already; stopping for either reason is an incomplete list, to be reported.
 */
export function readCatalogListPage(
  descriptor: BackendDescriptor,
  answer: unknown,
  readBefore: number,
  limit?: number,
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
    if (typeof id !== "string" || typeof name !== "string") {
      return { ok: false, reason: "invalid_list_answer" };
    }
    if (matchesDatasetId(descriptor, id)) entries.push({ id, name });
  }
  const { paging } = list;
  const read = items.length;
  const page = { ok: true, entries, read, dropped: read - entries.length } as const;
  const nextPage = (position: string): BackendPath =>
    `${listPath}?${[...pageSizeQuery(paging, limit), position].join("&")}`;

  if (paging.style === "none") return { ...page, next: null };
  if (paging.style === "offset") {
    return { ...page, next: read === 0 ? null : nextPage(`${paging.param}=${readBefore + read}`) };
  }
  const cursor = resolveJsonPointer(answer, paging.next);
  if (cursor === null || cursor === undefined) return { ...page, next: null };
  if (typeof cursor !== "string" || cursor === "" || cursor.length > ADDRESS_TEXT_MAX_LENGTH) {
    return { ok: false, reason: "invalid_list_answer" };
  }
  const encoded = percentEncode(cursor);
  if (encoded === null) return { ok: false, reason: "invalid_list_answer" };
  return { ...page, next: nextPage(`${paging.param}=${encoded}`) };
}

/**
 * The dataset of a catalog item answer, read as an entry of the list (see the module's comment,
 * "ANSWERS", Item), or null when it has no id or no name there. Whether the id is the one that was
 * asked for is the caller's to compare.
 */
export function readCatalogItem(
  descriptor: BackendDescriptor,
  answer: unknown,
): BackendCatalogEntry | null {
  const list = descriptor.datasets.list;
  if (list === undefined) return null;
  const id = resolveJsonPointer(answer, `/dataset${list.id}`);
  const name = resolveJsonPointer(answer, `/dataset${list.name}`);
  return typeof id === "string" && typeof name === "string" ? { id, name } : null;
}

// Groups and grants. Each reader returns only what this version names of an answer, or null for one that
// does not hold it, whole: part of a list is never taken for the list. Every `name` is text nobody
// vetted, as a dataset's is; every role, kind, permission and source is a word of printable ASCII, and may
// be one that this version does not know.

/** A group of the caller's own, with the caller's role in it. */
export interface BackendGroupSummary {
  readonly id: number;
  readonly name: string;
  readonly role: string;
}

export interface BackendGroupMember {
  readonly userId: number;
  readonly role: string;
  /** The person's name, or null when the answer gives none. */
  readonly name: string | null;
}

export interface BackendTeam {
  readonly id: number;
  readonly name: string;
  /** The ids of the people in it. */
  readonly memberIds: readonly number[];
}

export interface BackendGroup {
  readonly id: number;
  readonly name: string;
  readonly members: readonly BackendGroupMember[];
  readonly teams: readonly BackendTeam[];
}

/** One entry of a dataset's grants: who it is for, what it allows, where it comes from and its end. */
export interface BackendGrant {
  readonly kind: string;
  readonly id: number;
  readonly permission: string;
  /** Null when the answer does not say. */
  readonly source: string | null;
  /** `2027-01-31T23:59:59Z`, or null for no end. */
  readonly expiresAt: string | null;
}

const isAccessWord = (value: unknown): value is string =>
  typeof value === "string" && ACCESS_WORD.test(value);

/** Every entry of a list as `read` gives it, or null when the list is none or has one it refuses. */
function readEach<T>(value: unknown, read: (entry: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const entries: T[] = [];
  for (const one of value) {
    const entry = read(one);
    if (entry === null) return null;
    entries.push(entry);
  }
  return entries;
}

/** Whether a list says that it was cut short, or null when what it says is neither yes nor no. */
function readTruncated(answer: unknown): boolean | null {
  const truncated = resolveJsonPointer(answer, "/truncated") ?? false;
  return typeof truncated === "boolean" ? truncated : null;
}

function readGroupSummary(value: unknown): BackendGroupSummary | null {
  if (!isRecord(value)) return null;
  const [id, name, role] = [own(value, "id"), own(value, "name"), own(value, "role")];
  return isAccessId(id) && typeof name === "string" && isAccessWord(role)
    ? { id, name, role }
    : null;
}

/** The answer of the `group_list` route. */
export function readGroupList(
  answer: unknown,
): { readonly groups: readonly BackendGroupSummary[]; readonly truncated: boolean } | null {
  const groups = readEach(resolveJsonPointer(answer, "/groups"), readGroupSummary);
  const truncated = readTruncated(answer);
  return groups === null || truncated === null ? null : { groups, truncated };
}

function readMember(value: unknown): BackendGroupMember | null {
  if (!isRecord(value)) return null;
  const [userId, role] = [own(value, "userId"), own(value, "role")];
  const name = resolveJsonPointer(value, "/account/name") ?? null;
  if (!isAccessId(userId) || !isAccessWord(role)) return null;
  return name === null || typeof name === "string" ? { userId, role, name } : null;
}

function readTeamEntry(value: unknown): BackendTeam | null {
  if (!isRecord(value)) return null;
  const [id, name, memberIds] = [own(value, "id"), own(value, "name"), own(value, "memberIds")];
  if (!isAccessId(id) || typeof name !== "string") return null;
  return Array.isArray(memberIds) && memberIds.every(isAccessId) ? { id, name, memberIds } : null;
}

/** The answer of the `group_item` route. */
export function readGroup(answer: unknown): BackendGroup | null {
  const id = resolveJsonPointer(answer, "/group/id");
  const name = resolveJsonPointer(answer, "/group/name");
  const members = readEach(resolveJsonPointer(answer, "/members"), readMember);
  const teams = readEach(resolveJsonPointer(answer, "/teams"), readTeamEntry);
  if (!isAccessId(id) || typeof name !== "string") return null;
  return members === null || teams === null ? null : { id, name, members, teams };
}

/** The `team` of an answer: that of the `team_item` route, and of a write that makes or changes one. */
export function readTeam(answer: unknown): BackendTeam | null {
  return readTeamEntry(resolveJsonPointer(answer, "/team"));
}

function readGrantEntry(value: unknown): BackendGrant | null {
  const kind = resolveJsonPointer(value, "/principal/kind");
  const id = resolveJsonPointer(value, "/principal/id");
  const permission = resolveJsonPointer(value, "/permission");
  const source = resolveJsonPointer(value, "/source") ?? null;
  const expiresAt = resolveJsonPointer(value, "/expiresAt") ?? null;
  if (!isAccessWord(kind) || !isAccessId(id) || !isAccessWord(permission)) return null;
  if (source !== null && !isAccessWord(source)) return null;
  if (expiresAt !== null && !(typeof expiresAt === "string" && UTC_SECONDS.test(expiresAt))) {
    return null;
  }
  return { kind, id, permission, source, expiresAt };
}

/** An entry of a dataset's grants that cannot be read: whom it is for, where it says that. */
export interface BackendUnreadGrant {
  readonly kind: string | null;
  readonly id: number | null;
}

/** The answer of the `grant_list` route. Who shows `grants` says that there are `unread` ones as well. */
export interface BackendGrantList {
  readonly grants: readonly BackendGrant[];
  readonly unread: readonly BackendUnreadGrant[];
  readonly truncated: boolean;
}

export function readGrantList(answer: unknown): BackendGrantList | null {
  const entries = resolveJsonPointer(answer, "/entries");
  const truncated = readTruncated(answer);
  if (!Array.isArray(entries) || truncated === null) return null;
  const grants: BackendGrant[] = [];
  const unread: BackendUnreadGrant[] = [];
  for (const entry of entries) {
    const grant = readGrantEntry(entry);
    if (grant !== null) {
      grants.push(grant);
      continue;
    }
    const kind = resolveJsonPointer(entry, "/principal/kind");
    const id = resolveJsonPointer(entry, "/principal/id");
    unread.push({ kind: isAccessWord(kind) ? kind : null, id: isAccessId(id) ? id : null });
  }
  return { grants, unread, truncated };
}

/** The `grant` of the answer to a write that gives one. */
export function readGrant(answer: unknown): BackendGrant | null {
  return readGrantEntry(resolveJsonPointer(answer, "/grant"));
}

/** The short code in an error answer of the group and grant routes, or null when it has none. */
export function readErrorCode(answer: unknown): string | null {
  const code = resolveJsonPointer(answer, "/error");
  return typeof code === "string" && ERROR_CODE.test(code) ? code : null;
}

/**
 * Whether the answer to a write, a 200 or a 201, says that what was asked for is done. One that carries an
 * error of any form, or says of itself that it is not `ok`, does not, whatever its status is.
 */
export function saysDone(answer: unknown): boolean {
  if (!isRecord(answer) || Object.hasOwn(answer, "error")) return false;
  return !Object.hasOwn(answer, "ok") || own(answer, "ok") === true;
}
