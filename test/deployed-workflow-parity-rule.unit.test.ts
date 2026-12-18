// CI TIER: unit-pure

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AT_BASE_ENV_VAR, deployedMatch } from "./helpers/deployed-dataset-workflows";

const relativePath = ".github/workflows/example.yml";
const current = "name: current\n";
const older = "name: older\n";
let scratch: string;
let livePath: string;
let baseDir: string;
let basePath: string;
let originalBaseDir: string | undefined;

beforeEach(() => {
  originalBaseDir = process.env[AT_BASE_ENV_VAR];
  delete process.env[AT_BASE_ENV_VAR];
  scratch = mkdtempSync(join(tmpdir(), "deployed-workflow-parity-"));
  livePath = join(scratch, "live", relativePath);
  baseDir = join(scratch, "base");
  basePath = join(baseDir, relativePath);
  mkdirSync(dirname(livePath), { recursive: true });
  mkdirSync(dirname(basePath), { recursive: true });
  writeFileSync(livePath, current);
  writeFileSync(basePath, older);
});

afterEach(() => {
  if (originalBaseDir === undefined) delete process.env[AT_BASE_ENV_VAR];
  else process.env[AT_BASE_ENV_VAR] = originalBaseDir;
  rmSync(scratch, { recursive: true, force: true });
});

test("matches the live copy with no base snapshot declared", () => {
  expect(deployedMatch(current, livePath, relativePath)).toEqual({ ok: true, matched: "now" });
});

test("rejects the older copy with no base snapshot declared", () => {
  expect(deployedMatch(older, livePath, relativePath).ok).toBe(false);
});

test("matches the base snapshot when only it agrees", () => {
  process.env[AT_BASE_ENV_VAR] = baseDir;
  expect(deployedMatch(older, livePath, relativePath)).toEqual({ ok: true, matched: "base" });
});

test("matches the live copy when a base snapshot is declared but differs", () => {
  process.env[AT_BASE_ENV_VAR] = baseDir;
  expect(deployedMatch(current, livePath, relativePath)).toEqual({ ok: true, matched: "now" });
});

test("names both copies when neither matches", () => {
  process.env[AT_BASE_ENV_VAR] = baseDir;
  const result = deployedMatch("name: different\n", livePath, relativePath);
  expect(result).toEqual({ ok: false, message: expect.stringContaining(livePath) });
  expect(result).toEqual({ ok: false, message: expect.stringContaining(basePath) });
});

test("rejects a missing declared base snapshot even when the live copy matches", () => {
  process.env[AT_BASE_ENV_VAR] = join(scratch, "missing");
  expect(() => deployedMatch(current, livePath, relativePath)).toThrow(AT_BASE_ENV_VAR);
});
