/**
 * Where the switch that stores new deposits under `prepublish/` is set: nowhere (ADR 0194, #3321).
 *
 * `PREPUBLISH_DEPOSITS_ENABLED` is in no table of `backend/wrangler-sccn.toml`. A deposit stored there
 * cannot be published until promotion is released and has passed its test on Amazon, so only the owner
 * adds the line, in a reviewed change that edits this test.
 *
 * The test reads the real file and walks every table of the parsed document. It covers the file and
 * nothing else: a Worker secret of the same name also takes effect and does not show in it.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { newDepositLocation } from "../src/services/prepublish";

type VarsBlock = Record<string, unknown>;

const NAME = "PREPUBLISH_DEPOSITS_ENABLED";
const config = Bun.TOML.parse(
  readFileSync(join(import.meta.dir, "../wrangler-sccn.toml"), "utf-8"),
) as { vars?: VarsBlock; env?: Record<string, { vars?: VarsBlock }> };

/** The dotted path of every key called NAME, anywhere in the parsed document. */
function pathsOfName(node: unknown, path = ""): string[] {
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const here = path === "" ? key : `${path}.${key}`;
    return [...(key === NAME ? [here] : []), ...pathsOfName(value, here)];
  });
}

describe("backend/wrangler-sccn.toml and the prepublish switch", () => {
  test("the vars blocks it checks exist, and the walk sees the name wherever it is", () => {
    expect(config.vars?.ENVIRONMENT).toBe("production");
    expect(config.env?.dev?.vars?.ENVIRONMENT).toBe("development");
    expect(pathsOfName({ a: { b: [{ [NAME]: "1" }] }, [NAME]: "1" })).toEqual([
      `a.b.0.${NAME}`,
      NAME,
    ]);
  });

  test("the switch is set in no table of the file", () => {
    expect(pathsOfName(config)).toEqual([]);
  });
});

test.each([undefined, "", "0", "true", "yes", "on", "01", "1 ", " 1", "2"])(
  "%p is off: a new deposit is stored at its public root",
  (value) => {
    expect(newDepositLocation({ PREPUBLISH_DEPOSITS_ENABLED: value })).toBe("public");
  },
);

test('exactly "1" is on', () => {
  expect(newDepositLocation({ PREPUBLISH_DEPOSITS_ENABLED: "1" })).toBe("prepublish");
});
