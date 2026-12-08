/**
 * `usernamePathStep`, the API layer's backstop for a username in a request path (#2966): the
 * commands refuse the same names first, so no spawn test can reach this guard.
 *
 * CI TIER: unit-pure.
 */

import { describe, expect, test } from "bun:test";
import { usernamePathStep } from "../src/lib/username-arg";

describe("usernamePathStep", () => {
  for (const bad of ["", ".", ".."]) {
    test(`throws for ${JSON.stringify(bad)}`, () => {
      expect(() => usernamePathStep(bad)).toThrow("Not a username");
    });
  }

  test("a slash stays inside the step", () => {
    expect(usernamePathStep("a/b")).toBe("a%2Fb");
  });

  test("names the backend issues with a leading _ or - pass unchanged", () => {
    expect(usernamePathStep("_x")).toBe("_x");
    expect(usernamePathStep("-x")).toBe("-x");
    expect(usernamePathStep("a.b")).toBe("a.b");
  });
});
