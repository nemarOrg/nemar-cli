import { afterEach, test as bunTest } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const ABANDONED = Symbol("Bun already ended this attempt");
const CLEANUP_TIMEOUT_MS = 2_000;

// This shell starts in its own session (detached: true). Keep it alive while the command
// runs so SIGTERM, including Bun's dangling-process cleanup, ends the whole owned group.
// Preserve stdin for a background command and pass every arg without shell interpolation.
const OWN_COMMAND = `
  trap 'kill -s KILL -- "-$$"' TERM
  exec 3<&0
  "$@" <&3 3<&- &
  wait "$!"
`;

interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function resultValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

interface CommandOptions {
  cwd: string;
  configDir?: string;
  input?: string;
}

interface Attempt {
  dir: string;
  closed: boolean;
  commands: Map<Bun.Subprocess, Promise<unknown>>;
  body?: Promise<void>;
}

type Register = (name: string, body: () => Promise<void>, timeout?: number) => void;

/** One owner per Bun invocation of the test body, including each built-in retry. */
export function createCliAttemptHarness(prepareCleanup?: (dir: string) => void) {
  // Resolve the parent cache before giving commands an attempt-local HOME.
  const platform = process.platform;
  const denoDir =
    process.env.DENO_DIR ||
    (platform === "darwin"
      ? join(homedir(), "Library", "Caches", "deno")
      : platform === "win32"
        ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "deno")
        : join(homedir(), ".cache", "deno"));

  const scope = new AsyncLocalStorage<Attempt>();
  let active: Attempt | undefined;

  // Bun can end an async test without stopping its continuation. The closed guard
  // depends on Bun running this hook before run() observes the killed command's exit.
  afterEach(async () => {
    const attempt = active;
    if (!attempt) return;

    active = undefined;
    attempt.closed = true;
    const commands = [...attempt.commands];
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      for (const [proc] of commands) {
        proc.kill("SIGTERM");
        // The detached supervisor's PID names our group even if the supervisor died.
        if (proc.pid > 1) {
          try {
            process.kill(-proc.pid, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        }
      }
      await Promise.race([
        Promise.allSettled([attempt.body, ...commands.map(([, result]) => result)]),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => {
            reject(new Error(`CLI test attempt did not settle within ${CLEANUP_TIMEOUT_MS} ms`));
          }, CLEANUP_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(deadline);
      prepareCleanup?.(attempt.dir);
      rmSync(attempt.dir, { recursive: true, force: true });
    }
  });

  function register(
    test: typeof bunTest,
    name: string,
    body: () => Promise<void>,
    timeout?: number,
  ) {
    test(
      name,
      (done) => {
        const attempt: Attempt = {
          dir: mkdtempSync(join(tmpdir(), "nemar-cli-attempt-")),
          closed: false,
          commands: new Map(),
        };
        active = attempt;
        writeFileSync(
          join(attempt.dir, "gitconfig"),
          "[user]\n\tname = NEMAR Test\n\temail = test@nemar.test\n",
        );
        attempt.body = scope.run(attempt, body);
        // A returned promise can settle after Bun has started the retry, and
        // Bun can count that fulfillment or rejection against the new attempt.
        // Only the current attempt may report through Bun's callback.
        void attempt.body.then(
          () => {
            if (!attempt.closed) done();
          },
          (error) => {
            if (!attempt.closed) done(error);
          },
        );
      },
      timeout,
    );
  }

  const test: Register = (name, body, timeout) => register(bunTest.serial, name, body, timeout);
  const skipIf =
    (skip: boolean): Register =>
    (name, body, timeout) =>
      register(skip ? bunTest.skip : bunTest.serial, name, body, timeout);

  function currentAttempt(): Attempt {
    const attempt = scope.getStore();
    if (!attempt) throw new Error("CLI command must belong to a test attempt");
    if (attempt.closed) throw ABANDONED;
    return attempt;
  }

  async function run(cmd: string[], options: CommandOptions): Promise<CommandResult> {
    const attempt = currentAttempt();
    const { cwd, configDir = join(attempt.dir, "config"), input } = options;
    mkdirSync(configDir, { recursive: true });
    const proc = Bun.spawn({
      cmd: ["/bin/sh", "-c", OWN_COMMAND, "test-command", ...cmd],
      cwd,
      detached: true,
      env: {
        PATH: process.env.PATH,
        HOME: attempt.dir,
        GIT_CONFIG_GLOBAL: join(attempt.dir, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
        TMPDIR: process.env.TMPDIR,
        DENO_DIR: denoDir,
        TEST_API_URL: process.env.TEST_API_URL,
        NEMAR_CONFIG_DIR: configDir,
        NEMAR_NO_BROWSER: "1",
        NEMAR_NO_UPDATE_CHECK: "1",
      },
      stdin: input ? "pipe" : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = new Response(proc.stdout).text();
    const stderr = new Response(proc.stderr).text();
    const exited = proc.exited;
    const drained = Promise.allSettled([stdout, stderr, exited] as const);
    attempt.commands.set(proc, drained);
    if (input) {
      proc.stdin?.write(input);
      proc.stdin?.end();
    }
    const [out, err, exit] = await drained;
    attempt.commands.delete(proc);

    // A killed CLI can close its pipes and publish an exit code after Bun
    // abandoned the body. Keep that result away from the old assertions.
    if (attempt.closed) throw ABANDONED;
    return { stdout: resultValue(out), stderr: resultValue(err), exitCode: resultValue(exit) };
  }

  return { test: Object.assign(test, { skipIf }), run, directory: () => currentAttempt().dir };
}
