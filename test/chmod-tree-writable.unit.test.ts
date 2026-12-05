/**
 * chmodTreeWritable must never follow symlinks (issue #2622): a scratch tree
 * that links to a real binary must not change that binary's mode on cleanup.
 *
 * The helper in test/helpers/annex-repo.ts is the only copy; the last test here
 * fails if another test file grows its own again, which is how #2622 happened.
 */

import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chmodTreeWritable, makeScratch } from "./helpers/annex-repo";

const outside: string[] = [];
const scratches: { root: string; cleanup: () => void }[] = [];

function outsideDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "chmod-outside-"));
  outside.push(dir);
  return dir;
}

/** A scratch tree the afterEach always removes, even when an assertion throws. */
function scratch(prefix: string): { root: string; cleanup: () => void } {
  const s = makeScratch(prefix);
  scratches.push(s);
  return s;
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

afterEach(() => {
  for (const s of scratches.splice(0)) {
    try {
      s.cleanup();
    } catch {}
  }
  for (const dir of outside.splice(0)) {
    // Restore modes depth-first: these tests leave read-only files inside read-only
    // directories, and rmSync cannot empty those. No symlinks live here.
    try {
      chmodTreeWritable(dir);
    } catch {}
    try {
      chmodSync(dir, 0o755);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("chmodTreeWritable", () => {
  test("leaves the target of a file symlink unchanged", () => {
    const target = join(outsideDir(), "git-annex");
    writeFileSync(target, "#!/bin/sh\n");
    chmodSync(target, 0o555);

    const s = scratch("chmod-file-link");
    symlinkSync(target, join(s.root, "git-annex"));
    s.cleanup();

    expect(mode(target)).toBe(0o555);
    expect(existsSync(target)).toBe(true);
    expect(existsSync(s.root)).toBe(false);
  });

  test("does not descend into or chmod a directory symlink", () => {
    const dir = outsideDir();
    const inner = join(dir, "bin");
    mkdirSync(inner);
    writeFileSync(join(inner, "tool"), "x");
    chmodSync(join(inner, "tool"), 0o555);
    chmodSync(inner, 0o555);

    const s = scratch("chmod-dir-link");
    symlinkSync(inner, join(s.root, "bin"));
    chmodTreeWritable(s.root);

    expect(mode(inner)).toBe(0o555);
    expect(mode(join(inner, "tool"))).toBe(0o555);
  });

  test("still makes read-only files and directories inside the tree writable", () => {
    const s = scratch("chmod-inside");
    const sub = join(s.root, "objects");
    mkdirSync(sub);
    writeFileSync(join(sub, "key"), "data");
    chmodSync(join(sub, "key"), 0o444);
    chmodSync(sub, 0o555);

    chmodTreeWritable(s.root);

    expect(mode(sub)).toBe(0o755);
    expect(mode(join(sub, "key"))).toBe(0o644);
  });

  test("a root that is itself a symlink is refused", () => {
    const dir = outsideDir();
    const inner = join(dir, "objects");
    mkdirSync(inner);
    writeFileSync(join(inner, "key"), "data");
    chmodSync(join(inner, "key"), 0o444);

    const s = scratch("chmod-root-link");
    const link = join(s.root, "link");
    symlinkSync(inner, link);
    chmodTreeWritable(link);

    expect(mode(join(inner, "key"))).toBe(0o444);
  });

  test("test/helpers/annex-repo.ts holds the only copy of chmodTreeWritable", () => {
    const root = import.meta.dir;
    const offenders: string[] = [];
    for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      const rel = String(name);
      if (!rel.endsWith(".ts")) continue;
      if (rel === join("helpers", "annex-repo.ts")) continue;
      const full = join(root, rel);
      try {
        if (!statSync(full).isFile()) continue;
      } catch {
        continue;
      }
      if (
        /^\s*(?:export\s+)?(?:(?:async\s+)?function\s+chmodTreeWritable\b|(?:const|let|var)\s+chmodTreeWritable\s*=)/m.test(
          readFileSync(full, "utf8"),
        )
      ) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });
});
