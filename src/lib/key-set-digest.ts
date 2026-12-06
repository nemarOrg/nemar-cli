/**
 * The digest of a set of annex keys: SHA-256 over the distinct keys, sorted by code unit, each
 * followed by a newline. An annex key holds no newline, so two different sets never share a text.
 * A recovery report and finalize's data check name key sets by it (ADR 0164,
 * `shared/content-recovery-report.ts`); the Worker's `keySetDigestWeb` gives the same text.
 */

import { createHash } from "node:crypto";

export function keySetDigest(keys: Iterable<string>): string {
  const hash = createHash("sha256");
  for (const key of [...new Set(keys)].sort()) hash.update(`${key}\n`);
  return hash.digest("hex");
}
