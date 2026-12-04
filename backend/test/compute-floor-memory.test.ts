/**
 * The memory a `nemar-floor` job on the Zarr input is granted, sized from its dataset's serving index (ADR 0163):
 * the rule at its boundaries, pure arithmetic over real index shapes. The dispatch, the claim and the dry run
 * that carry the figure are `compute-runner-queue.test.ts`'s and `test/admin-compute-pipeline-cli.test.ts`'s.
 *
 * The expected figures are worked by hand from nemar-process's rule (`nemar_floor/parallel.py`):
 * `R = ceil(1.25 * (256 + 88 * channels * samples / 2^20))`, `M = 256 + W * R`, `W = min(8, cores * 100 // 31,
 * recordings)`, then rounded up to 512 and held between 2048 and 16384.
 *
 * CI TIER: unit-pure.
 */

import { describe, expect, test } from "bun:test";
import { findRecipe } from "../../shared/compute-recipes";
import {
  FLOOR_LARGEST_CHANNEL_SAMPLES,
  FLOOR_MEMORY_MAX_MB,
  FLOOR_MEMORY_MIN_MB,
  FLOOR_PARENT_MIB,
  type FloorStoreSize,
  floorMemoryMb,
  floorStoreSizes,
  floorWorkerMib,
  recipeMemory,
} from "../src/services/compute-floor-memory";

const REGISTRY = 16384;
const sizes = (n: number, channels: number, samples: number): FloorStoreSize[] =>
  Array.from({ length: n }, () => ({ channels, samples }));

/** An hour of 64 channels at 250 Hz. */
const HOUR_64 = { channels: 64, samples: 900_000 };

describe("one worker's peak, as nemar-process computes it", () => {
  test("the figures nemar-process's docs state: 6,363 MiB for an hour of 64 channels at 250 Hz, 320 for nothing", () => {
    expect(floorWorkerMib(HOUR_64.channels * HOUR_64.samples)).toBe(6363);
    expect(floorWorkerMib(0)).toBe(320);
    // 64 by 75,000: 1.25 * (256 + 88 * 4,800,000 / 2^20) = 823.5, rounded up.
    expect(floorWorkerMib(64 * 75_000)).toBe(824);
  });

  test("the ceiling holds one worker of the largest store the input reads, so no sized job is granted less than one recording needs", () => {
    expect(FLOOR_LARGEST_CHANNEL_SAMPLES).toBe(89_478_485);
    const one = FLOOR_PARENT_MIB + floorWorkerMib(FLOOR_LARGEST_CHANNEL_SAMPLES);
    expect(one).toBe(9963);
    expect(one).toBeLessThanOrEqual(FLOOR_MEMORY_MAX_MB);
    // That store alone: 9,963 rounded up to 10,240, granted as it is.
    expect(
      floorMemoryMb([{ channels: 1, samples: FLOOR_LARGEST_CHANNEL_SAMPLES }], 4, REGISTRY),
    ).toEqual({
      basis: "sized",
      memoryMb: 10240,
      width: 1,
      workerMib: 9707,
    });
  });
});

describe("the grant at its boundaries (MUTATION: each named line of floorMemoryMb)", () => {
  test("a small dataset gets the floor: one recording of 32 channels by 75,000 samples needs 828 MiB by the rule, granted 2048 (MUTATION: drop the floor)", () => {
    expect(floorMemoryMb(sizes(1, 32, 75_000), 4, REGISTRY)).toEqual({
      basis: "sized",
      memoryMb: FLOOR_MEMORY_MIN_MB,
      width: 1,
      workerMib: 572,
    });
    expect(FLOOR_MEMORY_MIN_MB).toBe(2048);
  });

  test("the width is the recording count when that is the least bound: three recordings at 824 MiB are 2728, rounded up to 3072 (MUTATION: drop the count from the width)", () => {
    expect(floorMemoryMb(sizes(3, 64, 75_000), 4, REGISTRY)).toEqual({
      basis: "sized",
      memoryMb: 3072,
      width: 3,
      workerMib: 824,
    });
  });

  test("the width is at most 8, the job's read budget: twenty recordings at 824 MiB are 256 + 8 * 824 = 6848, rounded up to 7168 (MUTATION: drop the 8)", () => {
    expect(floorMemoryMb(sizes(20, 64, 75_000), 4, REGISTRY)).toEqual({
      basis: "sized",
      memoryMb: 7168,
      width: 8,
      workerMib: 824,
    });
  });

  test("the width is what the cores keep busy, cores * 100 // 31: 1 core is 3 wide, 2 cores 6 (MUTATION: drop the cores bound)", () => {
    expect(floorMemoryMb(sizes(20, 64, 75_000), 1, REGISTRY)).toMatchObject({
      width: 3,
      memoryMb: 3072,
    });
    expect(floorMemoryMb(sizes(20, 64, 75_000), 2, REGISTRY)).toMatchObject({
      width: 6,
      // 256 + 6 * 824 = 5200, rounded up to 5632
      memoryMb: 5632,
    });
  });

  test("the largest recording sizes the worker, whatever the order (MUTATION: size by the first store)", () => {
    const mixed: FloorStoreSize[] = [
      { channels: 32, samples: 75_000 },
      HOUR_64,
      { channels: 8, samples: 1000 },
    ];
    // 256 + 3 * 6363 = 19345: over the ceiling.
    expect(floorMemoryMb(mixed, 4, REGISTRY)).toMatchObject({ workerMib: 6363, width: 3 });
    expect(floorMemoryMb([...mixed].reverse(), 4, REGISTRY)).toMatchObject({ workerMib: 6363 });
  });

  test("long recordings are held at the ceiling, and the job fits its own width under it: twenty hours of 64 channels need 51,160 MiB, granted 16384 (MUTATION: drop the ceiling)", () => {
    expect(floorMemoryMb(sizes(20, HOUR_64.channels, HOUR_64.samples), 4, REGISTRY)).toEqual({
      basis: "sized",
      memoryMb: FLOOR_MEMORY_MAX_MB,
      width: 8,
      workerMib: 6363,
    });
    // nemar-process then runs (16384 - 256) // 6363 = 2 at once, as the docs' example says.
    expect(Math.floor((FLOOR_MEMORY_MAX_MB - FLOOR_PARENT_MIB) / 6363)).toBe(2);
  });

  test("a store above the input's limit sizes nothing but still counts as a recording; when every store is above it, the floor (MUTATION: size every store)", () => {
    const huge = { channels: 1000, samples: 100_000_000 };
    expect(floorMemoryMb([huge, { channels: 64, samples: 75_000 }], 4, REGISTRY)).toEqual({
      basis: "sized",
      // 256 + 2 * 824 = 1904
      memoryMb: 2048,
      width: 2,
      workerMib: 824,
    });
    expect(floorMemoryMb([huge, huge], 4, REGISTRY)).toEqual({
      basis: "sized",
      memoryMb: FLOOR_MEMORY_MIN_MB,
      width: 2,
      workerMib: null,
    });
  });
});

describe("the fallback to the registry's figure (MUTATION: size from the stores that are known)", () => {
  test("a store whose size the index does not state gives the registry's figure, as does no list of stores or an empty one", () => {
    expect(floorMemoryMb([...sizes(3, 64, 75_000), null], 4, REGISTRY)).toEqual({
      basis: "registry",
      memoryMb: REGISTRY,
    });
    expect(floorMemoryMb(null, 4, REGISTRY)).toEqual({ basis: "registry", memoryMb: REGISTRY });
    expect(floorMemoryMb([], 4, REGISTRY)).toEqual({ basis: "registry", memoryMb: REGISTRY });
  });
});

describe("the stores read from a serving index, as the job's Zarr input reads them", () => {
  const group = (over: Record<string, unknown> = {}) => ({
    name: "eeg_250hz",
    modality: "EEG",
    rate: 250,
    n_channels: 64,
    n_samples: 75_000,
    ...over,
  });
  const store = (groups: unknown[]) => ({ path: "a.set", zarr: "a.zarr", groups });

  test("every store with an EEG group, by its one EEG group; a store with none is not a recording; the modality's case is ignored (MUTATION: count every store)", () => {
    const index = {
      stores: [
        store([group()]),
        store([group({ modality: "MEG", n_channels: 300 })]),
        store([
          group({ modality: "eeg", n_channels: 32 }),
          group({ modality: "ECG", n_channels: 1 }),
        ]),
      ],
    };
    expect(floorStoreSizes(index)).toEqual([
      { channels: 64, samples: 75_000 },
      { channels: 32, samples: 75_000 },
    ]);
  });

  test("two EEG groups, or a count that is absent, null, negative or not whole, is a store whose size is not known", () => {
    expect(floorStoreSizes({ stores: [store([group(), group({ name: "eeg_500hz" })])] })).toEqual([
      null,
    ]);
    for (const bad of [undefined, null, -1, 1.5, "64"]) {
      expect(floorStoreSizes({ stores: [store([group({ n_samples: bad })])] })).toEqual([null]);
      expect(floorStoreSizes({ stores: [store([group({ n_channels: bad })])] })).toEqual([null]);
    }
  });

  test("an index with no list of stores is null; one whose stores list no groups has no recordings", () => {
    expect(floorStoreSizes({ source_commit: "x", store_count: 3 })).toBeNull();
    expect(floorStoreSizes(null)).toBeNull();
    expect(floorStoreSizes({ stores: {} })).toBeNull();
    expect(floorStoreSizes({ stores: [{ path: "a.set" }, 7] })).toEqual([]);
  });
});

describe("which recipes are sized (MUTATION: size every recipe, or every input)", () => {
  const floor = findRecipe("nemar-floor");
  const ica = findRecipe("nemar-ica");
  if (floor === null || ica === null) throw new Error("the registry lost a recipe");
  const stores = sizes(3, 64, 75_000);

  test("nemar-floor on the Zarr input is sized from its stores, with the registry's cores and its memory as the fallback", () => {
    expect(floor.cores).toBe(4);
    expect(floor.memoryMb).toBe(REGISTRY);
    expect(recipeMemory(floor, "zarr", stores)).toEqual({ basis: "sized", memoryMb: 3072 });
    expect(recipeMemory(floor, "zarr", null)).toEqual({ basis: "registry", memoryMb: REGISTRY });
    expect(recipeMemory(floor, "zarr", undefined)).toEqual({
      basis: "registry",
      memoryMb: REGISTRY,
    });
  });

  test("nemar-floor on the archive input and nemar-ica on either keep the registry's figure", () => {
    expect(recipeMemory(floor, "bids", stores)).toEqual({ basis: "registry", memoryMb: REGISTRY });
    expect(recipeMemory(ica, "zarr", stores)).toEqual({
      basis: "registry",
      memoryMb: ica.memoryMb,
    });
    expect(recipeMemory(ica, "bids", stores)).toEqual({
      basis: "registry",
      memoryMb: ica.memoryMb,
    });
  });
});
