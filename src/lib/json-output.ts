function isBrokenPipe(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EPIPE"
  );
}

/** Write a complete JSON document before a command can exit, including on a pipe. */
export function writeJson(value: unknown, space?: number): Promise<void> {
  return writeJsonText(`${JSON.stringify(value, null, space)}\n`);
}

/**
 * {@link writeJson} for a document that another server wrote: every control, format and separator
 * character that JSON lets stand as it is (U+009B and U+202E act on a terminal) is written as its
 * `\\u` escape, so the text is safe to look at and still parses to the same document.
 */
export function writeUntrustedJson(value: unknown, space?: number): Promise<void> {
  // The line breaks between members are the serializer's own: inside a string it escapes them.
  const escaped = JSON.stringify(value, null, space).replace(
    /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) =>
      Array.from(
        { length: character.length },
        (_, at) => `\\u${character.charCodeAt(at).toString(16).padStart(4, "0")}`,
      ).join(""),
  );
  return writeJsonText(`${escaped}\n`);
}

/** Also used for documents whose serialization is defined elsewhere (re-pull plan files). */
export async function writeJsonText(text: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onStreamError = (error: Error) => {
      process.stdout.off("error", onStreamError);
      if (settled) {
        if (!isBrokenPipe(error)) throw error;
        return;
      }
      settled = true;
      if (isBrokenPipe(error)) resolve();
      else reject(error);
    };
    process.stdout.on("error", onStreamError);
    process.stdout.write(text, (error) => {
      if (!error) {
        process.stdout.off("error", onStreamError);
        if (!settled) {
          settled = true;
          resolve();
        }
        return;
      }
      if (!settled) {
        settled = true;
        if (isBrokenPipe(error)) resolve();
        else {
          process.stdout.off("error", onStreamError);
          reject(error);
        }
      }
    });
  });
}
