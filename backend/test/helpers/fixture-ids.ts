/**
 * Dataset ids for tests, from a counter and never from chance (#2424).
 *
 * Two random ids once collided (`UNIQUE constraint failed: datasets.dataset_id`), because a random draw
 * only makes a collision unlikely. The guarantee the tests rely on is that no two ids drawn for one
 * file's database are equal. Root and backend tests can run in ONE Bun process, so as a precaution
 * this module-level counter is process-wide: shared by every test file in the process, and by every
 * prefix, so no two calls in a process return the same number.
 *
 * The counter starts in the middle of the allocatable range and stops below the reserved fixture band
 * (the top 100 ids of each allocating prefix, whose floor is `ABSENT_DATASET_ID`, which tests rely on
 * never resolving). It throws rather than wrap or step into that band.
 */

import { RESERVED_FIXTURE_FLOOR, formatDatasetId } from "../../src/services/datasetId";

export type TestDatasetIdPrefix = "nm" | "xx" | "on";

/** The first number the process-wide counter hands out. */
export const FIRST_TEST_DATASET_NUMBER = 50_001;

/**
 * A counter starting at `first`. Exported so a test can prove the reserved-band guard without
 * exhausting the process-wide counter that other test files in the same process draw from.
 */
export function createTestDatasetIdCounter(
  first: number = FIRST_TEST_DATASET_NUMBER,
): (prefix?: TestDatasetIdPrefix) => string {
  if (!Number.isInteger(first) || first < 1 || first >= RESERVED_FIXTURE_FLOOR) {
    throw new Error(
      `test dataset id counter: the first number must be a whole number from 1 to ${RESERVED_FIXTURE_FLOOR - 1}, got ${first}`,
    );
  }
  let next = first;
  return (prefix = "nm") => {
    if (next >= RESERVED_FIXTURE_FLOOR) {
      throw new Error(
        `test dataset id counter exhausted: ${formatDatasetId(prefix, next)} is in the reserved fixture band ` +
          `(${formatDatasetId(prefix, RESERVED_FIXTURE_FLOOR)} and above), which no test helper may hand out`,
      );
    }
    return formatDatasetId(prefix, next++);
  };
}

/** The next unused test dataset id in this process, `<prefix><6 digits>`. */
export const nextTestDatasetId = createTestDatasetIdCounter();
