/**
 * Reading the body of an answer up to a bound, so that a server that never stops sending, or one
 * that sends far more than its route should, costs a fixed amount of memory (the caller's half of
 * `shared/contract/backend.ts`, "READING"). Part of an answer is never taken for the answer: past
 * the bound the read stops and throws.
 */

/** A body that is longer than the bound its reader was given. */
export class BodyTooLongError extends Error {
  constructor(readonly maxBytes: number) {
    super(`the answer is longer than ${maxBytes} bytes`);
    this.name = "BodyTooLongError";
  }
}

/**
 * The whole body of `response` as text, or a {@link BodyTooLongError} as soon as more than
 * `maxBytes` bytes of it (after decompression) have arrived; the rest is then never read.
 */
export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLongError(maxBytes);
    }
    text += decoder.decode(value, { stream: true });
  }
}
