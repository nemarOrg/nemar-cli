# ADR 0197: A backend describes itself at a well-known path, and every backend passes one conformance suite

**Status:** proposed
**Date:** 2026-12-25
**Owner:** Seyed Yahya Shirazi

Issue #2738, epic #2737.

Refines [ADR 0114](0114-an-authenticated-data-host-is-read-through-the-clis-own-remote-and-credential-helper.md), as [ADR 0162](0162-the-default-data-host-derives-from-the-api-host.md) left it (how a client learns what a data host serves; where a key may go is unchanged), and [ADR 0136](0136-nemars-design-principles-and-what-a-third-party-must-do-to-connect.md) (its principle P1, for a backend).
It supersedes nothing.

## Context

NEMAR datasets are served by two backends: nemar-api, and the authenticated data host of ADR 0114.
Their manifests list files in the same form, but their paths, their dataset ids and the way their catalogs are paged differ.
The command-line interface (CLI) knows those differences in code: it asks nemar-api first and takes its 404 to mean "try the data host", whose paths it also spells out.
A third backend, or a new capability of one of the two, would be another special case in every client.

## Decision

1. **A backend describes itself at `GET /.well-known/nemar-backend`, on its own origin.**
   The answer is a descriptor of the contract `nemar-backend`, version 1.0.0: its name and version, its OpenAPI document, the credentials it takes, the pattern of its dataset ids, its capabilities, and the path of each route a client needs.
   `shared/contract/backend.ts` is the contract: its text, its types and the parser a client reads by.
   It imports nothing, so a backend in another repository copies it byte for byte.
   `shared/contract/backend-descriptor.schema.json` says the same for a third party's validator.
2. **The descriptor is open and holds no absolute address.**
   A backend reads no credential to build it, and answers the same bytes to everyone.
   Every address in it is a path on the backend's own origin, so it cannot send a client, or a key, anywhere else.
   The API key still goes only to the origins the CLI itself lists (ADR 0114, ADR 0162), and a descriptor adds none.
   It does not say where a backend keeps its bytes (ADR 0194).
3. **A client builds the address of a dataset's current manifest from the descriptor and the catalog item alone.**
   `datasets.current_ref` is a JSON Pointer into the item's answer to the ref that fills `{ref}` of the manifest route: nemar-api's item names its latest version.
   Without it, the manifest route's `?ref={ref}` query is left out, and the route itself is the current state: the data host's is its default branch.
   `datasets.list` says in the same way where the catalog list holds its entries, their ids and their names, and how its pages are followed.
   Both backends fit with the routes they already had.
4. **The CLI routes a dataset id by the descriptors' `id_pattern`, and then by asking.**
   A backend whose pattern matches is asked for the dataset by its catalog item route; a 404 is "not here" and "not yours" alike.
   No list of who holds which id is kept anywhere.
   A data host's descriptor is fetched only by a signed-in run that needs that backend, so ADR 0114's rule stands: a signed-out run never asks a data host.
5. **Every backend passes one conformance suite, and declares a capability only when the suite has cases for it.**
   The suite of a contract version lives beside the contract and is copied with it, as the Zarr suite is (ADR 0124, decision 3).
   nemar-api declares `catalog` and `manifest` and nothing else: it serves no git and no object by its key on its own origin.
   The `git`, `objects` and `files` cases are therefore defined by the authenticated data host's conformance, and nemar-api passes them by not declaring them.
6. **`agreements` is a slot, empty on every backend until an agreement exists.**
   It will list the agreements a read requires, for data use agreements, which open data may carry too.
7. **A new optional field, route or capability's routes is a minor version; a new word in a closed list is a major one.**
   A client ignores the fields and route names it does not know, and refuses a capability, credential or paging style it does not know.
   The capabilities already planned are in the list from the start, so building one is a minor version.
   A client that meets another major says so in one sentence and does not guess.

## Consequences

- Another backend connects by serving one document and passing one suite, and no client gets a branch for it.
- The contract is a public interface: a route or a field that a descriptor names cannot move without the descriptor, and a mistake in version 1 lasts as long as version 1 does.
- A new kind of credential needs a new major, or a change to this rule before it is built.
- A client makes one more request to a backend, which an edge cache may answer for five minutes; a changed descriptor can be that late.
- The descriptor is under the API's rate limiter and maintenance mode, unlike the OpenID Connect discovery document (ADR 0119): during maintenance there is nothing for a client to read either.
- nemar-api answers it under every name of its API host, a dev build's `workers.dev` name included, and as an unrouted 404 under the legacy `/nemar` mount, where its paths would be wrong.

## Alternatives considered

- **Keep the differences in the CLI:** each client, and each version of it, would have to know each backend; that is the state this ends.
- **One registry of dataset ids and backends:** it would have to be written by every backend, and for a data host it would tell strangers which datasets exist.
- **Read the routes from each backend's OpenAPI document:** the data host's is behind sign-in, and neither says which route is the manifest.
- **Absolute addresses in the descriptor:** a compromised or mistaken descriptor could then point a client that holds a key at another origin.
- **Give both backends the same paths:** new routes on both, and the old ones kept for released CLIs.
- **A capability declared on the backend's own word:** a client would find out that it does not hold when a read fails.

## Receipts

- `shared/contract/backend.ts`, `shared/contract/backend-descriptor.schema.json`, `backend/src/routes/backend-descriptor.ts`.
- `test/backend-contract.unit.test.ts` (each refusal, and a descriptor of the data host's shape) and `backend/test/backend-descriptor.test.ts` (nemar-api's own, through the Worker, down to its manifest).
