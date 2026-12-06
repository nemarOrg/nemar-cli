/**
 * Known answers for CRC-64/NVME (`src/lib/crc64nvme.ts`), the checksum a recovered multipart
 * object is completed under (#2900).
 *
 * The check value is the "CRC-64/NVME" entry of the reveng catalogue of parametrised CRC
 * algorithms (width 64, poly 0xad93d23594c93659, init and xorout all ones, reflected in and out,
 * check 0xae8b14860a799888). The empty input follows from the parameters: init XOR xorout. The
 * rest is agreement with a second implementation written apart from this one, the S3 stand-in's
 * table-driven BigInt form (one 64-bit state, where this one keeps two 32-bit halves), over inputs
 * of several length classes; chunking is checked at every cut of the check input.
 */

import { expect, test } from "bun:test";
import { Crc64Nvme } from "../src/lib/crc64nvme";
import { s3ChecksumOf } from "./scrub/helpers/s3-standin";

const ascii = (s: string) => new TextEncoder().encode(s);

test("the catalogue's check value for the digits 123456789", () => {
  expect(new Crc64Nvme().update(ascii("123456789")).hex()).toBe("ae8b14860a799888");
  expect(new Crc64Nvme().update(ascii("123456789")).base64()).toBe(
    Buffer.from("ae8b14860a799888", "hex").toString("base64"),
  );
});

test("no input is zero", () => {
  expect(new Crc64Nvme().hex()).toBe("0000000000000000");
  expect(new Crc64Nvme().update(new Uint8Array(0)).hex()).toBe("0000000000000000");
});

test("chunking does not change the value", () => {
  const whole = new Crc64Nvme().update(ascii("123456789")).hex();
  for (let cut = 0; cut <= 9; cut++) {
    const split = new Crc64Nvme()
      .update(ascii("123456789".slice(0, cut)))
      .update(ascii("123456789".slice(cut)))
      .hex();
    expect(split).toBe(whole);
  }
});

test("agrees with the stand-in's separate implementation on other inputs", () => {
  let x = 2463534242;
  for (const length of [1, 2, 7, 8, 9, 255, 256, 257, 4096, 65537]) {
    const data = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      x ^= x << 13;
      x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      data[i] = x & 0xff;
    }
    expect(new Crc64Nvme().update(data).base64()).toBe(s3ChecksumOf("crc64nvme", data) as string);
  }
  // Bytes with the high bit set, where a signed shift would go wrong.
  const high = new Uint8Array(1024).fill(0xff);
  expect(new Crc64Nvme().update(high).base64()).toBe(s3ChecksumOf("crc64nvme", high) as string);
});
