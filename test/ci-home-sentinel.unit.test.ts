/**
 * The unit-pure tier never touches the real ~/.config/nemar (#1349).
 *
 * `scripts/ci/home-sentinel.sh setup` plants an unreadable config.json in `$HOME/.config/nemar`
 * before the shard's tests, and `verify` fails the shard when the directory's mode, its listing,
 * the file's mode or the file's hash changed after them. The directory stays writable on purpose:
 * code that swallows a write error would otherwise leave no trace. The script is run here for real
 * against a temporary HOME (never the developer's), and the shard step is read to check it calls
 * setup before the first `scripts/ci/loopback-only.sh` and runs verify on every exit after it; the
 * step's own sentinel block and EXIT trap are run in bash against the real script.
 *
 * CI TIER: unit-pure. It runs shell scripts in a temp directory and reads the workflow.
 */

import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";
import { parse } from "yaml";

const ROOT = new URL("..", import.meta.url).pathname;
const SCRIPT = join(ROOT, "scripts/ci/home-sentinel.sh");
const PATH = process.env.PATH ?? "/usr/bin:/bin";

const homes: string[] = [];
afterAll(() => {
  for (const home of homes) {
    // The sentinel file is unreadable by design; give the owner its bits back to delete it.
    spawnSync({ cmd: ["chmod", "-R", "u+rwx", home] });
    rmSync(home, { recursive: true, force: true });
  }
});

interface Run {
  code: number;
  out: string;
}

/** A fresh temporary HOME and a state file beside it, never the real ones. */
function freshHome(): { root: string; home: string; state: string; dir: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), "nemar-home-sentinel-"));
  homes.push(root);
  const home = join(root, "home");
  mkdirSync(home);
  const dir = join(home, ".config", "nemar");
  return {
    root,
    home,
    state: join(root, "home-sentinel.state"),
    dir,
    file: join(dir, "config.json"),
  };
}

function run(cmd: string[], env: Record<string, string>, cwd = ROOT): Run {
  const proc = spawnSync({ cmd, cwd, env, stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode ?? -1, out: `${proc.stdout.toString()}${proc.stderr.toString()}` };
}

/** The script with an environment built from nothing but PATH and the temporary HOME. */
function sentinel(cmd: string, home: string, state: string): Run {
  return run(["bash", SCRIPT, cmd, state], { PATH, HOME: home });
}

function planted() {
  const h = freshHome();
  const setup = sentinel("setup", h.home, h.state);
  expect(setup.code, setup.out).toBe(0);
  return h;
}

const modeOf = (path: string) => statSync(path).mode & 0o777;

describe("scripts/ci/home-sentinel.sh", () => {
  test("setup then verify passes, and verify leaves config.json at mode 0000", () => {
    const h = planted();
    expect(modeOf(h.dir)).toBe(0o700);
    expect(modeOf(h.file)).toBe(0);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.out).toContain("is unchanged");
    expect(verify.code).toBe(0);
    expect(modeOf(h.file)).toBe(0);
  });

  test("a read of config.json is refused", () => {
    const h = planted();
    expect(() => readFileSync(h.file)).toThrow(/EACCES/);
    expect(sentinel("verify", h.home, h.state).code).toBe(0);
  });

  test("a new file written into the directory fails verify", () => {
    const h = planted();
    writeFileSync(join(h.dir, "completion-cache.json"), "{}");
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("::error::home-sentinel: the entries of");
    expect(verify.out).toContain("completion-cache.json");
  });

  test("an atomic rename over config.json fails verify", () => {
    const h = planted();
    const tmp = join(h.dir, "config.json.tmp");
    writeFileSync(tmp, '{"apiKey":"written-by-a-test"}\n');
    renameSync(tmp, h.file);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("::error::home-sentinel: the mode of");
  });

  test("the file rewritten and its mode put back fails verify", () => {
    const h = planted();
    chmodSync(h.file, 0o600);
    writeFileSync(h.file, '{"apiKey":"written-by-a-test"}\n');
    chmodSync(h.file, 0o000);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain("was rewritten");
    expect(modeOf(h.file)).toBe(0);
  });

  test("a changed file mode fails verify", () => {
    const h = planted();
    chmodSync(h.file, 0o444);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain(`the mode of ${h.file} changed`);
    expect(verify.out).toContain("now 444");
  });

  test("a changed directory mode fails verify", () => {
    const h = planted();
    chmodSync(h.dir, 0o750);
    const verify = sentinel("verify", h.home, h.state);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain(`the mode of ${h.dir} changed: was 700, now 750`);
  });

  test("a directory it cannot list is reported, not a bare shell error", () => {
    const h = planted();
    chmodSync(h.dir, 0o300);
    const verify = sentinel("verify", h.home, h.state);
    chmodSync(h.dir, 0o700);
    expect(verify.code).toBe(1);
    expect(verify.out).toContain(`::error::home-sentinel: could not list ${h.dir}`);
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

  test.each([
    ["no subcommand", [], { HOME: "/nonexistent" }, "usage: home-sentinel.sh setup|verify"],
    ["an unknown subcommand", ["plant", "/x"], { HOME: "/nonexistent" }, "usage: home-sentinel.sh"],
    ["no HOME", ["setup", "/x"], {}, "HOME is not set"],
    ["an empty HOME", ["verify", "/x"], { HOME: "" }, "HOME is not set"],
    [
      "no state argument and no RUNNER_TEMP",
      ["verify"],
      { HOME: "/nonexistent" },
      "no state file given and RUNNER_TEMP is not set",
    ],
  ] as [string, string[], Record<string, string>, string][])(
    "%s exits 2 with its error",
    (_name, args, env, message) => {
      const r = run(["bash", SCRIPT, ...args], { PATH, ...env });
      expect(r.code).toBe(2);
      expect(r.out).toContain(`::error::home-sentinel: ${message}`);
    },
  );
});

describe("the unit-pure shard step wraps its halves in the sentinel", () => {
  const workflow = parse(readFileSync(join(ROOT, ".github/workflows/test.yml"), "utf8")) as {
    jobs: Record<string, { steps?: { name?: string; run?: string; shell?: string }[] }>;
  };
  const steps = workflow.jobs["unit-pure-shard"]?.steps ?? [];
  const step = steps.find((s) => s.name?.startsWith("Run pure unit tests"));
  const script = step?.run ?? "";
  const lines = script.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
  const at = (re: RegExp) => lines.findIndex((l) => re.test(l));

  const block = (() => {
    const all = script.split("\n");
    const begin = all.findIndex((l) => l.trim() === "# home-sentinel:begin");
    const end = all.findIndex((l) => l.trim() === "# home-sentinel:end");
    return begin >= 0 && end > begin ? all.slice(begin + 1, end).join("\n") : "";
  })();
  const setupAt = lines.findIndex((l) => /^\s*scripts\/ci\/home-sentinel\.sh setup /.test(l));
  /** The step's setup call and the line after it that arms verify, as the step has them. */
  const setupLines = setupAt >= 0 ? lines.slice(setupAt, setupAt + 2).join("\n") : "false";
  const trapLine = lines.find((l) => /^\s*trap .*verify_sentinel.* EXIT$/.test(l))?.trim() ?? "";

  test("the step runs in bash", () => {
    expect(step?.shell).toBe("bash");
    expect(lines[0]?.trim()).toBe("set -euo pipefail");
  });

  test("setup runs, unguarded, before the first loopback-only half", () => {
    const setup = at(/^\s*scripts\/ci\/home-sentinel\.sh setup /);
    expect(lines[setup]?.trim()).toBe('scripts/ci/home-sentinel.sh setup "$sentinel_state"');
    // verify is armed by this flag, not by the state file existing (a lost file must fail).
    expect(lines[setup + 1]?.trim()).toBe("sentinel_planted=1");
    const loopStart = at(/^\s*for half in /);
    const firstHalf = at(/^\s*scripts\/ci\/loopback-only\.sh /);
    expect(setup).toBeGreaterThanOrEqual(0);
    expect(loopStart).toBeGreaterThan(setup);
    expect(firstHalf).toBeGreaterThan(loopStart);
    expect(block).toContain('sentinel_state="$RUNNER_TEMP/home-sentinel.state"');
    // The trap that runs verify is armed before setup, so no exit after setup can skip it.
    expect(lines.indexOf(lines.find((l) => l.trim() === trapLine) ?? "")).toBeLessThan(setup);
  });

  test("verify runs after the loop, and a failing one fails the shard", () => {
    const loopStart = at(/^\s*for half in /);
    const indent = (lines[loopStart] ?? "").match(/^\s*/)?.[0] ?? "";
    const loopEnd = lines.findIndex((l, i) => i > loopStart && l === `${indent}done`);
    const verify = at(/^\s*verify_sentinel \|\| failed=1\s*$/);
    const gate = lines.findIndex((l, i) => i > verify && /if \[ "\$failed" != 0 \]/.test(l));
    expect(loopEnd).toBeGreaterThan(loopStart);
    expect(verify).toBeGreaterThan(loopEnd);
    expect(gate).toBeGreaterThan(verify);
  });

  /**
   * The step's own sentinel block and EXIT trap, run in bash from the repository root with a
   * temporary HOME and RUNNER_TEMP, a `sleep` standing in for the memory sampler, then `body`.
   */
  function stepTail(body: string, tamper = false): Run {
    const h = freshHome();
    const runnerTemp = join(h.root, "runner-temp");
    mkdirSync(runnerTemp);
    const prog = [
      "set -euo pipefail",
      "sleep 30 & sampler=$!",
      block,
      trapLine,
      setupLines,
      tamper ? `echo leaked > "$HOME/.config/nemar/stray.json"` : ":",
      body,
    ].join("\n");
    return run(["bash", "-c", prog], { PATH, HOME: h.home, RUNNER_TEMP: runnerTemp });
  }

  test("the step's block and trap are present", () => {
    expect(block).toContain("verify_sentinel()");
    expect(trapLine).toContain("verify_sentinel || rc=1");
    expect(trapLine).toContain('exit "$rc"');
  });

  test("an early exit after setup still runs verify, which fails the step", () => {
    const r = stepTail("exit 0", true);
    expect(r.code).toBe(1);
    expect(r.out).toContain("::error::home-sentinel: the entries of");
  });

  test("an early failing exit with a changed sentinel still fails and names the change", () => {
    const r = stepTail("exit 3", true);
    expect(r.code).toBe(1);
    expect(r.out).toContain("stray.json");
  });

  test("an early failing exit keeps its own status when the sentinel is unchanged", () => {
    const r = stepTail("exit 3");
    expect(r.code).toBe(3);
    expect(r.out).toContain("is unchanged");
  });

  test("a state file lost after setup fails verify instead of skipping it", () => {
    const r = stepTail(
      'rm "$sentinel_state"\nfailed=0\nverify_sentinel || failed=1\necho "failed=$failed"\nexit 0',
      true,
    );
    expect(r.out).toContain("::error::home-sentinel: state file");
    expect(r.out).toContain("is missing");
    expect(r.out).toContain("failed=1");
  });

  test("verify runs once: the loop's call and the trap do not repeat it", () => {
    const r = stepTail("verify_sentinel || failed=1\nexit 0");
    expect(r.code).toBe(0);
    expect(r.out.match(/is unchanged/g)?.length).toBe(1);
  });

  test("an exit before setup wrote its state runs no verify", () => {
    const h = freshHome();
    const runnerTemp = join(h.root, "runner-temp");
    mkdirSync(runnerTemp);
    const prog = ["set -euo pipefail", "sleep 30 & sampler=$!", block, trapLine, "exit 0"].join(
      "\n",
    );
    const r = run(["bash", "-c", prog], { PATH, HOME: h.home, RUNNER_TEMP: runnerTemp });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("home-sentinel");
  });
});
