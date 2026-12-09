/** CI TIER: unit-pure. Miniflare runs locally without external services. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Miniflare, type WorkerOptions } from "miniflare";
import { applyMigrations, migrationFiles } from "./helpers/miniflare-d1";
import { keepMiniflareForFile, startMiniflare } from "./helpers/miniflare-lifecycle";
import { startS3ManifestStandin } from "./helpers/s3-manifest-standin";
import { wranglerCompatibility } from "./helpers/worker-bundle";

let script: string;
let s3: ReturnType<typeof startS3ManifestStandin>;
const DATASET = "nm000778";
const REF = "v1.0.0";
const MANIFEST = `/${DATASET}/version/${REF}.json`;
const RAW_HOST = "https://raw.example";
const file = `/${DATASET}/${REF}/participants.tsv`;
const gitKey = `git:${"12".repeat(20)}`;

// Bun's dispatchFetch can lose the original hostname when it forwards to
// Miniflare. The service binding delivers the requested URL to the real Worker.
const caller = `export default {
  fetch(request, env) {
    const params = new URL(request.url).searchParams;
    const api = params.has("tokenFault") ? env.TOKEN_FAULT_API : env.API;
    return api.fetch(new Request(params.get("target"), request));
  }
};`;

beforeAll(async () => {
  s3 = startS3ManifestStandin();
  s3.put(
    MANIFEST,
    JSON.stringify({
      dataset_id: DATASET,
      version: "1.0.0",
      doi: null,
      concept_doi: null,
      created: "2026-11-01T00:00:00Z",
      files: { "participants.tsv": { key: gitKey, size: 20, checksum: gitKey } },
    }),
  );
  // Bundle the HTTP Worker entry in memory and run it locally in workerd.
  const build = await Bun.build({
    entrypoints: [`${import.meta.dir}/../src/index.ts`],
    target: "browser",
    format: "esm",
    external: ["node:*"],
    loader: { ".txt": "text" },
  });
  const [output] = build.outputs;
  if (!build.success || !output) {
    throw new Error(`Bundling the HTTP Worker failed: ${build.logs.join("\n")}`);
  }
  script = await output.text();
});
afterAll(() => s3.stop());

const kept = keepMiniflareForFile({
  start: () => {
    const { date, flags } = wranglerCompatibility();
    const bindings = {
      ENVIRONMENT: "test",
      DATA_HOSTNAME: "data.test",
      DATA_BASE_URL: "http://data.test",
      S3_ENDPOINT_URL: s3.url,
      S3_BUCKET: "nemar",
      AWS_REGION: "us-east-2",
      AWS_ACCESS_KEY_ID: "AKIATEST",
      AWS_SECRET_ACCESS_KEY: "fixture",
      GITHUB_RAW_BASE: RAW_HOST,
    };
    const worker = {
      modules: true,
      script,
      compatibilityDate: date,
      compatibilityFlags: flags,
      d1Databases: { DB: "data-cors" },
      outboundService: async (req) => {
        const { origin } = new URL(req.url);
        if (origin === RAW_HOST) {
          return new Response(null, { status: 429, headers: { "Retry-After": "57" } }) as never;
        }
        if (origin !== s3.url) throw new Error(`Unexpected outbound origin ${origin}`);
        return (await fetch(req.url, {
          method: req.method,
          headers: [...req.headers],
          body: req.body === null ? undefined : await req.arrayBuffer(),
          redirect: "manual",
        })) as never;
      },
    } satisfies WorkerOptions;
    return startMiniflare(
      () =>
        new Miniflare({
          workers: [
            {
              name: "caller",
              modules: true,
              script: caller,
              compatibilityDate: date,
              serviceBindings: { API: "api", TOKEN_FAULT_API: "token-fault-api" },
            },
            {
              ...worker,
              name: "api",
              bindings,
            },
            { ...worker, name: "token-fault-api", bindings: { ...bindings, GITHUB_APP_ID: "1" } },
          ],
        }),
      async (mf) => {
        const d1 = await mf.getD1Database("DB", "api");
        await applyMigrations(d1, migrationFiles());
        await d1.batch([
          d1
            .prepare(`INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox)
            VALUES (?, 'CORS fixture', -1, 'active', 'public', 0)`)
            .bind(DATASET),
          d1
            .prepare(`INSERT INTO dataset_versions (dataset_id, version, doi, provider)
            VALUES (?, '1.0.0', '10.5072/cors-fixture', 'ezid')`)
            .bind(DATASET),
        ]);
        return { d1 };
      },
    );
  },
  probe: async ({ mf }) => {
    const res = await mf.dispatchFetch("http://localhost/?target=http://api.test/health");
    await res.arrayBuffer();
    if (!res.ok) throw new Error(`HTTP Worker health probe returned ${res.status}`);
  },
});

function preflight(
  url: string,
  { origin = "https://example.org", method = "GET", requestedHeaders = "range, if-range" } = {},
) {
  return kept.current.mf.dispatchFetch(`http://localhost/?target=${encodeURIComponent(url)}`, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": method,
      "Access-Control-Request-Headers": requestedHeaders,
    },
  });
}

for (const origin of ["https://example.org", "https://nemar.org"]) {
  test.each([
    ["data host", `http://data.test${file}`],
    ["root API mount", `http://api.test/data${file}`],
    ["prefixed API mount", `http://api.test/nemar/data${file}`],
    ["root API catalog", "http://api.test/data"],
    ["prefixed API catalog", "http://api.test/nemar/data"],
  ])(`%s allows an anonymous range preflight from ${origin}`, async (_name, url) => {
    const res = await preflight(url, { origin });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe("GET,HEAD");
    expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toBe(
      "range,if-range,if-none-match,if-modified-since",
    );
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    expect(res.headers.get("Access-Control-Max-Age")).toBe("86400");
  });
}

test("a conditional HEAD can preflight", async () => {
  const res = await preflight(`http://data.test${file}`, {
    method: "HEAD",
    requestedHeaders: "if-none-match, if-modified-since",
  });
  expect(res.status).toBe(204);
  expect(res.headers.get("Access-Control-Allow-Methods")).toContain("HEAD");
  expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain(
    "if-none-match,if-modified-since",
  );
});

test.each(["/datasets", "/nemar/datasets", "/data-other"])(
  "%s keeps the global preflight policy",
  async (path) => {
    const res = await preflight(`http://api.test${path}`);
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe("GET,POST,PUT,DELETE,OPTIONS");
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe(
      "Content-Type,Authorization,X-CLI-Version,Idempotency-Key",
    );
    expect(res.headers.get("Access-Control-Max-Age")).toBe("86400");
    expect(res.headers.get("Vary")).toBe("Origin, Access-Control-Request-Headers");
  },
);

async function expectRetryableCors(
  url: string,
  { method = "GET", retryAfter = "30", tokenFault = false } = {},
): Promise<void> {
  const params = new URLSearchParams({ target: url });
  if (tokenFault) params.set("tokenFault", "1");
  const res = await kept.current.mf.dispatchFetch(`http://localhost/?${params}`, {
    method,
    headers: { Origin: "https://example.org" },
  });
  await res.arrayBuffer();
  expect(res.status).toBe(503);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(
    res.headers
      .get("Access-Control-Expose-Headers")
      ?.toLowerCase()
      .split(/\s*,\s*/),
  ).toContain("retry-after");
  expect(res.headers.get("Retry-After")).toBe(retryAfter);
}

const data = `http://data.test/${DATASET}`;
const version = `${data}/${REF}`;
const stem = MANIFEST.slice(0, -".json".length);

test.each([
  ["manifest GET", `${version}/manifest.json`, MANIFEST, "GET", 503],
  ["recording HEAD", `http://data.test${file}`, MANIFEST, "GET", 503],
  ["summary", `${version}/summary.json`, `${stem}-summary.json`, "GET", 403],
  ["records", `${version}/records.json`, `${stem}-records.json`, "GET", 403],
  ["page bundle", `${data}/page-bundle.json`, `${stem}-summary.json`, "GET", 403],
  ["full list store", `${version}/files.json.gz`, `${stem}-files.json.gz`, "PUT", 503],
  ["archive HEAD", `${version}.zip`, `/${DATASET}/archives/${DATASET}_${REF}.zip`, "HEAD", 503],
] as const)(
  "the %s storage 503 is readable cross-origin",
  async (kind, url, path, verb, status) => {
    s3.setFixedStatus(path, status, verb);
    try {
      await expectRetryableCors(url, { method: kind === "recording HEAD" ? "HEAD" : "GET" });
    } finally {
      s3.setFixedStatus(path, null, verb);
    }
  },
);

test.each([
  ["archive version existence", "dataset_versions", "version", `${version}.zip`],
  ["archive size policy", "datasets", "file_size", `${version}.zip`],
  ["archive latest version", "dataset_versions", "created_at", `${version}.zip`],
  ["HTML catalog", "dataset_versions", "created_at", "http://data.test/"],
  ["JSON catalog", "dataset_versions", "created_at", "http://api.test/nemar/data/?format=json"],
] as const)("the %s D1 503 is readable cross-origin", async (_kind, table, column, url) => {
  const { d1 } = kept.current;
  await d1.prepare(`ALTER TABLE ${table} RENAME COLUMN ${column} TO unavailable_${column}`).run();
  try {
    await expectRetryableCors(url);
  } finally {
    await d1.prepare(`ALTER TABLE ${table} RENAME COLUMN unavailable_${column} TO ${column}`).run();
  }
});

test("the GitHub throttle 503 exposes the upstream Retry-After", async () => {
  await expectRetryableCors(`http://api.test/data${file}`, { retryAfter: "57" });
});

test("the GitHub token failure 503 is readable cross-origin", async () => {
  await expectRetryableCors(`http://data.test${file}`, { tokenFault: true });
});
