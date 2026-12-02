// The limiter's debug-level lines (#1712). The healthy site-caller identity line is
// logged with `console.debug`, which `useRateLimitHarness()` does not spy on (its
// `log`, `warn` and `error` are the lines an operator sees by default). A suite that
// reads that line, or asserts that a request produced no `[rate-limit]` line at any
// level, calls `useRateLimitDebugLog()` once at the top level, next to the harness.
// It registers its own `beforeEach` and `afterEach`; the spy swallows the lines so a
// run stays quiet, and hands back what the current test logged.

import { afterEach, beforeEach, spyOn } from "bun:test";

export interface RateLimitDebugLog {
  /** The calls to `console.debug` in the current test. */
  readonly debug: ReturnType<typeof spyOn>;
}

export function useRateLimitDebugLog(): RateLimitDebugLog {
  let debugSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    debugSpy = spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    debugSpy.mockRestore();
  });

  return {
    get debug() {
      return debugSpy;
    },
  };
}
