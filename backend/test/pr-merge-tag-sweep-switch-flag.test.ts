/** CI TIER: unit-pure. Reads and parses the checked-in Worker configuration. */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const SWITCH = "PR_MERGE_TAG_SWEEP_DISPATCH_ENABLED";
const config = Bun.TOML.parse(
  readFileSync(new URL("../wrangler-sccn.toml", import.meta.url), "utf8"),
);

/** Walk normal tables and arrays of tables so a misplaced switch fails too. */
function switchPaths(node: unknown, prefix: string[] = []): string[] {
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const path = [...prefix, key];
    return key === SWITCH ? [path.join(".")] : switchPaths(value, path);
  });
}

test("the switch guard traverses vars, nested tables and arrays of tables", () => {
  expect(
    switchPaths({
      vars: { [SWITCH]: "1" },
      env: { dev: { vars: { [SWITCH]: "0" } } },
      queues: { producers: [{ [SWITCH]: "1" }] },
    }),
  ).toEqual([`vars.${SWITCH}`, `env.dev.vars.${SWITCH}`, `queues.producers.0.${SWITCH}`]);
});

test("the owner switch appears in no table of wrangler-sccn.toml", () => {
  expect(switchPaths(config)).toEqual([]);
});
