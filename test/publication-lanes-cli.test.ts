/**
 * The approval loop of the CLI, unchanged since 0.10.80, against a Worker that copies a publication in lanes
 * (ADR 0195, #3343): it follows the answers to the end, and shows progress that only goes up. The loop and the
 * Worker are the real ones; the queue delivers while the CLI waits (`backend/test/helpers/publishing-world.ts`).
 *
 * CI TIER: unit-pure. Offline.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Server } from "bun";
import "./setup";
import {
  ADMIN_KEY,
  ID,
  type PublishingWorld,
  startPublishingWorld,
  text,
} from "../backend/test/helpers/publishing-world";
import { ApiError } from "../src/lib/api/errors";
import { type PublishProgressInfo, approvePublication } from "../src/lib/api/publish";
import { getConfig, setConfig } from "../src/lib/config";

let w: PublishingWorld;
let api: Server;
const before = {
  url: process.env.TEST_API_URL,
  delay: process.env.NEMAR_APPROVE_RETRY_DELAY_MS,
  key: getConfig("apiKey"),
};
const real = { log: console.log, error: console.error, warn: console.warn };
const restore = (name: string, value: string | undefined) => {
  if (value === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = value;
};

beforeEach(async () => {
  for (const level of ["log", "error", "warn"] as const) console[level] = () => {};
  w = await startPublishingWorld();
  api = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 60, fetch: w.handle });
  process.env.TEST_API_URL = `http://127.0.0.1:${api.port}`;
  process.env.NEMAR_APPROVE_RETRY_DELAY_MS = "0";
  setConfig("apiKey", ADMIN_KEY);
});
afterEach(async () => {
  restore("TEST_API_URL", before.url);
  restore("NEMAR_APPROVE_RETRY_DELAY_MS", before.delay);
  setConfig("apiKey", before.key as string);
  api.stop(true);
  await w.stop();
  Object.assign(console, real);
  expect(w.strangers).toEqual([]);
});

/** Approve as `nemar admin dataset publish approve --resume` does. This GitHub refuses the step after the copying. */
async function approve() {
  const progress: PublishProgressInfo[] = [];
  const retried: string[] = [];
  const error = await approvePublication(
    ID,
    true,
    false,
    true,
    (info) => retried.push(info.error),
    (info) => progress.push(info),
  ).then(
    () => null,
    (err) => err,
  );
  expect(error).toBeInstanceOf(ApiError);
  return { step: (error as ApiError).step, progress, retried };
}

test("the CLI follows a publication in lanes to its end", async () => {
  for (let i = 0; i < 20; i++) w.stageData(text(`file number ${i}`));
  for (let i = 0; i < 6; i++) w.stageData(text("four"), `WORM-s4-m${i}--file${i}.edf`);
  w.limits.lanes.waitMs = 20;
  const running = w.queue.run(() => w.env(), 2);
  const { step, progress } = await approve();
  await running.stop();
  expect(step).toBe("tag_protect");
  expect(w.row()).toEqual({ storage_location: "public", visibility: "public" });

  const shown = progress.flatMap(({ promotion }) => (promotion ? [promotion] : []));
  expect(shown.length).toBeGreaterThan(2);
  const copying = shown.filter(({ pass }) => pass > 0);
  expect(shown.slice(0, shown.length - copying.length).every(({ pass }) => pass === 0)).toBe(true);
  for (const list of [shown.map((p) => p.pass), copying.map((p) => p.done.objects)]) {
    expect(list).toEqual([...list].sort((a, b) => a - b));
  }
  for (const { done, total } of copying) {
    if (total !== null) expect(total.objects).toBe(26);
    expect(done.objects).toBeLessThanOrEqual(26);
  }
});

test("a lane that stopped for good is told once, tried again by the CLI, and the publication ends", async () => {
  const keys = Array.from({ length: 6 }, (_, i) => w.stageData(text(`file number ${i}`)));
  w.limits.lanes.waitMs = 2000;
  // Eight turns of three requests each, and one more. The CLI's next attempt lets the run go on.
  w.s3.inject("CopyObject", {
    status: 403,
    code: "AccessDenied",
    key: `${ID}/objects/${keys[3]}`,
    times: 9,
  });
  const running = w.queue.run(() => w.env(), 2);
  const { step, retried } = await approve();
  await running.stop();
  expect(retried[0]).toContain("copying an object: HTTP 403 AccessDenied");
  expect(retried.filter((said) => said.includes("AccessDenied"))).toHaveLength(1);
  expect(step).toBe("tag_protect");
  expect(w.row()).toEqual({ storage_location: "public", visibility: "public" });
});
