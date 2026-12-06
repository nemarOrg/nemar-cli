/**
 * The api Worker itself (`src/index.ts`, with its D1 guard, its heartbeat wrapper and its real
 * `scheduled` handler), with one addition: before a tick it points the GitHub address at the test's
 * loopback stand-in, through the same `NEMAR_GITHUB_API_URL` override the Bun tests set.
 *
 * heartbeat-check-workerd.test.ts bundles this file and runs it in workerd through Miniflare, next
 * to the D1 simulator, because workerd's `fetch` refuses options that Bun's accepts
 * (`redirect: "error"` is a TypeError there), so only workerd shows what the deployed check does.
 */

import worker from "../../src/index";
import type { Bindings } from "../../src/types/bindings";

export default {
  ...worker,
  scheduled(event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) {
    (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = (
      env as Bindings & { GITHUB_API_STAND_IN: string }
    ).GITHUB_API_STAND_IN;
    return worker.scheduled(event, env, ctx);
  },
};
