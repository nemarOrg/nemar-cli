import { createHash } from "node:crypto";

/**
 * workerd's WebCrypto digests MD5, which the S3 object lock needs for PutObjectRetention's
 * `Content-MD5` (`lockObjectKeys` computes one before its HEAD); Bun's does not ("Unrecognized
 * algorithm name"). A test that runs NEMAR code (a route or a service) in this process gives Bun's
 * `crypto.subtle` digest that one algorithm, through `node:crypto`, so that code sees the runtime
 * the Worker has. The shim is not a stand-in for any NEMAR code, and every other algorithm stays
 * Bun's own.
 */

/**
 * Installs the MD5 shim and returns the function that puts Bun's digest back. A suite that runs
 * the Worker's routes for its whole life holds that function until the suite stops.
 */
export function installWorkerdMd5(): () => void {
  const subtle = crypto.subtle as { digest: SubtleCrypto["digest"] };
  // The shim is an own property that shadows the prototype's method, so restoring removes it, or
  // puts back the own property that was there before, rather than leaving a bound copy behind.
  const own = Object.getOwnPropertyDescriptor(subtle, "digest");
  const real = subtle.digest.bind(crypto.subtle);
  subtle.digest = (async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    const name = typeof algorithm === "string" ? algorithm : algorithm.name;
    if (name.toUpperCase() !== "MD5") return real(algorithm, data);
    const bytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const out = createHash("md5").update(bytes).digest();
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  }) as SubtleCrypto["digest"];
  return () => {
    if (own) {
      Object.defineProperty(subtle, "digest", own);
    } else {
      Reflect.deleteProperty(subtle, "digest");
    }
  };
}

/**
 * Runs `run` with the MD5 shim installed and restores Bun's digest once it settles, including
 * when `run` throws. Use it for one call that needs MD5 and nothing else.
 */
export async function withWorkerdMd5<T>(run: () => Promise<T>): Promise<T> {
  const restore = installWorkerdMd5();
  try {
    return await run();
  } finally {
    restore();
  }
}
