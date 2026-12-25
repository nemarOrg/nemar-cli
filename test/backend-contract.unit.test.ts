/**
 * The backend contract, `nemar-backend` 1.0.0 (ADR 0197), read as a client reads it:
 * `parseBackendDescriptor` over a descriptor of each kind of backend, one refusal at a time, and the
 * functions that build a dataset's current manifest address and read the catalog list from what the
 * descriptor says. nemar-api's own descriptor, served by the real Worker, is
 * `backend/test/backend-descriptor.test.ts`; `host-b` here is a descriptor of the authenticated data
 * host's shape (ADR 0114), under a neutral name.
 *
 * Every refusal is one change to a descriptor that passes, so what is refused is the change. The same
 * documents are judged by Ajv on the JSON Schema a third party validates with, and the two verdicts
 * must agree, apart from the differences the schema's own description names.
 */

import { describe, expect, test } from "bun:test";
import addFormats from "ajv-formats";
import { Ajv2020 } from "ajv/dist/2020";
import {
  BACKEND_AUTH_METHODS,
  BACKEND_CAPABILITIES,
  BACKEND_CONTRACT_MAJOR,
  BACKEND_CONTRACT_NAME,
  BACKEND_CONTRACT_VERSION,
  BACKEND_DESCRIPTOR_REFUSALS,
  type BackendDescriptor,
  type BackendDescriptorRefusal,
  currentManifestPath,
  expandBackendRoute,
  matchesIdPattern,
  parseBackendDescriptor,
  readCatalogListPage,
  resolveJsonPointer,
  unsupportedContractSentence,
} from "../shared/contract/backend";
import descriptorSchema from "../shared/contract/backend-descriptor.schema.json";

/** A JSON document a test changes one part of. */
type Json = Record<string, unknown>;

/** A backend that serves everything on its own origin behind sign-in, its list paged by a cursor. */
const HOST_B = {
  contract: BACKEND_CONTRACT_NAME,
  contract_version: BACKEND_CONTRACT_VERSION,
  name: "host-b",
  api_version: "2.4.0",
  openapi: { path: "/api/openapi.json", auth: "required" },
  auth: { methods: ["api_key", "session"] },
  datasets: {
    // Two or three letters that are none of the reserved prefixes, then six digits.
    id_pattern: "^(?!(?:nm|xx|on|ds)[0-9])[a-z]{2,3}[0-9]{6}$",
    list: {
      items: "/datasets",
      id: "/id",
      name: "/name",
      paging: { style: "cursor", param: "cursor", next: "/nextCursor" },
    },
  },
  capabilities: ["catalog", "git", "objects", "manifest"],
  routes: {
    catalog_list: "/api/datasets",
    catalog_item: "/api/datasets/{id}",
    manifest: "/api/datasets/{id}/manifest?ref={ref}",
    git: "/git/{id}.git",
    objects: "/o/{id}/{key}",
    files: "/f/{id}/{ref}/{path}",
  },
  agreements: [],
};

/** A backend whose catalog item names the ref its manifest is asked at, its list paged by an offset. */
const HOST_C = {
  ...HOST_B,
  name: "host-c",
  openapi: { path: "/openapi.json", auth: "none" },
  datasets: {
    id_pattern: "^hc[0-9]{6}$",
    list: {
      items: "/datasets",
      id: "/dataset_id",
      name: "/name",
      paging: { style: "offset", param: "offset" },
    },
    current_ref: "/dataset/latest_version",
  },
  capabilities: ["catalog", "manifest"],
  routes: {
    catalog_list: "/datasets",
    catalog_item: "/datasets/{id}",
    manifest: "/data/{id}/{ref}/manifest.json",
  },
};

const ajv = new Ajv2020({ strict: true, strictRequired: false, strictTypes: false });
addFormats(ajv);
const validBySchema = ajv.compile(descriptorSchema);

function parsed(value: unknown): BackendDescriptor {
  const result = parseBackendDescriptor(value);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.descriptor;
}

/** A copy of `base` (host-b by default) with one change. */
function changed(change: (document: Json) => void, base: unknown = HOST_B): Json {
  const copy = structuredClone(base) as Json;
  change(copy);
  return copy;
}

const part = (document: Json, key: string): Json => document[key] as Json;
const withRoute = (name: string, template: unknown) =>
  changed((d) => {
    part(d, "routes")[name] = template;
  });
const withIdPattern = (pattern: unknown) =>
  changed((d) => {
    part(d, "datasets").id_pattern = pattern;
  });
const withPaging = (paging: unknown) =>
  changed((d) => {
    (part(d, "datasets").list as Json).paging = paging;
  });

describe("a descriptor of each kind of backend passes", () => {
  test("the authenticated data host's shape: catalog, git, objects, manifest and files", () => {
    const descriptor = parsed(HOST_B);
    expect(descriptor).toEqual(HOST_B as unknown as BackendDescriptor);
    expect(validBySchema(HOST_B), JSON.stringify(validBySchema.errors)).toBe(true);
  });

  test("a backend whose manifest address holds the ref its catalog item names", () => {
    expect(parsed(HOST_C)).toEqual(HOST_C as unknown as BackendDescriptor);
    expect(validBySchema(HOST_C), JSON.stringify(validBySchema.errors)).toBe(true);
  });

  test("a backend that declares nothing, with no routes and no list", () => {
    const nothing = changed((d) => {
      d.capabilities = [];
      d.routes = {};
      d.datasets = { id_pattern: "^zz[0-9]{6}$" };
    });
    expect(parsed(nothing).capabilities).toEqual([]);
    expect(validBySchema(nothing)).toBe(true);
  });

  test("a capability that has no route in this version is declared without one", () => {
    const groups = changed((d) => {
      (d.capabilities as string[]).push("groups");
    });
    expect(parsed(groups).capabilities).toContain("groups");
    expect(validBySchema(groups)).toBe(true);
  });

  test("a declared agreement is given to the client", () => {
    const agreement = changed((d) => {
      d.agreements = ["example-dua-1"];
    });
    expect(parsed(agreement).agreements).toEqual(["example-dua-1"]);
    expect(validBySchema(agreement)).toBe(true);
  });
});

/** One change to host-b's descriptor (or a document of another kind), and the reason it is refused for. */
const REFUSED: readonly (readonly [string, BackendDescriptorRefusal, unknown])[] = [
  ["null", "not_object", null],
  ["an array", "not_object", [HOST_B]],
  ["a string", "not_object", JSON.stringify(HOST_B)],
  ...Object.keys(HOST_B).map(
    (key) =>
      [
        `no ${key}`,
        "missing_key",
        changed((d) => {
          delete d[key];
        }),
      ] as const,
  ),
  ["another contract", "wrong_contract", { ...HOST_B, contract: "nemar-frontend" }],
  ["a contract that is not a string", "wrong_contract", { ...HOST_B, contract: 1 }],
  ["a contract version of two numbers", "invalid_contract_version", v("1.0")],
  ["a contract version with a pre-release", "invalid_contract_version", v("1.0.0-rc1")],
  ["a contract version that is a number", "invalid_contract_version", v(1)],
  ["a contract major of 2", "unsupported_contract", v("2.0.0")],
  ["a contract major of 0", "unsupported_contract", v("0.9.0")],
  ["a name in capitals", "invalid_name", { ...HOST_B, name: "Host-B" }],
  ["a name of 33 characters", "invalid_name", { ...HOST_B, name: "b".repeat(33) }],
  ["a name that ends in a line feed", "invalid_name", { ...HOST_B, name: "host-b\n" }],
  ["an API version of two numbers", "invalid_api_version", { ...HOST_B, api_version: "2.4" }],
  ["an API version with a v", "invalid_api_version", { ...HOST_B, api_version: "v2.4.0" }],
  ["an openapi that is a path alone", "invalid_openapi", { ...HOST_B, openapi: "/openapi.json" }],
  ["an absolute OpenAPI address", "invalid_openapi", openapi("https://host-b.example/o.json")],
  ["an OpenAPI path with a placeholder", "invalid_openapi", openapi("/{id}/openapi.json")],
  ["an OpenAPI auth of another word", "invalid_openapi", openapi("/openapi.json", "optional")],
  ["no auth method", "invalid_auth", { ...HOST_B, auth: { methods: [] } }],
  ["an auth that is a list", "invalid_auth", { ...HOST_B, auth: ["api_key"] }],
  [
    "one auth method twice",
    "invalid_auth",
    { ...HOST_B, auth: { methods: ["session", "session"] } },
  ],
  ["an unknown auth method", "unknown_auth_method", { ...HOST_B, auth: { methods: ["basic"] } }],
  ["datasets that are a list", "invalid_datasets", { ...HOST_B, datasets: [] }],
  ["a list pointer with no slash", "invalid_datasets", listItems("datasets")],
  ["a list pointer that is not a string", "invalid_datasets", listItems(0)],
  ["a paging style of another word", "invalid_datasets", withPaging({ style: "page", param: "p" })],
  ["an offset paging with no parameter", "invalid_datasets", withPaging({ style: "offset" })],
  [
    "a cursor paging that does not say where the cursor is",
    "invalid_datasets",
    withPaging({ style: "cursor", param: "cursor" }),
  ],
  [
    "a paging parameter that would add a second one",
    "invalid_datasets",
    withPaging({ style: "offset", param: "a=1&b" }),
  ],
  [
    "a current ref that is not a pointer",
    "invalid_datasets",
    changed((d) => {
      part(d, "datasets").current_ref = "dataset.latest_version";
    }),
  ],
  ["no id pattern", "invalid_id_pattern", { ...HOST_B, datasets: { list: HOST_B.datasets.list } }],
  ["an id pattern that does not compile", "invalid_id_pattern", withIdPattern("^hb([0-9]{6}$")],
  ["an id pattern of 257 characters", "invalid_id_pattern", withIdPattern(`^${"a".repeat(255)}$`)],
  ["an id pattern with no start", "unanchored_id_pattern", withIdPattern("hb[0-9]{6}$")],
  ["an id pattern with no end", "unanchored_id_pattern", withIdPattern("^hb[0-9]{6}")],
  ["an id pattern whose $ is escaped", "unanchored_id_pattern", withIdPattern("^hb[0-9]{6}\\$")],
  ["capabilities that are an object", "invalid_capabilities", { ...HOST_B, capabilities: {} }],
  [
    "one capability twice",
    "invalid_capabilities",
    changed((d) => {
      (d.capabilities as string[]).push("git");
    }),
  ],
  [
    "a capability outside the list",
    "unknown_capability",
    changed((d) => {
      (d.capabilities as string[]).push("teleport");
    }),
  ],
  ["routes that are a list", "invalid_routes", { ...HOST_B, routes: [] }],
  [
    "an absolute route",
    "invalid_route",
    withRoute("catalog_list", "https://evil.example/datasets"),
  ],
  ["a route that starts with //", "invalid_route", withRoute("catalog_list", "//evil.example/d")],
  ["a route with // inside", "invalid_route", withRoute("catalog_list", "/api//datasets")],
  ["a route with no leading slash", "invalid_route", withRoute("catalog_list", "api/datasets")],
  ["a route with a backslash", "invalid_route", withRoute("catalog_list", "/\\evil.example")],
  ["a route with a tab", "invalid_route", withRoute("catalog_list", "/\t/evil.example")],
  ["a route with a fragment", "invalid_route", withRoute("catalog_list", "/api/datasets#all")],
  ["a route with a malformed escape", "invalid_route", withRoute("catalog_list", "/api/%zz")],
  ["a route that is not a string", "invalid_route", withRoute("catalog_list", null)],
  [
    "a placeholder outside the four",
    "invalid_route",
    withRoute("catalog_item", "/api/datasets/{id}/{user}"),
  ],
  [
    "a placeholder another route takes",
    "invalid_route",
    withRoute("catalog_item", "/api/datasets/{id}/{key}"),
  ],
  [
    "a route without its placeholder",
    "invalid_route",
    withRoute("catalog_item", "/api/datasets/1"),
  ],
  ["one placeholder twice", "invalid_route", withRoute("git", "/git/{id}/{id}.git")],
  ["a query on a route that takes none", "invalid_route", withRoute("git", "/git/{id}?ref={ref}")],
  [
    "another query on the manifest route",
    "invalid_route",
    withRoute("manifest", "/api/datasets/{id}/manifest?at={ref}"),
  ],
  [
    "the ref twice, in the path and in the query",
    "invalid_route",
    withRoute("manifest", "/m/{id}/{ref}?ref={ref}"),
  ],
  [
    "a route whose capability is not declared",
    "undeclared_route",
    changed((d) => {
      d.capabilities = ["catalog", "objects", "manifest"];
    }),
  ],
  [
    "files with neither objects nor manifest",
    "undeclared_route",
    changed((d) => {
      d.capabilities = ["git"];
      d.routes = { git: "/git/{id}.git", files: "/f/{id}/{ref}/{path}" };
    }),
  ],
  [
    "a declared capability without its route",
    "missing_route",
    changed((d) => {
      delete part(d, "routes").catalog_item;
    }),
  ],
  [
    "a catalog that does not say how its list reads",
    "incomplete_datasets",
    changed((d) => {
      delete part(d, "datasets").list;
    }),
  ],
  [
    "a manifest path with a ref nothing names",
    "incomplete_datasets",
    changed((d) => {
      delete part(d, "datasets").current_ref;
    }, HOST_C),
  ],
  ["agreements that are null", "invalid_agreements", { ...HOST_B, agreements: null }],
  ["an agreement with a space", "invalid_agreements", { ...HOST_B, agreements: ["dua 1"] }],
  ["one agreement twice", "invalid_agreements", { ...HOST_B, agreements: ["dua", "dua"] }],
];

function v(contractVersion: unknown): Json {
  return { ...HOST_B, contract_version: contractVersion };
}
function openapi(path: string, auth = "none"): Json {
  return { ...HOST_B, openapi: { path, auth } };
}
function listItems(items: unknown): Json {
  return changed((d) => {
    (part(d, "datasets").list as Json).items = items;
  });
}

describe("the parser refuses, each for its own reason", () => {
  test.each(REFUSED.map(([what, reason, document]) => ({ what, reason, document })))(
    "$what: $reason",
    ({ document, reason }) => {
      const result = parseBackendDescriptor(document);
      expect(result.ok ? "accepted" : result.reason).toBe(reason);
      expect(validBySchema(document)).toBe(false);
    },
  );

  test("an id pattern with a | outside a group: a part of an id would match (the schema cannot see it)", () => {
    const document = withIdPattern("^hb[0-9]{6}|hc[0-9]{6}$");
    expect(parseBackendDescriptor(document)).toEqual({
      ok: false,
      reason: "unanchored_id_pattern",
    });
    expect(validBySchema(document)).toBe(true);
    for (const inside of ["^(?:hb|hc)[0-9]{6}$", "^h[b|c][0-9]{6}$", "^h\\|[0-9]{6}$"]) {
      expect(parseBackendDescriptor(withIdPattern(inside)).ok, inside).toBe(true);
    }
  });

  test("every reason the module names has a case here", () => {
    const covered = new Set(REFUSED.map(([, reason]) => reason));
    expect(BACKEND_DESCRIPTOR_REFUSALS.filter((reason) => !covered.has(reason))).toEqual([]);
  });

  test("an unsupported contract is known by its major, and the client's sentence says so", () => {
    // Another major may have any other shape, so nothing else of it is judged.
    const result = parseBackendDescriptor({ contract: "nemar-backend", contract_version: "2.3.0" });
    expect(result).toEqual({ ok: false, reason: "unsupported_contract", major: 2 });
    const sentence = unsupportedContractSentence("host-b", "https://host-b.example", 2);
    for (const said of ["host-b", "https://host-b.example", "version 2", "version 1"]) {
      expect(sentence).toContain(said);
    }
    expect(sentence).not.toContain("\n");
    expect(sentence.match(/\.(?:\s|$)/g)).toHaveLength(1);
  });
});

describe("what a newer minor adds is ignored", () => {
  test("an unknown top-level key, which the schema refuses", () => {
    const document = { ...HOST_B, quotas: { bytes: 1 } };
    expect(parsed(document)).toEqual(HOST_B as unknown as BackendDescriptor);
    expect(validBySchema(document)).toBe(false);
  });

  test("a newer minor version, unknown keys inside the objects and an unknown route name, unchecked", () => {
    const document = changed((d) => {
      d.contract_version = "1.7.0";
      part(d, "datasets").reserved = 7;
      part(d, "openapi").format = "yaml";
      part(d, "routes").group_list = "https://not.checked.example/{group}";
    });
    const descriptor = parsed(document);
    expect(descriptor.contract_version).toBe("1.7.0");
    expect(descriptor.datasets).toEqual(HOST_B.datasets as BackendDescriptor["datasets"]);
    expect(descriptor.routes).toEqual(HOST_B.routes);
    expect(validBySchema(document), JSON.stringify(validBySchema.errors)).toBe(true);
  });

  test("a member of the prototype is never read as a key of the descriptor", () => {
    const { agreements: _agreements, ...own } = HOST_B;
    const document = Object.assign(Object.create({ agreements: [] }), own);
    expect(parseBackendDescriptor(document)).toEqual({ ok: false, reason: "missing_key" });
  });
});

describe("the schema and the module name the same words", () => {
  test("capabilities, auth methods, contract name and major", () => {
    const { properties } = descriptorSchema;
    expect(properties.capabilities.items.enum).toEqual([...BACKEND_CAPABILITIES]);
    expect(properties.auth.properties.methods.items.enum).toEqual([...BACKEND_AUTH_METHODS]);
    expect(properties.contract.const).toBe(BACKEND_CONTRACT_NAME);
    expect(BACKEND_CONTRACT_VERSION.split(".")[0]).toBe(String(BACKEND_CONTRACT_MAJOR));
    expect(properties.contract_version.pattern.startsWith(`^${BACKEND_CONTRACT_MAJOR}\\.`)).toBe(
      true,
    );
  });
});

describe("dataset ids are matched whole", () => {
  test("the data host's shape takes its own ids and none of a reserved prefix", () => {
    const descriptor = parsed(HOST_B);
    for (const id of ["hb000001", "abc000104"]) {
      expect(matchesIdPattern(descriptor, id), id).toBe(true);
    }
    for (const id of [
      "nm000104",
      "on000117",
      "hb00001",
      "xhb0000011",
      "hb000001\n",
      "HB000001",
      "",
    ]) {
      expect(matchesIdPattern(descriptor, id), JSON.stringify(id)).toBe(false);
    }
  });

  test("an id over the length a client tests never matches", () => {
    const any = parsed(withIdPattern("^[a-z]*$"));
    expect(matchesIdPattern(any, "a".repeat(64))).toBe(true);
    expect(matchesIdPattern(any, "a".repeat(65))).toBe(false);
  });
});

describe("a client builds the manifest address of a dataset's current state", () => {
  const item = { ok: true, dataset: { id: "hb000001", name: "Oddball" }, permission: "read" };

  test("with no current_ref, the route without its ref query is the current state", () => {
    expect(currentManifestPath(parsed(HOST_B), "hb000001", item)).toEqual({
      ok: true,
      path: "/api/datasets/hb000001/manifest",
    });
  });

  test("with current_ref, the catalog item names the ref", () => {
    const descriptor = parsed(HOST_C);
    const at = (latest_version: unknown) =>
      currentManifestPath(descriptor, "hc000104", { dataset: { latest_version } });
    expect(at("v1.1.1")).toEqual({ ok: true, path: "/data/hc000104/v1.1.1/manifest.json" });
    expect(at("release/2 b")).toEqual({
      ok: true,
      path: "/data/hc000104/release%2F2%20b/manifest.json",
    });
    // No version yet, or a string that would move the path: there is no current state to list.
    for (const none of [null, undefined, "", ".", "..", 3, "\ud800"]) {
      expect(at(none), JSON.stringify(none)).toEqual({ ok: false, reason: "no_current_ref" });
    }
    expect(currentManifestPath(descriptor, "hc000104", null)).toEqual({
      ok: false,
      reason: "no_current_ref",
    });
  });

  test("an id of another backend and a backend with no manifest are refused", () => {
    expect(currentManifestPath(parsed(HOST_B), "nm000104", item)).toEqual({
      ok: false,
      reason: "invalid_id",
    });
    const gitOnly = parsed(
      changed((d) => {
        d.capabilities = ["git"];
        d.routes = { git: "/git/{id}.git" };
      }),
    );
    expect(currentManifestPath(gitOnly, "hb000001", item)).toEqual({
      ok: false,
      reason: "no_manifest",
    });
  });
});

describe("a route's placeholders are filled as data, never as path", () => {
  const { routes } = HOST_B;

  test("each value is percent-encoded, and only the slashes of a path are kept", () => {
    expect(expandBackendRoute(routes.git, { id: "hb000001" })).toBe("/git/hb000001.git");
    expect(expandBackendRoute(routes.objects, { id: "hb000001", key: "SHA256E-s1--ab.set" })).toBe(
      "/o/hb000001/SHA256E-s1--ab.set",
    );
    expect(expandBackendRoute(routes.objects, { id: "hb000001", key: "a/../b?c#d" })).toBe(
      "/o/hb000001/a%2F..%2Fb%3Fc%23d",
    );
    expect(
      expandBackendRoute(routes.files, { id: "hb000001", ref: "abc", path: "sub-01/eeg/a b.json" }),
    ).toBe("/f/hb000001/abc/sub-01/eeg/a%20b.json");
    expect(expandBackendRoute(routes.manifest, { id: "hb000001", ref: "a&b=c" })).toBe(
      "/api/datasets/hb000001/manifest?ref=a%26b%3Dc",
    );
  });

  test("a value that is missing, or that would move the path, gives no address", () => {
    expect(expandBackendRoute(routes.objects, { id: "hb000001" })).toBeNull();
    expect(expandBackendRoute(routes.git, { id: ".." })).toBeNull();
    expect(expandBackendRoute(routes.manifest, { id: "hb000001", ref: "" })).toBeNull();
    for (const path of ["", "/etc/passwd", "a//b", "a/../b", "./a", "a/\udc00"]) {
      expect(
        expandBackendRoute(routes.files, { id: "hb000001", ref: "abc", path }),
        JSON.stringify(path),
      ).toBeNull();
    }
  });
});

describe("a client reads the catalog list as the descriptor says", () => {
  test("a cursor is followed until the answer names none", () => {
    const descriptor = parsed(HOST_B);
    const datasets = [{ id: "hb000001", name: "Oddball", permission: "read" }];
    expect(readCatalogListPage(descriptor, { ok: true, datasets, nextCursor: "hb 1" }, 0)).toEqual({
      ok: true,
      entries: [{ id: "hb000001", name: "Oddball" }],
      next: "/api/datasets?cursor=hb%201",
    });
    for (const nextCursor of [null, undefined]) {
      const page = readCatalogListPage(descriptor, { ok: true, datasets, nextCursor }, 0);
      expect(page.ok && page.next).toBeNull();
    }
    for (const nextCursor of [7, "", "\ud800"]) {
      expect(readCatalogListPage(descriptor, { ok: true, datasets, nextCursor }, 0)).toEqual({
        ok: false,
        reason: "invalid_list_answer",
      });
    }
  });

  test("an offset counts the entries read so far, and an empty page ends the list", () => {
    const descriptor = parsed(HOST_C);
    const datasets = [
      { dataset_id: "hc000001", name: "One" },
      { dataset_id: "hc000002", name: "Two" },
    ];
    expect(readCatalogListPage(descriptor, { datasets }, 50)).toEqual({
      ok: true,
      entries: [
        { id: "hc000001", name: "One" },
        { id: "hc000002", name: "Two" },
      ],
      next: "/datasets?offset=52",
    });
    expect(readCatalogListPage(descriptor, { datasets: [] }, 52)).toEqual({
      ok: true,
      entries: [],
      next: null,
    });
  });

  test("one answer that holds the whole list, as a bare array", () => {
    const descriptor = parsed(
      changed((d) => {
        part(d, "datasets").list = {
          items: "",
          id: "/id",
          name: "/name",
          paging: { style: "none" },
        };
      }),
    );
    expect(readCatalogListPage(descriptor, [{ id: "hb000001", name: "" }], 0)).toEqual({
      ok: true,
      entries: [{ id: "hb000001", name: "" }],
      next: null,
    });
  });

  test("an answer the rule cannot read is refused whole, never read in part", () => {
    const descriptor = parsed(HOST_B);
    for (const answer of [
      null,
      "text",
      { error: "Not Found" },
      { datasets: {} },
      { datasets: [{ id: "hb000001", name: "One" }, { id: "hb000002" }] },
      { datasets: [{ id: 1, name: "One" }] },
    ]) {
      expect(readCatalogListPage(descriptor, answer, 0), JSON.stringify(answer)).toEqual({
        ok: false,
        reason: "invalid_list_answer",
      });
    }
  });

  test("a backend with no catalog has no list to read", () => {
    const gitOnly = parsed(
      changed((d) => {
        d.capabilities = ["git"];
        d.routes = { git: "/git/{id}.git" };
      }),
    );
    expect(readCatalogListPage(gitOnly, { datasets: [] }, 0)).toEqual({
      ok: false,
      reason: "no_catalog",
    });
  });
});

describe("a JSON Pointer names own members and array indexes only", () => {
  const document = { "a/b": { "c~d": [10, 20] }, list: [{ id: "x" }] };

  test("escapes, indexes and the whole document", () => {
    expect(resolveJsonPointer(document, "/a~1b/c~0d/1")).toBe(20);
    expect(resolveJsonPointer(document, "/list/0/id")).toBe("x");
    expect(resolveJsonPointer(document, "")).toBe(document);
  });

  test("nothing for a missing member, a prototype's member, or an index that is not one", () => {
    for (const pointer of [
      "/b",
      "/list/1",
      "/list/00",
      "/list/length",
      "/toString",
      "/list/0/id/0",
    ]) {
      expect(resolveJsonPointer(document, pointer), pointer).toBeUndefined();
    }
  });
});
