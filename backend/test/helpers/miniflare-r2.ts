// The named R2 buckets of one Miniflare instance, for a file whose tests read and write them.
// Each bucket is read from the instance the lifecycle helper currently holds, so a replacement
// instance is used by the tests after it.

import { Miniflare } from "miniflare";
import { keepMiniflareForFile, startMiniflare } from "./miniflare-lifecycle";

/**
 * The R2 binding Miniflare hands out. Named from Miniflare rather than the Workers global, so a test is
 * type-checked under the root configuration (Bun types) as well as the backend's.
 */
export type MiniflareR2 = Awaited<ReturnType<Miniflare["getR2Bucket"]>>;

/**
 * The file's Miniflare R2 with the named buckets, kept by `keepMiniflareForFile`. Read a bucket with
 * `get` in a `beforeEach` or in the test, never once in `beforeAll`. A replacement instance has every
 * bucket empty, which each test starts from anyway. It throws, before it registers any hook, when it is
 * given no names: the probe checks the first bucket, so with none a dead instance would go unprobed.
 */
export function r2ForFile(...names: string[]): { get(name: string): MiniflareR2 } {
  if (names.length === 0) {
    throw new Error("r2ForFile needs at least one bucket name; with none, nothing is probed");
  }
  const kept = keepMiniflareForFile({
    start: () =>
      startMiniflare(
        () => new Miniflare({ modules: true, script: "export default {}", r2Buckets: names }),
        async (mf) => {
          const buckets = new Map<string, MiniflareR2>();
          for (const name of names) buckets.set(name, await mf.getR2Bucket(name));
          return { buckets };
        },
      ),
    probe: async ({ buckets }) => {
      await [...buckets.values()][0]?.list({ limit: 1 });
    },
  });
  return {
    get(name: string): MiniflareR2 {
      const bucket = kept.current.buckets.get(name);
      if (!bucket) throw new Error(`no R2 bucket ${name} in this file's Miniflare`);
      return bucket;
    },
  };
}
