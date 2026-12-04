/**
 * The MD5 shim in `test/helpers/workerd-md5.ts` lends Bun's `crypto.subtle.digest` MD5 only while it
 * is installed. The checks use the real `crypto.subtle` and `node:crypto`, and replace nothing else.
 *
 * CI TIER: unit-pure. Hermetic: it hashes fixed bytes in memory and reads nothing from disk.
 */

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { installWorkerdMd5, withWorkerdMd5 } from "./helpers/workerd-md5";

const INPUT = new TextEncoder().encode("abc");
/** MD5 of "abc", RFC 1321 appendix A.5. */
const MD5_ABC = "900150983cd24fb0d6963f7d28e17f72";
/** SHA-256 of "abc", FIPS 180-2 appendix B.1. */
const SHA256_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
/** Bun's refusal for a digest it does not implement, which is the refusal the shim exists to pass. */
const BUN_REFUSES_MD5 = "Unrecognized algorithm name";

async function digestHex(algorithm: string, data: BufferSource = INPUT): Promise<string> {
  return Buffer.from(await crypto.subtle.digest(algorithm, data)).toString("hex");
}

async function expectMd5Refused(): Promise<void> {
  await expect(crypto.subtle.digest("MD5", INPUT)).rejects.toThrow(BUN_REFUSES_MD5);
}

describe("the workerd MD5 shim", () => {
  test("Bun refuses MD5 before the shim is installed", async () => {
    await expectMd5Refused();
  });

  test("while installed, MD5 is the node:crypto digest and SHA-256 stays Bun's", async () => {
    const restore = installWorkerdMd5();
    try {
      expect(await digestHex("MD5")).toBe(MD5_ABC);
      expect(await digestHex("MD5")).toBe(createHash("md5").update(INPUT).digest("hex"));
      // A view that starts past byte 0 and a bare ArrayBuffer reach the digest as their own bytes.
      const offsetView = new TextEncoder().encode("xabcx").subarray(1, 4);
      expect(await digestHex("MD5", offsetView)).toBe(MD5_ABC);
      expect(await digestHex("MD5", INPUT.slice().buffer)).toBe(MD5_ABC);
      expect(await digestHex("SHA-256")).toBe(SHA256_ABC);
      expect(await digestHex("SHA-256")).toBe(
        new Bun.CryptoHasher("sha256").update(INPUT).digest("hex"),
      );
    } finally {
      restore();
    }
  });

  test("after restore, MD5 is refused again", async () => {
    const restore = installWorkerdMd5();
    restore();
    expect(Object.hasOwn(crypto.subtle, "digest")).toBe(false);
    await expectMd5Refused();
  });

  test("withWorkerdMd5 gives run the digest and restores after a normal return", async () => {
    const hex = await withWorkerdMd5(() => digestHex("MD5"));
    expect(hex).toBe(MD5_ABC);
    await expectMd5Refused();
  });

  test("withWorkerdMd5 restores even when run throws", async () => {
    await expect(
      withWorkerdMd5(async () => {
        expect(await digestHex("MD5")).toBe(MD5_ABC);
        throw new Error("run failed");
      }),
    ).rejects.toThrow("run failed");
    await expectMd5Refused();
  });
});
