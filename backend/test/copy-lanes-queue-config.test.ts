/**
 * The queue blocks of the copy lanes in `wrangler-sccn.toml` (ADR 0195, #3343), which nothing else reads before a
 * deploy: production and staging have queues of their own, and a message has an invocation to itself.
 *
 * CI TIER: unit-pure.
 */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SUBREQUESTS_PER_INVOCATION } from "../src/lib/invocation-budget";
import { LANE_LIMITS } from "../src/services/copy-lanes";
import { LEASE_SECONDS } from "../src/services/copy-lanes-record";

interface Queues {
  producers: Array<{ binding: string; queue: string }>;
  consumers: Array<Record<string, unknown> & { queue: string }>;
}

test("production and staging each have the producer, the consumer and a dead-letter queue", () => {
  const config = Bun.TOML.parse(
    readFileSync(join(import.meta.dir, "../wrangler-sccn.toml"), "utf8"),
  ) as { queues: Queues; env: { dev: { queues: Queues } } };
  for (const [queues, queue] of [
    [config.queues, "nemar-copy-lanes"],
    [config.env.dev.queues, "nemar-copy-lanes-dev"],
  ] as Array<[Queues, string]>) {
    expect(queues.producers.filter((p) => p.binding === "COPY_LANES")).toEqual([
      { binding: "COPY_LANES", queue },
    ]);
    expect(queues.consumers.filter((c) => c.queue.includes("copy-lanes"))).toEqual([
      {
        queue,
        max_batch_size: 1,
        max_concurrency: 32,
        max_retries: 20,
        dead_letter_queue: `${queue}-dlq`,
      },
    ]);
  }
});

test("a turn fits its invocation, and a call says that it is alive several times in a lease", () => {
  expect(LANE_LIMITS.turnRequests).toBeLessThan(SUBREQUESTS_PER_INVOCATION / 2);
  expect(LANE_LIMITS.beatMs * 3).toBeLessThan(LEASE_SECONDS * 1000);
});
