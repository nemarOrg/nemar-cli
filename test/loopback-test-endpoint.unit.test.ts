/**
 * Which values of NEMAR_TEST_S3_ENDPOINT the CLI honors: for a remote a command sets up, for what
 * NEMAR vouches for (`s3Endpoint`), for the marker read and for the size check's listing.
 *
 * CI TIER: unit-pure. The helper is called with its value and a warning sink; the once-per-process
 * warning and `s3Endpoint` run in a child process with an environment built from nothing, which
 * sends no request. The marker read and the size check's listing run in a child whose every
 * request goes to a loopback proxy that records the request line and closes the connection
 * (`HTTP_PROXY`, `HTTPS_PROXY`), so nothing leaves this machine; a first child proves the proxy is
 * honored before the second one sends anything.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Server, createServer } from "node:net";
import { join } from "node:path";
import { spawn, spawnSync } from "bun";
import { TEST_S3_ENDPOINT_ENV, loopbackTestEndpoint } from "../src/lib/git-annex/s3-remote";

const ROOT = join(import.meta.dir, "..");

function judge(raw: string | undefined): { value: string | undefined; warnings: string[] } {
  const warnings: string[] = [];
  const value = loopbackTestEndpoint(raw, (line) => warnings.push(line));
  return { value, warnings };
}

describe("loopbackTestEndpoint", () => {
  test("unset or empty: nothing, and no warning", () => {
    expect(judge(undefined)).toEqual({ value: undefined, warnings: [] });
    expect(judge("  ")).toEqual({ value: undefined, warnings: [] });
  });

  test.each([
    ["http://127.0.0.1:9000", "http://127.0.0.1:9000"],
    ["http://localhost:9000/", "http://localhost:9000"],
    ["https://[::1]:8443", "https://[::1]:8443"],
    [" http://127.0.0.1:65167 ", "http://127.0.0.1:65167"],
  ])("a loopback endpoint is honored: %s", (raw, origin) => {
    expect(judge(raw)).toEqual({ value: origin, warnings: [] });
  });

  test.each([
    ["a public host", "https://s3.us-east-2.amazonaws.com"],
    ["a host that only starts like loopback", "http://127.0.0.1.evil.com:9000"],
    ["user information before a public host", "http://127.0.0.1@evil.com"],
    ["user information before loopback", "http://user:pass@127.0.0.1:9000"],
    ["another scheme", "ftp://127.0.0.1:9000"],
    ["garbage", "not a url at all"],
  ])("%s is ignored, with a warning that names the variable and not the value", (_why, raw) => {
    const { value, warnings } = judge(raw);
    expect(value).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(TEST_S3_ENDPOINT_ENV);
    expect(warnings[0]).not.toContain(raw.trim());
  });

  test("the default warning is printed once per process, and s3Endpoint ignores what it ignores", () => {
    const script = `
      import { loopbackTestEndpoint } from "./src/lib/git-annex/s3-remote";
      import { s3Endpoint } from "./src/lib/git-annex/remote-verify";
      const seen = [loopbackTestEndpoint(), loopbackTestEndpoint(), loopbackTestEndpoint()];
      console.log(JSON.stringify({ seen, fields: s3Endpoint().fields }));
    `;
    const run = (value: string) => {
      const r = spawnSync([process.execPath, "-e", script], {
        cwd: ROOT,
        env: { PATH: process.env.PATH ?? "", [TEST_S3_ENDPOINT_ENV]: value },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { out: JSON.parse(r.stdout.toString()), err: r.stderr.toString() };
    };
    const ignored = run("https://s3.us-east-2.amazonaws.com");
    expect(ignored.out).toEqual({ seen: [null, null, null], fields: {} });
    expect(ignored.err.split(TEST_S3_ENDPOINT_ENV)).toHaveLength(2);
    const honored = run("http://127.0.0.1:9000");
    expect(honored.out).toEqual({
      seen: ["http://127.0.0.1:9000", "http://127.0.0.1:9000", "http://127.0.0.1:9000"],
      fields: { host: "127.0.0.1", port: "9000", protocol: "http", requeststyle: "path" },
    });
    expect(honored.err).toBe("");
  });
});

describe("the marker read and the size check's listing ignore a non-loopback test endpoint", () => {
  const REJECTED = "http://nemar-rejected-endpoint.invalid:9";
  let proxy: Server;
  let proxyPort = 0;
  const seen: string[] = [];

  beforeAll(async () => {
    proxy = createServer((socket) => {
      socket.once("data", (data) => {
        seen.push(data.toString("latin1").split("\r\n")[0] ?? "");
        socket.destroy();
      });
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve()));
    proxyPort = (proxy.address() as { port: number }).port;
  });
  afterAll(() => {
    proxy.close();
  });

  async function child(script: string): Promise<string> {
    const proc = spawn([process.execPath, "-e", script], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH ?? "",
        HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
        HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
        [TEST_S3_ENDPOINT_ENV]: REJECTED,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return `${out}${err}`;
  }

  test("every request goes to Amazon's host, through the loopback proxy, and none to the value", async () => {
    // The proxy is honored for http and https, or nothing below is sent.
    seen.length = 0;
    await child(`
      for (const url of ["http://nemar-proxy-check.invalid/", "https://nemar-proxy-check.invalid/"]) {
        try { await fetch(url, { signal: AbortSignal.timeout(5000) }); } catch {}
      }
    `);
    expect(seen).toEqual([
      "GET http://nemar-proxy-check.invalid/ HTTP/1.1",
      "CONNECT nemar-proxy-check.invalid:443 HTTP/1.1",
    ]);

    seen.length = 0;
    const printed = await child(`
      import { readBucketAnnexUuid } from "./src/lib/git-annex/s3-remote";
      import { listS3Inventory } from "./src/lib/upload/remote-inventory";
      const env = {
        AWS_ACCESS_KEY_ID: "standin-not-a-key",
        AWS_SECRET_ACCESS_KEY: "standin-not-a-secret",
        ${TEST_S3_ENDPOINT_ENV}: ${JSON.stringify(REJECTED)},
      };
      console.log(JSON.stringify(await readBucketAnnexUuid({
        bucket: "standin", prefix: "nm099900/objects", region: "us-east-2", env, timeoutMs: 5000,
      })));
      console.log(JSON.stringify(await listS3Inventory({
        bucket: "standin", region: "us-east-2", prefix: "nm099900/objects/",
        credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY },
        timeoutMs: 5000, retryWaitsMs: [0, 0],
      })));
    `);
    // Both readers asked, and failed at the proxy, which answers nothing.
    expect(printed).toContain("failed");
    expect(printed).toContain('"status":"unavailable"');
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.filter((line) => line.includes("nemar-rejected-endpoint"))).toEqual([]);
    expect(seen.every((line) => /^CONNECT [a-z0-9.-]+\.amazonaws\.com:443 /.test(line))).toBe(true);
  });
});
