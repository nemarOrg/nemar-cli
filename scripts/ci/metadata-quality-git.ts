/**
 * The metadata checker's input, read from a fetched dataset repository (ADR 0146, epic #2524 phase 1a.2).
 *
 * The `run-metadata-quality` workflow fetches one commit of a dataset repository as git data (one commit
 * deep, blob-less, with the metadata files' blobs fetched in one batch, and no working tree) and then
 * runs `scripts/ci/metadata-quality.ts`, which calls {@link collectInput} here: the listing comes from
 * `git ls-tree -r -z --full-tree <commit>` (a local listing, never truncated, unlike GitHub's recursive
 * tree API), and exactly the texts `requiredTexts` names come from `git cat-file --batch`, each at most
 * {@link TEXT_MAX_BYTES}. Nothing from the dataset is executed: git runs with hooks off, no system or
 * global configuration, no lazy fetch (a blob that was not fetched is `fetch_failed`, never a request),
 * and literal pathspecs. A data file is never read: the checker asks for none.
 *
 * Node's child_process and fs only: the script holds no network client and no credential.
 */

import { spawnSync } from "node:child_process";
import { safeParseZarrIndex } from "../../shared/contract/zarr-index";
import {
  type CheckerInput,
  type FileText,
  type GitMode,
  type ReaderFacts,
  type TreeEntry,
  readerFactsFromZarrIndex,
  requiredTexts,
} from "../../shared/metadata-quality";

/** The largest metadata file the checker reads; a larger one is `too_large`. */
export const TEXT_MAX_BYTES = 4 * 1024 * 1024;

/** The largest reader index the script parses; a larger one is not used. */
export const READER_INDEX_MAX_BYTES = 64 * 1024 * 1024;

const MODES: ReadonlySet<string> = new Set(["100644", "100755", "120000", "160000"]);

/** Run git over the repository with nothing of the dataset or the host able to change what it does. */
export function git(repoDir: string, args: readonly string[], input?: string): Buffer {
  const res = spawnSync(
    "git",
    [
      "--literal-pathspecs",
      "-C",
      repoDir,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      ...args,
    ],
    {
      input,
      maxBuffer: 512 * 1024 * 1024,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: repoDir,
        GIT_NO_LAZY_FETCH: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    // The words only: git's message can name a path of the dataset, and this log is public.
    throw new Error(`git ${args[0]} exited ${res.status}`);
  }
  return res.stdout;
}

/** Every git-tracked blob, symlink and gitlink at the commit, sorted by path. */
export function listTree(repoDir: string, commit: string): TreeEntry[] {
  const out = git(repoDir, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString("utf8");
  const tree: TreeEntry[] = [];
  for (const record of out.split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, oid] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    if (!MODES.has(mode) || (type !== "blob" && type !== "commit") || !oid) continue;
    tree.push({ path, mode: mode as GitMode, oid, size: null });
  }
  return tree.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The texts of `paths` (regular files of `tree`): `text` when the blob is here, at most
 * {@link TEXT_MAX_BYTES} and UTF-8; else `fetch_failed` (not fetched), `too_large` or `not_utf8`.
 */
export function readTexts(
  repoDir: string,
  tree: readonly TreeEntry[],
  paths: readonly string[],
): Map<string, FileText> {
  const byPath = new Map(tree.map((e) => [e.path, e]));
  const oids = [...new Set(paths.map((p) => byPath.get(p)?.oid).filter((o) => o !== undefined))];
  const sizes = new Map<string, number | "missing">();
  if (oids.length > 0) {
    const check = git(
      repoDir,
      ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
      `${oids.join("\n")}\n`,
    ).toString("utf8");
    for (const line of check.split("\n")) {
      const [oid, type, size] = line.split(" ");
      if (!oid) continue;
      sizes.set(oid, type === "blob" && size !== undefined ? Number(size) : "missing");
    }
  }
  const readable = oids.filter((o) => {
    const size = sizes.get(o);
    return typeof size === "number" && size <= TEXT_MAX_BYTES;
  });
  const contents = new Map<string, Buffer>();
  if (readable.length > 0) {
    const batch = git(repoDir, ["cat-file", "--batch"], `${readable.join("\n")}\n`);
    let at = 0;
    while (at < batch.length) {
      const nl = batch.indexOf(10, at);
      if (nl < 0) break;
      const [oid, , size] = batch.subarray(at, nl).toString("utf8").split(" ");
      const n = Number(size);
      if (!oid || !Number.isFinite(n)) break;
      contents.set(oid, batch.subarray(nl + 1, nl + 1 + n));
      at = nl + 1 + n + 1;
    }
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const texts = new Map<string, FileText>();
  for (const path of paths) {
    const oid = byPath.get(path)?.oid;
    const size = oid === undefined ? undefined : sizes.get(oid);
    const bytes = oid === undefined ? undefined : contents.get(oid);
    if (typeof size === "number" && size > TEXT_MAX_BYTES) {
      texts.set(path, { kind: "unreadable", reason: "too_large" });
    } else if (bytes === undefined) {
      texts.set(path, { kind: "unreadable", reason: "fetch_failed" });
    } else {
      try {
        texts.set(path, { kind: "text", text: decoder.decode(bytes) });
      } catch {
        texts.set(path, { kind: "unreadable", reason: "not_utf8" });
      }
    }
  }
  return texts;
}

/** Lowercase hexadecimal SHA-256 of bytes (Web Crypto). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The reader's facts from the bytes of a Zarr serving index, or null with the word for why not:
 * `reader_not_run` (no index was handed over), `index_too_large`, `index_invalid` (not JSON, or not a
 * format-3 index). Its digest is of the bytes as downloaded.
 */
export async function readerFactsOf(
  bytes: Uint8Array | null,
): Promise<{ facts: ReaderFacts | null; word: string }> {
  if (bytes === null) return { facts: null, word: "reader_not_run" };
  if (bytes.length > READER_INDEX_MAX_BYTES) return { facts: null, word: "index_too_large" };
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { facts: null, word: "index_invalid" };
  }
  const parsed = safeParseZarrIndex(doc);
  if (!parsed.success) return { facts: null, word: "index_invalid" };
  return { facts: readerFactsFromZarrIndex(parsed.data, await sha256Hex(bytes)), word: "read" };
}

/** What {@link collectInput} needs besides the repository. */
export interface CollectOptions {
  datasetId: string;
  version: string;
  commit: string;
  /** The bytes of the reader's index, or null when none was handed over. */
  readerIndex: Uint8Array | null;
  /** When the checker ran (RFC 3339 UTC, seconds). */
  computedAt: string;
}

/** The checker's input for one commit of a fetched repository, and the word for the reader's facts. */
export async function collectInput(
  repoDir: string,
  options: CollectOptions,
): Promise<{ input: CheckerInput; readerWord: string }> {
  const tree = listTree(repoDir, options.commit);
  const texts = readTexts(repoDir, tree, requiredTexts(tree));
  const reader = await readerFactsOf(options.readerIndex);
  return {
    input: {
      datasetId: options.datasetId,
      datasetVersion: options.version,
      sourceCommit: options.commit,
      tree,
      texts,
      reader: reader.facts,
      computedAt: options.computedAt,
    },
    readerWord: reader.word,
  };
}
