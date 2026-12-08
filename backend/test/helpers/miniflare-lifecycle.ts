/**
 * One Miniflare instance per test file that survives a test abandoned at its timeout (#2434).
 *
 * Measured with bun 1.4.5 (the pull request of #2434 has the numbers): when a test times out, bun
 * prints `killed 1 dangling process` and signals EVERY child process still alive, which includes the
 * `workerd` that Miniflare spawned in the file's `beforeAll`. With nothing in flight workerd is gone at
 * once and every later request fails `ECONNREFUSED`; with a D1 request in flight it lives until that
 * request ends and the next one fails `ECONNRESET` seconds later. Either way the instance is dead for
 * the rest of the file, which is how one slow test in `compute-ledger-race.test.ts` failed the 18 tests
 * after it in the 0.10.69 deploy gate.
 *
 * Before each test the instance gets a binding probe followed by an unbounded synchronous proxy read.
 * The CI job timeout caps a hang in that read, and the guard child has a 45-second timeout.
 * A warm R2 list can succeed with stale reply IDs. The guard reproduced this state by deliberately
 * withholding one reply. The natural trigger remains unverified (#2434).
 * When either probe fails, the dead instance is disposed, a new one is started, and the caller's
 * own setup (migrations, seed) runs on it again, with one line logged that names the file and the
 * reason. The test that timed out still fails; only the tests after it are spared. Nothing is skipped
 * or retried, and no test body runs twice.
 *
 * Anything a file captured from the old instance (a bucket, a D1 binding) is dead after a replacement:
 * read it from `current` in the test or in a `beforeEach` registered after this helper's.
 */

import { afterAll, beforeAll, beforeEach } from "bun:test";
import { relative } from "node:path";
import type { Miniflare } from "miniflare";

/**
 * The budget for starting an instance and running its setup. Measured on a 14-core laptop at a load
 * average of 58 to 65, with two heavy backend suites (compute-derivatives, zarr-source-check) running
 * beside it: a Miniflare with one D1 and all 167 migrations took at most 1,349 ms over five runs (957
 * to 1,701 ms idle). Four times the slowest under load is 5,396 ms, rounded up to a multiple of five
 * seconds.
 */
export const MINIFLARE_START_BUDGET_MS = 10_000;

/** The budget of a hook or test that applies migrations or a seed, the work a replacement instance repeats. */
export const MINIFLARE_RESET_BUDGET_MS = MINIFLARE_START_BUDGET_MS;

/**
 * How long a live instance may take to answer the probe. A warm `SELECT 1` or a one-key list answers in
 * milliseconds; a workerd that bun has signalled while a request was in flight never answers, and its
 * connection is reset only when that request ends (measured at 2.7 to 4.9 s), so the probe gives up first.
 */
export const MINIFLARE_PROBE_BUDGET_MS = 2_000;

/** How long disposing an instance may take before it is left behind (a dead one disposes at once). */
export const MINIFLARE_DISPOSE_BUDGET_MS = 5_000;

/**
 * What a hook gets beyond the budgets it races, so the helper's own bound fires first and says what
 * did not answer, instead of bun's hook timeout firing at the same instant and saying only "timed out".
 */
export const MINIFLARE_HOOK_MARGIN_MS = 1_000;

/**
 * The budget of a `beforeEach` that may replace an instance: the timed portions of the probe,
 * disposal and start, plus the hook margin. The synchronous read can block the hook timer.
 */
export const MINIFLARE_RECOVERY_BUDGET_MS =
  MINIFLARE_PROBE_BUDGET_MS +
  MINIFLARE_DISPOSE_BUDGET_MS +
  MINIFLARE_START_BUDGET_MS +
  MINIFLARE_HOOK_MARGIN_MS;

/** What a caller's start returns: the instance and whatever its setup made on it. */
export interface MiniflareInstance {
  mf: Miniflare;
}

export interface MiniflareSpec<S extends MiniflareInstance> {
  /** The file the logged line names; the running test file when omitted. */
  file?: string;
  /**
   * Start an instance and run the caller's setup on it (migrations, seed). It is called again, as is,
   * for a replacement, and must dispose what it started when its setup throws.
   */
  start(): Promise<S>;
  /** One request that a live instance answers, such as `SELECT 1` ({@link selectOne}). */
  probe(instance: S): Promise<unknown>;
}

/** `SELECT 1` on a D1 binding: the probe for an instance that has one. */
export async function selectOne(d1: {
  prepare(sql: string): { first(): Promise<unknown> };
}): Promise<void> {
  await d1.prepare("SELECT 1").first();
}

/**
 * Build an instance with `create`, wait until it is ready and run `setup` on it, for a keeper's start.
 * When `setup` throws, the instance is disposed before the error goes on, so no workerd outlives a
 * failed start. Write `create` as an arrow function inside the keeper call: the guard expects a
 * `new Miniflare(` there.
 */
export async function startMiniflare<T extends object = object>(
  create: () => Miniflare,
  setup?: (mf: Miniflare) => Promise<T>,
): Promise<{ mf: Miniflare } & T> {
  const mf = create();
  try {
    await mf.ready;
    const extra = setup ? await setup(mf) : ({} as T);
    return { mf, ...extra };
  } catch (err) {
    await mf.dispose().catch(() => {});
    throw err;
  }
}

/** The file name a log line shows: the test file relative to the working directory. */
function fileName(spec: { file?: string }): string {
  return relative(process.cwd(), spec.file ?? Bun.main) || (spec.file ?? Bun.main);
}

/** `work`, or a rejection once `ms` have passed; a late rejection of `work` is swallowed. */
async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  work.catch(() => {});
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The reason either probe failed, or null when both succeed. */
async function probeFailure<S extends MiniflareInstance>(
  spec: MiniflareSpec<S>,
  instance: S,
): Promise<string | null> {
  try {
    const worker = await within(
      spec.probe(instance).then(() => instance.mf.getWorker()),
      MINIFLARE_PROBE_BUDGET_MS,
      "the probe",
    );
    // Miniflare's proxy treats an undefined descriptor as a cache miss, so this read forces a
    // synchronous round trip every time. A normal property read on a worker can instead invoke RPC.
    // This runs after the binding probe answers. Miniflare uses Atomics.wait() without a timeout,
    // blocking the thread and its timers. The CI job timeout caps a hang, and the regression
    // guard runs in a child with a 45-second timeout.
    Object.getOwnPropertyDescriptor(worker, "__nemarMiniflareHealthProbe");
    return null;
  } catch (err) {
    return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }
}

/**
 * Start an instance within the start budget. A start that answers after the budget is disposed when it
 * does, so a late workerd is not left running beside the next attempt.
 */
async function startWithin<S extends MiniflareInstance>(spec: MiniflareSpec<S>): Promise<S> {
  const started = spec.start();
  try {
    return await within(started, MINIFLARE_START_BUDGET_MS, "starting Miniflare and its setup");
  } catch (err) {
    started.then(
      (late) => late.mf.dispose().catch(() => {}),
      () => {},
    );
    throw err;
  }
}

/** Dispose an instance, giving up (and saying so) after the budget rather than hanging a hook. */
async function disposeWithin(mf: Miniflare, file: string): Promise<void> {
  try {
    await within(mf.dispose(), MINIFLARE_DISPOSE_BUDGET_MS, "disposing Miniflare");
  } catch (err) {
    console.warn(`[miniflare-lifecycle] ${file}: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * One instance and the means to replace it. `ensureAlive` is what a file's `beforeEach` (or a harness's
 * `reset`) calls; it returns true when it replaced the instance.
 */
export class MiniflareKeeper<S extends MiniflareInstance> {
  #current: S | undefined;
  readonly #spec: MiniflareSpec<S>;

  private constructor(spec: MiniflareSpec<S>) {
    this.#spec = spec;
  }

  /**
   * Start the first instance and run its setup, bounded only by the caller's `beforeAll` (a harness
   * whose start retries infrastructure gives it far more than the start budget).
   */
  static async start<S extends MiniflareInstance>(
    spec: MiniflareSpec<S>,
  ): Promise<MiniflareKeeper<S>> {
    const keeper = new MiniflareKeeper(spec);
    keeper.#current = await spec.start();
    return keeper;
  }

  /** The live instance; after a replacement, the new one. */
  get current(): S {
    if (!this.#current) throw new Error("the Miniflare instance was disposed");
    return this.#current;
  }

  /**
   * Probe the instance; when it does not answer, dispose it, start a new one and run the setup again.
   * The timed waits are budgeted by `MINIFLARE_RECOVERY_BUDGET_MS`. The synchronous proxy read
   * can block the hook beyond that budget.
   */
  async ensureAlive(): Promise<boolean> {
    const dead = this.#current;
    const reason = dead
      ? await probeFailure(this.#spec, dead)
      : "there was none: the last start failed";
    if (reason === null) return false;
    const file = fileName(this.#spec);
    console.warn(
      `[miniflare-lifecycle] ${file}: the Miniflare instance did not answer its probe (${reason}); it was replaced and its setup ran again`,
    );
    this.#current = undefined;
    if (dead) await disposeWithin(dead.mf, file);
    this.#current = await startWithin(this.#spec);
    return true;
  }

  async dispose(): Promise<void> {
    const instance = this.#current;
    this.#current = undefined;
    if (instance) await disposeWithin(instance.mf, fileName(this.#spec));
  }
}

/**
 * Keep one instance for the calling file: started in `beforeAll` within its own budget, probed (and
 * replaced when dead) in `beforeEach`, disposed in `afterAll`. Call it at the top level of the file
 * before any hook that uses the instance, so its hooks run first; read the instance from `current`.
 */
export function keepMiniflareForFile<S extends MiniflareInstance>(
  spec: MiniflareSpec<S>,
): { readonly current: S } {
  let keeper: MiniflareKeeper<S> | undefined;
  const file = spec.file ?? Bun.main;
  const bound: MiniflareSpec<S> = { ...spec, file };
  beforeAll(async () => {
    keeper = await MiniflareKeeper.start(bound);
  }, MINIFLARE_START_BUDGET_MS + MINIFLARE_HOOK_MARGIN_MS);
  beforeEach(async () => {
    await keeper?.ensureAlive();
  }, MINIFLARE_RECOVERY_BUDGET_MS);
  afterAll(async () => {
    await keeper?.dispose();
  }, MINIFLARE_DISPOSE_BUDGET_MS + MINIFLARE_HOOK_MARGIN_MS);
  return {
    get current(): S {
      if (!keeper)
        throw new Error(`no Miniflare instance for ${fileName(bound)}: did its beforeAll run?`);
      return keeper.current;
    },
  };
}
