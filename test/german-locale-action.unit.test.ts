/**
 * The german-locale composite action installs language-pack-de-base in the background with a
 * bounded retry loop (#2771). On a loaded runner a 60-second `timeout` killed the install while it
 * generated the de_* locales, dpkg was left interrupted, and every retry then failed at once. These
 * tests run the `start` phase's own retry loop, sliced from the action file, in real bash, with
 * stand-ins first on a PATH built from nothing for the external programs only: `sudo` runs its
 * arguments, `timeout` records its limit and runs the rest, `apt-get` and `dpkg` record their
 * calls, and `sleep` returns at once.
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
// The body of `setsid bash -c '...' "$status"`: the loop the background process runs, with the
// status file as $0.
const sliced = /setsid bash -c '\n([\s\S]*?)\n\s*' "\$status"/.exec(run)?.[1];
if (!sliced) throw new Error("could not slice the start phase's bash -c body from the action");
const START_LOOP: string = sliced;

const STUBS: Record<string, string> = {
  sudo: `#!/bin/bash\nexec "$@"\n`,
  timeout: `#!/bin/bash\nprintf 'timeout %s\\n' "$*" >> "$STUB_LOG/calls.log"\nshift\nexec "$@"\n`,
  dpkg: `#!/bin/bash\nprintf 'dpkg %s\\n' "$*" >> "$STUB_LOG/calls.log"\n`,
  // Fails the first INSTALL_FAILS installs with 124, the exit code `timeout` gives a killed command.
  "apt-get": `#!/bin/bash
printf 'apt-get %s\\n' "$*" >> "$STUB_LOG/calls.log"
case " $* " in
  *" install "*)
    n=$(( $(cat "$STUB_LOG/installs" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "$STUB_LOG/installs"
    [ "$n" -le "$INSTALL_FAILS" ] && exit 124
    ;;
esac
exit 0
`,
  sleep: "#!/bin/bash\nexit 0\n",
};

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

type Result = { exitCode: number; status: string; calls: string[]; stderr: string };

/** Run the start loop as the action does, with the first `installFails` installs failing. */
function runStartLoop(installFails: number): Result {
  const dir = mkdtempSync(join(tmpdir(), "german-locale-"));
  created.push(dir);
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  for (const d of [bin, log]) mkdirSync(d, { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  const status = join(dir, "german-locale.status");
  const proc = Bun.spawnSync(["/bin/bash", "-c", START_LOOP, status], {
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      STUB_LOG: log,
      INSTALL_FAILS: String(installFails),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  let statusText = "";
  try {
    statusText = readFileSync(status, "utf8").trim();
  } catch {
    statusText = "<missing>";
  }
  let calls: string[] = [];
  try {
    calls = readFileSync(join(log, "calls.log"), "utf8").trim().split("\n");
  } catch {
    calls = [];
  }
  return {
    exitCode: proc.exitCode,
    status: statusText,
    calls,
    stderr: new TextDecoder().decode(proc.stderr),
  };
}

const isInstall = (line: string) => line.startsWith("apt-get ") && / install /.test(` ${line} `);
const isUpdate = (line: string) => line.startsWith("apt-get ") && / update /.test(` ${line} `);
const isRecovery = (line: string) => line === "dpkg --configure -a";
const indexes = (calls: string[], pred: (l: string) => boolean) =>
  calls.flatMap((l, i) => (pred(l) ? [i] : []));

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
    expect(r.calls).toContain("timeout 120 dpkg --configure -a");
  });

  test("the install gets 300 seconds and the update keeps 60", () => {
    const r = runStartLoop(1);
    expect(r.calls).toContain(
      "timeout 300 apt-get -o DPkg::Lock::Timeout=60 install -y language-pack-de-base",
    );
    expect(r.calls).toContain("timeout 60 apt-get -o DPkg::Lock::Timeout=60 update");
    expect(r.calls.filter((l) => l.startsWith("timeout 60 ") && l.includes(" install "))).toEqual(
      [],
    );
  });

  test("when every install fails, the status reads failed after five attempts", () => {
    const r = runStartLoop(99);
    expect(r.status).toBe("failed");
    expect(indexes(r.calls, isInstall)).toHaveLength(5);
    // A recovery before each of attempts 2 to 5, none before attempt 1.
    expect(indexes(r.calls, isRecovery)).toHaveLength(4);
    expect(isRecovery(r.calls[0] ?? "")).toBe(false);
    expect(r.calls).toContain(
      "timeout 600 apt-get -o DPkg::Lock::Timeout=60 install -y language-pack-de-base",
    );
    expect(r.stderr).toContain("apt attempt 5 failed or timed out");
  });
});
