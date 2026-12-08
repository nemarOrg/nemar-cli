import type { CachedSource, ReaderLimits } from "../identifier-readers";
import {
  EDF_HEADER_BYTES,
  type Finding,
  detectEdfFamily,
  isNameLike,
  shapeOf,
} from "../identifier-scan";
import { capText } from "./text-header";

const HEADER_TEXT = new TextDecoder();
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const LABEL_BYTES = 16;
const SAMPLE_COUNT_OFFSET = 216; // Sum of the per-signal field widths before sample counts.
const ANNOTATION_SEPARATOR = "\x14";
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
    for (let from = separator + 1; from < decoded.length; ) {
      const to = decoded.indexOf(ANNOTATION_SEPARATOR, from);
      const { text, cut } = capText(decoded.slice(from, to));
      from = to + 1;
      complete &&= !cut;
      if (!text.split(/\s+/).some((word) => isNameLike(word))) continue;
      findings.push({
        kind: "edf-recording-freetext",
        severity: "identifier",
        field: `annotations[${onset[0]}${Math.abs(seconds)}s]`,
        shape: shapeOf(text),
      });
    }
  }
  return complete;
}

/** Read the EDF+/BDF+ signal headers and the annotation bytes only. */
export async function scanEdfAnnotations(
  source: CachedSource,
  head: Uint8Array,
  findings: Finding[],
  limits: ReaderLimits,
): Promise<boolean> {
  const family = detectEdfFamily(head);
  if (!family) return true;
  const prefix = family.toUpperCase();
  const mode = HEADER_TEXT.decode(head.subarray(192, 197));
  if (mode !== `${prefix}+C` && mode !== `${prefix}+D`) return true;

  const count = integerField(head, 252, 4);
  const headerBytes = integerField(head, 184, 8);
  const declaredRecords = integerField(head, 236, 8);
  if (count < 1 || headerBytes !== EDF_HEADER_BYTES * (count + 1) || !(declaredRecords >= -1)) {
    return false;
  }
  const signals = await source.readExact(EDF_HEADER_BYTES, headerBytes - EDF_HEADER_BYTES);
  if (signals.length !== headerBytes - EDF_HEADER_BYTES) return false;
  const label = `${prefix} Annotations`;
  const sampleBytes = family === "edf" ? 2 : 3;
  const slices: Slice[] = [];
  let recordBytes = 0;
  for (let channel = 0; channel < count; channel++) {
    const samples = integerField(signals, SAMPLE_COUNT_OFFSET * count + 8 * channel, 8);
    if (!(samples > 0)) return false;
    const length = samples * sampleBytes;
    const start = channel * LABEL_BYTES;
    if (HEADER_TEXT.decode(signals.subarray(start, start + LABEL_BYTES)).trimEnd() === label) {
      slices.push({ offset: recordBytes, length });
    }
    recordBytes += length;
  }
  if (slices.length === 0) return false;

  // A recording in progress can declare -1. Its size must be known to locate the last record.
  const payloadBytes = source.size - headerBytes;
  const records = declaredRecords === -1 ? Math.floor(payloadBytes / recordBytes) : declaredRecords;
  const fileBytes = headerBytes + records * recordBytes;
  if (records < 0 || !Number.isSafeInteger(fileBytes)) return false;
  let complete = !Number.isFinite(source.size) || fileBytes === source.size;

  let start = 0;
  let length = 0;
  let firstSlice = 0;
  const totalSlices = records * slices.length;
  const sliceAt = (index: number) => slices[index % slices.length] as Slice;
  async function scanRange(pastLastSlice: number): Promise<boolean> {
    const bytes = await source.readExact(start, length);
    let offset = 0;
    for (let index = firstSlice; index < pastLastSlice && offset < bytes.length; index++) {
      const width = sliceAt(index).length;
      const readAllTals = scanTals(bytes.subarray(offset, offset + width), findings);
      complete &&= readAllTals;
      offset += width;
    }
    return bytes.length === length;
  }

  for (let index = 0; index < totalSlices; index++) {
    const slice = sliceAt(index);
    const recordStart = headerBytes + Math.floor(index / slices.length) * recordBytes;
    const offset = recordStart + slice.offset;
    // Merge touching slices, even across records. Keep each channel's TAL boundary and stop
    // growing the range at the remaining budget so that a readable prefix can still be scanned.
    if (
      length > 0 &&
      (offset !== start + length || length + slice.length > limits.maxBytes - source.tally.bytes)
    ) {
      if (!(await scanRange(index))) return false;
      length = 0;
      firstSlice = index;
    }
    if (length === 0) start = offset;
    length += slice.length;
  }
  if (length > 0 && !(await scanRange(totalSlices))) return false;
  return complete;
}
