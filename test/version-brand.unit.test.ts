/**
 * The dataset version has two typed forms at the shared contract: the tag (`v1.2.3`) and the
 * bare version (`1.2.3`), each produced only by its constructor in `shared/contract/version.ts`.
 * These tests pin the constructors' runtime behavior and the brand itself: the
 * `@ts-expect-error` line below fails `bun run typecheck` if `VersionTag` stops being branded.
 */

import { describe, expect, test } from "bun:test";
import {
  type BareVersion,
  type VersionTag,
  toBareVersion,
  toVersionTag,
  versionTagSchema,
} from "../shared/contract/version";

describe("toVersionTag", () => {
  test("adds the v to a bare version", () => {
    expect(toVersionTag("1.0.0")).toBe("v1.0.0" as VersionTag);
  });

  test("is idempotent on a tag", () => {
    expect(toVersionTag("v1.0.0")).toBe("v1.0.0" as VersionTag);
  });
});

describe("toBareVersion", () => {
  test("strips a lowercase v", () => {
    expect(toBareVersion("v1.0.0")).toBe("1.0.0" as BareVersion);
  });

  test("strips an uppercase V, as an inbound callback version may carry one", () => {
    expect(toBareVersion("V1.0.0")).toBe("1.0.0" as BareVersion);
  });

  test("leaves a bare version alone", () => {
    expect(toBareVersion("1.0.0")).toBe("1.0.0" as BareVersion);
  });
});

describe("the brand", () => {
  test("a plain string is not a VersionTag, and a VersionTag is a string", () => {
    const plain: string = "v1.0.0";
    // @ts-expect-error a plain string must go through toVersionTag to become a VersionTag
    const forged: VersionTag = plain;
    const asString: string = toVersionTag("1.0.0");
    expect(String(forged)).toBe(plain);
    expect(asString).toBe("v1.0.0");
  });
});

describe("versionTagSchema", () => {
  test("parses a bare version to the tag", () => {
    expect(versionTagSchema.parse("1.0.0")).toBe("v1.0.0" as VersionTag);
  });
});
