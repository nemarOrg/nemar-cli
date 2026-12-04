/**
 * The NIfTI reader (`.nii`, `.nii.gz`; openneuro-24h plan, card R2). It reads the NIfTI-1 or
 * NIfTI-2 header and its extensions, and never the image: nothing at or past `vox_offset` is
 * parsed, so a face in the image is not checked here (defacing is issue #2720).
 *
 * Layout (the NIfTI-1 and NIfTI-2 header specifications, nifti.nimh.nih.gov):
 *
 * - **NIfTI-1**: a 348-byte header (`sizeof_hdr` 348, magic `n+1` or `ni1` at byte 344) with the
 *   text fields `data_type` (10 bytes) and `db_name` (18) left from ANALYZE 7.5, `descrip` (80),
 *   `aux_file` (24) and `intent_name` (16).
 * - **NIfTI-2**: a 540-byte header (`sizeof_hdr` 540, magic `n+2` at byte 4) with `descrip`,
 *   `aux_file` and `intent_name`, and no `db_name` or `data_type`.
 * - Either is followed by a 4-byte extension flag and, when its first byte is not 0, extensions
 *   (`esize`, `ecode`, `esize - 8` bytes of data) up to `vox_offset`. Both byte orders are read:
 *   `sizeof_hdr` says which.
 * - A `.nii.gz` is gzip (RFC 1952). Only its prefix is inflated, as far as the header and
 *   extensions need; the inflater works in 4 KiB steps of compressed input, so it may run one
 *   step past `vox_offset`, and those bytes are dropped unread.
 *
 * The rules (card R2, owner decision of 2026-12-03):
 *
 * - `descrip`, `aux_file`, `intent_name`, `db_name` and `data_type`, the AFNI (code 4) and comment
 *   (code 6) extensions, and a gzip member's `FNAME` and `FCOMMENT`: the free-text rules of the
 *   text-header readers (`freeTextFindings`): a home-directory path is `local-user-path` and an
 *   email address or phone number `nifti-freetext`, both review.
 * - A DICOM extension (code 2), read element by element (`dicomElements`) in the byte order its
 *   transfer syntax names (`DICOM_RULES` lists every element read):
 *   - PatientName (0010,0010), OtherPatientNames (0010,1001), PatientBirthName (0010,1005) and
 *     PatientMotherBirthName (0010,1060): `nifti-dicom-patient-name` (identifier), unless empty,
 *     a placeholder or the file's BIDS subject label;
 *   - PatientAddress (0010,1040) and PatientTelephoneNumbers (0010,2154):
 *     `nifti-dicom-patient-contact` (identifier), unless empty or a placeholder;
 *   - PatientBirthDate (0010,0030) finer than the year: `nifti-dicom-birthdate` (identifier); a
 *     year-only date (1 January) names no day, as the scanner's birth-date rule says;
 *   - PatientID (0010,0020) and OtherPatientIDs (0010,1000) that are not the BIDS subject label (or
 *     empty, or a placeholder): `nifti-dicom-patient-id` (review);
 *   - StudyDate, SeriesDate, AcquisitionDate, ContentDate (0008,0020 to 0008,0023) and
 *     AcquisitionDateTime (0008,002A) finer than the year, in `YYYYMMDD` or the ACR-NEMA
 *     `YYYY.MM.DD`: `nifti-dicom-date`, a date kind like `edf-startdate` (review);
 *   - ImageComments (0020,4000), PatientComments (0010,4000) and the study, series, procedure and
 *     diagnosis descriptions: the free-text rules;
 *   - nothing else: an operator, a physician or an institution names no participant and is not
 *     scanned, as EEGLAB's `filepath` is not.
 * - Any other extension code is skipped unread, and counted in the header's `skipped`; one whose
 *   code can carry text (any but the numeric codes of {@link NIFTI_BINARY_ECODES}: XCEDE, MIND's
 *   identifier, CIFTI-2, an unregistered code) makes the read `partial` (`person-field-unread`).
 *
 * Coverage: `complete` when the header and every extension before `vox_offset` were read. The
 * header region is read up to {@link NIFTI_MAX_HEADER_BYTES} (1 MiB); an AFNI or comment extension
 * that runs past it is read to its end, up to {@link NIFTI_MAX_TEXT_EXTENSION_BYTES} (16 MiB) from
 * the start of the file. Extensions that run past what may be read are `partial` (`limit`); an
 * extension or DICOM element that runs past its bounds, or a `vox_offset` that is not a finite
 * number with the extension flag set, is `partial` (`corrupt`); a DICOM extension in a transfer
 * syntax whose dataset is deflated is `partial` (`unsupported-filter`); a
 * 348-byte header without the NIfTI magic (ANALYZE 7.5, whose `data_history` holds more fields than
 * these, `patient_id` among them) is screened by the five text fields above and is `partial`
 * (`person-field-unread`), since the others are not read; a
 * 540-byte header without NIfTI-2's magic is read for its three text fields and not for its
 * extensions, so it is `partial` (`person-field-unread`). A file whose `sizeof_hdr` is neither 348
 * nor 540 in either byte order is `partial` (`corrupt`), with no finding, unless it is a macOS
 * AppleDouble or AppleSingle file (`._name.nii.gz`), which is another format (`not-applicable`). A
 * file shorter than its header is `partial` (`corrupt`); a gzip name or comment past 64 KiB, or a
 * prefix that inflates past `maxInflatedBytes`, is `partial` (`limit`). Every `limit` and
 * `unsupported-filter` is reported as `person-field-unread` (ADR 0153, lead ruling 2026-12-03):
 * what such a read leaves
 * unread is a header text field, a gzip name or comment, or an extension (a DICOM extension's
 * patient elements, AFNI or comment text), each of which can name a person, so no acknowledgment
 * credits it. Like every reader, this module imports
 * the registry only as types, so nothing here throws the registry's errors.
 */

import type {
  FormatReader,
  RangeSource,
  ReaderIncompleteReason,
  ReaderLimits,
  ReaderResult,
} from "../identifier-readers";
import { type Finding, hasDateFinerThanYear, shapeOf } from "../identifier-scan";
import { EMPTY_VALUES } from "./hdf5-generic";
import { bidsSubjectLabel } from "./snirf";
import { FREE_TEXT_MAX_CHARS, freeTextFindings } from "./text-header";

/** The most of a file's prefix (header and extensions) the reader reads; past it, `limit`. */
export const NIFTI_MAX_HEADER_BYTES = 1024 * 1024;

/**
 * The furthest a text extension (AFNI or comment) is read, from the start of the file: past
 * {@link NIFTI_MAX_HEADER_BYTES}, only to the end of such an extension.
 */
export const NIFTI_MAX_TEXT_EXTENSION_BYTES = 16 * 1024 * 1024;

/** The longest gzip member header (`FEXTRA`, `FNAME`, `FCOMMENT`) the reader reads. */
const GZIP_HEADER_MAX_BYTES = 64 * 1024;

/** Compressed bytes handed to the inflater at a time. */
const GZIP_STEP = 4 * 1024;

/**
 * The reader's limits. Bytes: the longest prefix (a text extension's), and as much again for a
 * `.nii.gz` whose prefix does not compress. Reads: 64 KiB pages of that. Inflated bytes: the
 * prefix and the last 4 KiB step's overshoot (deflate expands at most about 1032:1).
 */
export const NIFTI_READER_LIMITS: ReaderLimits = {
  maxBytes: 2 * NIFTI_MAX_TEXT_EXTENSION_BYTES + GZIP_HEADER_MAX_BYTES,
  maxReads: 1024,
  maxInflatedBytes: NIFTI_MAX_TEXT_EXTENSION_BYTES + 1032 * GZIP_STEP,
  timeMs: 60_000,
};

const NIFTI1_BYTES = 348;
const NIFTI2_BYTES = 540;

/** Extension codes with rules. */
const ECODE_DICOM = 2;
const ECODE_AFNI = 4;
const ECODE_COMMENT = 6;

/**
 * The extension codes of the NIfTI registry (`nifti1.h`) whose content is numbers only: MIND's
 * b-values (20), spherical directions (22), tensor components (24) and spherical-harmonic orders
 * (26), and variable frame timing (34). Skipped unread, they leave no text behind. Any other code
 * this reader does not parse (XCEDE 8, MIND's identifier 18, CIFTI-2 32, a code not in the
 * registry, ...) can carry text, so leaving it unread is `person-field-unread` (ADR 0153, #2826).
 */
export const NIFTI_BINARY_ECODES: ReadonlySet<number> = new Set([20, 22, 24, 26, 34]);

/** A header text field: the name findings carry, its offset and its length, per format. */
const NIFTI1_TEXT: readonly (readonly [string, number, number])[] = [
  ["data_type", 4, 10],
  ["db_name", 14, 18],
  ["descrip", 148, 80],
  ["aux_file", 228, 24],
  ["intent_name", 328, 16],
];
const NIFTI2_TEXT: readonly (readonly [string, number, number])[] = [
  ["descrip", 240, 80],
  ["aux_file", 320, 24],
  ["intent_name", 508, 16],
];

/** What the reader parsed of a file: the oracle's fields (`scripts/dev/nifti-oracle.py`). */
export interface NiftiHeader {
  /** `other`: the content is another format (a macOS AppleDouble file), so `not-applicable`. */
  format: "nifti1" | "nifti2" | "analyze" | "other";
  endian: "little" | "big";
  /** `vox_offset` as the header gives it (NIfTI-1 stores it as a float). */
  voxOffset: number;
  /** The header text fields, each decoded as Latin-1 with its trailing NULs dropped. */
  fields: Record<string, string>;
  /** Each extension read before `vox_offset`, in order. */
  extensions: { code: number; size: number }[];
  /** Extensions with a code no rule reads, skipped unread. */
  skipped: number;
  /** Of those, the ones whose code can carry text (not in {@link NIFTI_BINARY_ECODES}). */
  skippedText: number;
  /** A `.nii.gz` member's `FNAME` and `FCOMMENT`, when it has them. */
  gzip?: { fname?: string; fcomment?: string };
  /** Why the read stopped short, when it did. */
  incomplete?: ReaderIncompleteReason;
  /** The extension data with rules, for the scan (never reported). */
  texts: { code: number; data: Uint8Array }[];
  /** The text fields' and gzip fields' bytes, for the scan's own decoding (never reported). */
  raw: { fields: Record<string, Uint8Array>; fname?: Uint8Array; fcomment?: Uint8Array };
}

// ---------------------------------------------------------------------------------------
// Reading the prefix
// ---------------------------------------------------------------------------------------

/** A file's first bytes, plain or inflated. `get(n)` returns the first n, or all there are. */
interface Prefix {
  get(n: number): Promise<Uint8Array>;
  close(): Promise<void>;
  /** The prefix ended at the inflate limit, not at the file's end. */
  limited: boolean;
}

function plainPrefix(src: RangeSource): Prefix {
  return { get: (n) => src.read(0, n), close: async () => {}, limited: false };
}

/** Bytes up to the first NUL from `at`, or null when there is no NUL before `max`. */
function zeroTerminated(bytes: Uint8Array, at: number): { text: Uint8Array; next: number } | null {
  const end = bytes.indexOf(0, at);
  if (end < 0) return null;
  return { text: bytes.subarray(at, end), next: end + 1 };
}

/**
 * The gzip member header's `FNAME` and `FCOMMENT`. A header that does not end within
 * {@link GZIP_HEADER_MAX_BYTES} is `limit`; one that is cut short is `corrupt`.
 */
async function gzipHeader(
  src: RangeSource,
): Promise<{ fname?: Uint8Array; fcomment?: Uint8Array } | "corrupt" | "limit"> {
  const head = await src.read(0, GZIP_HEADER_MAX_BYTES);
  if (head.length < 10 || head[2] !== 8) return "corrupt";
  const flags = head[3] as number;
  let at = 10;
  if (flags & 0x04) {
    if (at + 2 > head.length) return "corrupt";
    at += 2 + ((head[at] as number) | ((head[at + 1] as number) << 8));
  }
  const out: { fname?: Uint8Array; fcomment?: Uint8Array } = {};
  for (const [flag, key] of [
    [0x08, "fname"],
    [0x10, "fcomment"],
  ] as const) {
    if (!(flags & flag)) continue;
    const field = zeroTerminated(head, at);
    if (!field) {
      return head.length >= GZIP_HEADER_MAX_BYTES ? "limit" : "corrupt";
    }
    out[key] = field.text;
    at = field.next;
  }
  if (at > head.length) return "corrupt";
  return out;
}

/**
 * The inflated prefix of a gzip file. Compressed bytes are fed {@link GZIP_STEP} at a time, only
 * while the caller needs more; inflated bytes count against `maxInflatedBytes`, and past it the
 * prefix ends there with `limited` set. A stream that ends or fails to inflate before `n` bytes
 * returns what it gave: the caller reads a short prefix as the file's end.
 */
function gzipPrefix(src: RangeSource, limits: ReaderLimits): Prefix {
  let at = 0;
  let sourceError: { error: unknown } | undefined;
  const compressed = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let got: Uint8Array;
      try {
        got = await src.read(at, GZIP_STEP);
      } catch (error) {
        sourceError ??= { error };
        throw error;
      }
      at += got.length;
      if (got.length > 0) controller.enqueue(got);
      if (got.length < GZIP_STEP) controller.close();
    },
  });
  const reader = compressed
    .pipeThrough(
      new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>,
    )
    .getReader();
  const chunks: Uint8Array[] = [];
  let have = 0;
  let ended = false;
  const prefix: Prefix = {
    limited: false,
    async get(n) {
      while (have < n && !ended) {
        let chunk: { done: boolean; value?: Uint8Array };
        try {
          chunk = await reader.read();
        } catch {
          // A failed source surfaces as itself; a stream that does not inflate ends here.
          if (sourceError !== undefined) throw sourceError.error;
          ended = true;
          break;
        }
        if (chunk.done || chunk.value === undefined) {
          ended = true;
          break;
        }
        if (have + chunk.value.length > limits.maxInflatedBytes) {
          prefix.limited = true;
          ended = true;
          break;
        }
        have += chunk.value.length;
        chunks.push(chunk.value);
      }
      const out = new Uint8Array(Math.min(n, have));
      let filled = 0;
      for (const c of chunks) {
        if (filled >= out.length) break;
        const piece = c.subarray(0, out.length - filled);
        out.set(piece, filled);
        filled += piece.length;
      }
      return out;
    },
    async close() {
      await reader.cancel().catch(() => {});
    },
  };
  return prefix;
}

// ---------------------------------------------------------------------------------------
// The header
// ---------------------------------------------------------------------------------------

/** ISO 8859-1, byte for code point (the WHATWG "latin1" label decodes Windows-1252 instead). */
const latin1 = (bytes: Uint8Array) => {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
};

/** A fixed-length text field: its bytes with trailing NULs dropped (internal ones kept). */
function fieldBytes(bytes: Uint8Array, offset: number, length: number): Uint8Array {
  let end = offset + length;
  while (end > offset && bytes[end - 1] === 0) end--;
  return bytes.subarray(offset, end);
}

const startsWith = (bytes: Uint8Array, at: number, magic: readonly number[]) =>
  magic.every((b, i) => bytes[at + i] === b);
/** `n+1\0` and `ni1\0`; `n+2\0` and `ni2\0` (NIfTI-2's magic goes on `\r\n\032\n`). */
const MAGIC1 = [
  [0x6e, 0x2b, 0x31, 0x00],
  [0x6e, 0x69, 0x31, 0x00],
] as const;
/** AppleDouble (`00 05 16 07`) and AppleSingle (`00 05 16 00`). */
const APPLE_MAGIC = [
  [0x00, 0x05, 0x16, 0x07],
  [0x00, 0x05, 0x16, 0x00],
] as const;
const MAGIC2 = [
  [0x6e, 0x2b, 0x32, 0x00],
  [0x6e, 0x69, 0x32, 0x00],
] as const;

/**
 * Read the header and extensions of a NIfTI file, never past `vox_offset` (nor past
 * {@link NIFTI_MAX_HEADER_BYTES}). `gzip` says whether the file is gzip: by its first two bytes,
 * whatever its name says. A file shorter than its header is `corrupt`.
 */
export async function readNiftiHeader(
  src: RangeSource,
  limits: ReaderLimits = NIFTI_READER_LIMITS,
): Promise<NiftiHeader> {
  const magic = await src.read(0, 2);
  const gzip = magic[0] === 0x1f && magic[1] === 0x8b;
  let gz: { fname?: Uint8Array; fcomment?: Uint8Array } | undefined;
  if (gzip) {
    const header = await gzipHeader(src);
    if (typeof header === "string") return broken(header);
    gz = header;
  }
  const prefix = gzip ? gzipPrefix(src, limits) : plainPrefix(src);
  try {
    const header = await readHeader(prefix);
    if (gz && (gz.fname !== undefined || gz.fcomment !== undefined)) {
      header.gzip = {};
      if (gz.fname !== undefined) header.gzip.fname = latin1(gz.fname);
      if (gz.fcomment !== undefined) header.gzip.fcomment = latin1(gz.fcomment);
      header.raw.fname = gz.fname;
      header.raw.fcomment = gz.fcomment;
    }
    return header;
  } finally {
    await prefix.close();
  }
}

function broken(reason: ReaderIncompleteReason): NiftiHeader {
  return {
    format: "nifti1",
    endian: "little",
    voxOffset: 0,
    fields: {},
    extensions: [],
    skipped: 0,
    skippedText: 0,
    incomplete: reason,
    texts: [],
    raw: { fields: {} },
  };
}

async function readHeader(prefix: Prefix): Promise<NiftiHeader> {
  const first = await prefix.get(NIFTI1_BYTES);
  const short = () => broken(prefix.limited ? "limit" : "corrupt");
  if (first.length < 4) return short();
  const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
  let little = true;
  let size = view.getInt32(0, true);
  if (size !== NIFTI1_BYTES && size !== NIFTI2_BYTES) {
    little = false;
    size = view.getInt32(0, false);
  }
  if (size !== NIFTI1_BYTES && size !== NIFTI2_BYTES) {
    // A macOS AppleDouble or AppleSingle file (`._name.nii.gz`) is another format, not a NIfTI.
    if (APPLE_MAGIC.some((m) => startsWith(first, 0, m)))
      return { ...broken("corrupt"), format: "other" };
    return broken("corrupt");
  }
  const bytes = size === NIFTI2_BYTES ? await prefix.get(NIFTI2_BYTES) : first;
  if (bytes.length < size) return short();
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endian = little ? "little" : "big";

  let format: NiftiHeader["format"];
  let voxOffset: number;
  let layout: readonly (readonly [string, number, number])[];
  if (size === NIFTI2_BYTES) {
    format = "nifti2";
    voxOffset = Number(dv.getBigInt64(168, little));
    layout = NIFTI2_TEXT;
  } else {
    format = MAGIC1.some((m) => startsWith(bytes, 344, m)) ? "nifti1" : "analyze";
    voxOffset = dv.getFloat32(108, little);
    layout = NIFTI1_TEXT;
  }
  const fields: Record<string, string> = {};
  const raw: Record<string, Uint8Array> = {};
  for (const [name, offset, length] of layout) {
    raw[name] = fieldBytes(bytes, offset, length);
    fields[name] = latin1(raw[name] as Uint8Array);
  }
  const header: NiftiHeader = {
    format,
    endian,
    voxOffset,
    fields,
    extensions: [],
    skipped: 0,
    skippedText: 0,
    texts: [],
    raw: { fields: raw },
  };
  if (format === "analyze") {
    // ANALYZE 7.5's `data_history` holds `patient_id` (bytes 283 to 292), `originator`, `generated`
    // and `scannum`, which this reader does not read: a person field unread (ADR 0153).
    header.incomplete = "person-field-unread";
    return header;
  }
  if (format === "nifti2" && !MAGIC2.some((m) => startsWith(bytes, 4, m))) {
    // A 540-byte header without NIfTI-2's magic: its fields are read, nothing after them. Its
    // extensions, if any, are unread, and an extension can hold DICOM patient elements or free
    // text (ADR 0153): never a credited reason.
    header.incomplete = "person-field-unread";
    return header;
  }
  await readExtensions(prefix, header, size);
  return header;
}

/**
 * The extensions between the header's flag and `vox_offset`. Nothing is read when `vox_offset`
 * leaves no room for the flag (a pair's `.hdr`, or a writer that set none), or when the flag's
 * first byte is 0. A `vox_offset` that is not a finite number is `corrupt` when the flag says
 * extensions follow: where they end is unknown.
 *
 * The region read is {@link NIFTI_MAX_HEADER_BYTES}, except that a text extension (AFNI or
 * comment) that runs past it is read to its end, up to {@link NIFTI_MAX_TEXT_EXTENSION_BYTES}
 * from the start of the file (lead ruling on #2727: a Philips PAR header kept in a 7.5 MB comment
 * extension is read under the free-text rules). Nothing else is read past the larger of the two.
 */
async function readExtensions(prefix: Prefix, header: NiftiHeader, size: number): Promise<void> {
  const vox = header.voxOffset;
  if (!Number.isFinite(vox)) {
    const flag = await prefix.get(size + 4);
    if (flag.length >= size + 4 && flag[size] !== 0) header.incomplete = "corrupt";
    return;
  }
  if (vox < size + 4) return;
  const end = Math.floor(vox);
  // The furthest byte the read may reach: the header region, or the end of a text extension.
  let allowed = NIFTI_MAX_HEADER_BYTES;
  let bytes = await prefix.get(Math.min(end, allowed));
  const shortBy = () => (bytes.length >= allowed || prefix.limited ? "limit" : "corrupt");
  if (bytes.length < size + 4) {
    header.incomplete = shortBy();
    return;
  }
  if (bytes[size] === 0) return;
  const little = header.endian === "little";
  let at = size + 4;
  // An extension's 8-byte head must fit before vox_offset; the spec's `esize` is a multiple of
  // 16, but readers (nibabel) take any `esize` of at least 8, and so does this one.
  while (at + 8 <= end) {
    if (at + 8 > bytes.length) {
      header.incomplete = shortBy();
      return;
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const esize = dv.getInt32(at, little);
    const code = dv.getInt32(at + 4, little);
    if (esize < 8 || at + esize > end) {
      header.incomplete = "corrupt";
      return;
    }
    header.extensions.push({ code, size: esize });
    const stop = at + esize;
    const text = code === ECODE_AFNI || code === ECODE_COMMENT;
    if (stop > bytes.length && text && stop <= NIFTI_MAX_TEXT_EXTENSION_BYTES && stop > allowed) {
      allowed = stop;
      bytes = await prefix.get(stop);
    }
    if (stop > bytes.length) {
      header.incomplete = shortBy();
      return;
    }
    if (code === ECODE_DICOM || text) {
      header.texts.push({ code, data: bytes.subarray(at + 8, stop) });
    } else {
      header.skipped++;
      if (!NIFTI_BINARY_ECODES.has(code)) header.skippedText++;
    }
    at = stop;
  }
}

// ---------------------------------------------------------------------------------------
// DICOM elements
// ---------------------------------------------------------------------------------------

/** One data element: its tag and its value's bytes. */
export interface DicomElement {
  group: number;
  element: number;
  value: Uint8Array;
}

/** Value representations whose explicit form has a 4-byte length after two reserved bytes. */
const LONG_VR = new Set([
  "OB",
  "OD",
  "OF",
  "OL",
  "OV",
  "OW",
  "SQ",
  "SV",
  "UC",
  "UN",
  "UR",
  "UT",
  "UV",
]);
/** Every value representation (PS3.5 6.2): two letters that are one of these mean explicit VR. */
const VRS = new Set([
  ...LONG_VR,
  "AE",
  "AS",
  "AT",
  "CS",
  "DA",
  "DS",
  "DT",
  "FL",
  "FD",
  "IS",
  "LO",
  "LT",
  "PN",
  "SH",
  "SL",
  "SS",
  "ST",
  "TM",
  "UI",
  "UL",
  "US",
]);
const UNDEFINED = 0xffffffff;
/** The most elements one extension is walked for. */
const DICOM_MAX_ELEMENTS = 100_000;

/**
 * The transfer syntaxes whose dataset is deflated (PS3.5 A.5, and its JPIP form): the walk cannot
 * read it. Explicit VR Big Endian (1.2.840.10008.1.2.2) is read big-endian; every other UID,
 * the compressed pixel encodings (JPEG, JPEG 2000, JPEG-LS, RLE, ...) included, is little-endian
 * with the pixel data encapsulated (PS3.5 A.4), and the walk stops at pixel data.
 */
const DEFLATED_SYNTAXES: ReadonlySet<string> = new Set([
  "1.2.840.10008.1.2.1.99",
  "1.2.840.10008.1.2.4.95",
  "1.2.840.10008.1.2.8.1",
]);
const BIG_ENDIAN_SYNTAX = "1.2.840.10008.1.2.2";

/** A walk of a DICOM extension: its elements, and whether it read to the end. */
export interface DicomWalk {
  elements: DicomElement[];
  complete: boolean;
  /** The transfer syntax names a dataset encoding the walk does not read (deflated). */
  unsupported?: true;
  /**
   * With no transfer syntax, the elements of the walk in the other byte order: the rules read
   * both, so a dataset whose little-endian walk happens to read cleanly is still read big-endian.
   */
  alternate?: DicomElement[];
}

/**
 * Walk the elements from `start` with the dataset in `order`. File meta elements (group 0002) are
 * always explicit-VR little-endian; VR is explicit or implicit per element (two letters naming a VR
 * mean explicit). Sequences and items are stepped into, so nested elements are listed too,
 * including an implicit-VR sequence of defined length, whose value starts with an item tag. The
 * walk stops at pixel data (7FE0,0010) and at trailing NUL padding.
 */
function walkDicom(data: Uint8Array, start: number, order: "little" | "big"): DicomWalk {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const elements: DicomElement[] = [];
  // Where the trailing NULs start (an extension is padded to 16 bytes): found once, not per element.
  let zeros = data.length;
  while (zeros > start && data[zeros - 1] === 0) zeros--;
  let at = start;
  while (at < zeros) {
    if (at + 8 > data.length || elements.length >= DICOM_MAX_ELEMENTS) {
      return { elements, complete: false };
    }
    const meta = dv.getUint16(at, true) === 0x0002;
    const little = meta || order === "little";
    const group = dv.getUint16(at, little);
    const element = dv.getUint16(at + 2, little);
    if (group === 0x7fe0 && element === 0x0010) return { elements, complete: true };
    if (group === 0xfffe) {
      // An item (E000): step into it. A delimiter (E00D, E0DD): step over it.
      at += 8;
      continue;
    }
    const vr = latin1(data.subarray(at + 4, at + 6));
    let length: number;
    let head: number;
    let sequence = false;
    if (VRS.has(vr)) {
      if (LONG_VR.has(vr)) {
        if (at + 12 > data.length) return { elements, complete: false };
        length = dv.getUint32(at + 8, little);
        head = 12;
      } else {
        length = dv.getUint16(at + 6, little);
        head = 8;
      }
      sequence = vr === "SQ";
    } else {
      length = dv.getUint32(at + 4, little);
      head = 8;
      // An implicit-VR sequence of defined length: its value starts with an item tag.
      sequence =
        length !== UNDEFINED &&
        length >= 8 &&
        at + 12 <= data.length &&
        dv.getUint16(at + 8, little) === 0xfffe &&
        dv.getUint16(at + 10, little) === 0xe000;
    }
    at += head;
    if (sequence || length === UNDEFINED) continue;
    if (at + length > data.length) return { elements, complete: false };
    elements.push({ group, element, value: data.subarray(at, at + length) });
    at += length;
  }
  return { elements, complete: true };
}

/**
 * The data elements of a DICOM extension. A Part 10 preamble (`DICM` at byte 128) is stepped over.
 * The dataset's byte order is the one its Transfer Syntax UID (0002,0010) names: big-endian for
 * Explicit VR Big Endian, little-endian for every other syntax, and the file meta elements only,
 * `unsupported`, for a deflated one. With no transfer syntax the dataset is walked in both byte
 * orders: `elements` is the walk that reads to the end (little-endian first, and little-endian
 * when neither does), `alternate` the other, and the walk is complete when either is.
 */
export function dicomElements(data: Uint8Array): DicomWalk {
  const start = data.length >= 132 && latin1(data.subarray(128, 132)) === "DICM" ? 132 : 0;
  const little = walkDicom(data, start, "little");
  const syntax = little.elements.find((e) => e.group === 0x0002 && e.element === 0x0010);
  if (syntax) {
    // A UID is padded to even length with a NUL (or, by some writers, a space).
    const uid = latin1(syntax.value.filter((b) => b !== 0)).trim();
    if (DEFLATED_SYNTAXES.has(uid)) {
      return {
        elements: little.elements.filter((e) => e.group === 0x0002),
        complete: true,
        unsupported: true,
      };
    }
    return uid === BIG_ENDIAN_SYNTAX ? walkDicom(data, start, "big") : little;
  }
  const big = walkDicom(data, start, "big");
  const [first, second] = little.complete || !big.complete ? [little, big] : [big, little];
  return {
    elements: first.elements,
    complete: little.complete || big.complete,
    alternate: second.elements,
  };
}

// ---------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------

/**
 * Text for the rules: control characters (NUL included) become spaces, so a NUL inside a field
 * cannot join two words, then UTF-8 when the bytes are valid UTF-8, else Windows-1252.
 */
function decodeText(bytes: Uint8Array): string {
  const clean = bytes.map((b) => (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d ? 0x20 : b));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(clean);
  } catch {
    return new TextDecoder("windows-1252").decode(clean);
  }
}

/** Windows of free text, overlapping, each at most the free-text cap: no value is cut short. */
const WINDOW_OVERLAP = 512;
function windows(text: string): string[] {
  if (text.length <= FREE_TEXT_MAX_CHARS) return [text];
  const out: string[] = [];
  const step = FREE_TEXT_MAX_CHARS - WINDOW_OVERLAP;
  for (let at = 0; at < text.length; at += step) {
    out.push(text.slice(at, at + FREE_TEXT_MAX_CHARS));
    if (at + FREE_TEXT_MAX_CHARS >= text.length) break;
  }
  return out;
}

/** The free-text rules over some text, under a fixed field word: one finding per kind. */
function freeText(text: string, field: string): Finding[] {
  const out: Finding[] = [];
  for (const w of windows(text)) {
    for (const f of freeTextFindings(w, "nifti-freetext", field).findings) {
      if (!out.some((o) => o.kind === f.kind)) out.push(f);
    }
  }
  return out;
}

/** A DICOM string value: its text, trimmed of DICOM's space and NUL padding. */
const dicomText = (value: Uint8Array) => decodeText(value).trim();

/** Values that name nobody in a patient's name or ID. */
const PATIENT_PLACEHOLDERS: ReadonlySet<string> = new Set([
  ...EMPTY_VALUES,
  "anonymous",
  "anonymized",
  "anonymised",
  "anon",
]);

/** Whether a patient name or ID is empty, a placeholder, or the file's BIDS subject label. */
function namesNobody(value: string, path: string): boolean {
  const v = value
    .replace(/[\^=]+/g, " ")
    .trim()
    .toLowerCase();
  if (PATIENT_PLACEHOLDERS.has(v)) return true;
  const label = bidsSubjectLabel(path)?.toLowerCase();
  return label !== undefined && (v === label || v === `sub-${label}`);
}

/**
 * `YYYYMMDD...`, or the ACR-NEMA `YYYY.MM.DD`, as `YYYY-MM-DD`, the layout the scanner's date rule
 * reads; else null.
 */
function dicomDate(text: string): string | null {
  const m = /^(\d{4})\.?(\d{2})\.?(\d{2})/.exec(text.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** What a DICOM element is read for. */
type DicomRule = "name" | "id" | "contact" | "birth" | "date" | "text";

const tag = (group: number, element: number) => group * 0x10000 + element;

/** The elements with a rule, by tag, with the field word their findings carry. Nothing else is read. */
export const DICOM_RULES: ReadonlyMap<number, { rule: DicomRule; field: string }> = new Map(
  (
    [
      [0x0010, 0x0010, "name", "PatientName"],
      [0x0010, 0x1001, "name", "OtherPatientNames"],
      [0x0010, 0x1005, "name", "PatientBirthName"],
      [0x0010, 0x1060, "name", "PatientMotherBirthName"],
      [0x0010, 0x0020, "id", "PatientID"],
      [0x0010, 0x1000, "id", "OtherPatientIDs"],
      [0x0010, 0x1040, "contact", "PatientAddress"],
      [0x0010, 0x2154, "contact", "PatientTelephoneNumbers"],
      [0x0010, 0x0030, "birth", "PatientBirthDate"],
      [0x0008, 0x0020, "date", "StudyDate"],
      [0x0008, 0x0021, "date", "SeriesDate"],
      [0x0008, 0x0022, "date", "AcquisitionDate"],
      [0x0008, 0x0023, "date", "ContentDate"],
      [0x0008, 0x002a, "date", "AcquisitionDateTime"],
      [0x0020, 0x4000, "text", "ImageComments"],
      [0x0010, 0x4000, "text", "PatientComments"],
      [0x0008, 0x1030, "text", "StudyDescription"],
      [0x0008, 0x103e, "text", "SeriesDescription"],
      [0x0008, 0x1080, "text", "AdmittingDiagnosesDescription"],
      [0x0032, 0x1060, "text", "RequestedProcedureDescription"],
      [0x0040, 0x0007, "text", "ScheduledProcedureStepDescription"],
      [0x0040, 0x0254, "text", "PerformedProcedureStepDescription"],
    ] as const
  ).map(([g, e, rule, name]) => [tag(g, e), { rule, field: `dicom.${name}` }]),
);

/** The DICOM extension's rules over its elements: one finding per kind and field. */
export function scanDicomElements(elements: readonly DicomElement[], path: string): Finding[] {
  const out: Finding[] = [];
  const add = (f: Finding) => {
    if (!out.some((o) => o.kind === f.kind && o.field === f.field)) out.push(f);
  };
  for (const e of elements) {
    const found = DICOM_RULES.get(tag(e.group, e.element));
    if (!found) continue;
    const { rule, field } = found;
    const value = dicomText(e.value);
    switch (rule) {
      case "name":
      case "id":
      case "contact": {
        if (namesNobody(value, path)) continue;
        const [kind, severity] =
          rule === "name"
            ? (["nifti-dicom-patient-name", "identifier"] as const)
            : rule === "contact"
              ? (["nifti-dicom-patient-contact", "identifier"] as const)
              : (["nifti-dicom-patient-id", "review"] as const);
        add({ kind, severity, field, shape: shapeOf(value) });
        break;
      }
      case "birth":
      case "date": {
        const date = dicomDate(value);
        if (date === null || !hasDateFinerThanYear(date)) continue;
        const birth = rule === "birth";
        add({
          kind: birth ? "nifti-dicom-birthdate" : "nifti-dicom-date",
          severity: birth ? "identifier" : "review",
          field,
          shape: shapeOf(value),
        });
        break;
      }
      case "text":
        for (const f of freeText(value, field)) add(f);
        break;
    }
  }
  return out;
}

/** Every rule over a parsed header, for the file at `path`. */
export function scanNiftiHeader(header: NiftiHeader, path: string): ReaderResult {
  if (header.format === "other") return { findings: [], coverage: "not-applicable" };
  const findings: Finding[] = [];
  let incomplete = header.incomplete;
  for (const [name, bytes] of Object.entries(header.raw.fields)) {
    findings.push(...freeText(decodeText(bytes), `nifti.${name}`));
  }
  const { fname, fcomment } = header.raw;
  if (fname) findings.push(...freeText(decodeText(fname), "gzip.fname"));
  if (fcomment) findings.push(...freeText(decodeText(fcomment), "gzip.fcomment"));
  for (const { code, data } of header.texts) {
    if (code === ECODE_DICOM) {
      const walk = dicomElements(data);
      findings.push(...scanDicomElements([...walk.elements, ...(walk.alternate ?? [])], path));
      if (walk.unsupported) incomplete ??= "unsupported-filter";
      else if (!walk.complete) incomplete ??= "corrupt";
    } else {
      findings.push(
        ...freeText(decodeText(data), code === ECODE_AFNI ? "nifti.ext.afni" : "nifti.ext.comment"),
      );
    }
  }
  // One finding per kind and field per file.
  const seen = new Set<string>();
  const unique = findings.filter((f) => {
    const key = `${f.kind}\u0000${f.field}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // A bound, a deflated DICOM dataset, or an extension that can carry text skipped unread leaves
  // fields that can name a person unread (module doc).
  if (incomplete === "limit" || incomplete === "unsupported-filter" || header.skippedText > 0) {
    incomplete = "person-field-unread";
  }
  return incomplete === undefined
    ? { findings: unique, coverage: "complete" }
    : { findings: unique, coverage: "partial", incomplete };
}

export const NIFTI_READER: FormatReader = {
  id: "nifti",
  extensions: [".nii", ".nii.gz"],
  limits: NIFTI_READER_LIMITS,
  version: "1",
  async scan(src, path, limits): Promise<ReaderResult> {
    const header = await readNiftiHeader(src, limits);
    return scanNiftiHeader(header, path);
  },
};
