/**
 * The per-store lists file of a version 3 Zarr record (ADR 0123, amendment 2026-12-04): read by its fixed name
 * (`recipeInputStoresPath`, never a name the record gives), at most `INPUT_STORES_READ_MAX_BYTES`, and checked
 * against the size and SHA-256 the record names in `extensions.nemar.input.stores_file` BEFORE anything in it is
 * used. The stamp sync (`compute-pipeline.ts`) and the derivative store (`keyStamp`) both read it here, so the
 * two decide from the same bytes by the same rule.
 *
 * A bucket that throws is the caller's (`later`); everything else is an answer.
 */

import {
  type ComputeRecipe,
  INPUT_STORES_READ_MAX_BYTES,
  type InputStoresRead,
  recipeInputStoresPath,
} from "../../../shared/compute-recipes.js";
import { resultsOutputKey } from "../../../shared/contract/compute-launch.js";
import { sha256Hex } from "./compute-records.js";

const SHA256_RE = /^[0-9a-f]{64}$/;

/** The `stores_file` a version 3 input block names, when it is `{sha256: <64 hex>, bytes: <integer>}`. */
function statedStoresFile(
  block: Record<string, unknown>,
): { sha256: string; bytes: number } | null {
  const file = block.stores_file;
  if (typeof file !== "object" || file === null || Array.isArray(file)) return null;
  const { sha256, bytes } = file as Record<string, unknown>;
  if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) return null;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return null;
  return { sha256, bytes };
}

/**
 * Read the per-store lists of a finished run whose record states a version 3 input block. Refused, with its
 * word: `stores_file_mismatch` when the record names no well-formed `stores_file` or the file's size or SHA-256
 * is not the one named; `stores_file_unreadable` when the file is absent, larger than the cap, not JSON or not
 * one object.
 */
export async function readInputStores(
  results: R2Bucket,
  recipe: Pick<ComputeRecipe, "name">,
  jobId: string,
  block: Record<string, unknown>,
  /** The cap; the constant in production, smaller only where a test needs a file above it. */
  maxBytes: number = INPUT_STORES_READ_MAX_BYTES,
): Promise<InputStoresRead> {
  const stated = statedStoresFile(block);
  if (stated === null) return { kind: "refused", word: "stores_file_mismatch" };
  const key = resultsOutputKey(jobId, recipeInputStoresPath(recipe));
  const head = await results.head(key);
  if (!head) return { kind: "refused", word: "stores_file_unreadable" };
  if (head.size > maxBytes) return { kind: "refused", word: "stores_file_unreadable" };
  if (head.size !== stated.bytes) return { kind: "refused", word: "stores_file_mismatch" };
  const object = await results.get(key);
  if (!object) return { kind: "refused", word: "stores_file_unreadable" };
  // The object read may not be the one the head saw (replaced in between): its own size is checked against the
  // cap and the stated size before a byte of it is buffered.
  if (object.size > maxBytes) return { kind: "refused", word: "stores_file_unreadable" };
  if (object.size !== stated.bytes) return { kind: "refused", word: "stores_file_mismatch" };
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length !== stated.bytes || (await sha256Hex(bytes)) !== stated.sha256) {
    return { kind: "refused", word: "stores_file_mismatch" };
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { kind: "refused", word: "stores_file_unreadable" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { kind: "refused", word: "stores_file_unreadable" };
  }
  return { kind: "ok", lists: value as Record<string, unknown> };
}
