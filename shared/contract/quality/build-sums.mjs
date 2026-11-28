#!/usr/bin/env bun
/**
 * Write shared/contract/quality/SHA256SUMS.json (format `nemar.contract-files.v1`): the size and
 * SHA-256 of copy.json, inventory.json and inventory.schema.json, which the website copies by digest
 * (ADR 0146 decision 3, the website ADR 0035 decision 2 pattern).
 *
 * Every byte comes from git, never from the working tree: each file is read as a blob of HEAD
 * (`git cat-file blob HEAD:<path>`), so the digests are those of what is committed. A checkout with
 * uncommitted changes to the three files is refused, so a digest cannot describe bytes nobody can
 * fetch. The list names no commit: the files are this repository's own, and the website records the
 * nemar-cli commit it copied from.
 *
 * Usage (from anywhere in the nemar-cli checkout):
 *   bun shared/contract/quality/build-sums.mjs          rewrites SHA256SUMS.json; commit it.
 *   bun shared/contract/quality/build-sums.mjs --check  writes nothing; exits 1 when SHA256SUMS.json
 *     is not exactly what would be written, or a file on disk differs from it.
 *
 * test/quality-inventory-contract.unit.test.ts runs `--check` and the comparison below.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

/** The files listed, in order (sorted). */
export const QUALITY_CONTRACT_FILES = ["copy.json", "inventory.json", "inventory.schema.json"];
export const SUMS_NAME = "SHA256SUMS.json";
/** The files in the directory that are not listed: the list itself and this script. */
const UNLISTED = new Set([SUMS_NAME, "build-sums.mjs"]);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The SHA256SUMS.json document for the given bytes (path -> bytes) and the inventory's versions. */
export function contractSums(bytesByPath) {
  const inventory = JSON.parse(bytesByPath.get("inventory.json").toString("utf8"));
  return {
    format: "nemar.contract-files.v1",
    description:
      "The quality contract files NEMAR authors in shared/contract/quality/, for a copy by digest: each file's path here, its size and its SHA-256.",
    generated_by: "shared/contract/quality/build-sums.mjs",
    note: "Do not hand-edit; rerun the script.",
    item_set_version: inventory.item_set_version,
    neuroschema_version: inventory.neuroschema_version,
    files: QUALITY_CONTRACT_FILES.map((path) => {
      const bytes = bytesByPath.get(path);
      return { path, size: bytes.length, sha256: sha256(bytes) };
    }),
  };
}

/** The serialized document, as the script writes it. */
export const serializeSums = (sums) => Buffer.from(`${JSON.stringify(sums, null, 2)}\n`);

/**
 * Every difference between a directory and a SHA256SUMS document: a listed file missing, of another
 * size or digest, and a file present that is not listed (SHA256SUMS.json and this script aside). Empty
 * when exact.
 */
export function sumsDifferences(dir, sums) {
  const differences = [];
  const listed = new Set(sums.files.map((f) => f.path));
  for (const name of readdirSync(dir)) {
    if (!UNLISTED.has(name) && !listed.has(name)) differences.push(`${name} is not listed`);
  }
  for (const f of sums.files) {
    const target = join(dir, f.path);
    if (!existsSync(target)) {
      differences.push(`${f.path} is missing`);
      continue;
    }
    const bytes = readFileSync(target);
    if (bytes.length !== f.size)
      differences.push(`${f.path} has size ${bytes.length}, not ${f.size}`);
    else if (sha256(bytes) !== f.sha256) differences.push(`${f.path} differs from its SHA-256`);
  }
  return differences;
}

function main() {
  const check = process.argv.slice(2).includes("--check");
  const fail = (message) => {
    console.error(message);
    process.exit(1);
  };
  const dir = import.meta.dir;
  // GIT_OPTIONAL_LOCKS=0: `git status` does not take the index lock to refresh it, so a run beside
  // another git process (a test runner, an editor) neither waits on nor fails over the lock.
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      maxBuffer: 1 << 26,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
  const top = git("rev-parse", "--show-toplevel").toString("utf8").trim();
  const paths = QUALITY_CONTRACT_FILES.map((name) =>
    relative(top, join(dir, name)).split("\\").join("/"),
  );
  // Pathspecs are relative to `-C dir`; the blob specs below are relative to the top.
  const dirty = git("status", "--porcelain", "--", ...QUALITY_CONTRACT_FILES)
    .toString("utf8")
    .trim();
  if (dirty) fail(`refusing: uncommitted changes to the quality contract files:\n${dirty}`);
  const bytesByPath = new Map(
    QUALITY_CONTRACT_FILES.map((name, i) => [name, git("cat-file", "blob", `HEAD:${paths[i]}`)]),
  );
  const sums = contractSums(bytesByPath);
  const bytes = serializeSums(sums);
  const target = join(dir, SUMS_NAME);
  if (check) {
    const differences = sumsDifferences(dir, sums);
    if (!existsSync(target) || !readFileSync(target).equals(bytes)) {
      differences.unshift(`${SUMS_NAME} is not what the script writes`);
    }
    if (differences.length > 0) fail(`quality contract sums differ:\n${differences.join("\n")}`);
    console.log(`${SUMS_NAME} matches the committed quality contract files`);
    return;
  }
  writeFileSync(target, bytes);
  console.log(`wrote ${target}: ${sums.files.length} files`);
}

if (import.meta.main) main();
