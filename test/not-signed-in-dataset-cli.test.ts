/**
 * The `nemar dataset` signed-out stops and service refusals that keep a sentence of their own
 * write it to standard error, with the exit code they always had (#2968). Split from
 * test/not-signed-in-exit.test.ts because every row needs git-annex (a repository to run
 * `dataset get` in, or the clone's prerequisite check), which the process tier does not install;
 * like test/data-host-cli.test.ts it runs where git-annex is installed, and `gitAnnexGate` fails
 * it in CI rather than letting it skip.
 *
 * Each row runs the real entry point (`bun run src/index.ts ...`) with an environment built from
 * nothing and an empty configuration directory (or a dummy key where the row says signed in),
 * against a `Bun.serve` stand-in that records every request, and asserts that standard output
 * lacks the sentence and its hint while standard error carries them.
 *
 * Mutation checks: write any one line of these stops in `src/commands/dataset.ts` with
 * `console.log` again; its row fails.
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import { BACKEND_DESCRIPTOR_PATH } from "../shared/contract/backend";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import { DataHostStandin } from "./helpers/data-host-standin";
import { gitAnnexGate } from "./helpers/git-annex-gate";
import { fakeApiKey } from "./helpers/nemar-account";

setDefaultTimeout(60_000);

const REPO_ROOT = join(import.meta.dir, "..");
const CLI_ENTRY = join(REPO_ROOT, "src", "index.ts");

const NOTICES_READ = "GET /notices";
/** An id from the reserved fixture band that no dataset holds; only the loopback stand-in sees it. */
const DATASET = "nm099900";
/** The stand-in's dataset read, answered with a private dataset for the rows that need one. */
const PRIVATE_READ = `GET /datasets/${DATASET}`;
/** Another unheld id, which the stand-in refuses with a 403. */
const REFUSED = "nm099901";
const REFUSED_READ = `GET /datasets/${REFUSED}`;
/** An id of the data host's shape, for the rows that a data host answers. */
const HOSTED = "hb000001";
/** How a run asks the API which ids are its own: this stand-in has no descriptor to answer with. */
const DESCRIPTOR_READ = `GET ${BACKEND_DESCRIPTOR_PATH}`;

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape byte is the point
const stripAnsi = (text: string): string => text.replace(/\u001B\[[0-9;]*m/g, "");

let scratch: string;
let configDir: string;
let server: ReturnType<typeof Bun.serve>;
let requests: string[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      requests.push(`${req.method} ${path}`);
      if (path === "/notices") return Response.json({ notices: [] });
      // Only the private-dataset rows read this; every other row asserts it was not asked.
      if (path === PRIVATE_READ.slice("GET ".length)) {
        return Response.json({
          dataset: {
            dataset_id: DATASET,
            name: "A private stand-in",
            github_repo: `nemarDatasets/${DATASET}`,
            visibility: "private",
          },
        });
      }
      if (path === `/datasets/${DATASET}/download-credentials`) {
        return Response.json({ error: "Credentials refused" }, { status: 403 });
      }
      if (path === REFUSED_READ.slice("GET ".length)) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
      return Response.json({ error: "nobody is signed in: no request expected" }, { status: 500 });
    },
  });
  scratch = mkdtempSync(join(tmpdir(), "nemar-not-signed-in-dataset-"));
  configDir = join(scratch, "config");
});

afterAll(() => {
  server.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  requests = [];
  // Empty before every run: no account, and nothing an earlier run may have written.
  rmSync(configDir, { recursive: true, force: true });
  mkdirSync(configDir);
});

async function run(args: string[], over: Record<string, string> = {}, cwd = REPO_ROOT) {
  // Built from nothing: no inherited key, API address or debug switch can sign the child in or
  // send it anywhere but the stand-in.
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: join(scratch, "home"),
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    NEMAR_CONFIG_DIR: configDir,
    [API_URL_OVERRIDE_ENV]: `http://127.0.0.1:${server.port}`,
    NEMAR_NO_UPDATE_CHECK: "1",
    NEMAR_NO_BROWSER: "1",
    NO_COLOR: "1",
    ...over,
  };
  const proc = spawn({
    cmd: [process.execPath, "run", CLI_ENTRY, ...args],
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout: stripAnsi(stdout), stderr: stripAnsi(stderr), exitCode };
}

/** A stored account with a dummy key; the stand-in answers anything it does not know with a 500. */
function signIn(): void {
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      activeAccount: "trainee",
      accounts: {
        trainee: { apiKey: "not-a-real-key", username: "trainee", githubUsername: "trainee" },
      },
    }),
  );
}

/**
 * The `nemar dataset` stops that keep a sentence of their own (a private dataset, an authenticated
 * data host) and write it to standard error (#2968). They need a git-annex repository, built in
 * the scratch directory with git's global and system configuration shut out; its origin is the
 * stand-in or a GitHub address no row contacts (the stop comes first, and every request is
 * recorded). The exit code is 1, as before.
 */
describe.skipIf(!gitAnnexGate("test/not-signed-in-dataset-cli.test.ts"))(
  "nemar dataset stops with a sentence of their own",
  () => {
    const GIT_ENV: Record<string, string> = {
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.org",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.org",
    };

    async function git(args: string[], cwd?: string): Promise<void> {
      const proc = spawn({
        cmd: ["git", ...args],
        cwd,
        env: { PATH: process.env.PATH ?? "", HOME: join(scratch, "home"), ...GIT_ENV },
        stdout: "pipe",
        stderr: "pipe",
      });
      const stderr = await new Response(proc.stderr).text();
      if ((await proc.exited) !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    }

    /** A git-annex repository whose origin is `origin`. */
    async function annexRepo(name: string, origin: string): Promise<string> {
      const dir = join(scratch, name);
      rmSync(dir, { recursive: true, force: true });
      await git(["init", "-q", dir]);
      await git(["-C", dir, "remote", "add", "origin", origin]);
      await git(["-C", dir, "annex", "init", "-q", "fixture"]);
      return dir;
    }

    const standIn = () => `http://127.0.0.1:${server.port}`;
    /** The stand-in listed as the only data host, so a loopback origin counts as one. */
    const dataHostEnv = () => ({
      ...GIT_ENV,
      NEMAR_DATA_HOSTS: standIn(),
      NEMAR_DATA_HOSTS_ONLY: "1",
    });

    const expectOwnSentence = (r: Awaited<ReturnType<typeof run>>, sentence: string): void => {
      expect(r.exitCode).toBe(1);
      expect(r.stdout).not.toContain(sentence);
      expect(r.stdout).not.toContain("nemar auth login");
      expect(r.stderr).toContain(sentence);
      expect(r.stderr).toContain("nemar auth login");
    };

    test("dataset get in a clone from an authenticated data host", async () => {
      const dir = await annexRepo("data-host-clone", `${standIn()}/git/${DATASET}.git`);
      const r = await run(["dataset", "get"], dataHostEnv(), dir);
      expectOwnSentence(r, "This dataset is on an authenticated data host.");
      expect(requests).toEqual([NOTICES_READ]);
    });

    test("dataset get on a private dataset", async () => {
      const dir = await annexRepo(
        "private-clone",
        `https://github.com/nemarDatasets/${DATASET}.git`,
      );
      const r = await run(["dataset", "get"], GIT_ENV, dir);
      expectOwnSentence(r, "This is a private dataset. Authentication required.");
      expect(requests).toEqual([NOTICES_READ, PRIVATE_READ]);
    });

    test("dataset clone of a private dataset", async () => {
      const out = join(scratch, "private-out");
      rmSync(out, { recursive: true, force: true });
      const r = await run(["dataset", "clone", DATASET, "-o", out], GIT_ENV, scratch);
      // The client refuses before sending: no credentials request reaches the stand-in.
      expectOwnSentence(r, "Not authenticated. Run 'nemar auth login' first.");
      expect(r.stdout).not.toContain("Private datasets require authentication");
      expect(r.stderr).toContain("Private datasets require authentication");
      expect(requests).toEqual([NOTICES_READ, DESCRIPTOR_READ, PRIVATE_READ]);
    });

    /** `dataset clone` of {@link HOSTED} from `host`, the only data host listed. */
    async function cloneFromHost(host: DataHostStandin) {
      const env = { ...GIT_ENV, NEMAR_DATA_HOSTS: host.origin, NEMAR_DATA_HOSTS_ONLY: "1" };
      const out = join(scratch, "host-out");
      const args = ["dataset", "clone", HOSTED, "--backend", host.origin, "-o", out];
      return run(args, env, scratch);
    }

    test("dataset clone --backend with a data host", async () => {
      const host = new DataHostStandin({ apiKey: fakeApiKey(), datasetId: HOSTED });
      try {
        const r = await cloneFromHost(host);
        expectOwnSentence(r, "needs your NEMAR API key, and you are not signed in.");
        expect(host.dataSeen).toEqual([]);
        expect(requests).toEqual([NOTICES_READ]);
      } finally {
        host.stop();
      }
    });

    // The server's refusals: reached signed out (no key sent, 403) or with a stored key the
    // service does not accept. Standard error too, with the same exit code.
    test("dataset get on a dataset the service refuses", async () => {
      const dir = await annexRepo(
        "refused-clone",
        `https://github.com/nemarDatasets/${REFUSED}.git`,
      );
      const r = await run(["dataset", "get"], GIT_ENV, dir);
      expectOwnSentence(r, "nemar auth regenerate-key");
      expect(r.stdout).not.toContain("Forbidden");
      expect(r.stderr).toContain("Forbidden");
      expect(requests).toEqual([NOTICES_READ, REFUSED_READ]);
    });

    test("dataset clone of a dataset the service refuses", async () => {
      const out = join(scratch, "refused-out");
      const r = await run(["dataset", "clone", REFUSED, "-o", out], GIT_ENV, scratch);
      expectOwnSentence(r, "does not let you read this dataset (status 403).");
      expect(requests).toEqual([NOTICES_READ, DESCRIPTOR_READ, REFUSED_READ]);
    });

    test("dataset get on a private dataset when the credentials request fails", async () => {
      signIn();
      const dir = await annexRepo(
        "private-creds",
        `https://github.com/nemarDatasets/${DATASET}.git`,
      );
      const r = await run(["dataset", "get"], GIT_ENV, dir);
      expectOwnSentence(r, "Private datasets require authentication.");
      expect(r.stdout).not.toContain("Credentials refused");
      expect(r.stderr).toContain("Credentials refused");
      expect(requests).toContain(`POST /datasets/${DATASET}/download-credentials`);
    });

    test("dataset clone --backend when the data host refuses the key, or fails", async () => {
      signIn();
      for (const [item, sentence] of [
        [undefined, "did not accept your API key (status 401)."],
        [() => Response.json({ error: "boom" }, { status: 500 }), "answered status 500: boom."],
      ] as const) {
        // The first one takes another key than the stored one.
        const apiKey = item === undefined ? fakeApiKey() : "not-a-real-key";
        const host = new DataHostStandin({ apiKey, datasetId: HOSTED, item });
        try {
          const r = await cloneFromHost(host);
          expect(r.exitCode).toBe(1);
          expect(r.stdout).not.toContain(sentence);
          expect(r.stderr).toContain(`Error: The backend host-b at ${host.origin} ${sentence}`);
          expect(host.dataRequests("/api/")).toHaveLength(1);
        } finally {
          host.stop();
        }
      }
    });
  },
);
