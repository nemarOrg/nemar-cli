# The backend conformance suite

`run.ts` checks a backend against the backend contract, `nemar-backend` 1.0.0:
it reads the descriptor at `/.well-known/nemar-backend` and then asks the routes the descriptor names whether they do what the contract says.
The contract is the module beside this directory, `backend.ts`, and the suite reads a backend only through that module's functions, as a client does.

The suite has the contract's version.
A backend passes the suite of the version its `contract_version` declares, and declares a capability only when that suite has cases for it.

## Running it

`runBackendConformance(target)` takes a `fetch`, so a backend's own tests can run the suite in process, against the application and not a network.
It answers one `{ id, capability, outcome, detail }` for each case.
In nemar-cli, one command runs it against a live origin:

```sh
bun run scripts/backend-conformance.ts --base https://api.example.org --dataset ab000001 --unknown ab099900
```

with the credentials, both optional, in the environment variables `NEMAR_CONFORMANCE_KEY` and `NEMAR_CONFORMANCE_OTHER_KEY`.
The suite sends only `GET` and `HEAD`, so a run changes nothing.

What the caller gives:

| Field | What it is |
| --- | --- |
| `base` | The backend's bare origin. |
| `fetch` | Sends one `Request` and leaves a redirect alone when the request's `redirect` is `manual`. A time limit is the caller's to set there. |
| `dataset` | A dataset the backend holds and `credential` may read, whose current state has a file that git tracks and one that git-annex does. |
| `unknown` | An id that matches the backend's `datasets.ids` and that it never holds. Only the backend knows one: a number it refuses is not an unknown one. |
| `credential` | One request header that signs in a reader of `dataset`. Without it, the cases that need one are `skipped`. |
| `otherCredential` | The same for an account that may not read `dataset`. Without it, the `errors` cases are `skipped`, as they must be for a dataset that everyone may read. |

A credential goes only to `base`, whatever address a manifest or a redirect names.
A `detail` holds statuses, header names, field names and counts, never a credential, a body or an address.

## Reading a result

- `pass`: the backend did what the case asks.
- `fail`: it did not, and `detail` says what came instead.
  An answer longer than the suite reads (128 MiB of a manifest, 16 MiB of any other but the descriptor) is a failure too, because part of an answer is never judged: give a smaller dataset.
- `skipped`: the case could not be asked, and `detail` says what was missing: a credential, a kind of file in the dataset, or an earlier case that did not pass.
  It is not a pass, so read the skipped cases of a run before calling a backend conforming.

A capability that the descriptor does not declare has no result at all, and neither has `errors.file` when it names no `files` route.

## The cases

They run in this order, because a later one uses what an earlier one read.

| Id | Capability | What must hold |
| --- | --- | --- |
| `descriptor.answers` | | With no credential, the descriptor's path is a 200 with a JSON body of at most the contract's length. |
| `descriptor.parses` | | A client's parser takes it. |
| `descriptor.version` | | `contract_version` is this suite's version. |
| `descriptor.words` | | The raw document has no top-level key, route name, capability or credential that the contract does not name. A client ignores them, so nothing else reports a mistyped one. |
| `descriptor.capabilities` | | Every declared capability has cases in this suite: `catalog`, `git`, `objects` and `manifest`. |
| `descriptor.paths` | | No string in the document, keys included, starts with `http:` or `https:`. |
| `descriptor.headers` | | The answer has `Cache-Control`, and `X-Nemar-Api-Version` equal to `api_version`. |
| `descriptor.open` | | With `credential`, the answer is the same bytes. |
| `catalog.ids` | `catalog` | `dataset` and `unknown` match `datasets.ids`. |
| `catalog.list` | `catalog` | The first page, asked with the largest page size, reads as `datasets.list` says, and every id in it matches `datasets.ids`. A list with no entry shows nothing, so it is `skipped`. |
| `catalog.item` | `catalog` | The item route of `dataset` is a 200. |
| `catalog.unknown` | `catalog` | The item route of `unknown` is a 404. |
| `manifest.entries` | `manifest` | The manifest of the current state of `dataset` is a bare array of valid entries, at least one. A 413 is a valid answer that this case cannot read, so it is `skipped`. |
| `manifest.git-tracked` | `manifest` | `HEAD` of the `bytes_url` of the first file that git tracks is a 200 whose `Content-Length` is the entry's `size`. |
| `manifest.annexed` | `manifest` | The same for the first annexed file. |
| `git.advertisement` | `git` | With `credential`, the advertisement of `git-upload-pack` is a 200 of git's media type. |
| `git.sign-in` | `git` | Without one it is a 401 with `WWW-Authenticate`, which is what makes git ask its credential helper. |
| `git.no-push` | `git` | With `credential`, `git-receive-pack` is a 403. |
| `git.no-push-anonymous` | `git` | Without one it is a 403 too. |
| `objects.range` | `objects` | The first byte of the first annexed file that is not empty, by its key, is a 206 or a 200. A redirect to where the bytes are is followed, without the credential when it leaves `base`. |
| `objects.unknown` | `objects` | A key of the same kind that nothing has is a 404. |
| `errors.item` | `catalog` | With `otherCredential`, the item route answers one status, 404 or 403, and one body for `dataset` and for `unknown`: "not yours" and "not here" are one answer. |
| `errors.manifest` | `manifest` | The same of the manifest route. |
| `errors.object` | `objects` | The same of an object. |
| `errors.file` | `manifest` | The same of a file that git tracks, when the descriptor names a `files` route. |
| `errors.git` | `git` | The same of the advertisement of `git-upload-pack`. |

## Copying it

A backend that is not built from nemar-cli copies this directory and `backend.ts` byte for byte, with `backend.ts` one directory above `run.ts`, and never edits the copy.
`run.ts` imports `../backend` and nothing else, and compiles under `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
`manifest.json` holds the contract's version and the SHA-256 digest of each file, its path relative to this directory, for the copy to be checked against.

A change is made in nemar-cli, to the contract, the suite and the digests together.
From this directory, `shasum -a 256 README.md run.ts ../backend.ts` prints the digests, and `test/backend-conformance.unit.test.ts` fails until `manifest.json` has them.
A case keeps its id for as long as it asks the same question.
