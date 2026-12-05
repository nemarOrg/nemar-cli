/**
 * Streaming parser for NLM's yearly MeSH descriptor file (`desc<year>.gz`, about 313 MB of XML
 * uncompressed), one `<DescriptorRecord>` at a time.
 *
 * NLM serves the file with `Content-Encoding: x-gzip`, so a runtime may hand over the compressed
 * bytes or decode them itself: the parser sniffs the gzip magic bytes instead of trusting headers.
 * It holds at most one record plus one chunk in memory, and it never treats a stream that ends
 * before `</DescriptorRecordSet>` as complete, so a dropped connection cannot pass for a short
 * year.
 */

export interface MeshDescriptorRecord {
  ui: string;
  label: string;
  /** Entry terms in document order, entity-decoded, duplicates kept. */
  terms: string[];
}

export type MeshXmlErrorCode =
  | "not_descriptor_xml"
  | "malformed_record"
  | "truncated"
  | "gzip_error";

export class MeshXmlError extends Error {
  readonly code: MeshXmlErrorCode;
  /** Zero-based index in the file of the record at fault, for `malformed_record`. */
  readonly recordIndex: number | null;

  constructor(
    code: MeshXmlErrorCode,
    message: string,
    opts?: { recordIndex?: number; cause?: unknown },
  ) {
    super(message, opts?.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "MeshXmlError";
    this.code = code;
    this.recordIndex = opts?.recordIndex ?? null;
  }
}

// The root element opens within the first few hundred bytes (XML declaration and DOCTYPE only);
// a body that has not opened it by this point is something else, and is not read to its end.
const MAX_PROLOGUE_CHARS = 64 * 1024;
// The largest desc2026 record is far below this; a record that grows past it has lost its closing
// tag, and reading on would hold the rest of the file in memory.
const MAX_RECORD_CHARS = 8 * 1024 * 1024;

const ROOT_OPEN = /<DescriptorRecordSet[\s>]/;
const RECORD_OPEN = /<DescriptorRecord[\s>]/g;
const RECORD_CLOSE = "</DescriptorRecord>";
const ROOT_CLOSE = "</DescriptorRecordSet>";
// The record's own UI and name are its first children; the same elements recur later inside
// `<DescriptorReferredTo>` (see-related, pharmacological actions), so only the first counts.
const UI_RE = /<DescriptorUI>([^<]*)<\/DescriptorUI>/;
const NAME_RE = /<DescriptorName>\s*<String>([^<]*)<\/String>/;
// `<String>` also names qualifiers, concepts and related descriptors; entry terms are the
// `<Term>` elements inside `<ConceptList>` (the pattern skips `<TermList>` and `<TermUI>`).
const TERM_RE = /<Term(?:\s[^>]*)?>([\s\S]*?)<\/Term>/g;
const STRING_RE = /<String>([^<]*)<\/String>/;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Decode the five XML entities and numeric character references; anything else is kept as is. */
export function decodeXmlText(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith("#")) {
      const cp =
        ref[1] === "x" ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff))
        return String.fromCodePoint(cp);
      return whole;
    }
    return NAMED_ENTITIES[ref] ?? whole;
  });
}

function extractRecord(xml: string, index: number): MeshDescriptorRecord {
  const ui = decodeXmlText(UI_RE.exec(xml)?.[1] ?? "").trim();
  if (ui === "") {
    throw new MeshXmlError("malformed_record", `record ${index} has no DescriptorUI`, {
      recordIndex: index,
    });
  }
  const label = decodeXmlText(NAME_RE.exec(xml)?.[1] ?? "").trim();
  if (label === "") {
    throw new MeshXmlError("malformed_record", `record ${index} (${ui}) has no DescriptorName`, {
      recordIndex: index,
    });
  }
  const terms: string[] = [];
  const conceptsAt = xml.indexOf("<ConceptList>");
  const conceptsEnd = conceptsAt === -1 ? -1 : xml.indexOf("</ConceptList>", conceptsAt);
  if (conceptsAt !== -1 && conceptsEnd === -1) {
    throw new MeshXmlError(
      "malformed_record",
      `record ${index} (${ui}) has an unclosed ConceptList`,
      {
        recordIndex: index,
      },
    );
  }
  if (conceptsAt !== -1) {
    const concepts = xml.slice(conceptsAt, conceptsEnd);
    for (const m of concepts.matchAll(TERM_RE)) {
      const term = decodeXmlText(STRING_RE.exec(m[1])?.[1] ?? "").trim();
      if (term === "") {
        throw new MeshXmlError(
          "malformed_record",
          `record ${index} (${ui}) has a Term without a String`,
          {
            recordIndex: index,
          },
        );
      }
      terms.push(term);
    }
  }
  return { ui, label, terms };
}

/**
 * Hand back a stream of the XML bytes, decompressed when the body starts with the gzip magic
 * bytes (0x1f 0x8b). Reads only as far as the first two bytes.
 */
async function sniffedXmlBytes(
  body: ReadableStream<Uint8Array>,
): Promise<{ gzip: boolean; bytes: ReadableStream<Uint8Array> }> {
  const reader = body.getReader();
  const head: Uint8Array[] = [];
  let headLength = 0;
  let ended = false;
  while (headLength < 2) {
    const { done, value } = await reader.read();
    if (done) {
      ended = true;
      break;
    }
    if (value.byteLength > 0) {
      head.push(value);
      headLength += value.byteLength;
    }
  }
  const magic = head.flatMap((chunk) => Array.from(chunk.subarray(0, 2))).slice(0, 2);
  const gzip = magic[0] === 0x1f && magic[1] === 0x8b;
  const replay = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of head) controller.enqueue(chunk);
      if (ended) controller.close();
    },
    async pull(controller) {
      if (ended) return;
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        controller.close();
      } else {
        controller.enqueue(value);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  if (!gzip) return { gzip, bytes: replay };
  return {
    gzip,
    // Bun's and the Workers' type declarations disagree on DecompressionStream's chunk types.
    bytes: replay.pipeThrough(
      new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>,
    ),
  };
}

/**
 * Parse NLM's descriptor XML, plain or gzip-compressed, yielding one record at a time in file
 * order. `skip: n` discards the first n records without extracting their fields, so a resumed
 * load does not pay for the records it already wrote.
 *
 * Throws {@link MeshXmlError}: `not_descriptor_xml` when the body never opens a
 * `<DescriptorRecordSet>`, `malformed_record` for a record without a UI or label, `truncated` when
 * the stream ends before `</DescriptorRecordSet>`, `gzip_error` when decompression fails. No
 * record is yielded after an error.
 */
export async function* parseMeshDescriptors(
  body: ReadableStream<Uint8Array>,
  opts?: { skip?: number },
): AsyncGenerator<MeshDescriptorRecord> {
  const skip = opts?.skip ?? 0;
  const { gzip, bytes } = await sniffedXmlBytes(body);
  const reader = bytes.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let rootOpen = false;
  let rootClosed = false;
  let index = 0;

  try {
    while (!rootClosed) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (err) {
        throw new MeshXmlError(
          gzip ? "gzip_error" : "truncated",
          gzip
            ? `gzip decompression failed after record ${index}: ${err}`
            : `stream failed after record ${index}: ${err}`,
          { cause: err },
        );
      }
      if (chunk.done) {
        buf += decoder.decode();
      } else {
        buf += decoder.decode(chunk.value, { stream: true });
      }

      if (!rootOpen) {
        const m = ROOT_OPEN.exec(buf);
        if (!m) {
          if (chunk.done || buf.length > MAX_PROLOGUE_CHARS) {
            throw new MeshXmlError(
              "not_descriptor_xml",
              "body has no <DescriptorRecordSet> root element",
            );
          }
          continue;
        }
        rootOpen = true;
        buf = buf.slice(m.index + m[0].length);
      }

      // Consume every complete record in the buffer, then keep only the unfinished tail.
      let pos = 0;
      for (;;) {
        RECORD_OPEN.lastIndex = pos;
        const open = RECORD_OPEN.exec(buf);
        // The root can only close in the gap before the next record; searching the whole buffer
        // for it at every record would make a large chunk cost quadratic time.
        const gapEnd = open ? open.index : buf.length;
        const rootInGap = buf.substring(pos, gapEnd).indexOf(ROOT_CLOSE);
        if (rootInGap !== -1) {
          rootClosed = true;
          pos += rootInGap + ROOT_CLOSE.length;
          break;
        }
        if (!open) {
          // Keep enough of the tail to catch an opening or closing tag split across chunks.
          pos = Math.max(pos, buf.length - ROOT_CLOSE.length);
          break;
        }
        const close = buf.indexOf(RECORD_CLOSE, open.index);
        if (close === -1) {
          pos = open.index;
          if (buf.length - pos > MAX_RECORD_CHARS) {
            throw new MeshXmlError("malformed_record", `record ${index} has no closing tag`, {
              recordIndex: index,
            });
          }
          break;
        }
        const end = close + RECORD_CLOSE.length;
        if (index >= skip) {
          const record = extractRecord(buf.slice(open.index, end), index);
          index += 1;
          yield record;
        } else {
          index += 1;
        }
        pos = end;
      }
      buf = buf.slice(pos);

      if (chunk.done && !rootClosed) {
        throw new MeshXmlError(
          "truncated",
          `stream ended after record ${index} before ${ROOT_CLOSE}`,
        );
      }
      if (chunk.done) break;
    }
  } finally {
    // An early return by the consumer, or an error, stops the upstream body as well.
    reader.cancel().catch(() => {});
  }
}
