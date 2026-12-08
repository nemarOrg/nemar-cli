import { readSync, writeSync } from "node:fs";
import type { RangeSource } from "../../shared/identifier-readers.js";
import type { PatchRange } from "../../shared/scrub/fif-patch.js";

export function readFileRange(fd: number, offset: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let read = 0;
  while (read < length) {
    const count = readSync(fd, bytes, read, length - read, offset + read);
    if (count === 0) break;
    read += count;
  }
  return bytes.subarray(0, read);
}

export function fileRangeSource(fd: number, size: number): RangeSource {
  return {
    size,
    read: async (offset, length) =>
      readFileRange(fd, offset, Math.max(0, Math.min(length, size - offset))),
  };
}

/** Write to a private copy, then check every range before the caller installs it. */
export function writePatchRanges(fd: number, ranges: readonly PatchRange[], size: number): void {
  for (const { offset, bytes } of ranges) {
    if (
      offset < 0 ||
      offset + bytes.length > size ||
      writeSync(fd, bytes, 0, bytes.length, offset) !== bytes.length ||
      Buffer.compare(readFileRange(fd, offset, bytes.length), bytes) !== 0
    ) {
      throw new Error("a patch range failed its write or read-back");
    }
  }
}
