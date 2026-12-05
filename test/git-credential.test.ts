/**
 * `nemar auth git-credential`: the git credential helper for authenticated NEMAR data hosts
 * (src/lib/git-credential.ts, ADR 0114).
 *
 * The pure rule is a table; the command is run as git runs it, a child process reading git's
 * lines on stdin, and then through real `git credential fill`. The property under test is that
 * the key is answered for an allow-listed host and for nothing else, and that nothing but the
 * answer reaches stdout, which git parses.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import {
  asksForDataHost,
  credentialAnswer,
  isGitCredentialInvocation,
  parseCredentialInput,
} from "../src/lib/git-credential";
import { type EgressSpy, startEgressSpy } from "./helpers/egress-spy";
import { cliBaseEnv, fakeApiKey, makeConfigDir } from "./helpers/nemar-account";

// a CLI child process for every call: a slow runner needs more than the default 5 seconds.
setDefaultTimeout(60_000);

const CLI = join(import.meta.dir, "..", "src", "index.ts");
const API_KEY = fakeApiKey();
const PRODUCTION_API = "https://api.nemar.org";
const STAGING_API = "https://nemar-api-dev.sccn-org.workers.dev";
const PROD = { env: {}, apiUrl: PRODUCTION_API };

describe("parseCredentialInput", () => {
  test("reads key=value lines up to the blank line", () => {
    expect(
      parseCredentialInput(
        "protocol=https\nhost=private.nemar.org\npath=git/np099999.git\n\nignored=1\n",
      ),
    ).toEqual({ protocol: "https", host: "private.nemar.org", path: "git/np099999.git" });
  });

  test("keeps an = inside a value, tolerates CRLF, skips lines without a key", () => {
    expect(parseCredentialInput("host=a=b\r\nnokey\n=novalue\nprotocol=https\r\n\r\n")).toEqual({
      host: "a=b",
      protocol: "https",
    });
  });
});

describe("credentialAnswer", () => {
  const get = (protocol: string, host: string) => ({ protocol, host });

  test("an allow-listed host gets the user name nemar and the key as the password", () => {
    expect(credentialAnswer("get", get("https", "private.nemar.org"), API_KEY, PROD)).toBe(
      `username=nemar\npassword=${API_KEY}\n`,
    );
  });

  test("any other host, and http for a listed host, get nothing", () => {
    for (const [protocol, host] of [
      ["https", "github.com"],
      ["https", "api.nemar.org"],
      ["https", "private-test.nemar.org"],
      ["https", "private.nemar.org.evil.example"],
      ["https", "evil.example/private.nemar.org"],
      ["https", "user@private.nemar.org"],
      ["https", "private.nemar.org:8443"],
      ["http", "private.nemar.org"],
      ["ssh", "private.nemar.org"],
      ["https", ""],
      ["", "private.nemar.org"],
    ]) {
      expect([protocol, host, credentialAnswer("get", get(protocol, host), API_KEY, PROD)]).toEqual(
        [protocol, host, ""],
      );
    }
  });

  test("a loopback http host is answered only when the environment lists it", () => {
    const env = { NEMAR_DATA_HOSTS: "http://127.0.0.1:8787" };
    expect(
      credentialAnswer("get", get("http", "127.0.0.1:8787"), API_KEY, {
        env,
        apiUrl: "https://api.nemar.org",
      }),
    ).toBe(`username=nemar\npassword=${API_KEY}\n`);
    expect(
      credentialAnswer("get", get("http", "127.0.0.1:8788"), API_KEY, {
        env,
        apiUrl: "https://api.nemar.org",
      }),
    ).toBe("");
    expect(credentialAnswer("get", get("http", "127.0.0.1:8787"), API_KEY, PROD)).toBe("");
  });

  test("store and erase answer nothing, and so does a get with no key stored", () => {
    const input = get("https", "private.nemar.org");
    expect(credentialAnswer("store", input, API_KEY, PROD)).toBe("");
    expect(credentialAnswer("erase", input, API_KEY, PROD)).toBe("");
    expect(credentialAnswer("unknown-operation", input, API_KEY, PROD)).toBe("");
    expect(credentialAnswer("get", input, undefined, PROD)).toBe("");
    expect(credentialAnswer("get", input, "", PROD)).toBe("");
  });

  test("asksForDataHost names the host cases without needing a key", () => {
    expect(asksForDataHost(get("https", "private.nemar.org"), PROD)).toBe(true);
    expect(asksForDataHost(get("https", "github.com"), PROD)).toBe(false);
  });
});

describe("isGitCredentialInvocation", () => {
  test("recognizes the helper, with or without global flags in front", () => {
    expect(isGitCredentialInvocation(["auth", "git-credential", "get"])).toBe(true);
    expect(isGitCredentialInvocation(["--verbose", "auth", "git-credential", "store"])).toBe(true);
  });

  test("nothing else is the helper", () => {
    expect(isGitCredentialInvocation(["auth", "status"])).toBe(false);
    expect(isGitCredentialInvocation(["dataset", "auth", "git-credential"])).toBe(false);
    expect(isGitCredentialInvocation(["git-credential"])).toBe(false);
    expect(isGitCredentialInvocation([])).toBe(false);
  });
});

describe("as git runs it", () => {
  let configDir: string;
  let signedOutDir: string;
  /** Records any request the CLI makes to "the API" so the helper's silence can be shown. */
  let apiRequests: string[];
  let api: ReturnType<typeof Bun.serve>;
  let spy: EgressSpy;

  beforeAll(() => {
    spy = startEgressSpy();
    apiRequests = [];
    api = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        apiRequests.push(new URL(req.url).pathname);
        return new Response('{"notices":[]}', { headers: { "Content-Type": "application/json" } });
      },
    });
    configDir = makeConfigDir(API_KEY, `http://127.0.0.1:${api.port}`);
    signedOutDir = makeConfigDir(null);
  });

  afterAll(() => {
    // Nothing the helper, or the CLI around it, did reached a host outside this machine.
    expect(spy.seen).toEqual([]);
    spy.stop();
    api.stop(true);
    rmSync(configDir, { recursive: true, force: true });
    rmSync(signedOutDir, { recursive: true, force: true });
  });

  /** `apiUrl` is the API the CLI believes it uses (the API URL override), which decides the default
   *  data host; the helper sends that API nothing. null: the stored account's stand-in. */
  function env(config: string, hosts = "", apiUrl: string | null = null): Record<string, string> {
    return {
      ...cliBaseEnv(),
      ...spy.env,
      ...(apiUrl === null ? {} : { [API_URL_OVERRIDE_ENV]: apiUrl }),
      NEMAR_CONFIG_DIR: config,
      NEMAR_DATA_HOSTS: hosts,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    };
  }

  async function helper(
    operation: string,
    input: string,
    config = configDir,
    hosts = "",
    apiUrl: string | null = PRODUCTION_API,
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    const proc = Bun.spawn(["bun", "run", CLI, "auth", "git-credential", operation], {
      stdin: new TextEncoder().encode(input),
      stdout: "pipe",
      stderr: "pipe",
      env: env(config, hosts, apiUrl),
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { stdout, stderr, code: await proc.exited };
  }

  test("get for the production data host prints exactly the two lines git reads", async () => {
    const out = await helper("get", "protocol=https\nhost=private.nemar.org\n\n");
    expect(out.stdout).toBe(`username=nemar\npassword=${API_KEY}\n`);
    expect(out.code).toBe(0);
  });

  test("get for any other host prints nothing", async () => {
    for (const host of ["github.com", "api.nemar.org", "private.nemar.org.evil.example"]) {
      const out = await helper("get", `protocol=https\nhost=${host}\n\n`);
      expect([host, out.stdout, out.code]).toEqual([host, "", 0]);
    }
    const http = await helper("get", "protocol=http\nhost=private.nemar.org\n\n");
    expect(http.stdout).toBe("");
  });

  test("a key for the staging API is answered for the staging data host and never the production one", async () => {
    // #2822: the list follows the API the key belongs to, not the build. A source run is a
    // production build, so the build default handed this key to private.nemar.org.
    const prod = await helper(
      "get",
      "protocol=https\nhost=private.nemar.org\n\n",
      configDir,
      "",
      STAGING_API,
    );
    expect(prod.stdout).toBe("");
    const staging = await helper(
      "get",
      "protocol=https\nhost=private-test.nemar.org\n\n",
      configDir,
      "",
      STAGING_API,
    );
    expect(staging.stdout).toBe(`username=nemar\npassword=${API_KEY}\n`);
    // NEMAR_DATA_HOSTS cannot put the production host back.
    const listed = await helper(
      "get",
      "protocol=https\nhost=private.nemar.org\n\n",
      configDir,
      "https://private.nemar.org",
      STAGING_API,
    );
    expect(listed.stdout).toBe("");
  });

  test("a key for any other API (a stand-in) is answered for no default data host", async () => {
    for (const host of ["private.nemar.org", "private-test.nemar.org"]) {
      const out = await helper("get", `protocol=https\nhost=${host}\n\n`, configDir, "", null);
      expect([host, out.stdout]).toEqual([host, ""]);
    }
  });

  test("a loopback test host is answered when NEMAR_DATA_HOSTS lists it", async () => {
    const out = await helper(
      "get",
      "protocol=http\nhost=127.0.0.1:4455\n\n",
      configDir,
      "http://127.0.0.1:4455",
    );
    expect(out.stdout).toBe(`username=nemar\npassword=${API_KEY}\n`);
  });

  test("store and erase print nothing and exit 0", async () => {
    const input = `protocol=https\nhost=private.nemar.org\nusername=nemar\npassword=${API_KEY}\n\n`;
    for (const op of ["store", "erase"]) {
      const out = await helper(op, input);
      expect([op, out.stdout, out.stderr, out.code]).toEqual([op, "", "", 0]);
    }
  });

  test("with no key stored it prints nothing on stdout and says how to sign in on stderr", async () => {
    const out = await helper("get", "protocol=https\nhost=private.nemar.org\n\n", signedOutDir);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain("nemar auth login");
    expect(out.code).toBe(0);
    // A host that is not a data host gets no hint either: this is git's request for GitHub.
    const other = await helper("get", "protocol=https\nhost=github.com\n\n", signedOutDir);
    expect(other.stderr).toBe("");
  });

  test("it makes no network call of its own: no notices, no update check", async () => {
    apiRequests.length = 0;
    await helper("get", "protocol=https\nhost=private.nemar.org\n\n");
    await helper("store", "protocol=https\nhost=private.nemar.org\n\n");
    expect(apiRequests).toEqual([]);
  });

  test("it skips the update check: a newer version on record is not announced", async () => {
    // A fresh cache that names a newer version makes any command that runs the check print the
    // banner without touching the network, so a banner (or its absence) shows whether it ran.
    // Nothing is set to switch the check off.
    const dir = makeConfigDir(API_KEY, `http://127.0.0.1:${api.port}`);
    try {
      writeFileSync(
        join(dir, "update-check.json"),
        JSON.stringify({ checkedAt: Date.now(), latestVersion: "99.0.0" }),
      );
      const helperRun = await helper("get", "protocol=https\nhost=private.nemar.org\n\n", dir);
      expect(helperRun.stdout).toBe(`username=nemar\npassword=${API_KEY}\n`);
      expect(helperRun.stderr).not.toContain("Update available");
      expect(helperRun.stderr).toBe("");

      // The control: an ordinary command, same cache and environment, does announce it.
      const proc = Bun.spawn(["bun", "run", CLI, "--version"], {
        stdout: "pipe",
        stderr: "pipe",
        env: env(dir),
      });
      const [, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      await proc.exited;
      expect(stderr).toContain("Update available");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("real git asks it through credential.<origin>.helper and gets the key for the data host only", async () => {
    async function fill(host: string): Promise<{ stdout: string; code: number }> {
      const proc = Bun.spawn(
        [
          "git",
          "-c",
          "credential.helper=",
          "-c",
          `credential.https://${host}.helper=!bun run ${CLI} auth git-credential`,
          "credential",
          "fill",
        ],
        {
          stdin: new TextEncoder().encode(`protocol=https\nhost=${host}\n\n`),
          stdout: "pipe",
          stderr: "pipe",
          env: env(configDir, "", PRODUCTION_API),
        },
      );
      const [stdout] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { stdout, code: await proc.exited };
    }
    const dataHost = await fill("private.nemar.org");
    expect(dataHost.code).toBe(0);
    expect(dataHost.stdout).toContain("username=nemar\n");
    expect(dataHost.stdout).toContain(`password=${API_KEY}\n`);
    // Same helper configured for another host: the helper itself refuses, git has nothing to
    // print and with prompts disabled fails.
    const other = await fill("github.com");
    expect(other.code).not.toBe(0);
    expect(other.stdout).not.toContain(API_KEY);
  });
});
