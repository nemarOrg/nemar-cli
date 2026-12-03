/**
 * The dangling-import check over the test trees (#1444): scripts/ci/test-import-check.ts.
 *
 * Each case writes a small tree (a module under `src/` and test files under `test/`) to a fresh
 * temp directory and runs the real check over it, so the resolver, the export lookup and the
 * report are all exercised; nothing is stubbed.
 *
 * The command-line wrapper (exit codes, default directories) is test/test-import-check-cli.test.ts.
 *
 * CI TIER: unit-pure. Offline: it writes files to a temp directory and builds a TypeScript program
 * in process; it spawns nothing.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type DanglingImport,
  aliasOptions,
  findDanglingImports,
  formatDanglingImport,
} from "../scripts/ci/test-import-check";

const MODULE = [
  "export const present = 1;",
  "export function helper(): number { return 2; }",
  "export interface Shape { size: number }",
  "export type Alias = string;",
  "export default function main(): void {}",
].join("\n");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Write `files` (path -> text) under a fresh temp root that also holds src/mod.ts. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "test-import-check-"));
  roots.push(root);
  for (const [path, text] of Object.entries({ "src/mod.ts": MODULE, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function check(files: Record<string, string>): DanglingImport[] {
  return findDanglingImports(tree(files), ["test"]);
}

describe("findDanglingImports", () => {
  test("valid named, default, namespace, type, side-effect and re-export imports pass", () => {
    expect(
      check({
        "test/ok.test.ts": [
          'import main, { present, helper as h } from "../src/mod";',
          'import * as everything from "../src/mod";',
          'import type { Shape, Alias } from "../src/mod";',
          'import { type Shape as S2 } from "../src/mod.js";',
          'import "../src/mod";',
          'import { shared } from "./helpers/shared";',
          'export { present } from "../src/mod";',
          'export * from "../src/mod";',
          'import { expect } from "bun:test";',
          "void [main, present, h, everything, shared, expect];",
          "export type Uses = Shape | Alias | S2;",
        ].join("\n"),
        "test/helpers/shared.ts": 'export { helper as shared } from "../../src/mod";',
      }),
    ).toEqual([]);
  });

  test("a missing named export fails with the file, line and name", () => {
    const found = check({
      "test/a.test.ts": [
        'import { present } from "../src/mod";',
        'import { gone } from "../src/mod";',
      ].join("\n"),
    });
    expect(found).toEqual([
      {
        file: join("test", "a.test.ts"),
        line: 2,
        specifier: "../src/mod",
        name: "gone",
        reason: "has no export 'gone'",
      },
    ]);
    expect(formatDanglingImport(found[0])).toBe(
      "test/a.test.ts:2: '../src/mod' has no export 'gone'",
    );
  });

  test("an aliased import is checked by the exported name, not the local one", () => {
    const found = check({ "test/a.test.ts": 'import { gone as present } from "../src/mod";' });
    expect(found.map((d) => d.name)).toEqual(["gone"]);
  });

  test("a missing module fails", () => {
    const found = check({ "test/a.test.ts": '\n\nimport { x } from "../src/no-such-module";' });
    expect(found).toEqual([
      {
        file: join("test", "a.test.ts"),
        line: 3,
        specifier: "../src/no-such-module",
        name: undefined,
        reason: "cannot resolve module",
      },
    ]);
  });

  test("a missing side-effect import fails", () => {
    const found = check({ "test/a.test.ts": 'import "./setup-that-was-deleted";' });
    expect(found.map((d) => d.reason)).toEqual(["cannot resolve module"]);
  });

  test("an import type of a missing type fails", () => {
    const found = check({ "test/a.test.ts": 'import type { Shape, Missing } from "../src/mod";' });
    expect(found.map((d) => [d.line, d.name])).toEqual([[1, "Missing"]]);
  });

  test("an inline type specifier of a missing type fails", () => {
    const found = check({
      "test/a.test.ts": 'import { present, type Missing } from "../src/mod";',
    });
    expect(found.map((d) => d.name)).toEqual(["Missing"]);
  });

  test("a re-export of a missing name fails", () => {
    const found = check({ "test/helpers/re.ts": 'export { present, gone } from "../../src/mod";' });
    expect(found).toEqual([
      {
        file: join("test", "helpers", "re.ts"),
        line: 1,
        specifier: "../../src/mod",
        name: "gone",
        reason: "has no export 'gone'",
      },
    ]);
  });

  test("a default import of a module with no default export fails", () => {
    const found = check({
      "src/plain.ts": "export const only = 1;",
      "test/a.test.ts": 'import plain from "../src/plain";',
    });
    expect(found.map((d) => d.name)).toEqual(["default"]);
  });

  test("a name re-exported through export * resolves, and one the chain lacks does not", () => {
    const found = check({
      "src/barrel.ts": 'export * from "./mod";',
      "test/a.test.ts": 'import { present, gone } from "../src/barrel";',
    });
    expect(found.map((d) => d.name)).toEqual(["gone"]);
  });

  test("a JSON module's default import and top-level keys resolve, and a missing key does not", () => {
    const found = check({
      "src/data.json": '{"key": 1}',
      "test/a.test.ts": 'import data, { key, nokey } from "../src/data.json";',
    });
    expect(found.map((d) => d.name)).toEqual(["nokey"]);
  });

  test("an import of a file that is not a module fails", () => {
    const found = check({
      "src/script.ts": "const local = 1;\nvoid local;",
      "test/a.test.ts": 'import { local } from "../src/script";',
    });
    expect(found.map((d) => d.reason)).toEqual(["resolves to a file that is not a module"]);
  });

  test("type errors unrelated to imports do not fail the check", () => {
    expect(
      check({
        "test/a.test.ts": [
          'import { present } from "../src/mod";',
          "const wrong: string = present;",
          "undeclaredGlobal.call();",
        ].join("\n"),
      }),
    ).toEqual([]);
  });

  test("a test directory that does not exist is an error, not an empty pass", () => {
    const root = tree({});
    expect(() => findDanglingImports(root, ["test"])).toThrow("test directory not found: test");
  });

  test("a test directory with no .ts file is an error, not an empty pass", () => {
    const root = tree({ "test/README.md": "no tests here" });
    expect(() => findDanglingImports(root, ["test"])).toThrow(
      "no .ts files under test directory: test",
    );
  });

  test("an export * from a missing module fails", () => {
    const found = check({ "test/helpers/re.ts": 'export * from "../../src/gone";' });
    expect(found.map((d) => [d.file, d.specifier, d.reason])).toEqual([
      [join("test", "helpers", "re.ts"), "../../src/gone", "cannot resolve module"],
    ]);
  });

  test("the @/ alias resolves through tsconfig.json paths, and a missing name behind it fails", () => {
    const tsconfig = JSON.stringify({
      compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } },
    });
    const found = check({
      "tsconfig.json": tsconfig,
      "test/a.test.ts": 'import { present } from "@/mod";\nimport { gone } from "@/mod";',
    });
    expect(found.map((d) => [d.line, d.specifier, d.name])).toEqual([[2, "@/mod", "gone"]]);
  });

  test("the @/ alias does not resolve without tsconfig.json paths", () => {
    const found = check({ "test/a.test.ts": 'import { present } from "@/mod";' });
    expect(found.map((d) => d.reason)).toEqual(["cannot resolve module"]);
  });

  test("aliasOptions reads the repository's tsconfig.json as tsc does", () => {
    const root = join(import.meta.dir, "..");
    expect(aliasOptions(root)).toEqual({ baseUrl: root, paths: { "@/*": ["src/*"] } });
  });

  test("a dynamic import of a missing module fails, and of a present one passes", () => {
    const found = check({
      "test/a.test.ts": [
        'const ok = await import("../src/mod");',
        'const gone = await import("../src/gone");',
        "void [ok, gone];",
      ].join("\n"),
    });
    expect(found.map((d) => [d.line, d.specifier, d.reason])).toEqual([
      [2, "../src/gone", "cannot resolve module"],
    ]);
  });

  test("names destructured from an awaited dynamic import are checked", () => {
    const found = check({
      "test/a.test.ts": [
        'const { present, helper: h } = await import("../src/mod");',
        'const { gone } = await import("../src/mod");',
        'const { ...rest } = await import("../src/mod");',
        "void [present, h, gone, rest];",
      ].join("\n"),
    });
    expect(found.map((d) => [d.line, d.name])).toEqual([[2, "gone"]]);
  });

  test("require and mock.module of a missing module fail", () => {
    const found = check({
      "test/a.test.ts": [
        'import { mock } from "bun:test";',
        'mock.module("../src/mod", () => ({}));',
        'mock.module("../src/gone", () => ({}));',
        'const r = require("../src/also-gone");',
        "void r;",
      ].join("\n"),
    });
    expect(found.map((d) => [d.line, d.specifier])).toEqual([
      [3, "../src/gone"],
      [4, "../src/also-gone"],
    ]);
  });

  test("with no directories given, a dangling import under backend/test is caught", () => {
    const root = tree({
      "test/a.test.ts": 'import { present } from "../src/mod";',
      "backend/src/svc.ts": "export const svc = 1;",
      "backend/test/b.test.ts": 'import { gone } from "../src/svc";',
    });
    expect(findDanglingImports(root).map(formatDanglingImport)).toEqual([
      `${join("backend", "test", "b.test.ts")}:1: '../src/svc' has no export 'gone'`,
    ]);
  });
});
