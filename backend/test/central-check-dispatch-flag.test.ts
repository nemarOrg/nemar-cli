import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { centralCheckDispatchOn } from "../src/services/central-check-dispatch";

const SWITCH = "CENTRAL_CHECK_DISPATCH";

function switchLocations(value: unknown, path: string[] = []): Array<[string, unknown]> {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const next = [...path, key];
    return key === SWITCH ? [[next.join("."), child]] : switchLocations(child, next);
  });
}

test("only production declares the owner's switch, which ships off", () => {
  const config = Bun.TOML.parse(
    readFileSync(new URL("../wrangler-sccn.toml", import.meta.url), "utf8"),
  );
  expect(switchLocations(config)).toEqual([["vars.CENTRAL_CHECK_DISPATCH", "0"]]);
});

test("the config walk finds a planted switch under an environment", () => {
  const config = Bun.TOML.parse('[env.preview.vars]\nCENTRAL_CHECK_DISPATCH = "1"');
  expect(switchLocations(config)).toEqual([["env.preview.vars.CENTRAL_CHECK_DISPATCH", "1"]]);
});

test("the Worker enables central checks only for exact string 1", () => {
  expect(centralCheckDispatchOn({ CENTRAL_CHECK_DISPATCH: "1" })).toBe(true);
  for (const value of [undefined, "", "0", "true", " 1", "1 "]) {
    expect(centralCheckDispatchOn({ CENTRAL_CHECK_DISPATCH: value })).toBe(false);
  }
  expect(centralCheckDispatchOn({ CENTRAL_CHECK_DISPATCH: "1" }, "nm099999")).toBe(false);
});
