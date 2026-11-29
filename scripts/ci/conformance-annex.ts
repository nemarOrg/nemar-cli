#!/usr/bin/env bun
/**
 * The annex lists of the conformance stage (ADR 0146, epic #2524 phase 1a.3), taken from git and never
 * from a file's content.
 *
 *   bun scripts/ci/conformance-annex.ts --repo-dir <dir> --commit <sha> --out-files <file>
 *     --out-unresolved <file>
 *   bun scripts/ci/conformance-annex.ts --prune <tree> --out-removed <file>
 *
 * PRUNE. Before the validator reads the laid-out tree, every symlink in it is deleted except an annex
 * link: one whose literal target, resolved lexically from the link's own directory (never followed),
 * stays inside the tree's `.git/annex/objects/`. Deno's `--allow-read=<tree>` follows symlinks, so any
 * other link (to a file outside the tree, to `/`, or one that escapes with `..` while looking like an
 * annex link) would let the validator read past the tree. The whole working tree is walked with lstat
 * (a superset of the commit's mode-120000 entries); `.git` itself is not walked, since checkout writes
 * no symlink there. The count removed is written for the conformance facts.
 *
 * An annexed file is a symlink (mode 120000) at the commit whose target points into
 * `.git/annex/objects/`; its key is the target's last component. It is unresolved (the validator could
 * not read its content) when the fetched `git-annex` branch holds no `<key>.log.rmet` for it, or when
 * there is no such branch. A regular tracked file is never annexed here, whatever its content says (an
 * unlocked annex pointer file is then judged as the regular file it is, which can only keep an error
 * real, never hide one). Both lists are `/`-rooted paths, written NUL-delimited, so no file name can
 * split or join an entry.
 *
 * THE LOG IS PUBLIC: counts and fixed words only. Exit 0 when both lists were written, 1 when git could
 * not list the commit (nothing is written: the reducer then records `validator_failed`), 2 for arguments.
 */

import { lstatSync, readdirSync, readlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { git } from "./metadata-quality-git";

const COMMIT = /^[0-9a-f]{40}$/;
const ANNEX_OBJECTS = /(^|\/)\.git\/annex\/objects\//;

export interface AnnexLists {
  files: string[];
  unresolved: string[];
}

/** The annexed symlinks of the commit, and those whose key has no rmet log on the git-annex branch. */
export function annexLists(repoDir: string, commit: string): AnnexLists {
  const listing = git(repoDir, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString("utf8");
  const links: { path: string; oid: string }[] = [];
  for (const record of listing.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, oid] = record.slice(0, tab).split(" ");
    if (mode === "120000" && type === "blob" && oid) {
      links.push({ path: record.slice(tab + 1), oid });
    }
  }
  const targets = new Map<string, string>();
  if (links.length > 0) {
    const oids = [...new Set(links.map((l) => l.oid))];
    const batch = git(repoDir, ["cat-file", "--batch"], `${oids.join("\n")}\n`);
    let at = 0;
    while (at < batch.length) {
      const nl = batch.indexOf(10, at);
      if (nl < 0) break;
      const [oid, type, size] = batch.subarray(at, nl).toString("utf8").split(" ");
      const n = Number(size);
      if (!oid || type !== "blob" || !Number.isFinite(n))
        throw new Error("cat-file answered no blob");
      targets.set(oid, batch.subarray(nl + 1, nl + 1 + n).toString("utf8"));
      at = nl + 1 + n + 1;
    }
  }
  const annexed = links
    .map((l) => ({ path: l.path, target: targets.get(l.oid) ?? "" }))
    .filter((l) => ANNEX_OBJECTS.test(l.target));

  const rmet = new Set<string>();
  let hasBranch = true;
  try {
    git(repoDir, ["rev-parse", "--verify", "-q", "refs/heads/git-annex"]);
  } catch {
    hasBranch = false;
  }
  if (hasBranch) {
    const names = git(repoDir, ["ls-tree", "-r", "-z", "--name-only", "refs/heads/git-annex"]);
    for (const name of names.toString("utf8").split("\0")) {
      const base = name.split("/").at(-1) ?? "";
      if (base.endsWith(".log.rmet")) rmet.add(base.slice(0, -".log.rmet".length));
    }
  }
  const sorted = (xs: string[]) => [...new Set(xs)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    files: sorted(annexed.map((l) => `/${l.path}`)),
    unresolved: sorted(
      annexed.filter((l) => !rmet.has(l.target.split("/").at(-1) ?? "")).map((l) => `/${l.path}`),
    ),
  };
}

/** Whether a link at `linkPath` (tree-relative) with literal `target` is an annex link, lexically. */
export function isAnnexLink(linkPath: string, target: string): boolean {
  if (target.startsWith("/")) return false;
  const resolved = posix.normalize(posix.join(posix.dirname(linkPath), target));
  return resolved.startsWith(".git/annex/objects/") && !resolved.split("/").includes("..");
}

/** Delete every symlink of the tree but annex links; the number deleted. Never follows a link. */
export function pruneSymlinks(tree: string): number {
  let removed = 0;
  const walk = (rel: string): void => {
    for (const entry of readdirSync(rel === "" ? tree : `${tree}/${rel}`, {
      withFileTypes: true,
    })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (rel === "" && entry.name === ".git") continue;
      const full = `${tree}/${path}`;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        if (!isAnnexLink(path, readlinkSync(full))) {
          unlinkSync(full);
          removed++;
        }
      } else if (stat.isDirectory()) {
        walk(path);
      }
    }
  };
  walk("");
  return removed;
}

/** A list as the reducer reads it: entries joined by NUL, none empty. */
export const nulList = (entries: readonly string[]): string => entries.join("\0");

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const prune = value("--prune");
  if (prune !== undefined) {
    const out = value("--out-removed");
    if (!prune || !out) {
      console.error("conformance-annex: arguments_invalid");
      return 2;
    }
    let removed: number;
    try {
      removed = pruneSymlinks(prune);
    } catch {
      console.log("conformance-annex: the tree could not be pruned");
      return 1;
    }
    writeFileSync(out, String(removed));
    console.log(`conformance-annex: ${removed} symlinks removed`);
    return 0;
  }
  const repoDir = value("--repo-dir");
  const commit = value("--commit");
  const outFiles = value("--out-files");
  const outUnresolved = value("--out-unresolved");
  if (!repoDir || !outFiles || !outUnresolved || !commit || !COMMIT.test(commit)) {
    console.error("conformance-annex: arguments_invalid");
    return 2;
  }
  let lists: AnnexLists;
  try {
    lists = annexLists(repoDir, commit);
  } catch {
    // The class of fault is not printed: git's message can quote a dataset path.
    console.log("conformance-annex: git could not list the commit; no lists written");
    return 1;
  }
  writeFileSync(outFiles, nulList(lists.files));
  writeFileSync(outUnresolved, nulList(lists.unresolved));
  console.log(
    `conformance-annex: ${lists.files.length} annex pointers, ${lists.unresolved.length} unreadable`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
