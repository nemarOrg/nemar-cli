/**
 * A command that stops because nobody is signed in exits 1 (#2669).
 *
 * `nemar admin ...` and `nemar sandbox ...` used to print "Not authenticated" and exit 0, so a
 * script could not tell "did nothing" from "done". Each row below runs the real entry point
 * (`bun run src/index.ts ...`) with an environment built from nothing and an empty configuration
 * directory, against a `Bun.serve` stand-in that records every request. What is asserted is what
 * a shell sees: exit 1, the sentence on standard error with standard output empty in every mode
 * (#2923), no bug-report hint (the sentence already says what to do), and no request other than
 * the notices read every command starts with.
 *
 * The notices read doubles as the positive control: a run that did not reach the stand-in at all
 * would also show "no other request", so each row requires that one read to have arrived.
 *
 * A moved-command stub (ADR 0135, "The admin command tree is grouped by object, three levels deep
 * at most, and a moved command fails at once") is run too: it answers before any sign-in check,
 * with its own text and without even the notices read, and this change must not alter that.
 *
 * Mutation checks: restore the old body of `requireAuth` in `src/commands/admin.ts` (the users,
 * dataset and rework rows exit 0); drop `process.exitCode = 1` from `requireSignedIn` (those rows
 * and every other row exit 0, since no call site sets an exit code of its own); drop `markReportedExit()` there (the hint appears);
 * write the sentence with `console.log` there again (every helper row fails on standard output).
 * For #2968: write any one line of a dataset or `auth profile` stop with `console.log` again (its
 * row fails); give `report` in `src/lib/admin-command.ts` the caller's sink for
 * `NotAuthenticatedError` too (the two client rows fail, the control passes); drop the
 * `requireSignedIn()` line from `run` in `src/commands/admin-mail.ts` (the mail row fails).
 *
 * CI TIER: process. It spawns the CLI and listens on a loopback port.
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
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import type { Command } from "commander";
import { adminCommand } from "../src/commands/admin";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import { MOVED_COMMANDS, isMovedCommandStub, stubMessage } from "../src/lib/moved-commands";
import { gitAnnexGate } from "./helpers/git-annex-gate";

setDefaultTimeout(60_000);

const REPO_ROOT = join(import.meta.dir, "..");
const CLI_ENTRY = join(REPO_ROOT, "src", "index.ts");

/** The generic nudge the exit hook prints on a non-zero exit nobody marked as reported. */
const BUG_HINT = "Run again with --debug";
const NOTICES_READ = "GET /notices";
/** An id from the reserved fixture band that no dataset holds; no row sends it anywhere. */
const DATASET = "nm099900";
/** The stand-in's dataset read, answered with a private dataset for the rows that need one. */
const PRIVATE_READ = `GET /datasets/${DATASET}`;
/** Another unheld id, which the stand-in refuses: 403 from the main service, 401 as a data host. */
const REFUSED = "nm099901";
const REFUSED_READ = `GET /datasets/${REFUSED}`;
const REFUSED_LOOKUP = `GET /api/datasets/${REFUSED}`;
/** A third unheld id, whose data host lookup the stand-in answers with a 500. */
const UNANSWERED_LOOKUP = "GET /api/datasets/nm099902";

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
      if (path === UNANSWERED_LOOKUP.slice("GET ".length)) {
        return Response.json({ error: "boom" }, { status: 500 });
      }
      if (path === REFUSED_LOOKUP.slice("GET ".length)) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      return Response.json({ error: "nobody is signed in: no request expected" }, { status: 500 });
    },
  });
  scratch = mkdtempSync(join(tmpdir(), "nemar-not-signed-in-"));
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
 * At least one command per group, each with standard output empty (#2923). The last block is the
 * commands that stop on a path of their own, or did before they called the helper: they exit 1,
 * on standard error, and print no hint too.
 */
const SIGNED_OUT: readonly string[][] = [
  ["admin", "users"],
  ["admin", "users", "show", "nobody"],
  ["admin", "dataset", "ci", "check", DATASET],
  ["admin", "dataset", "unpublish", DATASET, "--yes"],
  ["admin", "rework", "revert", DATASET, "--list"],
  ["admin", "pr-reviews", "list"],
  ["admin", "pr-reviews", "list", "--json"],
  ["admin", "pr-reviews", "show", DATASET, "1", "--json"],
  ["admin", "notice", "list"],
  ["admin", "notice", "set", "--message", "x"],
  ["admin", "notice", "clear", "1", "--yes"],
  ["admin", "users", "email-preferences", "show"],
  ["admin", "users", "email-preferences", "update", "--news", "true"],
  ["admin", "fleet", "drift"],
  ["admin", "fleet", "drift", "--json"],
  ["admin", "fleet", "enforce", DATASET],
  ["admin", "fleet", "revalidate", DATASET],
  ["admin", "notify", "--status", "1"],
  ["admin", "notify", "--status", "1", "--json"],
  ["auth", "setup-ssh"],
  ["sandbox"],
  ["sandbox", "status"],
  ["sandbox", "reset", "--yes"],
  // Words of their own, exit 1, no hint.
  ["admin", "docs", "admin/operations/systems-inventory"],
  ["admin", "import", "held"],
  ["admin", "import", "held", "--json"],
  ["admin", "import", "metrics", "--json"],
  ["admin", "repull", "upstream-status", "--json"],
  ["dataset", "list", "--mine"],
  ["dataset", "collaborators", DATASET],
  ["dataset", "collaborators", DATASET, "--json"],
  ["auth", "keys", "list"],
  ["auth", "keys", "create", "laptop"],
  ["auth", "keys", "revoke", "current"],
  ["auth", "request-upload-access", "--why", "A reason of twenty characters or more"],
  ["auth", "profile", "set-email", "nobody@example.invalid"],
];

/** Commands whose own heading is on standard output before they ask who is signed in. */
const PRINTS_A_HEADING = new Set(["sandbox"]);

describe("nobody is signed in", () => {
  for (const args of SIGNED_OUT) {
    test(`nemar ${args.join(" ")} says so on standard error, exits 1 and sends nothing`, async () => {
      const r = await run(args);
      expect(r.exitCode).toBe(1);
      // Standard error in every mode, not only under --json: `nemar ... > file` must not write
      // the sentence into the file, and a parser never reads half a sentence (#2923).
      expect(r.stderr).toContain("Not authenticated");
      expect(r.stderr).toContain("nemar auth login");
      expect(r.stderr).not.toContain(BUG_HINT);
      if (PRINTS_A_HEADING.has(args.join(" "))) {
        expect(r.stdout).not.toContain("Not authenticated");
        expect(r.stdout).not.toContain("nemar auth login");
      } else {
        expect(r.stdout).toBe("");
      }
      // Exactly the notices read: it proves the child reached the stand-in, and nothing else did.
      expect(requests).toEqual([NOTICES_READ]);
    });
  }
});

/**
 * Every `nemar admin` command that takes a bare `--json`, read from the command tree that
 * `--help` prints (a moved-command stub and an option that takes a value, such as
 * `--json <path>`, are not among them). Each gets a placeholder for every required argument and
 * option, so the next command added with `--json` is run here without anyone listing it.
 */
/**
 * What a command checks before it asks who is signed in and that the tree does not mark as
 * required. Without it the command stops on its own usage error, which is not what is tested.
 */
const EXTRA_ARGUMENTS: Readonly<Record<string, string[]>> = {
  "admin oidc clients add": ["--redirect-uri", "http://127.0.0.1/callback"],
};

function jsonCommands(): string[][] {
  const found: string[][] = [];
  const walk = (cmd: Command, path: string[]): void => {
    if (isMovedCommandStub(cmd)) return;
    const json = cmd.options.find((o) => o.long === "--json");
    if (json && !json.required && !json.optional) {
      const args = cmd.registeredArguments
        .filter((a) => a.required)
        .map((a) => (/dataset/.test(a.name()) ? DATASET : "1"));
      const mandatory = cmd.options
        .filter((o) => o.mandatory && o.long)
        .flatMap((o) =>
          // A value option gets its first allowed choice, or "1" where anything parses.
          o.required || o.optional
            ? [o.long as string, o.argChoices?.[0] ?? "1"]
            : [o.long as string],
        );
      const extra = EXTRA_ARGUMENTS[path.join(" ")] ?? [];
      found.push([...path, ...args, ...mandatory, ...extra, "--json"]);
    }
    for (const sub of cmd.commands) walk(sub, [...path, sub.name()]);
  };
  walk(adminCommand, ["admin"]);
  return found;
}

describe("nobody is signed in, and the command was asked for JSON", () => {
  const commands = jsonCommands();

  test("the tree holds the commands this file expects to find", () => {
    const paths = commands.map((c) => c.join(" "));
    expect(commands.length).toBeGreaterThan(30);
    expect(paths).toContain("admin fleet drift --json");
    expect(paths).toContain("admin notify --json");
    expect(paths).toContain("admin import held --json");
  });

  for (const args of commands) {
    test(`nemar ${args.join(" ")} keeps standard output empty and exits 1`, async () => {
      const r = await run(args);
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("Not authenticated");
      expect(r.stderr).not.toContain(BUG_HINT);
      expect(requests).toEqual([NOTICES_READ]);
    });
  }
});

describe("a moved-command stub keeps its own answer", () => {
  const row = MOVED_COMMANDS.find((r) => r.oldPath === "publish");

  test("nemar admin publish names the new path, exits 1 and sends nothing at all", async () => {
    if (!row) throw new Error("MOVED_COMMANDS has no `publish` row: pick another stub");
    const r = await run(["admin", "publish", DATASET]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr.trim()).toBe(stubMessage(row, "nemar admin"));
    expect(r.stdout).toBe("");
    expect(`${r.stdout}\n${r.stderr}`).not.toContain("Not authenticated");
    expect(`${r.stdout}\n${r.stderr}`).not.toContain(BUG_HINT);
    expect(requests).toEqual([]);
  });
});

/**
 * `nemar sandbox` with a NEMAR account signed in and the GitHub CLI not: it could not do its
 * work, so it exits 1, in words of its own (they are about the GitHub account, not the NEMAR one).
 *
 * The GitHub CLI is made absent or signed out through the child's PATH alone, which holds one
 * directory of this test's making; the real `gh` and its configuration are never run or read.
 * The directory's `git-annex` answers a version and its `ssh` answers as an unknown key would
 * without opening a connection, so the run gets as far as the GitHub check and no further.
 */
describe("nemar sandbox when the GitHub CLI is not signed in", () => {
  const script = (dir: string, name: string, body: string): void => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };

  /** A PATH directory holding stand-ins for git-annex and ssh, and for `gh` when `gh` is given. */
  function toolDir(name: string, gh?: string): string {
    const dir = join(scratch, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    script(dir, "git-annex", 'echo "git-annex version: 10.20251029"');
    script(dir, "ssh", 'echo "git@github.com: Permission denied (publickey)." >&2\nexit 255');
    if (gh) script(dir, "gh", gh);
    return dir;
  }

  const expectStoppedAtExit1 = (r: Awaited<ReturnType<typeof run>>): void => {
    const all = `${r.stdout}\n${r.stderr}`;
    expect(r.exitCode).toBe(1);
    expect(all).toContain("gh auth login");
    expect(all).not.toContain(BUG_HINT);
    // It is about the GitHub account: the NEMAR sentence is not said.
    expect(all).not.toContain("Error: Not authenticated");
    // Training did not start: the stand-in saw reads only.
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((q) => !q.startsWith("GET "))).toEqual([]);
  };

  test("gh is installed and signed out: exit 1, its own words, no hint", async () => {
    signIn();
    const gh = [
      'if [ "$1 $2" = "auth token" ]; then echo "gho_not_a_real_token"; exit 0; fi',
      'echo "To get started with GitHub CLI, please run:  gh auth login" >&2',
      "exit 4",
    ].join("\n");
    const r = await run(["sandbox"], { PATH: toolDir("tools-signed-out", gh) });
    expect(`${r.stdout}\n${r.stderr}`).toContain("GitHub CLI not authenticated");
    expectStoppedAtExit1(r);
  });

  test("gh is not installed: exit 1 at the prerequisites, no hint", async () => {
    signIn();
    const r = await run(["sandbox"], { PATH: toolDir("tools-no-gh") });
    expect(`${r.stdout}\n${r.stderr}`).toContain("GitHub authentication not configured");
    expectStoppedAtExit1(r);
  });
});

/**
 * `nemar admin mail` keeps its JSON object under `--json` (the jsonCommands rows above), and
 * without it says the shared check's two lines rather than a one-line wording of its own (#2968).
 */
describe("nemar admin mail signed out", () => {
  test("says the shared check's two lines on standard error and exits 1", async () => {
    const r = await run(["admin", "mail", "list"]);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr.trim()).toBe("Error: Not authenticated\n  Run 'nemar auth login' first");
    expect(requests).toEqual([NOTICES_READ]);
  });

  test("with --json keeps the group's JSON object on standard error and exits 1", async () => {
    const r = await run(["admin", "mail", "list", "--json"]);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("");
    expect(JSON.parse(r.stderr.trim())).toEqual({
      error: "Not authenticated. Run 'nemar auth login' first.",
      code: "not_authenticated",
    });
    expect(requests).toEqual([NOTICES_READ]);
  });
});

/**
 * `nemar auth profile` signed out answers with exit 0, as before; its sentence goes to standard
 * error like every other signed-out stop (#2968).
 */
describe("nemar auth profile", () => {
  test("says nobody is signed in on standard error and keeps exit 0", async () => {
    const r = await run(["auth", "profile"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toContain("Not authenticated");
    expect(r.stdout).not.toContain("nemar auth login");
    expect(r.stderr).toContain("Not authenticated");
    expect(r.stderr).toContain("nemar auth login");
    expect(r.stderr).not.toContain(BUG_HINT);
    expect(requests).toEqual([NOTICES_READ]);
  });
});

/**
 * The `nemar dataset` stops that keep a sentence of their own (a private dataset, an authenticated
 * data host) and write it to standard error (#2968). They need a git-annex repository, built in
 * the scratch directory with git's global and system configuration shut out; its origin is the
 * stand-in or a GitHub address no row contacts (the stop comes first, and every request is
 * recorded). The exit code is 1, as before.
 */
describe.skipIf(!gitAnnexGate("test/not-signed-in-exit.test.ts (dataset rows)"))(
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
      expect(requests).toEqual([NOTICES_READ, PRIVATE_READ]);
    });

    test("dataset clone --host", async () => {
      const out = join(scratch, "host-out");
      const r = await run(
        ["dataset", "clone", DATASET, "--host", standIn(), "-o", out],
        dataHostEnv(),
        scratch,
      );
      expectOwnSentence(r, "Reading from a data host needs your NEMAR API key.");
      expect(requests).toEqual([NOTICES_READ]);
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
      expectOwnSentence(r, `Not authorized to access dataset ${REFUSED}`);
      expect(requests).toEqual([NOTICES_READ, REFUSED_READ]);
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

    test("dataset clone --host when the data host refuses the key", async () => {
      signIn();
      const out = join(scratch, "host-refused-out");
      const r = await run(
        ["dataset", "clone", REFUSED, "--host", standIn(), "-o", out],
        dataHostEnv(),
        scratch,
      );
      expect(r.exitCode).toBe(1);
      expect(r.stdout).not.toContain("did not accept your API key");
      expect(r.stderr).toContain("did not accept your API key");
      // The rest of the same stop goes with it.
      expect(r.stdout).not.toContain(`not found on ${standIn()}`);
      expect(r.stderr).toContain(`Error: Dataset ${REFUSED} not found on ${standIn()}`);
      expect(requests).toContain(REFUSED_LOOKUP);
    });

    test("dataset clone --host when the data host does not answer", async () => {
      signIn();
      const out = join(scratch, "host-unanswered-out");
      const r = await run(
        ["dataset", "clone", "nm099902", "--host", standIn(), "-o", out],
        dataHostEnv(),
        scratch,
      );
      expect(r.exitCode).toBe(1);
      expect(r.stdout).not.toContain("Could not get an answer");
      expect(r.stdout).not.toContain("not found on");
      expect(r.stderr).toContain(`Could not get an answer from ${standIn()} (status 500).`);
      expect(r.stderr).toContain(`Error: Dataset nm099902 not found on ${standIn()}`);
      expect(requests).toContain(UNANSWERED_LOOKUP);
    });
  },
);

/**
 * The client's own refusal: a route that needs a key and none stored throws before anything is
 * sent. Every command today asks the shared check first, so none reaches the shared error report
 * with it; this runs the real client and the real report in a child process, as a command that
 * forgot its check would, and reads both streams. The sentence and its hint go to standard error
 * for `failWith` (exit 1) and `handleCommandError` (exit unchanged, 0); any other error keeps its
 * stream, which the last row proves with a 404.
 */
describe("the client's not-authenticated refusal reaching the shared error report", () => {
  const SCRIPT = `
import ora from "ora";
import { request } from ${JSON.stringify(join(REPO_ROOT, "src", "lib", "api", "client.ts"))};
import { ApiError } from ${JSON.stringify(join(REPO_ROOT, "src", "lib", "api", "errors.ts"))};
import { failWith, handleCommandError } from ${JSON.stringify(join(REPO_ROOT, "src", "lib", "admin-command.ts"))};
const mode = process.argv[2];
let error: unknown = new ApiError(404, "Some other refusal");
if (mode !== "other") {
  try {
    await request("/anything", {}, true);
  } catch (caught) {
    error = caught;
  }
}
const hints = { 401: "Sign in again with nemar auth login", 404: "A hint of its own" };
if (mode === "handle") handleCommandError(error, ora().start(), "x", hints);
else failWith(error, null, "x", hints, { json: false });
`;

  async function report(mode: "fail" | "handle" | "other") {
    const file = join(scratch, "report.ts");
    writeFileSync(file, SCRIPT);
    const proc = spawn({
      cmd: [process.execPath, "run", file, mode],
      cwd: REPO_ROOT,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: join(scratch, "home"),
        NEMAR_CONFIG_DIR: configDir,
        [API_URL_OVERRIDE_ENV]: `http://127.0.0.1:${server.port}`,
        NO_COLOR: "1",
      },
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

  test("failWith writes it to standard error and exits 1", async () => {
    const r = await report("fail");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("Not authenticated. Run 'nemar auth login' first.");
    expect(r.stderr).toContain("Sign in again with nemar auth login");
    expect(requests).toEqual([]);
  });

  test("handleCommandError writes it to standard error and keeps exit 0", async () => {
    const r = await report("handle");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("Not authenticated. Run 'nemar auth login' first.");
    expect(r.stderr).toContain("Sign in again with nemar auth login");
    expect(requests).toEqual([]);
  });

  test("any other error keeps standard output (control)", async () => {
    const r = await report("other");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("Some other refusal");
    expect(r.stdout).toContain("A hint of its own");
  });
});
