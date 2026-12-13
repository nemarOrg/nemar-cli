/**
 * CI TIER: unit-pure. Reads tracked local fixtures and scans their bytes offline.
 *
 * The guard can only see behavior exercised by the committed fixtures.
 */

import { beforeAll, test } from "bun:test";
import {
  GOLDEN_PATH,
  type ReaderGoldenEntry,
  readerFindingsGolden,
} from "../scripts/dev/reader-findings-golden";
import { READERS, type ReaderId } from "../shared/identifier-readers";

const REGENERATE = "regenerate the golden with scripts/dev/reader-findings-golden.ts --write";
let golden: Partial<Record<ReaderId, ReaderGoldenEntry>>;
let current: Awaited<ReturnType<typeof readerFindingsGolden>>;

beforeAll(async () => {
  golden = await Bun.file(GOLDEN_PATH).json();
  current = await readerFindingsGolden();
});

for (const { id } of READERS) {
  test(`reader ${id}: fixture findings match the recorded version`, () => {
    const actual = current.get(id);
    if (!actual?.files.length) throw new Error(`reader ${id}: fixture corpus is empty`);
    const expected = golden[id];
    if (!expected) throw new Error(`reader ${id}: missing golden entry; ${REGENERATE}`);
    if (actual.version !== expected.version) {
      throw new Error(`reader ${id}: version changed; ${REGENERATE}`);
    }
    if (actual.digest !== expected.digest) {
      throw new Error(`reader ${id}: findings changed without a version bump`);
    }
  });
}
