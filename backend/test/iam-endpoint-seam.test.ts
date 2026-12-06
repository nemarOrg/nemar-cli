/**
 * The one test seam of `services/iam.ts`: where the IAM calls go (#1267).
 *
 * `NEMAR_IAM_API_URL` on `globalThis` points them at a local stand-in. Those calls are signed with
 * the owner's AWS credentials, so the override must be unable to send them anywhere but this
 * machine: it is accepted as a plain-http loopback address and REFUSED, with a throw, as anything
 * else. Refused and not ignored: a value that says "somewhere else" must never quietly become a call
 * to real IAM either. And no Worker configuration may carry the name, so nobody is led to think a
 * deployed Worker reads it.
 *
 * CI TIER: unit-pure. Offline: it calls one pure function and reads the wrangler files from disk.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { IAM_API } from "../src/services/iam";

const REAL = "https://iam.amazonaws.com";
const BACKEND = join(import.meta.dir, "..");
const g = globalThis as { NEMAR_IAM_API_URL?: unknown };
const before = g.NEMAR_IAM_API_URL;

afterEach(() => {
  if (before === undefined) Reflect.deleteProperty(g, "NEMAR_IAM_API_URL");
  else g.NEMAR_IAM_API_URL = before;
});

describe("IAM_API", () => {
  test("is IAM when nothing is set", () => {
    Reflect.deleteProperty(g, "NEMAR_IAM_API_URL");
    expect(IAM_API()).toBe(REAL);
  });

  test("honors a plain-http loopback address, as its origin", () => {
    for (const [value, origin] of [
      ["http://127.0.0.1:4010", "http://127.0.0.1:4010"],
      ["http://localhost:4010/", "http://localhost:4010"],
      ["http://[::1]:4010", "http://[::1]:4010"],
      ["http://127.0.0.1:4010/some/path?x=1", "http://127.0.0.1:4010"],
    ]) {
      g.NEMAR_IAM_API_URL = value;
      expect(IAM_API()).toBe(origin as string);
    }
  });

  test("throws for everything that is not a plain-http loopback address", () => {
    for (const value of [
      "https://iam.example.com",
      "http://iam.example.com",
      "http://127.0.0.1.example.com:4010",
      "http://localhost.example.com",
      "http://10.0.0.5:4010",
      "http://0.0.0.0:4010",
      "http://169.254.169.254",
      "https://127.0.0.1:4010",
      "http://user:pass@127.0.0.1:4010",
      "http://example.com@127.0.0.1.example.com",
      "//127.0.0.1:4010",
      "127.0.0.1:4010",
      "not a url",
      "",
      4010,
      null,
      { href: "http://127.0.0.1:4010" },
    ]) {
      g.NEMAR_IAM_API_URL = value;
      expect(() => IAM_API()).toThrow("NEMAR_IAM_API_URL is set and is not a plain-http loopback");
    }
  });

  test("the refusal does not repeat the value it refused", () => {
    g.NEMAR_IAM_API_URL = "http://user:hunter2@iam.example.com";
    let message = "";
    try {
      IAM_API();
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain("NEMAR_IAM_API_URL");
    expect(message).not.toContain("hunter2");
    expect(message).not.toContain("example.com");
  });
});

describe("no Worker configuration names the override", () => {
  const files = readdirSync(BACKEND).filter((f) => /^wrangler.*\.(toml|jsonc?)$/.test(f));

  test("the production configuration is among the files read", () => {
    expect(files).toContain("wrangler-sccn.toml");
  });

  test("none of them holds NEMAR_IAM_API_URL", () => {
    for (const file of files) {
      expect(readFileSync(join(BACKEND, file), "utf8")).not.toContain("NEMAR_IAM_API_URL");
    }
  });

  test("the Worker's bindings type does not declare it either", () => {
    expect(readFileSync(join(BACKEND, "src/types/bindings.ts"), "utf8")).not.toContain(
      "NEMAR_IAM_API_URL",
    );
  });
});
