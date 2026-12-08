/** CI TIER: unit-pure. Miniflare runs locally without external services. */
import { beforeAll, expect, test } from "bun:test";
import { Miniflare } from "miniflare";
import { keepMiniflareForFile, startMiniflare } from "./helpers/miniflare-lifecycle";
import { wranglerCompatibility } from "./helpers/worker-bundle";

let script: string;

// Bun's dispatchFetch can lose the original hostname when it forwards to
// Miniflare. The service binding delivers the requested URL to the real Worker.
const caller = `export default {
  fetch(request, env) {
    return env.API.fetch(new Request(new URL(request.url).searchParams.get("target"), request));
  }
};`;

beforeAll(async () => {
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

const kept = keepMiniflareForFile({
  start: () => {
    const { date, flags } = wranglerCompatibility();
    return startMiniflare(
      () =>
        new Miniflare({
          workers: [
            {
              name: "caller",
              modules: true,
              script: caller,
              compatibilityDate: date,
              serviceBindings: { API: "api" },
            },
            {
              name: "api",
              modules: true,
              script,
              compatibilityDate: date,
              compatibilityFlags: flags,
              bindings: { DATA_HOSTNAME: "data.test" },
            },
          ],
        }),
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

const file = "/nm000778/v1.0.0/participants.tsv";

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
