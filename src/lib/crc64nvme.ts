/**
 * CRC-64/NVME, the full-object checksum S3 calls `CRC64NVME` (#2900).
 *
 * Bun and Node ship no CRC64, so this is the table-driven form: polynomial 0xad93d23594c93659,
 * reflected (0x9a6c9329ac4bc9b5), initial value and final XOR all ones, input and output
 * reflected. The 64-bit state is two unsigned 32-bit halves, so a byte costs two table reads and
 * no BigInt; a recovery hashes hundreds of gigabytes through this.
 *
 * The known-answer vectors in `test/crc64nvme.unit.test.ts` are the parameters and check value
 * of the "CRC-64/NVME" entry of the reveng catalogue of parametrised CRC algorithms (check
 * 0xae8b14860a799888 for the ASCII digits "123456789"), which is the NVM Express NVM Command Set
 * specification's 64-bit CRC.
 */

const TABLE_LO = new Uint32Array(256);
const TABLE_HI = new Uint32Array(256);
{
  const POLY_HI = 0x9a6c9329;
  const POLY_LO = 0xac4bc9b5;
  for (let i = 0; i < 256; i++) {
    let hi = 0;
    let lo = i;
    for (let bit = 0; bit < 8; bit++) {
      const carry = lo & 1;
      lo = ((lo >>> 1) | (hi << 31)) >>> 0;
      hi >>>= 1;
      if (carry) {
        hi = (hi ^ POLY_HI) >>> 0;
        lo = (lo ^ POLY_LO) >>> 0;
      }
    }
    TABLE_HI[i] = hi;
    TABLE_LO[i] = lo;
  }
}

/** A running CRC-64/NVME: `update` with each chunk in order, then one of the digests. */
export class Crc64Nvme {
  private hi = 0xffffffff;
  private lo = 0xffffffff;

  update(data: Uint8Array): this {
    let hi = this.hi;
    let lo = this.lo;
    for (let i = 0; i < data.length; i++) {
      const index = (lo ^ (data[i] as number)) & 0xff;
      lo = (((lo >>> 8) | (hi << 24)) ^ (TABLE_LO[index] as number)) >>> 0;
      hi = ((hi >>> 8) ^ (TABLE_HI[index] as number)) >>> 0;
    }
    this.hi = hi;
    this.lo = lo;
    return this;
  }

  /** The eight bytes, big-endian, as S3 encodes them before base64. */
  private bytes(): Buffer {
    const out = Buffer.alloc(8);
    out.writeUInt32BE((this.hi ^ 0xffffffff) >>> 0, 0);
    out.writeUInt32BE((this.lo ^ 0xffffffff) >>> 0, 4);
    return out;
  }

  hex(): string {
    return this.bytes().toString("hex");
  }

  /** The value of `x-amz-checksum-crc64nvme` and of `ChecksumCRC64NVME`. */
  base64(): string {
    return this.bytes().toString("base64");
  }
}
