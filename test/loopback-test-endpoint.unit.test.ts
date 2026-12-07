/**
 * Which values of NEMAR_TEST_S3_ENDPOINT the CLI honors: for a remote a command sets up, for what
 * NEMAR vouches for (`s3Endpoint`), for the marker read and for the size check's listing.
 *
 * CI TIER: unit-pure. The helper is called with its value and a warning sink; the once-per-process
 * warning and `s3Endpoint` run in a child process with an environment built from nothing, which
 * sends no request.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { spawnSync } from "bun";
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
