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
      // A run that waits for a server without a limit is ended here, and its exit code is not 1.
      timeout: 20_000,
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

  /** A directory with a program of the special remote's name, for a `PATH`. */
  function remoteBin(): string {
    const bin = join(root, "remote-bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "git-annex-remote-nemar"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "git-annex-remote-nemar"), 0o755);
    return bin;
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
    const known = (parts: Record<string, unknown> = {}) =>
      Response.json({
        dataset: {
          dataset_id: API_ID,
          name: "Known here",
          github_repo: "",
          visibility: "public",
          ...parts,
        },
      });

    afterEach(() => expect(existsSync(join(root, "never"))).toBe(false));

    describe("signed out", () => {
      test("an id that is not the API's is looked up nowhere, and it says to sign in", async () => {
        const result = await clone([DATASET], signedOut);
        expect(result.code).toBe(1);
        expect(result.out).toContain(`Error: ${DATASET} is not an id of nemar (${api.origin}).`);
        expect(result.out).toContain("If it is on a data host, sign in: run 'nemar auth login'.");
        expect(result.out).not.toContain("your account");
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

    describe("signed out, at the API", () => {
      test("an id that the API does not have says to sign in, on the condition that it helps", async () => {
        const result = await clone([API_ID], signedOut);
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `No backend holds ${API_ID}, or your account may not read it. Asked: nemar (${api.origin}).`,
        );
        expect(result.out).toContain(
          "If your account may read it, sign in: run 'nemar auth login'.",
        );
      });

      test("an API that takes no key is no reason to sign in", async () => {
        const own = await fetch(`${api.origin}${BACKEND_DESCRIPTOR_PATH}`);
        const described = (await own.json()) as Record<string, unknown>;
        api.descriptor = { ...described, auth: { methods: ["session"] } };
        const result = await clone([API_ID], signedOut);
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `No backend holds ${API_ID}, or your account may not read it. Asked: nemar (${api.origin}).`,
        );
        expect(result.out).not.toContain("sign in");
        expect(result.out).not.toContain("auth login");
      });

      test("a 401 says that no credential was sent", async () => {
        api.items.set(API_ID, () => Response.json({ error: "no" }, { status: 401 }));
        const result = await clone([API_ID], signedOut);
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `The backend nemar at ${api.origin} wants a credential, and none was sent (status 401).`,
        );
        expect(result.out).toContain("nemar auth login");
      });
    });

    describe("where the API key goes", () => {
      test("not to an API that says it takes none, when it is asked again or for credentials", async () => {
        api.descriptor = hostDescriptor({
          name: "nemar",
          auth: { methods: ["session"] },
          datasets: {
            ids: { prefixes: ["nm"], digits: 6 },
            list: { items: "/d", id: "/dataset_id", name: "/name", paging: { style: "none" } },
          },
          capabilities: ["catalog"],
          routes: { catalog_list: "/datasets", catalog_item: "/datasets/{id}" },
        });
        let answers = 0;
        api.items.set(API_ID, () => {
          answers += 1;
          return answers === 1
            ? Response.json({ error: "busy" }, { status: 429, headers: { "Retry-After": "0" } })
            : known({ github_repo: `nemarDatasets/${API_ID}`, visibility: "private" });
        });
        const result = await clone([API_ID]);
        // The repository is on GitHub, which this machine's spy stands in for and refuses.
        expect(result.code).toBe(1);
        expect(spy.seen.splice(0).every((line) => line.startsWith("CONNECT github.com:443"))).toBe(
          true,
        );
        expect(answers).toBe(2);
        const asked = api.seen.filter(({ path }) => path !== "/notices");
        expect(asked.map(({ path }) => path)).toEqual([
          BACKEND_DESCRIPTOR_PATH,
          `/datasets/${API_ID}`,
          `/datasets/${API_ID}`,
        ]);
        expect(asked.every(({ authorization }) => authorization === null)).toBe(true);
      });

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
        api.items.set(API_ID, () => known());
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
        api.items.set(API_ID, () => known());
        const result = await clone([API_ID]);
        expect(result.code).toBe(1);
        expect(result.out).toContain("no valid GitHub repository");
        expect(api.paths).toEqual([BACKEND_DESCRIPTOR_PATH, `/datasets/${API_ID}`]);

        const missing = await clone(["nm099902"]);
        expect(missing.code).toBe(1);
        expect(missing.out).toContain(
          `No backend holds nm099902, or your account may not read it. Asked: nemar (${api.origin}).`,
        );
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
          `No backend holds ${DATASET}, or your account may not read it. Asked: host-c (${first.origin}), host-d (${second.origin}).`,
        );
        expect(lookups()).toBe(2);

        for (const id of ["not-a-dataset-id", "nm00104", "ds000117"]) {
          const unfit = await clone([id], signedIn, listing(first, second));
          expect(unfit.code).toBe(1);
          expect(unfit.out).toContain(
            `Error: ${id} is not an id of nemar (${api.origin}), host-c (${first.origin}), host-d (${second.origin}).`,
          );
          expect(unfit.out).not.toContain("auth login");
          // No backend was asked for it, so none can have kept it back.
          expect(unfit.out).not.toContain("your account");
        }
        expect(lookups()).toBe(2);
      });

      test("two data hosts of one name do not stop a lookup by id, which needs no names", async () => {
        const first = dataHost({ item: absent });
        const second = dataHost();
        const result = await clone([DATASET], signedIn, listing(first, second));
        expect(result.out).toContain(`Found: ${DATASET} on host-b (${second.origin})`);

        const byName = await clone(
          [DATASET, "--backend", "host-b"],
          signedIn,
          listing(first, second),
        );
        expect(byName.code).toBe(1);
        expect(byName.out).toContain(
          `Two backends are called host-b, ${first.origin} and ${second.origin}`,
        );
      });

      test("a 200 that is not the dataset asked for is not found", async () => {
        const answers = [{}, { dataset: null }, { ok: true, dataset: { id: "hb000007" } }];
        for (const answer of answers) {
          const other = dataHost({ item: () => Response.json(answer) });
          const result = await clone([DATASET], signedIn, listing(other));
          expect(result.code).toBe(1);
          expect(result.out).toContain(
            `The backend host-b at ${other.origin} gave no usable answer (it is not about ${DATASET}).`,
          );
          expect(other.dataRequests("/git/")).toEqual([]);
        }
        for (const descriptor of [undefined, null]) {
          api.descriptor = descriptor;
          for (const answer of [() => known({ dataset_id: "nm099902" }), () => Response.json({})]) {
            api.items.set(API_ID, answer);
            const result = await clone([API_ID]);
            expect(result.code).toBe(1);
            expect(result.out).toContain(`it is not about ${API_ID}`);
            expect(result.out).not.toContain("Found:");
          }
        }
      });

      test("--backend with a dataset that backend does not have says no more than that", async () => {
        const result = await clone(["hb000009", "--backend", "host-b"]);
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `Error: host-b (${host.origin}) does not have hb000009, or your account may not read it.`,
        );
        expect(result.out).not.toContain("No backend holds");
      });

      test("any other answer stops with that backend named, and the next is not asked", async () => {
        const later = dataHost({ descriptor: named("host-d") });
        for (const [answer, sentence] of [
          [() => new Response("down", { status: 503 }), "answered status 503."],
          [
            () => Response.json({ error: "over\u001b[2Jloaded" }, { status: 500 }),
            "answered status 500: over[2Jloaded.",
          ],
          [
            () => Response.json({}, { status: 429, headers: { "Retry-After": "40" } }),
            "answered status 429; try again in 40 s.",
          ],
          [() => new Response("no", { status: 403 }), "does not let you read this dataset"],
          [() => new Response("no", { status: 401 }), "did not accept your API key (status 401)."],
          [() => new Response("<html>"), "gave no usable answer (it is not JSON)."],
        ] as const) {
          const failing = dataHost({ descriptor: named("host-c"), item: answer });
          const result = await clone([DATASET], signedIn, listing(failing, later));
          expect(result.code).toBe(1);
          expect(result.out).toContain(`The backend host-c at ${failing.origin} ${sentence}`);
          expect(result.out).toContain(
            `Not asked: host-d (${later.origin}); --backend <name or origin> asks one backend.`,
          );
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
            `Error: ${DATASET} cannot be a dataset id of nemar (${api.origin}). The backend ${hostOf(unread)} at ${unread.origin} ${sentence}`,
          );
          expect(result.out).toContain(
            `Not asked: host-b (${later.origin}); --backend <name or origin> asks one backend.`,
          );
          expect(result.out).not.toContain("claimed-name");

          const named = await clone(
            [DATASET, "--backend", unread.origin],
            signedIn,
            listing(unread, later),
          );
          expect(named.out).toContain(`Error: The backend ${hostOf(unread)} at ${unread.origin}`);
          expect(named.out).not.toContain("Not asked");
        }
        expect(later.dataRequests("/api/")).toEqual([]);
      });

      test("a data host that never answers a lookup is given up on, by name", async () => {
        const silent = dataHost({ item: () => new Promise<Response>(() => {}) });
        const { extra } = listing(silent);
        const result = await clone([DATASET], signedIn, {
          extra: { ...extra, NEMAR_DATA_HOST_TIMEOUT_MS: "300" },
        });
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `The backend host-b at ${silent.origin} gave no usable answer (TimeoutError).`,
        );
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
        expect(result.out).toContain(`Error: ${API_ID} is not an id of host-b (${host.origin}).`);
        expect(result.out).not.toContain("your account");
        expect(host.dataRequests("/api/")).toEqual([]);
      });
    });

    describe("when the NEMAR API does not say what it is", () => {
      test("an API with no descriptor is still asked, and no data host in its place", async () => {
        api.descriptor = null;
        api.items.set(API_ID, () => known());
        const result = await clone([API_ID]);
        expect(result.out).toContain("no valid GitHub repository");

        const other = await clone([DATASET]);
        expect(other.code).toBe(1);
        expect(other.out).toContain(
          `Error: The NEMAR API does not have ${DATASET}, or your account may not read it; other backends were not checked.`,
        );
        expect(other.out).toContain(
          `The backend nemar at ${api.origin} is unavailable: it has no descriptor (status 404).`,
        );
        expect(other.out).toContain("--backend <name or origin> asks one backend.");
        expect(other.out).not.toContain("auth login");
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
        expect(result.out).toContain("--backend <name or origin> asks one backend.");
        expect(result.out).not.toContain("does not have");
      });

      test("the advice after it is only what can help", async () => {
        api.descriptor = null;
        // One backend was named, so the others are no part of the answer.
        const named = await clone([API_ID, "--backend", "nemar"]);
        expect(named.code).toBe(1);
        expect(named.out).toContain(
          `Error: nemar (${api.origin}) does not have ${API_ID}, or your account may not read it.`,
        );
        expect(named.out).not.toContain("other backends");
        expect(named.out).not.toContain("--backend <name");

        const absent = await clone([API_ID], signedOut);
        expect(absent.out).toContain("other backends were not checked");
        expect(absent.out).toContain(
          "If your account may read it, or it is on a data host, sign in: run 'nemar auth login'.",
        );
        expect(absent.out).not.toContain("--backend <name");

        api.items.set(API_ID, () => Response.json({ error: "boom" }, { status: 500 }));
        const failed = await clone([API_ID], signedOut);
        expect(failed.code).toBe(1);
        expect(failed.out).toContain(
          `Error: The backend nemar at ${api.origin} answered status 500: boom.`,
        );
        expect(failed.out).not.toContain("auth login");
        expect(failed.out).not.toContain("--backend <name");
        expect(host.dataSeen).toEqual([]);
      });

      test("its answer is read up to a bound, within a deadline, and from no other origin", async () => {
        api.descriptor = null;
        const target = new NemarApiStandin();
        try {
          target.items.set(API_ID, () => known({ github_repo: "someone/else" }));
          for (const [answer, words] of [
            [() => known({ padding: "x".repeat(17 * 1024 * 1024) }), "longer than 16777216 bytes"],
            [() => new Promise<Response>(() => {}), "(it did not answer in time)"],
            // The head of an answer comes, and its body never does.
            [
              () => new Response(new ReadableStream({ pull: () => {} })),
              "(it did not answer in time)",
            ],
            [
              () => Response.redirect(`${target.origin}/datasets/${API_ID}`),
              "answered status 302.",
            ],
          ] as const) {
            api.items.set(API_ID, answer);
            const result = await clone([API_ID], signedIn, {
              extra: { NEMAR_DATA_HOST_TIMEOUT_MS: "1500" },
            });
            expect([words, result.code]).toEqual([words, 1]);
            expect(result.out).toContain(words);
            expect(result.out).not.toContain("Found:");
          }
          expect(target.paths).toEqual([]);
        } finally {
          target.stop();
        }
      });

      test("an API of another major stops the clone with the contract's sentence", async () => {
        api.descriptor = hostDescriptor({ contract_version: "2.0.0", name: "claimed-name" });
        api.items.set(API_ID, () => known());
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

      test("the wait it asks for passes before it is asked again, for its descriptor too", async () => {
        const busy = (seconds: number) =>
          Response.json(
            { error: "slow down" },
            {
              status: 429,
              headers: { "Retry-After": String(seconds) },
            },
          );
        for (const refused of ["item", "descriptor"]) {
          const times: number[] = [];
          api.descriptor =
            refused === "item"
              ? undefined
              : () => {
                  times.push(Date.now());
                  return busy(1);
                };
          api.items.set(API_ID, () => {
            times.push(Date.now());
            return refused === "item" && times.length === 1 ? busy(1) : known();
          });
          const result = await clone([API_ID]);
          expect(result.out).toContain("no valid GitHub repository");
          expect(times).toHaveLength(2);
          expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(950);
        }
        // Longer than this CLI waits: it is asked once, and the answer says when to come back.
        let answers = 0;
        api.descriptor = undefined;
        api.items.set(API_ID, () => {
          answers += 1;
          return busy(60);
        });
        const result = await clone([API_ID]);
        expect(result.code).toBe(1);
        expect(result.out).toContain("answered status 429: slow down; try again in 60 s.");
        expect(answers).toBe(1);
      });

      test("a 200 that is not JSON is said to be that, with a descriptor and without", async () => {
        for (const [descriptor, first] of [
          [null, undefined],
          [undefined, undefined],
          // Asked again through the API client, which reads the second answer.
          [undefined, 429],
        ] as const) {
          let answers = 0;
          api.descriptor = descriptor;
          api.items.set(API_ID, () => {
            answers += 1;
            return first !== undefined && answers === 1
              ? new Response("", { status: first, headers: { "Retry-After": "0" } })
              : new Response("<html>");
          });
          const result = await clone([API_ID]);
          expect(result.code).toBe(1);
          expect(result.out).toContain(
            `Error: The backend nemar at ${api.origin} gave no usable answer (it is not JSON).`,
          );
          expect(answers).toBe(first === undefined ? 1 : 2);
        }
      });

      test("an API in maintenance is reported as that, without a wait", async () => {
        const closed = () =>
          Response.json(
            {
              mode: "full",
              message: "NEMAR is \u001b[2Jclosed for\u202e repairs.",
              eta: "at \u009b2Jnoon",
            },
            { status: 503, headers: { "Retry-After": "3600" } },
          );
        api.descriptor = closed;
        api.items.set(API_ID, closed);
        const result = await clone([API_ID]);
        expect(result.code).toBe(1);
        expect(result.out).toContain("[MAINTENANCE] NEMAR is [2Jclosed for repairs.");
        expect(result.out).toContain("eta:  at 2Jnoon");
        expect(result.out).toContain("answered status 503: NEMAR is [2Jclosed for repairs.");
        expect(result.out).not.toMatch(/[\u009b\u202e]/);
        expect(result.out).not.toContain("\u001b[2J");
        expect(api.paths).toEqual([BACKEND_DESCRIPTOR_PATH, `/datasets/${API_ID}`]);
      });

      test("an API that does not answer the lookup in time is asked once more", async () => {
        let answers = 0;
        api.items.set(API_ID, () => {
          answers += 1;
          return answers === 1 ? new Promise<Response>(() => {}) : known();
        });
        const result = await clone([API_ID], signedIn, {
          extra: { NEMAR_DATA_HOST_TIMEOUT_MS: "1500" },
        });
        expect(result.out).toContain("no valid GitHub repository");
        expect(answers).toBe(2);
      });

      test("what it says of a dataset is cleaned before it is printed", async () => {
        const existing = join(root, "clean-here");
        mkdirSync(existing);
        for (const [parts, words] of [
          [{ github_repo: "bad\u001b[2J\u202erepo" }, "Received: bad[2Jrepo"],
          [{ status: "odd\u001b[2J\u202e" }, "Invalid dataset status: odd[2J"],
          [{ name: "A\u001b[2J\u202e name", github_repo: "a/b" }, "Found: A[2J name"],
        ] as const) {
          api.items.set(API_ID, () => known(parts));
          const result = await nemar(["dataset", "clone", API_ID, "-o", existing], signedIn);
          expect(result.code).toBe(1);
          expect(result.out).toContain(words);
          expect(result.out).not.toContain("\u001b[2J");
          expect(result.out).not.toContain("\u202e");
        }
      });

      test("an API that fails stops with its name, and no data host is asked", async () => {
        api.items.set(API_ID, () => Response.json({ error: "boom" }, { status: 500 }));
        const result = await clone([API_ID]);
        expect(result.code).toBe(1);
        expect(result.out).toContain(
          `The backend nemar at ${api.origin} answered status 500: boom.`,
        );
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
        const bin = remoteBin();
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
    test("a data host that takes no API key, or is of another major, is not fetched from", async () => {
      for (const [name, descriptor, sentence] of [
        [
          "keyless",
          hostDescriptor({ auth: { methods: ["session"] } }),
          "takes no credential that this version of the CLI knows",
        ],
        [
          "newer",
          hostDescriptor({ contract_version: "2.0.0" }),
          "speaks major version 2 of the nemar-backend contract",
        ],
      ] as const) {
        const refusing = dataHost({ descriptor });
        const dir = await dataHostRepo(`get-${name}`, true, refusing);
        const result = await nemar(["dataset", "get"], signedIn, {
          cwd: dir,
          extra: { ...listing(refusing).extra, PATH: `${remoteBin()}:${tools}:${SYSTEM_PATH}` },
        });
        expect(result.code).toBe(1);
        expect(result.out).toContain(sentence);
        expect(refusing.dataSeen.map((r) => [r.path, r.authorization])).toEqual([
          [BACKEND_DESCRIPTOR_PATH, null],
        ]);
      }
    });

    test("a data host whose descriptor cannot be read is said so, and the get goes on", async () => {
      const unread = dataHost({ descriptor: null });
      const dir = await dataHostRepo("get-unread", true, unread);
      writeFileSync(join(dir, "README"), "A tracked text file.\n");
      await plain(["git", "-C", dir, "add", "README"]);
      await plain(["git", "-C", dir, "commit", "-q", "-m", "x"]);
      const result = await nemar(["dataset", "get"], signedIn, {
        cwd: dir,
        extra: { ...listing(unread).extra, PATH: `${remoteBin()}:${tools}:${SYSTEM_PATH}` },
      });
      expect(result.out).toContain("is unavailable: it has no descriptor (status 404).");
      // The clone has no data file, so there is nothing left to fetch.
      expect(result.out).toContain("All data files already present");
      expect(result.code).toBe(0);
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
      // What this machine lacks is found before the data host is asked anything.
      expect(host.dataSeen).toEqual([]);
    });

    test("with the remote declared but git-annex-remote-nemar not on PATH it stops and says so", async () => {
      const dir = await dataHostRepo("get-no-program", true);
      const result = await nemar(["dataset", "get"], signedIn, {
        cwd: dir,
        extra: { PATH: `${tools}:${SYSTEM_PATH}` },
      });
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("git-annex-remote-nemar is not on your PATH");
      expect(host.dataSeen).toEqual([]);
    });
  });
});
