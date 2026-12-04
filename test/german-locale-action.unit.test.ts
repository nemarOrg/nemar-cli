/**
 * The german-locale composite action installs language-pack-de-base in the background with a
 * bounded retry loop (#2771). On a loaded runner a 60-second `timeout` killed the install during a
 * slow mirror download, dpkg was left interrupted, and every retry then failed at once. These tests
 * run the action's own shell in real bash: the `start` phase's retry loop, sliced from the action
 * file, and the whole step with PHASE=wait. Stand-ins sit first on a PATH built from nothing, for
 * the external programs only: `sudo` runs its arguments, `timeout` records its arguments and runs
 * the command, `apt-get` and `dpkg` record their calls, `date` reads a clock the install stand-in
 * advances, and `sleep` counts its calls and returns at once.
 *
 * CI TIER: unit-pure. It reads the action from disk and runs bash on scratch files.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const ACTION = join(import.meta.dir, "..", ".github/actions/german-locale/action.yml");

type Step = { name?: string; run?: string };
const steps = (parse(readFileSync(ACTION, "utf8")) as { runs: { steps: Step[] } }).runs.steps;
const run = steps.find((s) => s.run?.includes("setsid bash -c"))?.run;
if (!run) throw new Error("the action has no step that starts the install with setsid bash -c");
const STEP: string = run;
// The body of `setsid bash -c '...' "$status"`: the loop the background process runs, with the
// status file as $0.
const sliced = /setsid bash -c '\n([\s\S]*?)\n\s*' "\$status"/.exec(STEP)?.[1];
if (!sliced) throw new Error("could not slice the start phase's bash -c body from the action");
const START_LOOP: string = sliced;

const CLOCK_START = 1000;

// The start loop's deadline and the wait phase's bound, read from the action itself.
const DEADLINE = Number(/deadline=\$\(\( \$\(date \+%s\) \+ (\d+) \)\)/.exec(START_LOOP)?.[1]);
const WAIT_BOUND = Number(/for _ in \$\(seq 1 (\d+)\); do/.exec(STEP)?.[1]);
if (!(DEADLINE > 0 && WAIT_BOUND > 0))
  throw new Error("could not read the deadline or the wait bound");
// What the wait bound allows beyond the deadline: the 10-second kill grace and 5-second sleep,
// plus slack.
const WAIT_ALLOWANCE = 60;

const STUBS: Record<string, string> = {
  sudo: `#!/bin/bash\nexec "$@"\n`,
  // Records its whole command line, then drops `-k N` and the limit and runs the rest.
  timeout: `#!/bin/bash
printf 'timeout %s\\n' "$*" >> "$STUB_LOG/calls.log"
[ "$1" = -k ] && shift 2
shift
exec "$@"
`,
  dpkg: `#!/bin/bash\nprintf 'dpkg %s\\n' "$*" >> "$STUB_LOG/calls.log"\n`,
  date: `#!/bin/bash\ncat "$STUB_LOG/clock"\n`,
  // Each install advances the clock by INSTALL_SECONDS, and the first INSTALL_FAILS installs fail
  // with 124, the exit code \`timeout\` gives a killed command.
  "apt-get": `#!/bin/bash
printf 'apt-get %s\\n' "$*" >> "$STUB_LOG/calls.log"
case " $* " in
  *" install "*)
    echo $(( $(cat "$STUB_LOG/clock") + INSTALL_SECONDS )) > "$STUB_LOG/clock"
    n=$(( $(cat "$STUB_LOG/installs" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "$STUB_LOG/installs"
    [ "$n" -le "$INSTALL_FAILS" ] && exit 124
    ;;
esac
exit 0
`,
  sleep: `#!/bin/bash\necho "$*" >> "$STUB_LOG/sleeps"\n`,
};

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function readOr(path: string, fallback: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return fallback;
  }
}

type Sandbox = { dir: string; log: string; env: Record<string, string> };

function sandbox(env: Record<string, string> = {}): Sandbox {
  const dir = mkdtempSync(join(tmpdir(), "german-locale-"));
  created.push(dir);
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  for (const d of [bin, log]) mkdirSync(d, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(log, "clock"), `${CLOCK_START}\n`);
  return { dir, log, env: { PATH: `${bin}:/usr/bin:/bin`, STUB_LOG: log, ...env } };
}

type Result = {
  exitCode: number;
  status: string;
  calls: string[];
  stdout: string;
  stderr: string;
  sleeps: number;
};

function result(box: Sandbox, proc: ReturnType<typeof Bun.spawnSync>, status: string): Result {
  const calls = readOr(join(box.log, "calls.log"), "").trim();
  const sleeps = readOr(join(box.log, "sleeps"), "").trim();
  return {
    exitCode: proc.exitCode ?? -1,
    status: readOr(status, "<missing>").trim(),
    calls: calls ? calls.split("\n") : [],
    stdout: new TextDecoder().decode(proc.stdout),
    stderr: new TextDecoder().decode(proc.stderr),
    sleeps: sleeps ? sleeps.split("\n").length : 0,
  };
}

/** Run the start loop as the action does: the first `installFails` installs fail, each taking `installSeconds`. */
function runStartLoop(installFails: number, installSeconds = 0): Result {
  const box = sandbox({
    INSTALL_FAILS: String(installFails),
    INSTALL_SECONDS: String(installSeconds),
  });
  const status = join(box.dir, "german-locale.status");
  const proc = Bun.spawnSync(["/bin/bash", "-c", START_LOOP, status], {
    env: box.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return result(box, proc, status);
}

/** Run the whole step with PHASE=wait, as GitHub runs a bash step, after writing `status` (or none). */
function runWait(status: string | null): Result {
  const box = sandbox();
  const runnerTemp = join(box.dir, "runner-temp");
  mkdirSync(runnerTemp);
  const statusFile = join(runnerTemp, "german-locale.status");
  if (status !== null) writeFileSync(statusFile, `${status}\n`);
  writeFileSync(join(runnerTemp, "german-locale.log"), "apt log\n");
  const proc = Bun.spawnSync(
    ["/bin/bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", STEP],
    {
      env: { ...box.env, PHASE: "wait", RUNNER_TEMP: runnerTemp },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return result(box, proc, statusFile);
}

const isInstall = (line: string) => line.startsWith("apt-get ") && / install /.test(` ${line} `);
const isUpdate = (line: string) => line.startsWith("apt-get ") && / update /.test(` ${line} `);
const isRecovery = (line: string) => line === "dpkg --configure -a";
const indexes = (calls: string[], pred: (l: string) => boolean) =>
  calls.flatMap((l, i) => (pred(l) ? [i] : []));
const INSTALL = "apt-get -o DPkg::Lock::Timeout=60 install -y language-pack-de-base";
const UPDATE = "apt-get -o DPkg::Lock::Timeout=60 update";

describe("german-locale start phase", () => {
  test("a timed-out first install is recovered with dpkg --configure -a and retried", () => {
    const r = runStartLoop(1);
    expect(r.stderr).toContain("apt attempt 1 failed or timed out");
    expect(r.status).toBe("ok");
    expect(r.exitCode).toBe(0);

    const installs = indexes(r.calls, isInstall);
    const updates = indexes(r.calls, isUpdate);
    const recoveries = indexes(r.calls, isRecovery);
    expect(installs).toHaveLength(2);
    expect(updates).toHaveLength(2);
    // No recovery before attempt 1; exactly one between attempt 1's install and attempt 2's update.
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toBeGreaterThan(installs[0] as number);
    expect(recoveries[0]).toBeLessThan(updates[1] as number);
    expect(r.calls).toContain("timeout -k 10 120 dpkg --configure -a");
  });

  test("the install gets 300 seconds and the update keeps 60, each a hard limit", () => {
    const r = runStartLoop(1);
    expect(r.calls).toContain(`timeout -k 10 300 ${INSTALL}`);
    expect(r.calls).toContain(`timeout -k 10 60 ${UPDATE}`);
    // Every timeout call is hard (-k 10), and no install runs under 60 seconds.
    expect(
      r.calls.filter((l) => l.startsWith("timeout ") && !l.startsWith("timeout -k 10 ")),
    ).toEqual([]);
    expect(
      r.calls.filter((l) => l.startsWith("timeout -k 10 60 ") && l.includes(" install ")),
    ).toEqual([]);
  });

  test("when every install fails, the status reads failed after five attempts", () => {
    const r = runStartLoop(99);
    expect(r.status).toBe("failed");
    expect(indexes(r.calls, isInstall)).toHaveLength(5);
    // A recovery before each of attempts 2 to 5, none before attempt 1.
    expect(indexes(r.calls, isRecovery)).toHaveLength(4);
    expect(isRecovery(r.calls[0] ?? "")).toBe(false);
    // Every attempt gives the install 300 seconds (the stand-in clock does not move, so the
    // deadline never cuts it here).
    expect(r.calls.filter((l) => l.startsWith("timeout ") && l.endsWith(INSTALL))).toEqual(
      Array(5).fill(`timeout -k 10 300 ${INSTALL}`),
    );
    expect(r.stderr).toContain("apt attempt 5 failed or timed out");
  });

  test("the deadline cuts each limit to the time left, then stops the loop with failed", () => {
    // Each failing install takes 200 seconds: attempt 2 starts 200 seconds into the 330-second
    // deadline, with 130 left, and attempt 3 finds none left.
    const r = runStartLoop(99, 200);
    expect(r.status).toBe("failed");
    expect(indexes(r.calls, isInstall)).toHaveLength(2);
    expect(r.calls).toContain(`timeout -k 10 130 ${INSTALL}`);
    expect(r.stderr).toContain("the 330-second deadline passed before apt attempt 3");
    expect(r.stderr).not.toContain("apt attempt 3 failed");
    expect(r.stderr).not.toContain("apt attempt 4");
  });
});

describe("german-locale wait phase", () => {
  test("a failed status fails the step with an error", () => {
    const r = runWait("failed");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("::error::the German locale did not install");
  });

  test("an ok status passes the step", () => {
    const r = runWait("ok");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("German locale installed");
    expect(r.stdout).not.toContain("::error::");
  });

  test("no status fails the step once the 390-second bound runs out", () => {
    const r = runWait(null);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("::error::the German locale did not install");
    expect(r.sleeps).toBe(WAIT_BOUND);
    // 390 stand-in sleeps are 390 process spawns: about 2 seconds.
  }, 30_000);

  test("the start loop's deadline, plus a kill and a sleep, ends inside the wait bound", () => {
    expect(DEADLINE).toBe(330);
    expect(WAIT_BOUND).toBe(390);
    expect(DEADLINE + 10 + 5).toBeLessThan(WAIT_BOUND);
  });

  test("the wait bound is the start deadline plus the 60-second allowance", () => {
    // The job-limit arithmetic in the action's comments budgets the wait bound as the deadline
    // plus 60 seconds (the 10-second kill grace and 5-second sleep, plus slack); a change to one
    // number alone breaks it.
    expect(WAIT_BOUND).toBe(DEADLINE + WAIT_ALLOWANCE);
  });
});
