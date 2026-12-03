/**
 * `nemar admin import openneuro` no longer takes `--screen-wait-minutes` (ADR 0152): finalize does
 * not wait for the identifier screen, so the option would be accepted and do nothing. Commander
 * refuses it as an unknown option instead.
 */

import { describe, expect, test } from "bun:test";
import type { Command } from "commander";
import { adminCommand } from "../src/commands/admin";

/** The command that imports from OpenNeuro: the one carrying `--normalize-max-gb`. */
function importCommand(root: Command): Command | undefined {
  if (root.options.some((o) => o.long === "--normalize-max-gb")) return root;
  for (const c of root.commands) {
    const found = importCommand(c);
    if (found) return found;
  }
  return undefined;
}

describe("nemar admin import openneuro", () => {
  test("has no --screen-wait-minutes option", () => {
    const cmd = importCommand(adminCommand);
    expect(cmd).toBeDefined();
    const longs = (cmd as Command).options.map((o) => o.long);
    expect(longs).toContain("--normalize-max-gb");
    expect(longs).not.toContain("--screen-wait-minutes");
  });
});
