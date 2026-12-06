/**
 * Which values of NEMAR_TEST_S3_ENDPOINT a command may point a remote it sets up at.
 *
 * CI TIER: unit-pure. Pure: the helper is called with its value and a warning sink.
 */
import { describe, expect, test } from "bun:test";
import { TEST_S3_ENDPOINT_ENV, loopbackTestEndpoint } from "../src/lib/git-annex/s3-remote";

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
});
