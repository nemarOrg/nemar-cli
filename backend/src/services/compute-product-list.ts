/**
 * The product list of a direct job, kept from keying to storing (ADR 0175; plan store-rate, card SR3).
 *
 * WHY. A row stored direct is verified over many passes against the list of its product's files, and the job's own
 * manifest and declaration are in the results bucket, which expires. The files would then be public and safe while
 * what they are checked against is gone. So the Worker writes the list it keyed into the private records bucket, which
 * has no rule that deletes it, before it makes the row, and deletes it once the row is stored.
 *
 * WHAT IT HOLDS. The two prefixes and the rule (`JobProduct`), and every product file's path, size and SHA-256 in the
 * order `copied` counts in. It says which files are checked and whether they are checked for runner facts, so it is
 * bound: its own SHA-256 is written into D1 with the row, in one batch (`PRODUCT_LIST_AUDIT_ACTION`), and a list that
 * is missing, cut or changed in any byte is not read at all (`readProductList` answers null).
 *
 * PRIVATE. It is beside the folder's records prefix (`productListRef`), no address to it can be signed (`presign` in
 * `compute-s3.ts`), and no answer names it. The previous release does not know it, and reads the results bucket.
 */

import { createHash } from "node:crypto";
import { RECIPE_PRODUCT_OUTPUT_PREFIX } from "../../../shared/compute-recipes.js";
import {
  type JobProduct,
  type LocatedDerivative,
  derivativePublicPrefixOf,
  derivativeRecordsPrefixOf,
  jobProductOf,
  productListRef,
  readStoreObject,
} from "./compute-product-location.js";

/**
 * The most a list may take. A pass holds it, parsed, beside the files it checks, and at the row's end two descriptions
 * made from it: a local `workerd` grew by about 7 times its size while files were checked, and by 16 at the end. The
 * largest of the datasets sized on 2026-12-15 needs 4.7 MiB (3,522 recordings). A job whose list would be larger does not go direct (`decideProduct` in `compute-outputs.ts`).
 */
export const PRODUCT_LIST_MAX_BYTES = 8 * 1024 * 1024;

export const PRODUCT_LIST_FORMAT = "nemar.product-list.v1";

/** One file of a job's product: where it is in the results bucket, and where it goes under the key. */
export interface ProductFile {
  /** The manifest's path, `product/<relative path>`. */
  source: string;
  /** The path under the derivative's location (d/<key>/). */
  path: string;
  size: number;
  sha256: string;
}

export interface KeptProduct {
  product: JobProduct;
  files: ProductFile[];
}

/** A list as it is stored, and its SHA-256. The same product gives the same bytes, so writing it twice changes nothing. */
export function productListText(kept: KeptProduct): { text: string; sha256: string } {
  const text = JSON.stringify({
    format: PRODUCT_LIST_FORMAT,
    product_location: kept.product.product_location,
    product_records: kept.product.product_records,
    product_rule: kept.product.product_rule,
    files: kept.files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
  });
  const sha256 = createHash("sha256").update(new TextEncoder().encode(text)).digest("hex");
  return { text, sha256 };
}

/** Whether the list of a product is within its limit. `files` is each file's path in the product, size and SHA-256. */
export function productListFits(
  product: JobProduct,
  files: readonly { path: string; size: number; sha256: string }[],
): boolean {
  const { text } = productListText({ product, files: files.map((f) => ({ source: "", ...f })) });
  return new TextEncoder().encode(text).length <= PRODUCT_LIST_MAX_BYTES;
}

/** Write a list; R2 refuses bytes that are not of that digest. */
export async function writeProductList(
  records: R2Bucket,
  row: LocatedDerivative,
  list: { text: string; sha256: string },
): Promise<void> {
  await records.put(productListRef(row).key, list.text, {
    httpMetadata: { contentType: "application/json" },
    sha256: list.sha256,
  });
}

/**
 * The list kept for a row, or null when there is none whose bytes have the digest D1 holds for the row and its job
 * (`sha256`): missing, cut, changed or over the limit. A bucket that cannot be read throws.
 */
export async function readProductList(
  records: R2Bucket,
  row: LocatedDerivative,
  sha256: string,
): Promise<KeptProduct | null> {
  const read = await readStoreObject(
    { COMPUTE_RECORDS: records },
    productListRef(row),
    PRODUCT_LIST_MAX_BYTES,
  );
  if (read.kind !== "ok") return null;
  if (createHash("sha256").update(read.bytes).digest("hex") !== sha256) return null;
  // From here on these are the very bytes `productListText` made for this job.
  const list = JSON.parse(new TextDecoder().decode(read.bytes)) as {
    files: { path: string; size: number; sha256: string }[];
  };
  return {
    product: jobProductOf(list) as JobProduct,
    files: list.files.map((f) => ({ source: `${RECIPE_PRODUCT_OUTPUT_PREFIX}${f.path}`, ...f })),
  };
}

/** Whether a product's two prefixes are the row's own folder. */
export function namesFolderOf(product: JobProduct, row: LocatedDerivative): boolean {
  return (
    product.product_location === derivativePublicPrefixOf(row) &&
    product.product_records === derivativeRecordsPrefixOf(row)
  );
}
