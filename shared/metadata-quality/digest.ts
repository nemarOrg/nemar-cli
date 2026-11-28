/**
 * The checker's input digest (`provenance.input_sha256`), part of a stored record's key, so a
 * recompute on the same input adds no second record (ADR 0146 decision 12).
 *
 * SHA-256 of the UTF-8 JSON `[entries, reader]`: `entries` is `[path, mode, oid, read]` for every
 * metadata path the checker consults (annexed ones included) and every path that stands for a recording (a directory
 * recording's files included), sorted by path, where `read` is `"text"` or the word the runner gave
 * for a text it could not read (`annexed`, `too_large`, `not_utf8`, `fetch_failed`, or `"-"` for a
 * data path, which is never read); `reader` is the reader index's digest when its commit is the
 * input's, else `"none"`. A fetch that failed and one that succeeded are two inputs, so a retry
 * after a failed fetch stores its own record. Web Crypto only.
 */

import { consultedPaths, indexListing } from "./required";
import type { CheckerInput } from "./types";

/** The digest of an input, as lowercase hexadecimal. */
export async function inputSha256(input: CheckerInput): Promise<string> {
  const listing = indexListing(input.tree);
  const read = new Set(consultedPaths(listing));
  const directories = listing.recordings
    .filter((r) => !listing.byPath.has(r.dataPath))
    .map((r) => `${r.dataPath}/`);
  const data = new Set(listing.recordings.flatMap((r) => r.members));
  const entries = input.tree
    .filter(
      (e) => read.has(e.path) || data.has(e.path) || directories.some((d) => e.path.startsWith(d)),
    )
    .map((e) => {
      let how = "-";
      if (read.has(e.path)) {
        const text = input.texts.get(e.path);
        how =
          e.mode === "120000" || e.mode === "160000"
            ? "annexed"
            : text === undefined
              ? "fetch_failed"
              : text.kind === "text"
                ? "text"
                : text.reason;
      }
      return [e.path, e.mode, e.oid, how];
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const reader =
    input.reader !== null && input.reader.sourceCommit === input.sourceCommit
      ? input.reader.indexSha256
      : "none";
  const bytes = new TextEncoder().encode(JSON.stringify([entries, reader]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
