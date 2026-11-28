/**
 * Build the metadata checker's input from files: a fixture directory under
 * test/fixtures/metadata-quality/<case>/ or a map of paths to texts.
 *
 * A case directory holds `tree/` (the dataset's files, small synthetic texts and empty data files),
 * optionally `ANNEXED` (one path per line: listed as a symlink, mode 120000, and never readable, as a
 * git-annex file is; the file need not exist under tree/), optionally `reader-index.json` (a synthetic
 * Zarr index, format 3) and `expected.json` (the golden). The listing carries real git blob ids
 * (`gitBlobSha`) and the texts are exactly the paths `requiredTexts` names, as the runner will give
 * them. Every fixture uses the same commit and clock, so goldens are reproducible.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseZarrIndex } from "../../shared/contract/zarr-index";
import {
  type CheckerInput,
  type FileText,
  type TreeEntry,
  readerFactsFromZarrIndex,
  requiredTexts,
} from "../../shared/metadata-quality";
import { gitBlobSha } from "../../shared/neurobagel/git-blob";

export const FIXTURE_ROOT = new URL("../fixtures/metadata-quality/", import.meta.url).pathname;
export const FIXTURE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
export const FIXTURE_CLOCK = "2026-12-01T00:00:00Z";
export const FIXTURE_DATASET = "xx099990";
export const FIXTURE_VERSION = "1.0.0";

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface FilesOptions {
  /** Paths listed as annexed symlinks; their text is never given. */
  annexed?: readonly string[];
  /** A Zarr index document (format 3), or null. */
  readerIndex?: unknown;
  /** Texts the runner failed to give, by path, with the word it reports. */
  unreadable?: Readonly<Record<string, Extract<FileText, { kind: "unreadable" }>["reason"]>>;
}

/** The checker's input for a map of paths to texts. */
export async function inputFromFiles(
  files: Readonly<Record<string, string>>,
  options: FilesOptions = {},
): Promise<CheckerInput> {
  const annexed = new Set(options.annexed ?? []);
  const tree: TreeEntry[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (annexed.has(path)) continue;
    tree.push({ path, mode: "100644", oid: await gitBlobSha(text), size: text.length });
  }
  for (const path of annexed) {
    const target = `.git/annex/objects/${path}`;
    tree.push({ path, mode: "120000", oid: await gitBlobSha(target), size: null });
  }
  tree.sort((a, b) => (a.path < b.path ? -1 : 1));
  const texts = new Map<string, FileText>();
  for (const path of requiredTexts(tree)) {
    const failed = options.unreadable?.[path];
    texts.set(
      path,
      failed ? { kind: "unreadable", reason: failed } : { kind: "text", text: files[path] },
    );
  }
  let reader = null;
  if (options.readerIndex !== undefined && options.readerIndex !== null) {
    const raw = JSON.stringify(options.readerIndex);
    reader = readerFactsFromZarrIndex(parseZarrIndex(options.readerIndex), await sha256Hex(raw));
  }
  return {
    datasetId: FIXTURE_DATASET,
    datasetVersion: FIXTURE_VERSION,
    sourceCommit: FIXTURE_COMMIT,
    tree,
    texts,
    reader,
    computedAt: FIXTURE_CLOCK,
  };
}

/** Every file under a directory, by path relative to it. */
function walk(dir: string, base = dir, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, base, out);
    else out[relative(base, full)] = readFileSync(full, "utf8");
  }
  return out;
}

/** The fixture case names, sorted. */
export function fixtureCases(): string[] {
  return readdirSync(FIXTURE_ROOT)
    .filter((name) => statSync(join(FIXTURE_ROOT, name)).isDirectory())
    .sort();
}

/** The files of a case's tree, by path. */
export function fixtureFiles(name: string): Record<string, string> {
  return walk(join(FIXTURE_ROOT, name, "tree"));
}

/** The checker's input for a fixture case. */
export async function inputFromFixture(name: string): Promise<CheckerInput> {
  const dir = join(FIXTURE_ROOT, name);
  const annexedFile = join(dir, "ANNEXED");
  const annexed = existsSync(annexedFile)
    ? readFileSync(annexedFile, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "")
    : [];
  const files = fixtureFiles(name);
  for (const path of annexed) files[path] ??= "";
  const readerFile = join(dir, "reader-index.json");
  const readerIndex = existsSync(readerFile) ? JSON.parse(readFileSync(readerFile, "utf8")) : null;
  return inputFromFiles(files, { annexed, readerIndex });
}
