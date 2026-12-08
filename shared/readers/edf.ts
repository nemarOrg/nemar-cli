import type { CachedSource, ReaderLimits, ReaderResult } from "../identifier-readers";
import { EDF_HEADER_BYTES, type Finding, detectEdfFamily, shapeOf } from "../identifier-scan";
import { personNameIn } from "./eeglab";
import { capText } from "./text-header";

const HEADER_TEXT = new TextDecoder();
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const LABEL_BYTES = 16;
const SAMPLE_COUNT_OFFSET = 216; // Sum of the per-signal field widths before sample counts.
const MAX_ANNOTATION_GAP = 64 * 1024;
const MAX_READS_AFTER_FIXED_HEADER = 64;
const ANNOTATION_SEPARATOR = "\x14";
const ANNOTATION_NEUTRAL_WORDS = new Set(["button", "obstructive", "photic"]);
// biome-ignore lint/suspicious/noControlCharactersInRegex: EDF+ uses byte 21 before the duration.
const TAL_TIME = /^([+-]\d+(?:\.\d+)?)(?:\x15\d+(?:\.\d+)?)?$/;

function integerField(bytes: Uint8Array, offset: number, width: number): number {
  const text = HEADER_TEXT.decode(bytes.subarray(offset, offset + width)).trim();
  return /^-?\d+$/.test(text) ? Number(text) : Number.NaN;
}

interface Slice {
  offset: number;
  length: number;
}

/** Parse each TAL inside one signal's part of one record, including its NUL terminator. */
function scanTals(bytes: Uint8Array, findings: Finding[]): boolean {
  let complete = true;
  for (let start = 0; start < bytes.length; ) {
    if (bytes[start] === 0) {
      start++;
      continue;
    }
    const end = bytes.indexOf(0, start);
    if (end === -1) return false;
    const tal = bytes.subarray(start, end);
    start = end + 1;
    let decoded: string;
    try {
      decoded = UTF8.decode(tal);
    } catch {
      complete = false;
      continue;
    }
    const separator = decoded.indexOf(ANNOTATION_SEPARATOR);
    const onset = TAL_TIME.exec(decoded.slice(0, separator))?.[1];
    const seconds = Number(onset);
    if (
      separator < 0 ||
      separator === decoded.length - 1 ||
      !decoded.endsWith(ANNOTATION_SEPARATOR) ||
      onset === undefined ||
      !Number.isFinite(seconds)
    ) {
      complete = false;
      continue;
    }
    let from = separator + 1;
    for (let to = decoded.indexOf(ANNOTATION_SEPARATOR, from); to >= 0; ) {
      const { text, cut } = capText(decoded.slice(from, to));
      from = to + 1;
      to = decoded.indexOf(ANNOTATION_SEPARATOR, from);
      complete &&= !cut;
      const name = personNameIn(text, ANNOTATION_NEUTRAL_WORDS);
      if (name === null) continue;
      findings.push({
        kind: "edf-annotation-name",
        severity: "review",
        field: `annotations[${onset[0]}${Math.abs(seconds)}s]`,
        shape: shapeOf(name),
      });
    }
  }
  return complete;
}

/**
 * Plan a prefix of whole EDF+/BDF+ records before fetching their annotation ranges. Bridged
 * waveform bytes count against the byte budget and are skipped by the TAL parser. At most 64
 * reads follow the fixed header, including the signal table.
 *
 * The fixed-header screen previously returned complete without visiting any annotations.
 * Reaching the annotation plan's budget adds a coverage note so long recordings keep that
 * verdict when the inspected prefix has no findings. A damaged header or TAL still reads partial.
 */
export async function scanEdfAnnotations(
  source: CachedSource,
  head: Uint8Array,
  findings: Finding[],
  limits: ReaderLimits,
): Promise<ReaderResult> {
  const headerOnly = { findings, coverage: "complete" } as const;
  const incomplete = { findings, coverage: "partial", incomplete: "person-field-unread" } as const;
  const family = detectEdfFamily(head);
  if (!family) return headerOnly;
  const prefix = family.toUpperCase();
  const mode = HEADER_TEXT.decode(head.subarray(192, 197));
  if (mode !== `${prefix}+C` && mode !== `${prefix}+D`) return headerOnly;

  const count = integerField(head, 252, 4);
  const headerBytes = integerField(head, 184, 8);
  const declaredRecords = integerField(head, 236, 8);
  if (count < 1 || headerBytes !== EDF_HEADER_BYTES * (count + 1) || !(declaredRecords >= -1)) {
    return incomplete;
  }
  const signals = await source.readExact(EDF_HEADER_BYTES, headerBytes - EDF_HEADER_BYTES);
  if (signals.length !== headerBytes - EDF_HEADER_BYTES) return incomplete;
  const label = `${prefix} Annotations`;
  const annotationChannels = Array.from({ length: count }, (_, channel) => {
    const start = channel * LABEL_BYTES;
    return HEADER_TEXT.decode(signals.subarray(start, start + LABEL_BYTES)).trimEnd() === label;
  });
  if (!annotationChannels.includes(true)) return headerOnly;

  const sampleBytes = family === "edf" ? 2 : 3;
  const slices: Slice[] = [];
  let recordBytes = 0;
  for (let channel = 0; channel < count; channel++) {
    const samples = integerField(signals, SAMPLE_COUNT_OFFSET * count + 8 * channel, 8);
    if (!(samples > 0)) return incomplete;
    const length = samples * sampleBytes;
    if (annotationChannels[channel]) slices.push({ offset: recordBytes, length });
    recordBytes += length;
  }
  // A recording in progress can declare -1. Its size must be known to locate the last record.
  const payloadBytes = source.size - headerBytes;
  const records = declaredRecords === -1 ? Math.floor(payloadBytes / recordBytes) : declaredRecords;
  const fileBytes = headerBytes + records * recordBytes;
  if (records < 0 || !Number.isSafeInteger(fileBytes)) return incomplete;
  let complete = !Number.isFinite(source.size) || fileBytes === source.size;

  const sliceAt = (index: number): Slice => {
    const slice = slices[index % slices.length] as Slice;
    const recordStart = headerBytes + Math.floor(index / slices.length) * recordBytes;
    return { offset: recordStart + slice.offset, length: slice.length };
  };
  const readBudget =
    Math.min(1 + MAX_READS_AFTER_FIXED_HEADER, limits.maxReads) - source.tally.reads;
  let bytesLeft = limits.maxBytes - source.tally.bytes;
  const rangeStarts: number[] = [];
  let lastEnd: number | undefined;
  let index = 0;
  for (; index < records * slices.length; index++) {
    const { offset, length } = sliceAt(index);
    const gap = lastEnd === undefined ? Number.POSITIVE_INFINITY : offset - lastEnd;
    const bridge = gap <= MAX_ANNOTATION_GAP;
    const cost = length + (bridge ? gap : 0);
    if (cost > bytesLeft || (!bridge && rangeStarts.length >= readBudget)) break;
    if (!bridge) rangeStarts.push(index);
    bytesLeft -= cost;
    lastEnd = offset + length;
  }

  // Drop any slices the plan could fit from a record whose other annotation slices could not fit.
  const recordsRead = Math.floor(index / slices.length);
  const stop = recordsRead * slices.length;
  for (const [range, first] of rangeStarts.entries()) {
    if (first >= stop) break;
    const pastLast = Math.min(rangeStarts[range + 1] ?? stop, stop);
    const start = sliceAt(first).offset;
    const last = sliceAt(pastLast - 1);
    const length = last.offset + last.length - start;
    const bytes = await source.readExact(start, length);
    for (let current = first; current < pastLast; current++) {
      const slice = sliceAt(current);
      const from = slice.offset - start;
      if (from >= bytes.length) break;
      const readAllTals = scanTals(bytes.subarray(from, from + slice.length), findings);
      complete &&= readAllTals;
    }
    if (bytes.length !== length) return incomplete;
  }
  const result = complete ? headerOnly : incomplete;
  return recordsRead === records
    ? result
    : {
        ...result,
        annotationsPartiallyRead: { files: 1, records_read: recordsRead, records_total: records },
      };
}
