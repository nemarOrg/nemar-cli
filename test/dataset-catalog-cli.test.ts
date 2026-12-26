/**
 * `nemar dataset list`, `search` and `status` across backends (ADR 0197), run as the CLI runs: a
 * child process with a stored account, against loopback servers that describe themselves and answer
 * their catalogs as the NEMAR API (offset paging, `dataset_id`) and an authenticated data host
 * (cursor paging, `id`) do. How a dataset id finds its backend is test/data-host-cli.test.ts.
 *
 * Every child goes through a recording proxy, and the suite ends by asserting that nothing asked
 * for a host outside this machine.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { BACKEND_DESCRIPTOR_PATH } from "../shared/contract/backend";
import { NemarApiStandin, hostDescriptor } from "./helpers/backend-standins";
import { DataHostStandin, type StandinOptions } from "./helpers/data-host-standin";
import { type EgressSpy, startEgressSpy } from "./helpers/egress-spy";
import { cliBaseEnv, fakeApiKey, makeConfigDir } from "./helpers/nemar-account";

// Each test starts the CLI, some of them more than once.
setDefaultTimeout(60_000);

const CLI = join(import.meta.dir, "..", "src", "index.ts");
const API_KEY = fakeApiKey();
const LIST = "/api/datasets";
const OVER_THE_BOUND = "x".repeat(16 * 1024 * 1024);

/** A dataset as the NEMAR API lists it. */
const apiDataset = (id: string, name: string, parts: Record<string, unknown> = {}) => ({
  dataset_id: id,
  name,
  owner_username: "someone",
  status: "active",
  visibility: "public",
  modalities: "eeg",
  participants: 12,
  created_at: "2026-01-02 03:04:05",
  ...parts,
});
const API_ROWS = [apiDataset("nm000901", "Oddball"), apiDataset("nm000902", "Rest")];
const HOST_ROWS = [
  { id: "hb000002", name: "Motor Imagery" },
  { id: "hb000001", name: "Sleep staging" },
];

const apiList = (rows: readonly unknown[] = API_ROWS, total = 45) =>
  Response.json({ datasets: rows, count: rows.length, total_count: total, limit: 20, offset: 0 });
const apiSearch = (rows: readonly { dataset_id: string; name: string }[]) =>
  Response.json({
    results: rows.map(({ dataset_id, name }) => ({
      id: dataset_id,
      name,
      modalities: "eeg",
      participants: 12,
      doi: "",
      tasks: "",
      authors: "",
      score: 0.9,
    })),
    count: rows.length,
    method: "semantic",
  });
/** The data host's list in pages of the given rows; the cursor is the number of the page. */
const pages =
  (...of: readonly (readonly { id: string; name: string }[])[]) =>
  (url: URL): Response => {
    const at = Number(url.searchParams.get("cursor") ?? "0");
    const nextCursor = at + 1 < of.length ? String(at + 1) : null;
    return Response.json({ ok: true, datasets: of[at] ?? [], nextCursor });
  };

let spy: EgressSpy;
let api: NemarApiStandin;
let signedIn: string;
let signedOut: string;
const hosts: DataHostStandin[] = [];
/** The query of each catalog request that the NEMAR API got. */
const apiAsked: URL[] = [];

beforeAll(() => {
  spy = startEgressSpy();
  api = new NemarApiStandin();
  signedIn = makeConfigDir(API_KEY, api.origin);
  signedOut = makeConfigDir(null, api.origin);
});

beforeEach(() => answerCatalog(apiList(), apiSearch(API_ROWS)));

afterEach(() => {
  api.descriptor = undefined;
  api.items.clear();
  api.seen.length = 0;
  apiAsked.length = 0;
  for (const host of hosts.splice(0)) host.stop();
});

afterAll(() => {
  expect(spy?.seen).toEqual([]);
  spy?.stop();
  api?.stop();
  for (const dir of [signedIn, signedOut]) if (dir) rmSync(dir, { recursive: true, force: true });
});

/** What the NEMAR API answers its list and its search with. */
function answerCatalog(list: Response, search: Response = list): void {
  api.catalog = (url) => {
    apiAsked.push(url);
    return (url.pathname.endsWith("/search") ? search : list).clone();
  };
}

function dataHost(options: Partial<StandinOptions> = {}): DataHostStandin {
  const host = new DataHostStandin({
    apiKey: API_KEY,
    datasetId: "hb000001",
    list: pages(HOST_ROWS),
    ...options,
  });
  hosts.push(host);
  return host;
}

interface Run {
  stdout: string;
  stderr: string;
  code: number;
}

async function dataset(
  args: string[],
  listed: readonly DataHostStandin[],
  over: { config?: string; env?: Record<string, string> } = {},
): Promise<Run> {
  const proc = Bun.spawn([process.execPath, "run", CLI, "dataset", ...args], {
    // A run that waits for a server without a limit is ended here, and its exit code is not 1.
    timeout: 30_000,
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
  return { stdout, stderr, code: await proc.exited };
}

/** The first two cells, id and backend, of each row of a table. */
const rows = ({ stdout }: Run) =>
  stdout
    .split("\n")
    .filter((line) => /^[a-z]{2}[0-9]{6} /.test(line))
    .map((line) => line.split(/ +/).slice(0, 2).join(" "));

const ALL_ROWS = ["nm000901 nemar", "nm000902 nemar", "hb000002 host-b", "hb000001 host-b"];
const API_ONLY = ALL_ROWS.slice(0, 2);
const HOST_ONLY = ALL_ROWS.slice(2);

describe("nemar dataset list", () => {
  test("lists both backends' rows, each with its backend, the API's page first", async () => {
    const host = dataHost();
    const run = await dataset(["list"], [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual(ALL_ROWS);
    expect(run.stdout).toContain("Datasets (1-2 of 45 on nemar, 2 on host-b):");
    expect(run.stdout).toMatch(/^ID +Backend +Name /m);
    expect(run.stderr).not.toContain("not read");
    // The key goes with the list, and never with the descriptor.
    expect(host.dataSeen.map(({ path, authorization }) => [path, authorization])).toEqual([
      [BACKEND_DESCRIPTOR_PATH, null],
      [LIST, `Bearer ${API_KEY}`],
    ]);
  });

  test("--json keeps today's fields and adds the backend of each row and of the answer", async () => {
    const host = dataHost();
    const run = await dataset(["list", "--json", "-n", "2"], [host]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      datasets: [
        ...API_ROWS.map((row) => ({ ...row, backend: "nemar", origin: api.origin })),
        ...HOST_ROWS.map(({ id, name }) => ({
          dataset_id: id,
          name,
          backend: "host-b",
          origin: host.origin,
        })),
      ],
      total_count: 45,
      limit: 2,
      offset: 0,
      backends: [
        { name: "nemar", label: "nemar", origin: api.origin, count: 2 },
        { name: "host-b", label: "host-b", origin: host.origin, count: 2 },
      ],
    });
  });

  test("--json keeps what the API says of a list that it could not filter", async () => {
    const said = {
      fallback: true,
      warning: "Filters were not applied",
      excluded_unknown: 3,
      excluded_unknown_by_facet: { subjects: 3 },
    };
    answerCatalog(Response.json({ datasets: API_ROWS, count: 2, total_count: 2, ...said }));
    const run = await dataset(["list", "--json"], []);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ ...said, total_count: 2, limit: 20, offset: 0 });
  });

  test("a later page reads the NEMAR API only and says so", async () => {
    const host = dataHost();
    const run = await dataset(["list", "--page", "2"], [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual(API_ONLY);
    expect(apiAsked.map((url) => url.searchParams.get("offset"))).toEqual(["20"]);
    expect(host.dataSeen).toEqual([]);
    expect(run.stderr).toContain(
      `The other backends were not read (${host.origin}): their datasets are on the first page.\n`,
    );
  });

  test("--backend lists that one only, by its name or its origin", async () => {
    const host = dataHost();
    for (const name of ["host-b", host.origin]) {
      const run = await dataset(["list", "--backend", name], [host]);
      expect(run.code).toBe(0);
      expect(rows(run)).toEqual(HOST_ONLY);
      expect(run.stdout).toContain("Datasets (2 on host-b):");
    }
    expect(apiAsked).toEqual([]);

    const json = await dataset(["list", "--backend", "host-b", "--json"], [host]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      total_count: null,
      backends: [{ name: "host-b", label: "host-b", origin: host.origin, count: 2 }],
    });

    host.dataSeen.length = 0;
    const own = await dataset(["list", "--backend", "nemar"], [host]);
    expect(own.code).toBe(0);
    expect(rows(own)).toEqual(API_ONLY);
    expect(host.dataSeen).toEqual([]);
  });

  test("paging and sorting with another backend are said to change nothing", async () => {
    const host = dataHost();
    const args = ["list", "--backend", "host-b", "--page", "2", "--sort", "name"];
    const run = await dataset(args, [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual(HOST_ONLY);
    expect(run.stderr).toContain(
      "--page, --sort apply to the NEMAR API's datasets only, and changed nothing here.",
    );
  });

  test("--backend with a name nobody has, or one that needs sign-in, exits 1", async () => {
    const host = dataHost();
    const unknown = await dataset(["list", "--backend", "host-c"], [host]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("No backend is called host-c");
    host.dataSeen.length = 0;
    const args = ["list", "--backend", host.origin];
    const out = await dataset(args, [host], { config: signedOut });
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("you are not signed in");
    expect(host.dataSeen).toEqual([]);
  });

  test("every page is read, at the largest size, and a repeated entry prints once", async () => {
    const asked: string[] = [];
    const answer = pages(
      HOST_ROWS,
      [{ id: "hb000001", name: "A later name" }],
      [{ id: "hb000003", name: "Third" }],
    );
    const host = dataHost({
      list: (url) => {
        asked.push(url.search);
        return answer(url);
      },
    });
    const run = await dataset(["list"], [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual([...ALL_ROWS, "hb000003 host-b"]);
    expect(asked).toEqual(["?limit=200", "?limit=200&cursor=1", "?limit=200&cursor=2"]);
    expect(run.stdout).toContain("Sleep staging");
    expect(run.stdout).not.toContain("A later name");
  });

  test("another backend that pages by offset is asked from the entries read so far", async () => {
    const described = hostDescriptor() as { datasets: { list: object } };
    const paging = { style: "offset", param: "offset", limit: { param: "limit", max: 2 } };
    const more = ["hb000003", "hb000004", "hb000005"].map((id) => ({ id, name: "More" }));
    const all = [...HOST_ROWS, ...more];
    const asked: string[] = [];
    const host = dataHost({
      descriptor: hostDescriptor({
        datasets: { ...described.datasets, list: { ...described.datasets.list, paging } },
      }),
      list: (url) => {
        asked.push(url.search);
        const at = Number(url.searchParams.get("offset") ?? "0");
        return Response.json({ datasets: all.slice(at, at + 2) });
      },
    });
    const run = await dataset(["list"], [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual([...ALL_ROWS, ...more.map(({ id }) => `${id} host-b`)]);
    expect(asked).toEqual(
      ["", "&offset=2", "&offset=4", "&offset=5"].map((next) => `?limit=2${next}`),
    );
  });

  test("the API's list does not wait for a data host's descriptor", async () => {
    let release = (): void => {};
    const listed = new Promise<boolean>((resolve) => {
      release = () => resolve(true);
      setTimeout(() => resolve(false), 5000);
    });
    let first: boolean | undefined;
    api.catalog = () => {
      release();
      return apiList();
    };
    // Its descriptor ends only once the API's list has been asked for, or after five seconds.
    const host = dataHost({
      descriptor: () =>
        new Response(
          new ReadableStream({
            async pull(controller) {
              first = await listed;
              controller.enqueue(new TextEncoder().encode(JSON.stringify(hostDescriptor())));
              controller.close();
            },
          }),
        ),
    });
    const run = await dataset(["list"], [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual(ALL_ROWS);
    expect(first).toBe(true);
  });

  test("another backend's row says nothing of visibility, which it did not give", async () => {
    const run = await dataset(["list"], [dataHost()]);
    const last = (id: string) =>
      run.stdout
        .split("\n")
        .find((line) => line.startsWith(id))
        ?.split(/ +/)
        .at(-1);
    expect([last("nm000901"), last("hb000001")]).toEqual(["pub", "-"]);
  });

  test("a count that is not a number is not printed", async () => {
    const row = apiDataset("nm000901", "Oddball", { participants: "\u001b[2Jmany" });
    answerCatalog(
      Response.json({ datasets: [row], count: "\u001b[2Jall", total_count: "x\u001b" }),
    );
    const run = await dataset(["list"], []);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual(["nm000901 nemar"]);
    expect(run.stdout).toContain("Datasets (1-1):");
    expect(run.stdout).not.toContain("\u001b");
    expect(run.stdout).not.toContain("many");
  });

  test("--json: every row names one entry of backends, whatever the backends are called", async () => {
    api.descriptor = null;
    const [one, two] = [dataHost(), dataHost({ list: pages([{ id: "hb000007", name: "Other" }]) })];
    for (const args of [["list"], ["search", "o"]]) {
      const run = await dataset([...args, "--json"], [one, two]);
      const answer = JSON.parse(run.stdout) as {
        datasets?: { backend: string; origin: string }[];
        results?: { backend: string; origin: string }[];
        backends: { label: string; origin: string; count: number }[];
      };
      const found = answer.datasets ?? answer.results ?? [];
      expect(answer.backends.map(({ label }) => label)).toEqual(["nemar", "host-b", "host-b"]);
      for (const { label, origin, count } of answer.backends) {
        const own = found.filter((row) => row.origin === origin);
        expect(own.map((row) => row.backend)).toEqual(Array(count).fill(label));
        expect(count).toBeGreaterThan(0);
      }
      expect(answer.backends.reduce((sum, { count }) => sum + count, 0)).toBe(found.length);
    }
  });

  test("a backend with no catalog is not read, and --backend naming it says why", async () => {
    const { routes, datasets } = hostDescriptor() as {
      routes: Record<string, string>;
      datasets: { ids: unknown };
    };
    const host = dataHost({
      descriptor: hostDescriptor({
        capabilities: ["git"],
        datasets: { ids: datasets.ids },
        routes: { git: routes.git },
      }),
    });
    const run = await dataset(["list"], [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual(API_ONLY);
    const named = await dataset(["list", "--backend", "host-b"], [host]);
    expect(named.code).toBe(1);
    expect(named.stderr).toContain(`The backend host-b at ${host.origin} has no catalog to read.`);
  });

  test("two backends of one name both print, with both origins said", async () => {
    const [one, two] = [dataHost(), dataHost({ list: pages([{ id: "hb000007", name: "Other" }]) })];
    const run = await dataset(["list"], [one, two]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual([...ALL_ROWS, "hb000007 host-b"]);
    expect(run.stderr).toContain(`Two backends are called host-b, ${one.origin} and ${two.origin}`);
  });

  test("no dataset anywhere is said only when every list was read", async () => {
    answerCatalog(apiList([], 0));
    const empty = await dataset(["list"], [dataHost({ list: pages([]) })]);
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain("No datasets found.");
    const failing = dataHost({ list: () => new Response("no", { status: 500 }) });
    const failed = await dataset(["list"], [failing]);
    expect(failed.code).toBe(1);
    expect(failed.stdout).not.toContain("No datasets found.");
  });
});

describe("a backend that cannot be read whole", () => {
  /** The other rows print, `sentence` names the backend on standard error, and the exit code is 1. */
  async function fails(
    host: DataHostStandin,
    sentence: string,
    left: readonly string[],
    env: Record<string, string> = {},
  ): Promise<void> {
    const run = await dataset(["list"], [host], { env });
    expect(run.stderr).toContain(sentence);
    expect(rows(run)).toEqual([...left]);
    expect(run.code).toBe(1);
    // The backend's answer is not a defect of the CLI.
    expect(run.stderr).not.toContain("Run again with --debug");
  }

  test("a data host that answers 500", async () => {
    const host = dataHost({ list: () => Response.json({ error: "it broke" }, { status: 500 }) });
    const sentence = `Error: The backend host-b at ${host.origin} answered status 500: it broke.`;
    await fails(host, sentence, API_ONLY);

    const json = await dataset(["list", "--json"], [host]);
    expect(json.code).toBe(1);
    const answer = JSON.parse(json.stdout);
    expect(answer.datasets).toHaveLength(2);
    expect(answer.backends).toEqual([
      { name: "nemar", label: "nemar", origin: api.origin, count: 2 },
      {
        name: "host-b",
        label: "host-b",
        origin: host.origin,
        error: `The backend host-b at ${host.origin} answered status 500: it broke.`,
      },
    ]);
  });

  test("a data host that refuses its list is not said to refuse a dataset", async () => {
    const host = dataHost({ list: () => new Response("no", { status: 403 }) });
    await fails(
      host,
      `The backend host-b at ${host.origin} does not let you read its catalog (status 403).`,
      API_ONLY,
    );
  });

  test("the NEMAR API that answers 500", async () => {
    answerCatalog(Response.json({ error: "it broke" }, { status: 500 }));
    const sentence = `Error: The backend nemar at ${api.origin} answered status 500: it broke.`;
    await fails(dataHost(), sentence, HOST_ONLY);
  });

  test("an answer that is not a list, of either", async () => {
    for (const answer of [() => new Response("<p>"), () => Response.json({ rows: [] })]) {
      const host = dataHost({ list: answer });
      await fails(host, `The backend host-b at ${host.origin} gave no usable answer (`, API_ONLY);
    }
    answerCatalog(new Response("<p>"));
    const sentence = `The backend nemar at ${api.origin} gave no usable answer (it is not JSON).`;
    await fails(dataHost(), sentence, HOST_ONLY);
  });

  test("an error of the CLI's own says what it was, and how to report it", async () => {
    // A list with no rows to go through is a TypeError in the API client.
    answerCatalog(Response.json({ rows: [] }));
    const run = await dataset(["list"], [dataHost()]);
    expect(run.code).toBe(1);
    expect(rows(run)).toEqual(HOST_ONLY);
    expect(run.stderr).toMatch(
      /gave no usable answer \(it is not a list that this CLI can read: \S.*\)\./,
    );
    expect(run.stderr).toContain("Run again with --debug");
  });

  test("a list that is slow to end is given up on, and what was read prints", async () => {
    let asked = 0;
    const host = dataHost({
      list: async () => {
        asked += 1;
        await Bun.sleep(300);
        return Response.json({ datasets: HOST_ROWS, nextCursor: `p${asked}` });
      },
    });
    const sentence = `The list of host-b at ${host.origin} is incomplete: it did not end in 1.5 s.`;
    await fails(host, sentence, ALL_ROWS, { NEMAR_DATA_HOST_TIMEOUT_MS: "1500" });
    expect(asked).toBeLessThan(8);
  });

  test("a list of more bytes than the CLI reads of one is given up on", async () => {
    let asked = 0;
    const pad = "x".repeat(15 * 1024 * 1024);
    const host = dataHost({
      list: () => {
        asked += 1;
        return Response.json({ datasets: HOST_ROWS, nextCursor: `p${asked}`, pad });
      },
    });
    const sentence = `The list of host-b at ${host.origin} is incomplete: it goes on after 67108864 bytes.`;
    await fails(host, sentence, ALL_ROWS);
    expect(asked).toBe(5);
  });

  test("the completion cache is refreshed after an API that answered, and not after one that failed", async () => {
    const facets = () => api.paths.filter((path) => path === "/datasets/facets").length;
    await dataset(["list"], []);
    expect(facets()).toBe(1);
    answerCatalog(Response.json({ error: "it broke" }, { status: 500 }));
    await dataset(["list"], []);
    await dataset(["search", "x"], []);
    expect(facets()).toBe(1);
  });

  test("one that never answers, of either", async () => {
    const env = { NEMAR_DATA_HOST_TIMEOUT_MS: "1500" };
    const silent = () => new Promise<Response>(() => {});
    const host = dataHost({ list: silent });
    await fails(host, `The backend host-b at ${host.origin} gave no usable`, API_ONLY, env);
    api.catalog = silent;
    const sentence = `The backend nemar at ${api.origin} gave no usable answer (it did not answer in time).`;
    await fails(dataHost(), sentence, HOST_ONLY, env);
  });

  test("a page over the bound, of either, of which no row prints", async () => {
    const host = dataHost({
      list: () => Response.json({ datasets: HOST_ROWS, nextCursor: null, pad: OVER_THE_BOUND }),
    });
    const long = "gave no usable answer (the answer is longer than 16777216 bytes).";
    await fails(host, `The backend host-b at ${host.origin} ${long}`, API_ONLY);
    answerCatalog(
      Response.json({ datasets: API_ROWS, count: 2, total_count: 2, pad: OVER_THE_BOUND }),
    );
    await fails(dataHost(), `The backend nemar at ${api.origin} ${long}`, HOST_ONLY);
  });

  test("a later page that fails keeps the pages before it, and says so", async () => {
    const host = dataHost({
      list: (url) =>
        url.searchParams.has("cursor")
          ? new Response("no", { status: 502 })
          : Response.json({ datasets: HOST_ROWS, nextCursor: "1" }),
    });
    await fails(host, "answered status 502.\n  2 of its datasets were read before that.", ALL_ROWS);
  });

  test("a list that never ends stops at the contract's page limit", async () => {
    let asked = 0;
    const host = dataHost({
      list: () => {
        asked += 1;
        return Response.json({ datasets: HOST_ROWS, nextCursor: `p${asked}` });
      },
    });
    const sentence = `The list of host-b at ${host.origin} is incomplete: it goes on after 1000 pages.`;
    await fails(host, sentence, ALL_ROWS);
    expect(asked).toBe(1000);
    const { stdout } = await dataset(["list"], [host]);
    expect(stdout).toContain("on nemar, at least 2 on host-b):");
  });

  test("a next page that was given already ends the list as incomplete", async () => {
    const host = dataHost({
      list: () => Response.json({ datasets: HOST_ROWS, nextCursor: "same" }),
    });
    const sentence = "is incomplete: its next page is one that it gave already.";
    await fails(host, sentence, ALL_ROWS);
    expect(host.dataRequests(LIST)).toHaveLength(2);
  });

  test("a list with an entry whose id is not the backend's is incomplete", async () => {
    const host = dataHost({ list: pages([...HOST_ROWS, { id: "nm000001", name: "Not mine" }]) });
    const sentence = `The list of host-b at ${host.origin} is incomplete: 1 of its entries has an id that is not one of its own.`;
    await fails(host, sentence, ALL_ROWS);
  });

  test("a data host with no descriptor, or of another major, or an API of one", async () => {
    const bare = dataHost({ descriptor: null });
    const { host: name } = new URL(bare.origin);
    await fails(bare, `The backend ${name} at ${bare.origin} is unavailable`, API_ONLY);
    const json = await dataset(["list", "--json"], [bare]);
    expect(JSON.parse(json.stdout).backends[1]).toMatchObject({ name: null, origin: bare.origin });

    const next = dataHost({ descriptor: hostDescriptor({ contract_version: "2.0.0" }) });
    await fails(next, next.origin, API_ONLY);
    api.descriptor = hostDescriptor({ contract_version: "2.0.0", name: "nemar" });
    await fails(dataHost(), api.origin, HOST_ONLY);
    expect(apiAsked).toHaveLength(3);
  });
});

describe("names that nobody vetted", () => {
  const HOSTILE = "Sleep\u001b[2J\nstudy\u202egnp";
  const NOTHING = "\u001b\u202e\u200b\n";
  const NAMED = [
    { id: "hb000001", name: HOSTILE },
    { id: "hb000002", name: NOTHING },
  ];
  /** Nothing that acts on a terminal, but for the line breaks of the output itself. */
  const isClean = ({ stdout }: Run) => !/(?!\n)[\p{Cc}\p{Cf}]/u.test(stdout);
  const host = () =>
    dataHost({
      list: pages(NAMED),
      item: (id) => Response.json({ ok: true, dataset: NAMED.find((row) => row.id === id) }),
    });

  test("list, search and status print them clean, on one line, or as (no name)", async () => {
    const from = [host()];
    for (const args of [["list"], ["search", "hb0000"]]) {
      const run = await dataset(args, from);
      expect([args, run.code, isClean(run)]).toEqual([args, 0, true]);
      expect(run.stdout).toMatch(/^hb000001 +host-b +Sleep\[2J studygnp /m);
      expect(run.stdout).toMatch(/^hb000002 +host-b +\(no name\) /m);
    }
    const status = await dataset(["status", "hb000001"], from);
    expect([status.code, isClean(status)]).toEqual([0, true]);
    expect(status.stdout).toContain("  Name:        Sleep[2J studygnp\n");
    const nameless = await dataset(["status", "hb000002"], from);
    expect(nameless.stdout).toContain("  Name:        (no name)\n");
  });

  test("the NEMAR API's are cleaned too", async () => {
    const row = apiDataset("nm000901", HOSTILE, { description: HOSTILE, owner_username: HOSTILE });
    answerCatalog(apiList([row]), apiSearch([row]));
    api.items.set("nm000901", () => Response.json({ dataset: row }));
    for (const args of [["list"], ["search", "x"], ["status", "nm000901"]]) {
      const run = await dataset(args, []);
      expect([args, run.code, isClean(run)]).toEqual([args, 0, true]);
      expect(run.stdout).toContain("Sleep[2J studygnp");
    }
  });

  test("what the NEMAR API says about a list or a search is cleaned", async () => {
    const said = { warning: HOSTILE, corrected_query: HOSTILE, modality_boost: [HOSTILE] };
    answerCatalog(
      Response.json({ datasets: API_ROWS, count: 2, total_count: 2, ...said }),
      Response.json({ ...((await apiSearch(API_ROWS).json()) as object), ...said }),
    );
    for (const [args, times] of [
      [["list"], 1],
      [["search", "x"], 3],
    ] as const) {
      const run = await dataset([...args], []);
      expect([args, run.code, isClean(run)]).toEqual([args, 0, true]);
      expect(run.stdout.split("Sleep[2J studygnp")).toHaveLength(times + 1);
    }
  });

  test("--json holds them as they came, escaped", async () => {
    const from = [host()];
    const list = await dataset(["list", "--json"], from);
    const search = await dataset(["search", "hb0000", "--json"], from);
    const status = await dataset(["status", "hb000001", "--json"], from);
    for (const run of [list, search, status]) expect(isClean(run)).toBe(true);
    const names = (answer: { name: string }[]) => answer.slice(-2).map(({ name }) => name);
    expect(names(JSON.parse(list.stdout).datasets)).toEqual([HOSTILE, NOTHING]);
    expect(names(JSON.parse(search.stdout).results)).toEqual([HOSTILE, NOTHING]);
    expect(JSON.parse(status.stdout).name).toBe(HOSTILE);

    const row = apiDataset("nm000901", HOSTILE);
    api.items.set("nm000901", () => Response.json({ dataset: row }));
    const own = await dataset(["status", "nm000901", "--json"], []);
    expect(isClean(own)).toBe(true);
    expect(JSON.parse(own.stdout).name).toBe(HOSTILE);
  });
});

describe("signed out", () => {
  test("list and search send the data host nothing, say it needs sign-in, and exit 0", async () => {
    const host = dataHost();
    for (const args of [["list"], ["search", "motor"]]) {
      const run = await dataset(args, [host], { config: signedOut });
      expect(run.code).toBe(0);
      expect(rows(run)).toEqual(API_ONLY);
      expect(run.stderr).toContain(
        `Not read, because they need sign-in: ${host.origin}. If you have a NEMAR account, 'nemar auth login' adds the datasets that you may read there.\n`,
      );
    }
    expect(host.dataSeen).toEqual([]);
  });
});

describe("nemar dataset search", () => {
  test("the API searches its own, and another backend's ids and names are matched in any case", async () => {
    const host = dataHost();
    for (const [query, found] of [
      ["mOTOR im", "hb000002 host-b"],
      ["HB000001", "hb000001 host-b"],
    ] as const) {
      const run = await dataset(["search", query], [host]);
      expect(run.code).toBe(0);
      expect(rows(run)).toEqual([...API_ONLY, found]);
      expect(run.stdout).toContain("(2 on nemar, semantic; 1 on host-b, by id and name):");
    }
    expect(apiAsked.map((url) => [url.pathname, url.searchParams.get("q")])).toEqual([
      ["/datasets/search", "mOTOR im"],
      ["/datasets/search", "HB000001"],
    ]);
  });

  test("--json keeps the API's fields and gives a match on the client no score", async () => {
    const host = dataHost();
    const run = await dataset(["search", "motor", "--json"], [host]);
    const answer = JSON.parse(run.stdout);
    expect(answer).toMatchObject({
      count: 2,
      method: "semantic",
      backends: [
        { name: "nemar", label: "nemar", origin: api.origin, count: 2 },
        { name: "host-b", label: "host-b", origin: host.origin, count: 1 },
      ],
    });
    expect(answer.results[0]).toMatchObject({ id: "nm000901", score: 0.9, backend: "nemar" });
    expect(answer.results[2]).toEqual({
      ...HOST_ROWS[0],
      backend: "host-b",
      origin: host.origin,
    });
  });

  test("--backend searches one only, and a failure of either names it", async () => {
    const host = dataHost();
    const one = await dataset(["search", "motor", "--backend", "host-b"], [host]);
    expect(one.code).toBe(0);
    expect(rows(one)).toEqual(["hb000002 host-b"]);
    expect(apiAsked).toEqual([]);

    answerCatalog(Response.json({ error: "it broke" }, { status: 500 }));
    const without = await dataset(["search", "motor"], [host]);
    expect(without.code).toBe(1);
    expect(rows(without)).toEqual(["hb000002 host-b"]);
    expect(without.stderr).toContain(`The backend nemar at ${api.origin} answered status 500`);

    answerCatalog(apiSearch(API_ROWS));
    const broken = dataHost({ list: () => new Response("no", { status: 500 }) });
    const rest = await dataset(["search", "motor"], [broken]);
    expect(rest.code).toBe(1);
    expect(rows(rest)).toEqual(API_ONLY);
    expect(rest.stderr).toContain(`The backend host-b at ${broken.origin} answered status 500.`);
  });
});

describe("nemar dataset search, when it finds nothing or cannot search", () => {
  test("a blank query matches nothing on the client", async () => {
    const run = await dataset(["search", "  ", "--json"], [dataHost()]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout).results).toHaveLength(2);
    expect(JSON.parse(run.stdout).backends[1].count).toBe(0);
  });

  test("no match is said only when every backend was searched", async () => {
    answerCatalog(apiSearch([]));
    const none = await dataset(["search", "zebra"], [dataHost()]);
    expect(none.code).toBe(0);
    expect(none.stdout).toContain("No datasets match your search.");
    const broken = dataHost({ list: () => new Response("no", { status: 500 }) });
    const failed = await dataset(["search", "zebra"], [broken]);
    expect(failed.code).toBe(1);
    expect(failed.stdout).not.toContain("No datasets match");
  });

  test("the API's search is read within the bound and the deadline", async () => {
    const found = (await apiSearch(API_ROWS).json()) as object;
    answerCatalog(Response.json({ ...found, pad: OVER_THE_BOUND }));
    const long = await dataset(["search", "motor"], [dataHost()]);
    expect([long.code, rows(long)]).toEqual([1, ["hb000002 host-b"]]);
    expect(long.stderr).toContain("the answer is longer than 16777216 bytes");
    api.catalog = () => new Promise<Response>(() => {});
    const env = { NEMAR_DATA_HOST_TIMEOUT_MS: "1500" };
    const silent = await dataset(["search", "motor"], [dataHost()], { env });
    expect([silent.code, rows(silent)]).toEqual([1, ["hb000002 host-b"]]);
    expect(silent.stderr).toContain("it did not answer in time");
  });
});

test("a refused NEMAR_DATA_HOSTS entry is reported by each command", async () => {
  api.items.set("nm000901", () => Response.json({ dataset: API_ROWS[0] }));
  for (const args of [["list"], ["search", "x"], ["status", "nm000901"]]) {
    const run = await dataset(args, [], { env: { NEMAR_DATA_HOSTS: "http://host.example" } });
    expect(run.code).toBe(0);
    expect(run.stderr).toContain("Ignoring NEMAR_DATA_HOSTS entry http://host.example");
  }
});

describe("a filter that only the NEMAR API understands", () => {
  test("reads that API only, and says so", async () => {
    const host = dataHost();
    for (const [args, flags] of [
      [["list", "--modality", "eeg"], "--modality filters"],
      [["search", "x", "--modality", "eeg"], "--modality filters"],
      [["list", "--subjects", "10..", "--hed"], "--hed, --subjects filter"],
    ] as const) {
      const run = await dataset([...args], [host]);
      expect(run.code).toBe(0);
      expect(rows(run)).toEqual(API_ONLY);
      expect(run.stderr).toContain(
        `The other backends were not read (${host.origin}): ${flags} the NEMAR API's datasets only.\n`,
      );
    }
    expect(host.dataSeen).toEqual([]);
  });

  test("is refused in one sentence with --backend naming another", async () => {
    const host = dataHost();
    for (const args of [
      ["list", "--mine", "--backend", "host-b"],
      ["search", "x", "--doi", "--backend", "host-b"],
    ]) {
      const run = await dataset(args, [host]);
      expect(run.code).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain(
        `Error: ${args.at(-3)} filters the NEMAR API's datasets only, and --backend names host-b.\n`,
      );
    }
    expect(apiAsked).toEqual([]);
    expect(host.dataRequests(LIST)).toEqual([]);
  });
});

describe("nemar dataset status", () => {
  test("of an id that another backend holds prints that backend, and how to clone from it", async () => {
    const host = dataHost();
    for (const word of ["status", "view"]) {
      const run = await dataset([word, "hb000001"], [host]);
      expect(run.code).toBe(0);
      expect(run.stdout).toContain("Dataset: hb000001\n");
      expect(run.stdout).toContain("  Name:        Fixture dataset\n");
      expect(run.stdout).toContain(`  Backend:     host-b (${host.origin})\n`);
      expect(run.stdout).toContain("  nemar dataset clone hb000001\n");
      expect(run.stdout).not.toContain("dataset download");
    }
    // The resolver's answer is the item: the route is asked once a run.
    expect(host.dataRequests(`${LIST}/`)).toHaveLength(2);

    const json = await dataset(["status", "hb000001", "--backend", "host-b", "--json"], [host]);
    expect(JSON.parse(json.stdout)).toEqual({
      dataset_id: "hb000001",
      name: "Fixture dataset",
      backend: "host-b",
      answer: {
        ok: true,
        dataset: { id: "hb000001", name: "Fixture dataset" },
        permission: "read",
      },
    });
    // With --backend, the clone it names is of the same backend.
    const named = await dataset(["status", "hb000001", "--backend", "host-b"], [host]);
    expect(named.stdout).toContain(`  nemar dataset clone hb000001 --backend ${host.origin}\n`);
  });

  test("--json gives an empty name when the backend's is not text", async () => {
    const host = dataHost({ item: (id) => Response.json({ dataset: { id, name: 7 } }) });
    const run = await dataset(["status", "hb000001", "--json"], [host]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      dataset_id: "hb000001",
      name: "",
      backend: "host-b",
      answer: { dataset: { id: "hb000001", name: 7 } },
    });
  });

  test("of the NEMAR API's keeps every field and adds the backend", async () => {
    const [row] = API_ROWS;
    api.items.set("nm000901", () => Response.json({ dataset: row }));
    const run = await dataset(["status", "nm000901"], []);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(`  Backend:     nemar (${api.origin})\n`);
    expect(run.stdout).toContain("  nemar dataset download nm000901\n");
    const json = await dataset(["status", "nm000901", "--json"], []);
    expect(JSON.parse(json.stdout)).toEqual({ ...row, backend: "nemar" });
  });

  test("of an id nobody holds is the resolver's stop", async () => {
    const run = await dataset(["status", "hb000009"], [dataHost()]);
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("No backend holds hb000009, or your account may not read it.");
  });
});

describe("a NEMAR API that serves no descriptor", () => {
  test("is listed and searched as usual, with the data host, and is no failure", async () => {
    api.descriptor = null;
    const host = dataHost();
    const run = await dataset(["list"], [host]);
    expect(run.code).toBe(0);
    expect(rows(run)).toEqual(ALL_ROWS);
    const search = await dataset(["search", "motor"], [host]);
    expect(search.code).toBe(0);
    expect(rows(search)).toEqual([...API_ONLY, "hb000002 host-b"]);
    const json = await dataset(["list", "--json"], [host]);
    expect(JSON.parse(json.stdout).backends[0]).toEqual({
      name: null,
      label: "nemar",
      origin: api.origin,
      count: 2,
    });
  });

  test("status asks it alone, and says that no other backend was checked", async () => {
    api.descriptor = null;
    const host = dataHost();
    api.items.set("nm000901", () => Response.json({ dataset: API_ROWS[0] }));
    const own = await dataset(["status", "nm000901"], [host]);
    expect(own.code).toBe(0);
    expect(own.stdout).toContain("  Name:        Oddball\n");
    const other = await dataset(["status", "hb000001"], [host]);
    expect(other.code).toBe(1);
    expect(other.stderr).toContain("other backends were not checked");
    expect(host.dataSeen).toEqual([]);
  });

  test("the wait it asked for passes before its list is asked for", async () => {
    let refusedAt = 0;
    let listedAt = 0;
    api.descriptor = () => {
      refusedAt = performance.now();
      return new Response("busy", { status: 429, headers: { "Retry-After": "1" } });
    };
    api.catalog = () => {
      listedAt = performance.now();
      return apiList();
    };
    const run = await dataset(["list"], []);
    expect(run.code).toBe(0);
    expect(run.stderr).toContain("NEMAR answered 429; asking again in 1 s.");
    expect(listedAt - refusedAt).toBeGreaterThanOrEqual(1000);
    expect(rows(run)).toEqual(API_ONLY);
  });
});

test("an API that takes no key is sent none with its list, its search or what follows", async () => {
  const own = await fetch(`${api.origin}${BACKEND_DESCRIPTOR_PATH}`);
  api.descriptor = { ...((await own.json()) as object), auth: { methods: ["session"] } };
  api.seen.length = 0;
  for (const args of [["list"], ["search", "x"]]) {
    expect((await dataset(args, [])).code).toBe(0);
  }
  const asked = api.seen.filter(({ path }) => path.startsWith("/datasets"));
  expect(asked.map(({ path, authorization }) => [path, authorization])).toEqual([
    ["/datasets", null],
    ["/datasets/search", null],
  ]);
});
