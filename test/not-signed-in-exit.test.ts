/**
 * A command that stops because nobody is signed in exits 1 (#2669).
 *
 * `nemar admin ...` and `nemar sandbox ...` used to print "Not authenticated" and exit 0, so a
 * script could not tell "did nothing" from "done". Each row below runs the real entry point
 * (`bun run src/index.ts ...`) with an environment built from nothing and an empty configuration
 * directory, against a `Bun.serve` stand-in that records every request. What is asserted is what
 * a shell sees: exit 1, the sentence, no bug-report hint (the sentence already says what to do),
 * and no request other than the notices read every command starts with.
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
 * and every other row exit 0, since no call site sets an exit code of its own); drop `markReportedExit()` there (the hint appears).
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

setDefaultTimeout(60_000);

const REPO_ROOT = join(import.meta.dir, "..");
const CLI_ENTRY = join(REPO_ROOT, "src", "index.ts");

/** The generic nudge the exit hook prints on a non-zero exit nobody marked as reported. */
const BUG_HINT = "Run again with --debug";
const NOTICES_READ = "GET /notices";
/** An id from the reserved fixture band that no dataset holds; no row sends it anywhere. */
const DATASET = "nm099900";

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

async function run(args: string[], over: Record<string, string> = {}) {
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
    cwd: REPO_ROOT,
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

interface Row {
  args: string[];
  /** Where the sentence goes: standard error under `--json`, and for `admin docs`. */
  stream: "stdout" | "stderr";
}

/**
 * At least one command per group. The last block is the commands that say the sentence in words
 * of their own: they exit 1 and print no hint too.
 */
const SIGNED_OUT: readonly Row[] = [
  { args: ["admin", "users"], stream: "stdout" },
  { args: ["admin", "users", "show", "nobody"], stream: "stdout" },
  { args: ["admin", "dataset", "ci", "check", DATASET], stream: "stdout" },
  { args: ["admin", "dataset", "unpublish", DATASET, "--yes"], stream: "stdout" },
  { args: ["admin", "rework", "revert", DATASET, "--list"], stream: "stdout" },
  { args: ["admin", "pr-reviews", "list"], stream: "stdout" },
  { args: ["admin", "pr-reviews", "list", "--json"], stream: "stderr" },
  { args: ["admin", "pr-reviews", "show", DATASET, "1", "--json"], stream: "stderr" },
  { args: ["admin", "notice", "list"], stream: "stdout" },
  { args: ["admin", "notice", "set", "--message", "x"], stream: "stdout" },
  { args: ["admin", "notice", "clear", "1", "--yes"], stream: "stdout" },
  { args: ["admin", "users", "email-preferences", "show"], stream: "stdout" },
  { args: ["admin", "users", "email-preferences", "update", "--news", "true"], stream: "stdout" },
  { args: ["admin", "fleet", "drift"], stream: "stdout" },
  { args: ["admin", "fleet", "drift", "--json"], stream: "stderr" },
  { args: ["admin", "fleet", "enforce", DATASET], stream: "stdout" },
  { args: ["admin", "fleet", "revalidate", DATASET], stream: "stdout" },
  { args: ["admin", "notify", "--status", "1"], stream: "stdout" },
  { args: ["admin", "notify", "--status", "1", "--json"], stream: "stderr" },
  { args: ["auth", "setup-ssh"], stream: "stdout" },
  { args: ["sandbox"], stream: "stdout" },
  { args: ["sandbox", "status"], stream: "stdout" },
  { args: ["sandbox", "reset", "--yes"], stream: "stdout" },
  // Words of their own, exit 1, no hint.
  { args: ["admin", "docs", "admin/operations/systems-inventory"], stream: "stderr" },
  { args: ["admin", "import", "held"], stream: "stdout" },
  { args: ["admin", "import", "held", "--json"], stream: "stderr" },
  { args: ["admin", "import", "metrics", "--json"], stream: "stderr" },
  { args: ["admin", "repull", "upstream-status", "--json"], stream: "stderr" },
  { args: ["dataset", "list", "--mine"], stream: "stdout" },
  { args: ["dataset", "collaborators", DATASET], stream: "stdout" },
  { args: ["auth", "keys", "list"], stream: "stdout" },
  { args: ["auth", "keys", "create", "laptop"], stream: "stdout" },
  { args: ["auth", "keys", "revoke", "current"], stream: "stdout" },
  {
    args: ["auth", "request-upload-access", "--why", "A reason of twenty characters or more"],
    stream: "stdout",
  },
  { args: ["auth", "profile", "set-email", "nobody@example.invalid"], stream: "stdout" },
];

describe("nobody is signed in", () => {
  for (const { args, stream } of SIGNED_OUT) {
    test(`nemar ${args.join(" ")} says so, exits 1 and sends nothing`, async () => {
      const r = await run(args);
      expect(r.exitCode).toBe(1);
      expect(r[stream]).toContain("Not authenticated");
      expect(`${r.stdout}\n${r.stderr}`).toContain("nemar auth login");
      expect(`${r.stdout}\n${r.stderr}`).not.toContain(BUG_HINT);
      // Under --json, standard output stays empty so a parser never reads half a sentence.
      if (args.includes("--json")) expect(r.stdout).toBe("");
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

  /** A stored account with a dummy key; the stand-in answers its status read with a 500. */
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
