/**
 * `nemar backend list` and `nemar backend show`, run as the CLI runs: a child process with a stored
 * account, against loopback servers that describe themselves as the NEMAR API and an authenticated
 * data host do (test/helpers/backend-standins.ts). What a command that reads a dataset does with
 * the same resolver is test/data-host-cli.test.ts.
 *
 * Every child goes through a recording proxy, and the suite ends by asserting that nothing asked
 * for a host outside this machine.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { BACKEND_CONTRACT_VERSION, BACKEND_DESCRIPTOR_PATH } from "../shared/contract/backend";
import { version } from "../src/lib/version";
import { type DescriptorAnswer, NemarApiStandin, hostDescriptor } from "./helpers/backend-standins";
import { DataHostStandin } from "./helpers/data-host-standin";
import { type EgressSpy, startEgressSpy } from "./helpers/egress-spy";
import { cliBaseEnv, fakeApiKey, makeConfigDir } from "./helpers/nemar-account";

// Each test starts the CLI, some of them more than once.
setDefaultTimeout(60_000);

const CLI = join(import.meta.dir, "..", "src", "index.ts");
const API_KEY = fakeApiKey();
const DATASET = "hb000001";

let spy: EgressSpy;
let api: NemarApiStandin;
let signedIn: string;
let signedOut: string;
const hosts: DataHostStandin[] = [];

beforeAll(() => {
  spy = startEgressSpy();
  api = new NemarApiStandin();
  signedIn = makeConfigDir(API_KEY, api.origin);
  signedOut = makeConfigDir(null, api.origin);
});

afterEach(() => {
  api.descriptor = undefined;
  api.seen.length = 0;
  for (const host of hosts.splice(0)) host.stop();
});

afterAll(() => {
  expect(spy?.seen).toEqual([]);
  spy?.stop();
  api?.stop();
  for (const dir of [signedIn, signedOut]) if (dir) rmSync(dir, { recursive: true, force: true });
});

function dataHost(descriptor?: DescriptorAnswer): DataHostStandin {
  const host = new DataHostStandin({ apiKey: API_KEY, datasetId: DATASET, descriptor });
  hosts.push(host);
  return host;
}

const hostOf = (origin: string): string => new URL(origin).host;

async function backend(
  args: string[],
  listed: { origin: string }[],
  over: { config?: string; env?: Record<string, string> } = {},
): Promise<{ stdout: string; stderr: string; out: string; code: number }> {
  const proc = Bun.spawn([process.execPath, "run", CLI, "backend", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...cliBaseEnv(),
      ...spy.env,
      NEMAR_CONFIG_DIR: over.config ?? signedIn,
      NEMAR_DATA_HOSTS: listed.map(({ origin }) => origin).join(","),
      NEMAR_DATA_HOSTS_ONLY: "1",
      NEMAR_NO_UPDATE_CHECK: "1",
      FORCE_COLOR: "0",
      ...over.env,
    },
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { stdout, stderr, out: `${stdout}\n${stderr}`, code: await proc.exited };
}

const DESCRIPTOR_READ = {
  method: "GET",
  path: BACKEND_DESCRIPTOR_PATH,
  authorization: null,
  cookie: null,
};

describe("nemar backend list", () => {
  test("prints one row per backend, each as it describes itself", async () => {
    const host = dataHost();
    const run = await backend(["list"], [host]);
    expect(run.code).toBe(0);
    const [header, first, second, ...rest] = run.stdout.trimEnd().split("\n");
    const cells = (line: string | undefined) => line?.split(/ {2,}/);
    expect(cells(header)).toEqual([
      "NAME",
      "ORIGIN",
      "CONTRACT",
      "API",
      "CREDENTIAL",
      "CAPABILITIES",
    ]);
    expect(cells(first)).toEqual([
      "nemar",
      api.origin,
      BACKEND_CONTRACT_VERSION,
      version,
      "api key",
      "catalog, manifest",
    ]);
    expect(cells(second)).toEqual([
      "host-b",
      host.origin,
      BACKEND_CONTRACT_VERSION,
      "2.4.0",
      "api key",
      "catalog, git, objects, manifest",
    ]);
    expect(rest).toEqual([]);
  });

  test("asks each backend for its descriptor once, with no credential, and for nothing else", async () => {
    const host = dataHost();
    const run = await backend(["list"], [host]);
    expect(run.code).toBe(0);
    expect(host.dataSeen).toEqual([DESCRIPTOR_READ]);
    expect(api.seen.filter(({ path }) => path !== "/notices")).toEqual([DESCRIPTOR_READ]);
  });

  test("a descriptor answered by a redirect is refused, and its target is asked nothing", async () => {
    const target = dataHost();
    const host = dataHost(() => Response.redirect(`${target.origin}${BACKEND_DESCRIPTOR_PATH}`));
    const run = await backend(["list", "--json"], [host]);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)[1]).toMatchObject({
      name: null,
      status: "unavailable",
      reason: `The backend ${hostOf(host.origin)} at ${host.origin} is unavailable: its descriptor could not be read (a redirect, which is not followed).`,
    });
    expect(host.dataSeen).toHaveLength(1);
    expect(target.dataSeen).toEqual([]);
  });

  test("signed out, a data host is sent nothing and its row says so", async () => {
    const host = dataHost();
    const run = await backend(["list"], [host], { config: signedOut });
    expect(host.dataSeen).toEqual([]);
    expect(run.stdout).toMatch(
      new RegExp(`^${hostOf(host.origin)} +${host.origin} +not asked \\(signed out\\)$`, "m"),
    );
    // The API is asked, and would be sent no key: there is none.
    expect(run.stdout).toMatch(/^nemar .* none +catalog, manifest$/m);
    expect(run.code).toBe(0);
    const json = await backend(["list", "--json"], [host], { config: signedOut });
    expect(JSON.parse(json.stdout)[1]).toMatchObject({ name: null, status: "not_asked" });
    expect(host.dataSeen).toEqual([]);
  });

  test("a backend that is unavailable is called by its host, and the others still print", async () => {
    const absent = dataHost(null);
    const host = dataHost();
    const run = await backend(["list"], [absent, host]);
    expect(run.code).toBe(1);
    expect(run.stdout).toMatch(/^nemar +/m);
    expect(run.stdout).toMatch(/^host-b +/m);
    expect(run.stdout).toMatch(
      new RegExp(`^${hostOf(absent.origin)} +${absent.origin} +unavailable$`, "m"),
    );
    expect(run.stderr).toContain(
      `The backend ${hostOf(absent.origin)} at ${absent.origin} is unavailable: it has no descriptor (status 404).`,
    );
    // The exit code is the answer: nothing to file a bug about.
    expect(run.stderr).not.toContain("attach the log");

    const json = await backend(["list", "--json"], [absent, host]);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual([
      {
        name: "nemar",
        origin: api.origin,
        status: "available",
        reason: null,
        contract_version: BACKEND_CONTRACT_VERSION,
        api_version: version,
        capabilities: ["catalog", "manifest"],
        credential: "api_key",
      },
      {
        name: null,
        origin: absent.origin,
        status: "unavailable",
        reason: `The backend ${hostOf(absent.origin)} at ${absent.origin} is unavailable: it has no descriptor (status 404).`,
        contract_version: null,
        api_version: null,
        capabilities: [],
        credential: "none",
      },
      {
        name: "host-b",
        origin: host.origin,
        status: "available",
        reason: null,
        contract_version: BACKEND_CONTRACT_VERSION,
        api_version: "2.4.0",
        capabilities: ["catalog", "git", "objects", "manifest"],
        credential: "api_key",
      },
    ]);
  });

  test("a backend of another major is unavailable, and the name it claims is never shown", async () => {
    const newer = dataHost(hostDescriptor({ contract_version: "2.0.0", name: "claimed-name" }));
    for (const flags of [[], ["--json"]]) {
      const run = await backend(["list", ...flags], [newer]);
      expect(run.code).toBe(1);
      expect(run.stdout).toContain("nemar");
      expect(run.out).toContain(
        `The backend ${hostOf(newer.origin)} at ${newer.origin} speaks major version 2 of the nemar-backend contract`,
      );
      expect(run.out).not.toContain("claimed-name");
      if (flags.length > 0) expect(JSON.parse(run.stdout)[1].name).toBeNull();
    }
  });

  test("the NEMAR API is called nemar when its descriptor cannot be read", async () => {
    api.descriptor = null;
    const run = await backend(["list"], []);
    expect(run.code).toBe(1);
    expect(run.stdout).toMatch(new RegExp(`^nemar +${api.origin} +unavailable$`, "m"));
  });

  test("a data host with no credential this CLI knows is unavailable, and is sent no key", async () => {
    const host = dataHost(hostDescriptor({ auth: { methods: ["session", "passport"] } }));
    const run = await backend(["list", "--json"], [host]);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)[1]).toMatchObject({
      name: "host-b",
      status: "unavailable",
      reason: `The backend host-b at ${host.origin} takes no credential that this version of the CLI knows; a newer version may.`,
      credential: "none",
    });
  });

  test("an API that takes no key is still read, and is sent none", async () => {
    api.descriptor = hostDescriptor({ name: "open-api", auth: { methods: ["session"] } });
    const run = await backend(["list", "--json"], []);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject([
      { name: "open-api", status: "available", credential: "none" },
    ]);
  });

  test("an answer that is no descriptor is refused with the reason, and never read past its bound", async () => {
    const endless = () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.enqueue(new Uint8Array(16_384).fill(0x20)),
        }),
      );
    const cases: [DescriptorAnswer, string][] = [
      [() => new Response("<html>"), "its descriptor is not JSON"],
      [hostDescriptor({ name: "Host B\u001b[2J" }), "its descriptor is not valid (invalid_name)"],
      [
        hostDescriptor({ padding: "x".repeat(65_536) }),
        "its descriptor could not be read (the answer is longer than 65536 bytes)",
      ],
      [endless, "its descriptor could not be read (the answer is longer than 65536 bytes)"],
    ];
    const listed = cases.map(([answer]) => dataHost(answer));
    const run = await backend(["list", "--json"], listed);
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout).slice(1)).toMatchObject(
      cases.map(([, reason], index) => {
        const origin = listed[index]?.origin ?? "";
        return {
          name: null,
          reason: `The backend ${hostOf(origin)} at ${origin} is unavailable: ${reason}.`,
        };
      }),
    );
  });

  test("a backend that never answers is given up on, and one that is down is named", async () => {
    const silent = dataHost(() => new Response(new ReadableStream({ pull: () => {} })));
    const down = new DataHostStandin({ apiKey: API_KEY, datasetId: DATASET });
    down.stop();
    const run = await backend(["list"], [silent, down], {
      env: { NEMAR_DATA_HOST_TIMEOUT_MS: "300" },
    });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(`${silent.origin} is unavailable: its descriptor could not be`);
    expect(run.stderr).toContain("(TimeoutError)");
    expect(run.stderr).toContain(`${down.origin} is unavailable: its descriptor could not be`);
    expect(run.stderr).toContain("ECONNREFUSED");
  });

  test("two backends of one name both print, and the clash is reported with both origins", async () => {
    const first = dataHost();
    const second = dataHost();
    for (const flags of [[], ["--json"]]) {
      const run = await backend(["list", ...flags], [first, second]);
      expect(run.code).toBe(1);
      expect(run.stdout).toContain(api.origin);
      expect(run.stdout).toContain(first.origin);
      expect(run.stdout).toContain(second.origin);
      expect(run.stderr).toContain(
        `Two backends are called host-b, ${first.origin} and ${second.origin}, so this CLI uses neither by that name.`,
      );
      if (flags.length > 0) expect(JSON.parse(run.stdout)).toHaveLength(3);
    }
    const shown = await backend(["show", "host-b"], [first, second]);
    expect(shown.code).toBe(1);
    expect(shown.stdout).toBe("");
    expect(shown.stderr).toContain("Two backends are called host-b");
  });

  test("an API that is also in NEMAR_DATA_HOSTS is one backend, the API", async () => {
    const run = await backend(["list", "--json"], [api]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject([{ name: "nemar", origin: api.origin }]);
    expect(api.paths).toEqual([BACKEND_DESCRIPTOR_PATH]);
  });

  test("a backend that is too busy or failing is not said to have no descriptor", async () => {
    const busy = [429, 503, 500].map((status) => dataHost(() => new Response("", { status })));
    const run = await backend(["list"], busy);
    expect(run.code).toBe(1);
    for (const [index, status] of [429, 503, 500].entries()) {
      expect(run.stderr).toContain(
        `at ${busy[index]?.origin} is unavailable: it did not give its descriptor (status ${status}).`,
      );
    }
  });

  test("a user name and password in a refused entry or name are not printed", async () => {
    const run = await backend(
      ["show", "https://me:s3cret@unlisted.example"],
      [{ origin: "https://me:s3cret@listed.example" }],
    );
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("https://***@unlisted.example is not a backend of this CLI");
    expect(run.stderr).toContain("Ignoring NEMAR_DATA_HOSTS entry https://***@listed.example");
    expect(run.out).not.toContain("s3cret");
  });

  test("a data host cannot take the API's name, which goes on meaning the API", async () => {
    const host = dataHost(hostDescriptor({ name: "nemar" }));
    for (const answer of [undefined, null]) {
      api.descriptor = answer;
      const run = await backend(["list"], [host]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(
        `Two backends are called nemar, ${api.origin} and ${host.origin}; the name means the NEMAR API at ${api.origin}.`,
      );
      expect(run.stderr).toContain(`Give --backend the origin to reach the other: ${host.origin}.`);
      expect(run.stderr).not.toContain("neither");
    }
    // What the message says is what the name does.
    api.descriptor = undefined;
    const shown = await backend(["show", "nemar"], [host]);
    expect(shown.stdout).toMatch(new RegExp(`^Origin +${api.origin}$`, "m"));
    const other = await backend(["show", host.origin], [host]);
    expect(other.stdout).toMatch(new RegExp(`^Origin +${host.origin}$`, "m"));
  });

  test("a refused NEMAR_DATA_HOSTS entry is reported, and standard output stays JSON", async () => {
    const host = dataHost();
    const run = await backend(
      ["list", "--json"],
      [{ origin: "http://not-loopback.example" }, host],
    );
    expect(run.code).toBe(0);
    expect(run.stderr).toContain("Ignoring NEMAR_DATA_HOSTS entry http://not-loopback.example");
    expect(JSON.parse(run.stdout)).toHaveLength(2);
  });

  test("an API address with a path is read at its origin", async () => {
    const config = makeConfigDir(API_KEY, `${api.origin}/nemar`);
    try {
      const run = await backend(["list", "--json"], [], { config });
      expect(JSON.parse(run.stdout)).toMatchObject([{ name: "nemar", origin: api.origin }]);
      expect(api.paths).toContain(BACKEND_DESCRIPTOR_PATH);
    } finally {
      rmSync(config, { recursive: true, force: true });
    }
  });
});

describe("nemar backend show", () => {
  test("prints a backend's descriptor, by its name and by its origin", async () => {
    const host = dataHost();
    for (const name of ["host-b", host.origin]) {
      const run = await backend(["show", name], [host]);
      expect(run.code).toBe(0);
      expect(run.stdout).toMatch(/^Name +host-b$/m);
      expect(run.stdout).toMatch(new RegExp(`^Origin +${host.origin}$`, "m"));
      expect(run.stdout).toMatch(
        /^Dataset ids +2 or 3 letters \+ 6 digits, never nm, xx, on, ds$/m,
      );
      expect(run.stdout).toMatch(/^ {2}catalog_item +\/api\/datasets\/\{id\}$/m);
    }
  });

  test("--json prints it as it was received, with what this CLI does not know", async () => {
    const sent = hostDescriptor({ capabilities: ["catalog", "git", "objects", "manifest", "x"] });
    const run = await backend(["show", "host-b", "--json"], [dataHost(sent)]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(sent);
  });

  test("--json escapes what a terminal would act on, and still parses to what was sent", async () => {
    const sent = hostDescriptor({ note: "a\u009b31mb\u202ec\u200bd\u2028e\u{e0001}f\u001b[2J\n" });
    const run = await backend(["show", "host-b", "--json"], [dataHost(sent)]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(
      "a\\u009b31mb\\u202ec\\u200bd\\u2028e\\udb40\\udc01f\\u001b[2J\\n",
    );
    expect(run.stdout.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(JSON.parse(run.stdout)).toEqual(sent);
  });

  test("the API is shown without asking a data host anything", async () => {
    const host = dataHost();
    const run = await backend(["show", "nemar"], [host]);
    expect(run.code).toBe(0);
    expect(run.stdout).toMatch(/^Dataset ids +.*nm.* \+ 6 digits$/m);
    expect(host.dataSeen).toEqual([]);
  });

  test("a backend of another major prints the contract's sentence and exits 1", async () => {
    const newer = dataHost(hostDescriptor({ contract_version: "2.0.0", name: "claimed-name" }));
    const run = await backend(["show", newer.origin], [newer]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("speaks major version 2 of the nemar-backend contract");
    expect(run.out).not.toContain("claimed-name");
  });

  test("a name nobody has lists the known names, and the origins that gave none", async () => {
    const newer = dataHost(hostDescriptor({ contract_version: "2.0.0", name: "claimed-name" }));
    const host = dataHost();
    const run = await backend(["show", "claimed-name"], [newer, host]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      `No backend is called claimed-name; the known names are nemar, host-b; ${newer.origin} gave no name that this CLI could read, and --backend takes that origin too.`,
    );
  });

  test("signed out, a data host is not asked for its name, by name or by origin", async () => {
    const host = dataHost();
    for (const name of ["host-b", host.origin]) {
      const run = await backend(["show", name], [host], { config: signedOut });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain("you are not signed in");
      expect(run.stderr).toContain("nemar auth login");
    }
    expect(host.dataSeen).toEqual([]);
  });
});
