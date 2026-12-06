/**
 * A Worker entry whose scheduled handler runs only the daily heartbeat check, wrapped as the api
 * Worker wraps it: `heartbeatHandlers` around the tick, `beat("heartbeat-check", ...)` around the job.
 *
 * heartbeat-check-workerd.test.ts bundles this file and runs it in workerd through Miniflare, next
 * to the D1 simulator, because workerd's `fetch` refuses options that Bun's accepts
 * (`redirect: "error"` is a TypeError there), so only workerd shows what the deployed check does.
 * `GITHUB_API_STAND_IN` is the loopback address of the test's GitHub stand-in.
 */

import { beat, errorDetail, heartbeatHandlers } from "../../src/services/heartbeat";
import { runHeartbeatCheckCron } from "../../src/services/heartbeat-check";
import type { Bindings } from "../../src/types/bindings";

/** What the last tick's check came to: its report line, or the failure line the Worker logs. */
let last: { line: string } | { failure: string } | null = null;

export default heartbeatHandlers({
  async scheduled(event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) {
    (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = (
      env as Bindings & { GITHUB_API_STAND_IN: string }
    ).GITHUB_API_STAND_IN;
    ctx.waitUntil(
      beat("heartbeat-check", () => runHeartbeatCheckCron(env, new Date(event.scheduledTime)))
        .then((result) => {
          last = result && typeof result !== "symbol" ? { line: result.line } : null;
        })
        .catch((err) => {
          last = { failure: errorDetail(err) };
        }),
    );
  },
  fetch() {
    return Response.json(last);
  },
  // The wrapper's handler type names all three; this Worker receives neither.
  async queue() {},
  async email() {},
});
