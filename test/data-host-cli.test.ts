/**
 * How `nemar dataset clone` and `nemar dataset get` find the backend that holds a dataset, and
 * where they send the API key (ADR 0114, ADR 0197), run as the CLI runs: a child process with a
 * stored account, a stand-in for the NEMAR API that serves the Worker's own descriptor, and
 * stand-in data hosts, all real HTTP servers on loopback. The full clone with git-annex is
 * test/data-host-e2e.test.ts, and `nemar backend` itself test/backend-cli.test.ts.
 *
 * Every spawned process goes through a recording proxy (test/helpers/egress-spy.ts), and the
 * suite ends by asserting that nothing asked for a host outside this machine.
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
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKEND_DESCRIPTOR_PATH } from "../shared/contract/backend";
import { NemarApiStandin, hostDescriptor } from "./helpers/backend-standins";
import { DataHostStandin, type StandinOptions } from "./helpers/data-host-standin";
import { type EgressSpy, startEgressSpy } from "./helpers/egress-spy";
import { gitAnnexGate } from "./helpers/git-annex-gate";
import { cliBaseEnv, fakeApiKey, makeConfigDir } from "./helpers/nemar-account";

// CLI children and git-annex: a slow runner needs more than the default 5 seconds.
setDefaultTimeout(60_000);

const CLI = join(import.meta.dir, "..", "src", "index.ts");
const DATASET = "np099999";
const API_KEY = fakeApiKey();

const CAN_RUN = gitAnnexGate("test/data-host-cli.test.ts") && Bun.which("gh") !== null;

describe("the git-annex gate", () => {
  test("a missing git-annex skips locally and fails in CI", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(gitAnnexGate("a suite", { have: false, ci: undefined })).toBe(false);
      expect(gitAnnexGate("a suite", { have: false, ci: "" })).toBe(false);
      expect(gitAnnexGate("a suite", { have: false, ci: "false" })).toBe(false);
      expect(() => gitAnnexGate("a suite", { have: false, ci: "true" })).toThrow("CI is set");
      expect(() => gitAnnexGate("a suite", { have: false, ci: "1" })).toThrow("CI is set");
      expect(gitAnnexGate("a suite", { have: true, ci: "true" })).toBe(true);
    } finally {
      console.warn = warn;
    }
  });
});

describe.skipIf(!CAN_RUN)("dataset clone and dataset get around a data host", () => {
  let root: string;
  let spy: EgressSpy;
  let host: DataHostStandin;
  let served: DataHostStandin;
  let api: NemarApiStandin;
  let signedIn: string;
  let signedOut: string;
  let apiDown: string;
  let dead: { port: number; stop(closeActiveConnections?: boolean): void };
  let tools: string;
  const SYSTEM_PATH = "/usr/bin:/bin";

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "nemar-cli-wiring-"));
    spy = startEgressSpy();
    api = new NemarApiStandin();
    const apiUrl = api.origin;
    signedIn = makeConfigDir(API_KEY, apiUrl);
    signedOut = makeConfigDir(null, apiUrl);
    // Held for the whole suite: a port that was given back may be another test file's server by then.
    dead = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { open: (socket) => void socket.terminate(), data: () => {} },
    });
    apiDown = makeConfigDir(API_KEY, `http://127.0.0.1:${dead.port}`);

    host = new DataHostStandin({ apiKey: API_KEY, datasetId: DATASET });

    // A tiny real repository the second stand-in serves over smart HTTP.
    const gitRoot = join(root, "git-root");
    mkdirSync(gitRoot);
    const source = join(root, "source");
    const identity = {
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.org",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.org",
    };
    for (const cmd of [
      ["git", "init", "-q", source],
      ["git", "-C", source, "commit", "-q", "--allow-empty", "-m", "x"],
      ["git", "clone", "-q", "--bare", source, join(gitRoot, `${DATASET}.git`)],
    ]) {
      const proc = Bun.spawn(cmd, { env: { ...cliBaseEnv(), ...identity }, stderr: "pipe" });
      await proc.exited;
    }
    served = new DataHostStandin({ apiKey: API_KEY, datasetId: DATASET, gitRoot });

    // The few programs a run with a restricted PATH may use.
    // Plus the system directories: git-annex itself runs `security` on macOS, for one.
    tools = join(root, "tools");
    mkdirSync(tools);
    for (const name of ["git", "git-annex", "gh"]) {
      const found = Bun.which(name);
      if (found) symlinkSync(found, join(tools, name));
    }
  }, 60_000);

  afterAll(() => {
    expect(spy?.seen).toEqual([]);
    spy?.stop();
    host?.stop();
    served?.stop();
    api?.stop();
    dead?.stop(true);
    for (const dir of [signedIn, signedOut, apiDown]) {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
    if (root) rmSync(root, { recursive: true, force: true });
  });

  afterEach(() => {
    api.items.clear();
    api.descriptor = undefined;
    api.seen.length = 0;
    host.dataSeen.length = 0;
    served.dataSeen.length = 0;
    for (const extra of extras.splice(0)) extra.stop();
  });

  /** The data hosts of one test, each ended after it. */
  const extras: DataHostStandin[] = [];
  function dataHost(options: Partial<StandinOptions> = {}): DataHostStandin {
    const extra = new DataHostStandin({ apiKey: API_KEY, datasetId: DATASET, ...options });
    extras.push(extra);
    return extra;
  }
  const listing = (...hosts: DataHostStandin[]) => ({
    extra: { NEMAR_DATA_HOSTS: hosts.map(({ origin }) => origin).join(",") },
  });

  function env(config: string, extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...cliBaseEnv(),
      ...spy.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.org",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.org",
      NEMAR_CONFIG_DIR: config,
      NEMAR_DATA_HOSTS: host.origin,
      NEMAR_DATA_HOSTS_ONLY: "1",
      NEMAR_NO_UPDATE_CHECK: "1",
      FORCE_COLOR: "0",
      ...extra,
    };
  }

  async function nemar(
    args: string[],
    config: string,
    options: { cwd?: string; extra?: Record<string, string> } = {},
  ): Promise<{ out: string; code: number }> {
    const proc = Bun.spawn([process.execPath, "run", CLI, ...args], {
      cwd: options.cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: env(config, options.extra),
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { out: `${stdout}\n${stderr}`, code: await proc.exited };
  }

  async function plain(cmd: string[], cwd?: string): Promise<void> {
    const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: env(signedIn) });
    const [, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    if ((await proc.exited) !== 0) throw new Error(`${cmd.join(" ")}: ${stderr}`);
  }

  /** A git-annex repository whose origin is a data host's repository URL. */
  async function dataHostRepo(name: string, declared: boolean, from = host): Promise<string> {
    const dir = join(root, name);
    await plain(["git", "init", "-q", dir]);
    await plain(["git", "-C", dir, "remote", "add", "origin", `${from.origin}/git/${DATASET}.git`]);
    await plain(["git", "-C", dir, "annex", "init", "fixture"]);
    if (declared)
      await plain(["git", "-C", dir, "config", "remote.nemar.annex-externaltype", "nemar"]);
    return dir;
  }

  test("positive control: a request to an outside host reaches the spy", async () => {
    const proc = Bun.spawn(
      [
        process.execPath,
        "-e",
        'await fetch("https://example.invalid/x").catch(() => {}); await fetch("http://example.invalid/y").catch(() => {});',
      ],
      { env: { ...cliBaseEnv(), ...spy.env }, stdout: "pipe", stderr: "pipe" },
    );
    await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    const lines = spy.seen.splice(0);
    expect(lines.some((l) => l.startsWith("CONNECT example.invalid:443"))).toBe(true);
    expect(lines.some((l) => l.includes("http://example.invalid/y"))).toBe(true);
  });

  describe("clone", () => {
    const clone = (
      args: string[],
      config = signedIn,
      options: { extra?: Record<string, string> } = {},
    ) => nemar(["dataset", "clone", ...args, "-o", join(root, "never")], config, options);
    const LOOKUP = `/api/datasets/${DATASET}`;
    const bearer = `Bearer ${API_KEY}`;
    /** The path and the credential of each request, in order. */
    const sent = (stand: DataHostStandin) =>
      stand.dataSeen.map(({ path, authorization }) => [path, authorization]);
    const hostOf = (stand: DataHostStandin) => new URL(stand.origin).host;
    /** An id of the NEMAR API's shape that no dataset holds. */
    const API_ID = "nm099901";
    /** A dataset the API holds, with no GitHub repository, so a clone stops before it reaches out. */
    const known = () =>
      Response.json({ dataset: { name: "Known here", github_repo: "", visibility: "public" } });

    afterEach(() => expect(existsSync(join(root, "never"))).toBe(false));

    describe("signed out", () => {
      test("an id that is not the API's is looked up nowhere, and it says to sign in", async () => {
        const result = await clone([DATASET], signedOut);
        expect(result.code).toBe(1);
        expect(result.out).toContain(`No backend holds ${DATASET}.`);
        expect(result.out).toContain(
          `The backend ${hostOf(host)} at ${host.origin} needs your NEMAR API key, and you are not signed in.`,
        );
        expect(result.out).toContain("nemar auth login");
        expect(host.dataSeen).toEqual([]);
        // The API says which ids are its own, and this is not one of them.
        expect(api.paths).toEqual([BACKEND_DESCRIPTOR_PATH]);
      });

      test("--backend with a data host's origin or its name sends it nothing", async () => {
        for (const backend of [host.origin, "host-b"]) {
          const result = await clone([DATASET, "--backend", backend], signedOut);
          expect(result.code).toBe(1);
          expect(result.out).toContain("you are not signed in");
          expect(result.out).toContain("nemar auth login");
        }
        expect(host.dataSeen).toEqual([]);
      });
    });

    describe("where the API key goes", () => {
      test("to the catalog route of the data host the id fits, after a descriptor read without it", async () => {
        const result = await clone([DATASET, "--backend", host.origin]);
        // This stand-in serves no repository, so the clone itself fails after the lookup.
        expect(result.code).toBe(1);
        expect(host.dataSeen.slice(0, 2)).toEqual([
          { method: "GET", path: BACKEND_DESCRIPTOR_PATH, authorization: null, cookie: null },
          { method: "GET", path: LOOKUP, authorization: bearer, cookie: null },
        ]);
      });

      test("never to an origin that is not on the list, which is refused before any request", async () => {
        const unlisted = dataHost();
        for (const origin of [
          unlisted.origin,
          host.origin.replace("127.0.0.1", "localhost"),
          `${host.origin}/git`,
          "https://unlisted.example",
        ]) {
          const result = await clone([DATASET, "--backend", origin]);
          expect([origin, result.code]).toEqual([origin, 1]);
          expect(result.out).toContain(`${origin} is not a backend of this CLI`);
          expect(result.out).toContain(`nemar (${api.origin}), ${host.origin}.`);
        }
        expect(unlisted.dataSeen).toEqual([]);
        expect(host.dataSeen).toEqual([]);
        expect(api.paths).toEqual([]);
      });

      test("never to a listed data host that does not take one", async () => {
        const keyless = dataHost({
          descriptor: hostDescriptor({ auth: { methods: ["session", "passport"] } }),
        });
        for (const args of [[], ["--backend", "host-b"], ["--backend", keyless.origin]]) {
          const result = await clone([DATASET, ...args], signedIn, listing(keyless));
          expect(result.code).toBe(1);
          expect(result.out).toContain(
            `The backend host-b at ${keyless.origin} takes no credential that this version of the CLI knows; a newer version may.`,
          );
        }
        expect(sent(keyless)).toEqual(Array(3).fill([BACKEND_DESCRIPTOR_PATH, null]));
      });

      test("not to the API's catalog route when the API says it takes none", async () => {
        api.items.set(API_ID, known);
        const own = await fetch(`${api.origin}${BACKEND_DESCRIPTOR_PATH}`);
        const described = (await own.json()) as Record<string, unknown>;
        for (const [method, authorization] of [
          ["session", null],
          ["api_key", bearer],
        ] as const) {
          api.descriptor = { ...described, auth: { methods: [method] } };
          api.seen.length = 0;
          const result = await clone([API_ID]);
          expect(result.out).toContain("no valid GitHub repository");
          expect(
            api.seen
              .filter(({ path }) => path !== "/notices")
              .map((request) => [request.path, request.authorization]),
          ).toEqual([
            [BACKEND_DESCRIPTOR_PATH, null],
            [`/datasets/${API_ID}`, authorization],
          ]);
        }
      });

      test("not after a redirect of the lookup", async () => {
        const target = dataHost();
        const redirecting = dataHost({
          item: (id) => Response.redirect(`${target.origin}/api/datasets/${id}`),
        });
        const result = await clone([DATASET], signedIn, listing(redirecting));
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `The backend host-b at ${redirecting.origin} answered status 302.`,
        );
        expect(target.dataSeen).toEqual([]);
      });
    });

    describe("which backend is asked", () => {
      const named = (name: string, parts: Record<string, unknown> = {}): Record<string, unknown> =>
        hostDescriptor({ name, ...parts });
      const absent = () => Response.json({ ok: false, error: "not_found" }, { status: 404 });

      test("an id that fits the API's is asked there alone, whatever a data host may hold", async () => {
        api.items.set(API_ID, known);
        const result = await clone([API_ID]);
        expect(result.code).toBe(1);
        expect(result.out).toContain("no valid GitHub repository");
        expect(api.paths).toEqual([BACKEND_DESCRIPTOR_PATH, `/datasets/${API_ID}`]);

        const missing = await clone(["nm099902"]);
        expect(missing.code).toBe(1);
        expect(missing.out).toContain(`No backend holds nm099902. Asked: nemar (${api.origin}).`);
        expect(host.dataSeen).toEqual([]);
      });

      test("an id the API could not have is asked at the one data host it fits, never at the API", async () => {
        const other = dataHost({
          descriptor: named("host-c", {
            datasets: { ids: { prefixes: ["hc"], digits: 6 } },
            capabilities: [],
            routes: {},
          }),
        });
        const result = await clone([DATASET], signedIn, listing(other, host));
        expect(result.out).toContain(`Found: ${DATASET} on host-b (${host.origin})`);
        expect(sent(other)).toEqual([[BACKEND_DESCRIPTOR_PATH, null]]);
        expect(host.dataSeen[1]?.path).toBe(LOOKUP);
        expect(api.paths).toEqual([BACKEND_DESCRIPTOR_PATH]);
      });

      test("when it fits two, they are asked in order and the first that has it is used", async () => {
        const first = dataHost({ descriptor: named("host-c"), item: absent });
        const second = dataHost({ descriptor: named("host-d") });
        const third = dataHost({ descriptor: named("host-e") });
        const result = await clone([DATASET], signedIn, listing(first, second, third));
        expect(result.out).toContain(`Found: ${DATASET} on host-d (${second.origin})`);
        expect(sent(first)).toEqual([
          [BACKEND_DESCRIPTOR_PATH, null],
          [LOOKUP, bearer],
        ]);
        expect(second.dataSeen[1]?.path).toBe(LOOKUP);
        expect(sent(third)).toEqual([[BACKEND_DESCRIPTOR_PATH, null]]);
      });

      test("when none has it, or it fits none, no backend holds it and the ones asked are named", async () => {
        const first = dataHost({ descriptor: named("host-c"), item: absent });
        const second = dataHost({
          descriptor: named("host-d"),
          // The answer nemar-api gives for an id it does not accept moves on as a 404 does.
          item: () => Response.json({ error: "Invalid dataset ID" }, { status: 400 }),
        });
        const lookups = () =>
          first.dataRequests("/api/").length + second.dataRequests("/api/").length;
        const none = await clone([DATASET], signedIn, listing(first, second));
        expect(none.code).toBe(1);
        expect(none.out).toContain(
          `No backend holds ${DATASET}. Asked: host-c (${first.origin}), host-d (${second.origin}).`,
        );
        expect(lookups()).toBe(2);

        const unfit = await clone(["not-a-dataset-id"], signedIn, listing(first, second));
        expect(unfit.code).toBe(1);
        expect(unfit.out).toContain("No backend holds not-a-dataset-id. It cannot be a dataset id");
        expect(lookups()).toBe(2);
      });

      test("any other answer stops with that backend named, and the next is not asked", async () => {
        const later = dataHost({ descriptor: named("host-d") });
        for (const [answer, sentence] of [
          [() => new Response("down", { status: 503 }), "answered status 503."],
          [() => new Response("no", { status: 403 }), "does not let you read this dataset"],
          [() => new Response("no", { status: 401 }), "did not accept your API key (status 401)."],
          [() => new Response("<html>"), "gave no usable answer (it is not JSON)."],
        ] as const) {
          const failing = dataHost({ descriptor: named("host-c"), item: answer });
          const result = await clone([DATASET], signedIn, listing(failing, later));
          expect(result.code).toBe(1);
          expect(result.out).toContain(`The backend host-c at ${failing.origin} ${sentence}`);
        }
        expect(later.dataRequests("/api/")).toEqual([]);
      });

      test("a data host that cannot be read stops with its reason, and the next is not asked", async () => {
        const later = dataHost();
        for (const [descriptor, sentence] of [
          [null, "is unavailable: it has no descriptor (status 404)."],
          [
            named("claimed-name", { contract_version: "2.0.0" }),
            "speaks major version 2 of the nemar-backend contract",
          ],
        ] as const) {
          const unread = dataHost({ descriptor });
          const result = await clone([DATASET], signedIn, listing(unread, later));
          expect(result.code).toBe(1);
          expect(result.out).toContain(
            `The backend ${hostOf(unread)} at ${unread.origin} ${sentence}`,
          );
          expect(result.out).not.toContain("claimed-name");
        }
        expect(later.dataRequests("/api/")).toEqual([]);
      });

      test("an answer past the bound stops with an error that names the backend", async () => {
        const chunk = new Uint8Array(1024 * 1024).fill(0x20);
        const endless = dataHost({
          item: () =>
            new Response(new ReadableStream({ pull: (controller) => controller.enqueue(chunk) })),
        });
        const result = await clone([DATASET], signedIn, listing(endless));
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `The backend host-b at ${endless.origin} gave no usable answer (the answer is longer than 16777216 bytes).`,
        );
      });

      test("--backend asks the one it names, and lists the known names for a name nobody has", async () => {
        const first = dataHost({ descriptor: named("host-c") });
        const newer = dataHost({
          descriptor: named("claimed-name", { contract_version: "2.0.0" }),
        });
        const second = dataHost({ descriptor: named("host-d") });
        const listed = listing(first, newer, second);
        const result = await clone([DATASET, "--backend", "host-d"], signedIn, listed);
        expect(result.out).toContain(`Found: ${DATASET} on host-d (${second.origin})`);
        expect(first.dataRequests("/api/")).toEqual([]);

        for (const name of ["host-x", "claimed-name"]) {
          const unknown = await clone([DATASET, "--backend", name], signedIn, listed);
          expect(unknown.code).toBe(1);
          expect(unknown.out).toContain(
            `No backend is called ${name}; the known names are nemar, host-c, host-d; ${newer.origin} gave no name that this CLI could read, and --backend takes that origin too.`,
          );
        }
      });

      test("--backend with an id that cannot be that backend's asks it nothing about the id", async () => {
        const result = await clone([API_ID, "--backend", "host-b"]);
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `No backend holds ${API_ID}. It cannot be a dataset id of host-b (${host.origin}).`,
        );
        expect(host.dataRequests("/api/")).toEqual([]);
      });
    });

    describe("when the NEMAR API does not say what it is", () => {
      test("an API with no descriptor is still asked, and no data host in its place", async () => {
        api.descriptor = null;
        api.items.set(API_ID, known);
        const result = await clone([API_ID]);
        expect(result.out).toContain("no valid GitHub repository");

        const other = await clone([DATASET]);
        expect(other.code).toBe(1);
        expect(other.out).toContain(`Dataset ${DATASET} not found`);
        expect(other.out).toContain(
          `The backend nemar at ${api.origin} is unavailable: it has no descriptor (status 404).`,
        );
        expect(other.out).toContain("so no other backend was asked; --backend <name or origin>");
        expect(host.dataSeen).toEqual([]);
        // The API client asked, with the key, as it asks the API every other question.
        expect(api.seen.at(-1)).toMatchObject({
          path: `/datasets/${DATASET}`,
          authorization: bearer,
        });
      });

      test("an API that is down is reported as down, not as an absent dataset", async () => {
        const result = await clone([API_ID], apiDown);
        expect(result.code).toBe(1);
        expect(result.out).toContain("Could not connect");
        expect(result.out).toContain("so no other backend was asked");
        expect(result.out).not.toContain("not found");
      });

      test("an API of another major stops the clone with the contract's sentence", async () => {
        api.descriptor = hostDescriptor({ contract_version: "2.0.0", name: "claimed-name" });
        api.items.set(API_ID, known);
        const result = await clone([API_ID]);
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `The backend nemar at ${api.origin} speaks major version 2 of the nemar-backend contract`,
        );
        expect(result.out).not.toContain("claimed-name");
        expect(api.paths).toEqual([BACKEND_DESCRIPTOR_PATH]);
      });

      test("an API that asks for a short wait is waited for, as every read of it is", async () => {
        let answers = 0;
        api.items.set(API_ID, () => {
          answers += 1;
          return answers < 3
            ? Response.json({ error: "busy" }, { status: 503, headers: { "Retry-After": "0" } })
            : known();
        });
        const result = await clone([API_ID]);
        expect(result.out).toContain("no valid GitHub repository");
        expect(answers).toBe(3);
      });

      test("an API that fails stops with its name, and no data host is asked", async () => {
        api.items.set(API_ID, () => Response.json({ error: "boom" }, { status: 500 }));
        const result = await clone([API_ID]);
        expect(result.code).toBe(1);
        expect(result.out).toContain(`The backend nemar at ${api.origin} answered status 500.`);
        expect(host.dataSeen).toEqual([]);
      });
    });

    test("--host is an unknown option: --backend took its place", async () => {
      const result = await clone([DATASET, "--host", host.origin]);
      expect(result.code).toBe(1);
      expect(result.out).toContain("error: unknown option '--host'");
      expect([...api.seen, ...host.dataSeen]).toEqual([]);
    });

    test("an existing output path stops the clone after the lookup and before any git request", async () => {
      const existing = join(root, "already-here");
      mkdirSync(existing);
      const result = await nemar(
        ["dataset", "clone", DATASET, "--backend", host.origin, "-o", existing],
        signedIn,
      );
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("Path already exists");
      expect(host.dataSeen.map((r) => r.path)).toEqual([BACKEND_DESCRIPTOR_PATH, LOOKUP]);
    });

    test("a data host that serves no git is not cloned from", async () => {
      const { git: _, ...routes } = hostDescriptor().routes as Record<string, string>;
      const gitless = dataHost({
        descriptor: hostDescriptor({ capabilities: ["catalog", "objects", "manifest"], routes }),
      });
      const result = await clone([DATASET], signedIn, listing(gitless));
      expect(result.code).toBe(1);
      expect(result.out).toContain(
        `The backend host-b at ${gitless.origin} serves no git repositories`,
      );
    });

    test("a NEMAR_DATA_HOSTS entry that is not an origin is reported and ignored", async () => {
      const result = await clone([DATASET], signedIn, {
        extra: { NEMAR_DATA_HOSTS: `http://not-loopback.example,${host.origin}` },
      });
      expect(result.out).toContain("Ignoring NEMAR_DATA_HOSTS entry http://not-loopback.example");
      expect(result.out).toContain(`Found: ${DATASET} on host-b`);
    });

    test("a refused NEMAR_CREDENTIAL_HELPER stops the clone before git runs", async () => {
      const result = await clone([DATASET, "--backend", served.origin], signedIn, {
        extra: { NEMAR_DATA_HOSTS: served.origin, NEMAR_CREDENTIAL_HELPER: "nemar; rm -rf /" },
      });
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("NEMAR_CREDENTIAL_HELPER");
      expect(served.dataSeen.map((r) => r.path)).toEqual([BACKEND_DESCRIPTOR_PATH, LOOKUP]);
    });

    describe("with an absolute helper and a PATH that has no remote program", () => {
      function helperShim(): string {
        const shim = join(root, "helper-shim");
        writeFileSync(
          shim,
          `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} run ${JSON.stringify(CLI)} "$@"\n`,
        );
        chmodSync(shim, 0o755);
        return shim;
      }

      test("the clone works and says git-annex could not enable the data remote", async () => {
        const result = await nemar(
          ["dataset", "clone", DATASET, "--backend", served.origin, "-o", join(root, "no-path")],
          signedIn,
          {
            extra: {
              NEMAR_DATA_HOSTS: served.origin,
              NEMAR_CREDENTIAL_HELPER: helperShim(),
              PATH: `${tools}:${SYSTEM_PATH}`,
            },
          },
        );
        expect(result.code).toBe(0);
        expect(result.out).toContain("git-annex-remote-nemar is not on your PATH");
      });

      test("with the program on PATH and none declared, it says the dataset declares none", async () => {
        const bin = join(root, "remote-bin");
        mkdirSync(bin);
        writeFileSync(join(bin, "git-annex-remote-nemar"), "#!/bin/sh\nexit 0\n");
        chmodSync(join(bin, "git-annex-remote-nemar"), 0o755);
        const result = await nemar(
          ["dataset", "clone", DATASET, "--backend", served.origin, "-o", join(root, "with-path")],
          signedIn,
          {
            extra: {
              NEMAR_DATA_HOSTS: served.origin,
              NEMAR_CREDENTIAL_HELPER: helperShim(),
              PATH: `${bin}:${tools}:${SYSTEM_PATH}`,
            },
          },
        );
        expect(result.code).toBe(0);
        expect(result.out).toContain("does not declare a data remote");
      });
    });
  });

  describe("get", () => {
    test("a data host that takes no API key, or gives no descriptor, is not fetched from", async () => {
      for (const [name, descriptor, sentence] of [
        [
          "keyless",
          hostDescriptor({ auth: { methods: ["session"] } }),
          "takes no credential that this version of the CLI knows",
        ],
        ["unread", null, "is unavailable: it has no descriptor (status 404)."],
      ] as const) {
        const refusing = dataHost({ descriptor });
        const dir = await dataHostRepo(`get-${name}`, true, refusing);
        const result = await nemar(["dataset", "get"], signedIn, {
          cwd: dir,
          ...listing(refusing),
        });
        expect(result.code).toBe(1);
        expect(result.out).toContain(sentence);
        expect(refusing.dataSeen.map((r) => [r.path, r.authorization])).toEqual([
          [BACKEND_DESCRIPTOR_PATH, null],
        ]);
      }
    });

    test("signed out, it says to sign in and goes no further", async () => {
      const dir = await dataHostRepo("get-signed-out", true);
      const result = await nemar(["dataset", "get"], signedOut, { cwd: dir });
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("nemar auth login");
      expect(host.dataSeen).toEqual([]);
    });

    test("with no data remote declared it says so", async () => {
      const dir = await dataHostRepo("get-undeclared", false);
      const result = await nemar(["dataset", "get"], signedIn, { cwd: dir });
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("declares no data remote");
    });

    test("with the remote declared but git-annex-remote-nemar not on PATH it stops and says so", async () => {
      const dir = await dataHostRepo("get-no-program", true);
      const result = await nemar(["dataset", "get"], signedIn, {
        cwd: dir,
        extra: { PATH: `${tools}:${SYSTEM_PATH}` },
      });
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("git-annex-remote-nemar is not on your PATH");
    });
  });
});
