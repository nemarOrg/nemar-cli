/**
 * `nemar sandbox` exits 1 when a training step fails (#2919). Before, every step after the
 * GitHub check printed its failure and the command exited 0, so a script could not tell a
 * finished training from one that stopped.
 *
 * Driven through the real entry point against the recording Bun.serve stand-in of
 * `test/helpers/isolated-cli.ts`. The child's PATH is one directory of this test's making plus
 * Bun's own: its `git-annex` answers a version, its `ssh` answers as an unknown key would without
 * opening a connection, and its `gh` answers as a signed-in GitHub CLI, so the real `gh`, `ssh`
 * and their configuration are never run or read and nothing leaves this machine. Each run stops
 * before any step that would need git.
 *
 * CI TIER: unit-pure. Hermetic: the CLI is spawned with an environment built from nothing.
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
import { dirname, join } from "node:path";
import {
  type IsolatedCli,
  type RecordedRequest,
  startIsolatedCli,
  stripAnsi,
} from "./helpers/isolated-cli";

// The run that gets a dataset back waits 10 s for IAM propagation before it reads the URL.
setDefaultTimeout(60_000);

let createAnswer: () => Response;
function answer(req: RecordedRequest): Response {
  if (req.method === "POST" && req.path === "/datasets") return createAnswer();
  return Response.json({ error: "not stood in" }, { status: 500 });
}

let cli: IsolatedCli;
let tools: string;
beforeAll(() => {
  cli = startIsolatedCli(answer);
  tools = mkdtempSync(join(tmpdir(), "nemar-sandbox-exit-tools-"));
  const script = (name: string, body: string) => {
    writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(tools, name), 0o755);
  };
  mkdirSync(tools, { recursive: true });
  script("git-annex", 'echo "git-annex version: 10.20251029"');
  script("ssh", 'echo "git@github.com: Permission denied (publickey)." >&2\nexit 255');
  script(
    "gh",
    [
      'if [ "$1 $2" = "auth token" ]; then echo "gho_not_a_real_token"; exit 0; fi',
      'if [ "$1 $2" = "api user" ]; then echo "root"; exit 0; fi',
      'echo "gh stand-in: $*" >&2',
      "exit 1",
    ].join("\n"),
  );
});
afterAll(() => {
  cli.stop();
  rmSync(tools, { recursive: true, force: true });
});
beforeEach(() => cli.reset());

async function sandbox() {
  const r = await cli.runRaw(["sandbox"], { PATH: `${tools}:${dirname(process.execPath)}` });
  return { ...r, stdout: stripAnsi(r.stdout), stderr: stripAnsi(r.stderr) };
}

describe("nemar sandbox when a step fails", () => {
  test("the dataset cannot be created: exit 1, the server's words, nothing after it", async () => {
    createAnswer = () =>
      Response.json({ error: "create refused by the stand-in" }, { status: 500 });
    const r = await sandbox();
    const all = `${r.stdout}\n${r.stderr}`;
    expect(all).toContain("Failed to create sandbox dataset");
    expect(all).toContain("create refused by the stand-in");
    expect(r.exitCode).toBe(1);
    expect(all).not.toContain("Sandbox training complete");
    expect(cli.requests.filter((q) => q.method !== "GET").map((q) => q.path)).toEqual([
      "/datasets",
    ]);
  });

  test("the server names no GitHub repository: exit 1 and nothing after it", async () => {
    createAnswer = () =>
      Response.json({
        message: "created",
        resumed: false,
        dataset: {
          id: "1",
          dataset_id: "xx099901",
          name: "Sandbox Training Dataset",
          description: null,
          github_repo: "",
          github_url: "not-a-github-url",
          ssh_url: "",
          s3_prefix: "xx099901",
        },
        s3_config: { bucket: "b", region: "us-east-2", public_url: "http://127.0.0.1:1" },
      });
    const r = await sandbox();
    const all = `${r.stdout}\n${r.stderr}`;
    expect(all).toContain("Invalid GitHub repository URL from backend");
    expect(r.exitCode).toBe(1);
    expect(cli.requests.filter((q) => q.method !== "GET").map((q) => q.path)).toEqual([
      "/datasets",
    ]);
  });
});
