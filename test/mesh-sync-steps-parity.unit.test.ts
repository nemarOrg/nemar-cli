/**
 * `nemar admin mesh sync` decides from a step's name whether to stop and how to exit, and it keeps
 * those names itself, because the CLI types a step as a plain string. This test ties them to the
 * Worker's own list, so a step added to the sync cannot leave the CLI looping on it or ending on
 * it by accident, and a step the CLI names cannot outlive its removal from the Worker.
 *
 * CI TIER: unit-pure. It reads two modules' exported constants and runs nothing else.
 */

import { describe, expect, test } from "bun:test";
import { MESH_SYNC_STEPS } from "../backend/src/services/mesh/sync";
import { CONTINUING_STEPS, ENDING_STEPS, SUCCESS_STEPS } from "../src/commands/admin-mesh";

const backend = new Set<string>(MESH_SYNC_STEPS);

describe("the CLI's sync step sets match the Worker's steps", () => {
  test("every Worker step either ends the sync or continues it, never both", () => {
    for (const step of MESH_SYNC_STEPS) {
      const ending = ENDING_STEPS.has(step);
      const continuing = CONTINUING_STEPS.has(step);
      expect({ step, classified: ending !== continuing }).toEqual({ step, classified: true });
    }
  });

  test("the CLI names no step the Worker lacks", () => {
    for (const set of [ENDING_STEPS, CONTINUING_STEPS, SUCCESS_STEPS]) {
      expect([...set].filter((s) => !backend.has(s))).toEqual([]);
    }
  });

  test("a step that exits 0 is one that ends the sync", () => {
    expect([...SUCCESS_STEPS].filter((s) => !ENDING_STEPS.has(s))).toEqual([]);
  });
});
