/**
 * The unit-pure tier never touches the real ~/.config/nemar (#1349).
 *
 * `scripts/ci/home-sentinel.sh setup` plants an unreadable config.json in a read-only
 * `$HOME/.config/nemar` before the shard's tests, and `verify` fails the shard when the listing, a
 * mode or the file's hash changed after them. The script is run here for real against a temporary
 * HOME (never the developer's), and the shard step is read to check it calls setup before the
 * first `scripts/ci/loopback-only.sh` and verify after the loop.
 *
 * CI TIER: unit-pure. It runs a shell script in a temp directory and reads the workflow.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";
import { parse } from "yaml";

const ROOT = new URL("..", import.meta.url).pathname;
const SCRIPT = join(ROOT, "scripts/ci/home-sentinel.sh");

const homes: string[] = [];
afterAll(() => {
  for (const home of homes) {
    // The sentinel is read-only and unreadable by design; give the owner its bits back to delete it.
    spawnSync({ cmd: ["chmod", "-R", "u+rwx", home] });
    rmSync(home, { recursive: true, force: true });
  }
});

interface Run {
  code: number;
  out: string;
}

/** A fresh temporary HOME and a state file beside it, never the real ones. */
function freshHome(): { home: string; state: string; dir: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), "nemar-home-sentinel-"));
  homes.push(root);
  const home = join(root, "home");
  mkdirSync(home);
  const dir = join(home, ".config", "nemar");
  return { home, state: join(root, "home-sentinel.state"), dir, file: join(dir, "config.json") };
}

/** The script with an environment built from nothing but PATH and the temporary HOME. */
function sentinel(cmd: string, home: string, state: string): Run {
  const proc = spawnSync({
    cmd: ["bash", SCRIPT, cmd, state],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: proc.exitCode ?? -1, out: `${proc.stdout.toString()}${proc.stderr.toString()}` };
}

function planted() {
  const h = freshHome();
  const setup = sentinel("setup", h.home, h.state);
  expect(setup.code, setup.out).toBe(0);
  return h;
}

describe("scripts/ci/home-sentinel.sh", () => {
  test("setup then verify passes when nothing touched the sentinel", () => {
    const h = planted();
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.out).toContain("is unchanged");
    expect(verify.code).toBe(0);
  });

  test("the sentinel refuses a write into the directory and a read of the file", () => {
    const h = planted();
    expect(() => writeFileSync(join(h.dir, "config.json.backup"), "x")).toThrow(/EACCES/);
    expect(() => readFileSync(h.file)).toThrow(/EACCES/);
    expect(sentinel("verify", h.home, h.state).code).toBe(0);
  });

  test("a file added to the directory fails verify", () => {
    const h = planted();
    chmodSync(h.dir, 0o700);
    writeFileSync(join(h.dir, "config.json.backup"), "{}");
    chmodSync(h.dir, 0o500);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("::error::home-sentinel: the entries of");
    expect(verify.out).toContain("config.json.backup");
  });

  test("the file rewritten and its mode put back fails verify", () => {
    const h = planted();
    chmodSync(h.file, 0o600);
    writeFileSync(h.file, '{"apiKey":"written-by-a-test"}\n');
    chmodSync(h.file, 0o000);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("was rewritten");
  });

  test("a changed mode fails verify", () => {
    const h = planted();
    chmodSync(h.file, 0o444);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("the mode of");
    expect(verify.out).toContain("now 444");
  });

  test("setup refuses a directory that already exists", () => {
    const h = freshHome();
    mkdirSync(h.dir, { recursive: true });
    writeFileSync(h.file, '{"apiKey":"a-developer-key"}\n');
    const setup = sentinel("setup", h.home, h.state);
    expect(setup.code).toBe(2);
    expect(setup.out).toContain("already exists");
    expect(readFileSync(h.file, "utf8")).toBe('{"apiKey":"a-developer-key"}\n');
  });

  test("verify without a state file fails rather than passing", () => {
    const h = planted();
    const verify = sentinel("verify", h.home, `${h.state}.missing`);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("is missing");
  });
});

describe("the unit-pure shard step wraps its halves in the sentinel", () => {
  const workflow = parse(readFileSync(join(ROOT, ".github/workflows/test.yml"), "utf8")) as {
    jobs: Record<string, { steps?: { name?: string; run?: string }[] }>;
  };
  const steps = workflow.jobs["unit-pure-shard"]?.steps ?? [];
  const run = steps.find((s) => s.name?.startsWith("Run pure unit tests"))?.run ?? "";
  const lines = run.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
  const at = (re: RegExp) => lines.findIndex((l) => re.test(l));

  test("setup runs before the first loopback-only half and verify after the loop", () => {
    const setup = at(/^\s*scripts\/ci\/home-sentinel\.sh setup /);
    const loopStart = at(/^\s*for half in /);
    const firstHalf = at(/^\s*scripts\/ci\/loopback-only\.sh /);
    const verify = at(/^\s*scripts\/ci\/home-sentinel\.sh verify /);
    // The loop's own `done`: the first line at the loop's indentation after it.
    const indent = (lines[loopStart] ?? "").match(/^\s*/)?.[0] ?? "";
    const loopEnd = lines.findIndex((l, i) => i > loopStart && l === `${indent}done`);
    expect(setup).toBeGreaterThanOrEqual(0);
    expect(loopStart).toBeGreaterThan(setup);
    expect(firstHalf).toBeGreaterThan(loopStart);
    expect(loopEnd).toBeGreaterThan(firstHalf);
    expect(verify).toBeGreaterThan(loopEnd);
  });

  test("a failing verify fails the shard", () => {
    const verifyLine = lines.find((l) => /home-sentinel\.sh verify /.test(l)) ?? "";
    expect(verifyLine).toMatch(/\|\|\s*failed=1\s*$/);
    const verify = lines.indexOf(verifyLine);
    const gate = lines.findIndex((l, i) => i > verify && /if \[ "\$failed" != 0 \]/.test(l));
    expect(gate).toBeGreaterThan(verify);
  });

  test("setup and verify share one state file", () => {
    const state = (cmd: string) =>
      lines
        .find((l) => l.includes(`home-sentinel.sh ${cmd} `))
        ?.split(`${cmd} `)[1]
        ?.split(" ")[0];
    expect(state("setup")).toBe('"$RUNNER_TEMP/home-sentinel.state"');
    expect(state("verify")).toBe(state("setup"));
  });
});
