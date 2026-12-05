/**
 * The batch acknowledgment tells an administrator that acknowledging an OpenNeuro mirror
 * releases it for publication automatically (ADR 0156): the server's release dispatches the
 * approval of an acknowledged mirror, attributed to the acknowledging administrator. A help text
 * that still said "Nothing is approved" would hide a publication behind an acknowledgment.
 */

import { describe, expect, test } from "bun:test";
import type { Command } from "commander";
import { publishCommand } from "../src/commands/admin-publish";

function helpOf(cmd: Command): string {
  let out = "";
  cmd.configureOutput({
    writeOut: (s) => {
      out += s;
    },
    writeErr: () => {},
  });
  cmd.outputHelp();
  return out;
}

describe("nemar admin dataset publish acknowledge-batch --help", () => {
  test("says an acknowledged mirror is released for publication automatically", () => {
    const ack = publishCommand.commands.find((c) => c.name() === "acknowledge-batch");
    expect(ack).toBeDefined();
    const help = helpOf(ack as Command).replace(/\s+/g, " ");
    expect(help).toContain(
      "an acknowledged OpenNeuro mirror (an on dataset) whose import is complete and whose data check is recorded is RELEASED FOR PUBLICATION AUTOMATICALLY",
    );
    expect(help).not.toContain("Nothing is approved.");
  });
});
