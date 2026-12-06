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
 * and the sandbox rows exit 0; the `pr-reviews` and `notice` rows stay at 1 because their call
 * sites call `process.exit(1)` themselves); drop `markReportedExit()` there (the hint appears).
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
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import { MOVED_COMMANDS, stubMessage } from "../src/lib/moved-commands";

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

async function run(args: string[]) {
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
  /** Where the sentence goes: standard error under `--json`. */
  stream: "stdout" | "stderr";
  /**
   * `nemar admin notice` checks sign-in with blocks of its own that call `process.exit(1)` and do
   * not mark the exit as reported, so the hint still follows there. Its exit code is right and is
   * asserted; the hint is left unasserted for that row rather than pinned as wanted behavior.
   */
  hintNotChecked?: true;
}

/** At least one command per group. */
const SIGNED_OUT: readonly Row[] = [
  { args: ["admin", "users"], stream: "stdout" },
  { args: ["admin", "users", "show", "nobody"], stream: "stdout" },
  { args: ["admin", "dataset", "ci", "check", DATASET], stream: "stdout" },
  { args: ["admin", "dataset", "unpublish", DATASET, "--yes"], stream: "stdout" },
  { args: ["admin", "rework", "revert", DATASET, "--list"], stream: "stdout" },
  { args: ["admin", "pr-reviews", "list"], stream: "stdout" },
  { args: ["admin", "pr-reviews", "list", "--json"], stream: "stderr" },
  { args: ["admin", "notice", "list"], stream: "stderr", hintNotChecked: true },
  { args: ["sandbox"], stream: "stdout" },
  { args: ["sandbox", "status"], stream: "stdout" },
  { args: ["sandbox", "reset", "--yes"], stream: "stdout" },
];

describe("nobody is signed in", () => {
  for (const { args, stream, hintNotChecked } of SIGNED_OUT) {
    test(`nemar ${args.join(" ")} says so, exits 1 and sends nothing`, async () => {
      const r = await run(args);
      expect(r.exitCode).toBe(1);
      expect(r[stream]).toContain("Not authenticated");
      expect(`${r.stdout}\n${r.stderr}`).toContain("nemar auth login");
      if (!hintNotChecked) expect(`${r.stdout}\n${r.stderr}`).not.toContain(BUG_HINT);
      // Under --json, standard output stays empty so a parser never reads half a sentence.
      if (args.includes("--json")) expect(r.stdout).toBe("");
      // Exactly the notices read: it proves the child reached the stand-in, and nothing else did.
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
