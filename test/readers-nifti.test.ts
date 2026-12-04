/**
 * The NIfTI reader (`shared/readers/nifti.ts`, card R2 of the openneuro-24h plan): the NIfTI-1
 * and NIfTI-2 header and its extensions, never the image.
 *
 * The files read here are real public NIfTI files (nibabel's test data and an OpenNeuro header),
 * or copies with made-up values (`test/fixtures/nifti/README.md`). What the reader parses of each
 * is compared with what nibabel parses (`scripts/dev/nifti-oracle.py`, committed beside each file
 * as `<file>.oracle.json`). Rules over one value, the bounds and the partial reads are also checked
 * on copies of those files changed in one place here, each beside its untouched twin. Files are
 * read through the registry's page cache and limits, and the local screen drives the whole path.
 *
 * CI TIER: unit-pure. Offline.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  READERS,
  type RangeSource,
  type ReaderLimits,
  bufferSource,
  cachedSource,
  readerFor,
} from "../shared/identifier-readers";
import { DATE_KINDS, DIRECT_KINDS, type Finding } from "../shared/identifier-scan";
import { KIND_COPY, READER_LABEL } from "../shared/identifier-screen-copy";
import {
  DICOM_RULES,
  NIFTI_BINARY_ECODES,
  NIFTI_MAX_HEADER_BYTES,
  NIFTI_MAX_TEXT_EXTENSION_BYTES,
  NIFTI_READER,
  type NiftiHeader,
  dicomElements,
  readNiftiHeader,
} from "../shared/readers/nifti";
import { screenLocalDataset } from "../src/lib/dataset-screen";
import { Repo, cleanScratch } from "./helpers/dataset-screen-fixture";

afterAll(cleanScratch);

const DIR = join(import.meta.dir, "fixtures", "nifti");
const load = (name: string) => new Uint8Array(readFileSync(join(DIR, name)));
const PATH = "sub-01/anat/sub-01_T1w.nii";

/** Scan bytes through the registry's page cache under the reader's limits. */
async function scan(bytes: Uint8Array, options: { path?: string; limits?: ReaderLimits } = {}) {
  const limits = options.limits ?? NIFTI_READER.limits;
  const cached = cachedSource(bufferSource(bytes), limits);
  const result = await NIFTI_READER.scan(cached, options.path ?? PATH, limits);
  return { result, cached };
}

/** A source that records every range the reader asks of it. */
function logged(bytes: Uint8Array): { src: RangeSource; ends: number[] } {
  const ends: number[] = [];
  const inner = bufferSource(bytes);
  return {
    ends,
    src: {
      size: bytes.length,
      read: (offset, length) => {
        ends.push(offset + length);
        return inner.read(offset, length);
      },
    },
  };
}

const kinds = (findings: Finding[]) =>
  findings.map((f) => `${f.kind}/${f.severity}/${f.field}`).sort();

/** The parts of a parse the oracle prints. */
const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");
const dicomTags = (h: NiftiHeader) =>
  h.texts
    .filter((t) => t.code === 2)
    .map((t) => dicomElements(t.data).elements.map((e) => `${hex4(e.group)},${hex4(e.element)}`));
const oracleShape = (h: NiftiHeader) => ({
  endian: h.endian,
  extensions: h.extensions,
  fields: h.fields,
  format: h.format,
  vox_offset: h.voxOffset,
  ...(h.gzip ? { gzip: h.gzip } : {}),
  // pydicom's tags of each DICOM extension, file meta and nested elements included.
  ...(dicomTags(h).length > 0 ? { dicom: dicomTags(h) } : {}),
});

/** A NIfTI-1 file from dicom-edited.nii's header with one extension of `code` and `data`. */
function withExtension(code: number, data: Uint8Array): Uint8Array {
  const base = load("dicom-edited.nii");
  const esize = 8 + Math.ceil(data.length / 16) * 16;
  const out = new Uint8Array(352 + esize + 8);
  out.set(base.subarray(0, 348));
  const dv = new DataView(out.buffer);
  dv.setFloat32(108, 352 + esize, true);
  out[348] = 1;
  dv.setInt32(352, esize, true);
  dv.setInt32(356, code, true);
  out.set(data, 360);
  return out;
}

/** A copy of a file with some bytes set. */
function patched(bytes: Uint8Array, at: number, values: ArrayLike<number>): Uint8Array {
  const out = bytes.slice();
  out.set(values, at);
  return out;
}

describe("registration", () => {
  test(".nii and .nii.gz are NIfTI's", () => {
    expect(readerFor("sub-01/anat/a.nii")?.id).toBe("nifti");
    expect(readerFor("sub-01/anat/a.NII.GZ")?.id).toBe("nifti");
    expect(READERS).toContain(NIFTI_READER);
  });

  test("every new kind has its copy; the patient's name and birth date are direct; the study date is a date", () => {
    for (const k of [
      "nifti-freetext",
      "nifti-dicom-patient-name",
      "nifti-dicom-patient-contact",
      "nifti-dicom-birthdate",
      "nifti-dicom-patient-id",
      "nifti-dicom-date",
    ] as const) {
      expect(KIND_COPY[k].anchor).toBe(`kind-${k}`);
      // The coverage text says what is not read: the image, and so a face in it.
      expect(KIND_COPY[k].read).toContain("never the image");
    }
    expect(DIRECT_KINDS.has("nifti-dicom-patient-name")).toBe(true);
    expect(DIRECT_KINDS.has("nifti-dicom-birthdate")).toBe(true);
    expect(DIRECT_KINDS.has("nifti-dicom-patient-contact")).toBe(true);
    expect(DIRECT_KINDS.has("nifti-dicom-patient-id")).toBe(false);
    expect(DATE_KINDS.has("nifti-dicom-date")).toBe(true);
    expect(READER_LABEL.nifti).toContain("faces unchecked");
  });
});

describe("the oracle", () => {
  const files = readdirSync(DIR).filter((f) => /\.nii(\.gz)?$/.test(f));

  test("every fixture has its oracle output", () => {
    expect(files.length).toBe(15);
    for (const f of files) expect(readdirSync(DIR)).toContain(`${f}.oracle.json`);
  });

  for (const name of files) {
    test(`${name}: the header fields and extensions are nibabel's`, async () => {
      const oracle = JSON.parse(readFileSync(join(DIR, `${name}.oracle.json`), "utf8"));
      const header = await readNiftiHeader(
        cachedSource(bufferSource(load(name)), NIFTI_READER.limits),
      );
      expect(oracleShape(header)).toEqual(oracle);
    });
  }
});

describe("real files", () => {
  test("nibabel's NIfTI-1 and NIfTI-2 files, an OpenNeuro AFNI header and a big-endian header are complete and clean", async () => {
    for (const name of [
      "example4d.nii.gz",
      "example_nifti2.nii.gz",
      "anatomical-header.nii",
      "ds008462-T1w-header.nii.gz",
    ]) {
      const { result, cached } = await scan(load(name));
      expect(result.coverage, name).toBe("complete");
      expect(cached.limited, name).toBe(false);
      expect(result.findings, name).toEqual([]);
    }
  });

  test("an extension code no rule reads (CIFTI-2, 32) is skipped and counted, and can carry text", async () => {
    const bytes = load("row_major.dconn.nii");
    const header = await readNiftiHeader(bufferSource(bytes));
    expect(header.extensions).toEqual([{ code: 32, size: 944 }]);
    expect(header.skipped).toBe(1);
    expect(header.skippedText).toBe(1);
    expect(header.texts).toEqual([]);
    // CIFTI-2's XML can hold MetaData text: left unread, it is a person field unread (#2826), the
    // same with NIfTI-2's magic as without it, and no finding either way.
    for (const file of [bytes, patched(bytes, 4, [0, 0, 0, 0])]) {
      const { result } = await scan(file);
      expect(result).toEqual({
        findings: [],
        coverage: "partial",
        incomplete: "person-field-unread",
      });
    }
    // The comment extensions of example4d are read, not skipped.
    const comments = await readNiftiHeader(bufferSource(load("example4d.nii.gz")));
    expect(comments.skipped).toBe(0);
    expect(comments.texts.map((t) => t.code)).toEqual([6, 6]);
  });
});

describe("the DICOM extension", () => {
  test("a made-up patient fires in both byte orders; the operator is not scanned", async () => {
    for (const name of ["dicom-edited.nii", "dicom-edited-be.nii"]) {
      const { result } = await scan(load(name));
      expect(result.coverage, name).toBe("complete");
      expect(kinds(result.findings), name).toEqual([
        "nifti-dicom-birthdate/identifier/dicom.PatientBirthDate",
        "nifti-dicom-date/review/dicom.AcquisitionDate",
        "nifti-dicom-patient-id/review/dicom.PatientID",
        "nifti-dicom-patient-name/identifier/dicom.PatientName",
      ]);
      // A shape, never the value.
      const name0 = result.findings.find((f) => f.kind === "nifti-dicom-patient-name");
      expect(String(name0?.shape)).toBe("Aa+^Aa+");
    }
  });

  test("a placeholder name, the BIDS label as the ID and year-only dates name nobody", async () => {
    const { result } = await scan(load("dicom-anonymized.nii"));
    expect(result.coverage).toBe("complete");
    expect(result.findings).toEqual([]);
    // The same ID under another subject's path is not that file's label: review.
    const other = await scan(load("dicom-anonymized.nii"), { path: "sub-02/anat/sub-02_T1w.nii" });
    expect(kinds(other.result.findings)).toEqual(["nifti-dicom-patient-id/review/dicom.PatientID"]);
  });

  test("elements are walked in explicit and implicit VR, into sequences, and stop at pixel data", () => {
    const le = (n: number, bytes: number) =>
      Array.from({ length: bytes }, (_, i) => (n >> (8 * i)) & 0xff);
    const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
    const data = new Uint8Array([
      // Implicit VR: (0010,0010), length 6.
      ...le(0x0010, 2),
      ...le(0x0010, 2),
      ...le(6, 4),
      ...text("Ab^Cd "),
      // Explicit VR SQ of undefined length, one item of undefined length, holding (0010,0020).
      ...le(0x0008, 2),
      ...le(0x1110, 2),
      ...text("SQ"),
      0,
      0,
      ...le(0xffffffff, 4),
      ...le(0xfffe, 2),
      ...le(0xe000, 2),
      ...le(0xffffffff, 4),
      ...le(0x0010, 2),
      ...le(0x0020, 2),
      ...text("LO"),
      ...le(4, 2),
      ...text("X123"),
      ...le(0xfffe, 2),
      ...le(0xe00d, 2),
      ...le(0, 4),
      ...le(0xfffe, 2),
      ...le(0xe0dd, 2),
      ...le(0, 4),
      // Pixel data: nothing after it is listed.
      ...le(0x7fe0, 2),
      ...le(0x0010, 2),
      ...text("OW"),
      0,
      0,
      ...le(4, 4),
      ...le(0x0010, 2),
      ...le(0x0030, 2),
    ]);
    const walk = dicomElements(data);
    expect(walk.complete).toBe(true);
    expect(walk.elements.map((e) => [e.group, e.element, e.value.length])).toEqual([
      [0x0010, 0x0010, 6],
      [0x0010, 0x0020, 4],
    ]);
    // An element whose length runs past the data: incomplete.
    expect(dicomElements(data.subarray(0, 12)).complete).toBe(false);
  });
});

describe("the DICOM extension, round 1", () => {
  test("an implicit-VR sequence of defined length is walked into (OtherPatientIDsSequence)", async () => {
    const { result } = await scan(load("dicom-sequence.nii"));
    expect(result.coverage).toBe("complete");
    // The PatientID sits inside the item; the PatientName beside it is a placeholder.
    expect(kinds(result.findings)).toEqual(["nifti-dicom-patient-id/review/dicom.PatientID"]);
  });

  test("a big-endian dataset is read in the order its transfer syntax names, or by trying both", async () => {
    for (const name of ["dicom-bigendian.nii", "dicom-bigendian-nometa.nii"]) {
      const { result } = await scan(load(name));
      expect(result.coverage, name).toBe("complete");
      // StudyDate is written in the ACR-NEMA form, 2019.03.12.
      expect(kinds(result.findings), name).toEqual([
        "local-user-path/review/dicom.ImageComments",
        "nifti-dicom-date/review/dicom.StudyDate",
        "nifti-dicom-patient-contact/identifier/dicom.PatientAddress",
        "nifti-dicom-patient-name/identifier/dicom.PatientName",
      ]);
    }
  });

  test("a Part 10 stream (preamble, DICM, file meta) is read; birth name and telephone fire", async () => {
    const { result } = await scan(load("dicom-part10.nii"));
    expect(result.coverage).toBe("complete");
    expect(kinds(result.findings)).toEqual([
      "nifti-dicom-patient-contact/identifier/dicom.PatientTelephoneNumbers",
      "nifti-dicom-patient-name/identifier/dicom.PatientBirthName",
    ]);
  });

  test("a deflated transfer syntax is partial (person-field-unread): its patient elements are unread", async () => {
    const le = (n: number, bytes: number) =>
      Array.from({ length: bytes }, (_, i) => (n >> (8 * i)) & 0xff);
    const uid = "1.2.840.10008.1.2.1.99";
    const meta = [...le(2, 2), ...le(0x10, 2), 0x55, 0x49, ...le(uid.length + 1, 2)];
    const data = new Uint8Array([...meta, ...[...uid].map((c) => c.charCodeAt(0)), 0, 1, 2, 3]);
    expect((await scan(withExtension(2, data))).result).toEqual({
      findings: [],
      coverage: "partial",
      incomplete: "person-field-unread",
    });
  });

  test("the walk is linear: 1 MiB of NULs with one trailing byte takes well under a second", async () => {
    const data = new Uint8Array(NIFTI_MAX_HEADER_BYTES - 1024);
    data[data.length - 1] = 1;
    const started = performance.now();
    const walk = dicomElements(data);
    expect(performance.now() - started).toBeLessThan(1000);
    // 131,000 empty elements pass the walk's element bound: it stops, incomplete.
    expect(walk.complete).toBe(false);
  });
});

describe("free text", () => {
  test("a home path in descrip and FNAME, and an email in a comment extension and FCOMMENT, each fire", async () => {
    const { result } = await scan(load("freetext-edited.nii.gz"));
    expect(result.coverage).toBe("complete");
    expect(kinds(result.findings)).toEqual([
      "local-user-path/review/gzip.fname",
      "local-user-path/review/nifti.descrip",
      "nifti-freetext/review/gzip.fcomment",
      "nifti-freetext/review/nifti.ext.comment",
    ]);
  });

  test("the AFNI extension gets the free-text rules, over its whole length", async () => {
    // ds008462's AFNI extension (7,864 bytes of XML) is clean; the same with an email written
    // into its last bytes fires, so text past the 4,096-character cap is read too.
    const bytes = await inflate(load("ds008462-T1w-header.nii.gz"));
    const clean = await scan(bytes);
    expect(clean.result.findings).toEqual([]);
    const mail = new TextEncoder().encode(" q.marlow@example.org ");
    const at = 8224 - 64;
    const { result } = await scan(patched(bytes, at, mail));
    expect(result.coverage).toBe("complete");
    expect(kinds(result.findings)).toEqual(["nifti-freetext/review/nifti.ext.afni"]);
  });

  test("text after a NUL inside a field is read; a header of the other formats' fields too", async () => {
    // descrip of example4d is "FSL3.3\0 v2.25 ...": a home path after its NUL still fires.
    const bytes = await inflate(load("example4d.nii.gz"));
    const path = new TextEncoder().encode(" /home/qmarlow");
    const { result } = await scan(patched(bytes, 148 + 40, path));
    expect(kinds(result.findings)).toEqual(["local-user-path/review/nifti.descrip"]);
    // aux_file, intent_name, db_name and data_type each get the rules.
    for (const [field, at] of [
      ["aux_file", 228],
      ["intent_name", 328],
      ["db_name", 14],
      ["data_type", 4],
    ] as const) {
      const mail = new TextEncoder().encode("a@b.org");
      const hit = await scan(patched(bytes, at, mail));
      expect(kinds(hit.result.findings), field).toEqual([`nifti-freetext/review/nifti.${field}`]);
    }
  });
});

/** A gzip file's content, inflated. */
async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe("bounds and partial reads", () => {
  test("no read past vox_offset, in either byte order", async () => {
    for (const [name, vox] of [
      ["row_major.dconn.nii", 1488],
      ["dicom-edited.nii", 464],
      ["dicom-edited-be.nii", 464],
    ] as const) {
      const bytes = load(name);
      // The image follows vox_offset in each of these files.
      expect(bytes.length, name).toBeGreaterThan(vox);
      const { src, ends } = logged(bytes);
      await NIFTI_READER.scan(src, PATH, NIFTI_READER.limits);
      expect(Math.max(...ends), name).toBeLessThanOrEqual(vox);
    }
  });

  test("a .nii.gz is inflated only as far as vox_offset needs", async () => {
    // example4d: 416 bytes of header and extensions, then 346 KB of compressed image.
    const bytes = load("example4d.nii.gz");
    const cached = cachedSource(bufferSource(bytes), NIFTI_READER.limits);
    const header = await readNiftiHeader(cached);
    expect(header.voxOffset).toBe(416);
    // The 4 KiB steps of compressed input: far less than the file.
    expect(cached.tally.bytes).toBeLessThan(bytes.length);
  });

  test("a non-text extension past 1 MiB is partial (person-field-unread); the same within it is complete", async () => {
    // MIND's b-values (20, numbers only) are skipped unread, so the region they may reach stays
    // 1 MiB.
    const within = await scan(withExtension(20, new Uint8Array(4096)));
    expect(within.result.coverage).toBe("complete");
    const past = withExtension(20, new Uint8Array(NIFTI_MAX_HEADER_BYTES));
    const { src, ends } = logged(past);
    const result = await NIFTI_READER.scan(src, PATH, NIFTI_READER.limits);
    expect(result).toMatchObject({ coverage: "partial", incomplete: "person-field-unread" });
    expect(Math.max(...ends)).toBeLessThanOrEqual(NIFTI_MAX_HEADER_BYTES);
    // The twin whose one extension claims to run 16 bytes past vox_offset: its head says so before
    // the cap is reached, so it is corrupt, not a limit.
    const overrun = past.slice();
    const esize = new DataView(past.buffer).getInt32(352, true);
    new DataView(overrun.buffer).setInt32(352, esize + 16, true);
    expect((await scan(overrun)).result).toMatchObject({
      coverage: "partial",
      incomplete: "corrupt",
    });
  });

  test("a 7.5 MB comment extension (a PAR header, as in ds003688) is read to its end; past 16 MiB it is a person field unread", async () => {
    // Lead ruling on #2727: a text extension is read to its end, up to 16 MiB from the file start.
    const text = new Uint8Array(7_565_000).fill(0x2e);
    const mail = new TextEncoder().encode(" q.marlow@example.org ");
    text.set(mail, text.length - 64);
    const par = withExtension(6, text);
    const { src, ends } = logged(par);
    const read = await NIFTI_READER.scan(src, PATH, NIFTI_READER.limits);
    expect(read.coverage).toBe("complete");
    expect(kinds(read.findings)).toEqual(["nifti-freetext/review/nifti.ext.comment"]);
    expect(Math.max(...ends)).toBeLessThanOrEqual(new DataView(par.buffer).getFloat32(108, true));
    // The same through the page cache and the reader's own limits, gzipped.
    const gz = new Uint8Array(
      await new Response(
        new Blob([par]).stream().pipeThrough(new CompressionStream("gzip")),
      ).arrayBuffer(),
    );
    expect((await scan(gz)).result.findings.length).toBe(1);
    const huge = withExtension(6, new Uint8Array(NIFTI_MAX_TEXT_EXTENSION_BYTES));
    expect((await scan(huge)).result).toMatchObject({
      coverage: "partial",
      incomplete: "person-field-unread",
    });
  });

  test("a DICOM element running past its extension is corrupt, and what came before it still fires", async () => {
    const base = load("dicom-edited.nii");
    // PatientBirthDate (0010,0030) DA is the last element: its 2-byte length set past the data.
    const head = [0x10, 0x00, 0x30, 0x00, 0x44, 0x41];
    const at = base.findIndex((_, i) => head.every((b, j) => base[i + j] === b));
    expect(at).toBeGreaterThan(352);
    const cut = patched(base, at + 6, [0xff, 0x00]);
    const { result } = await scan(cut);
    expect(result.coverage).toBe("partial");
    expect(result.incomplete).toBe("corrupt");
    expect(kinds(result.findings)).toEqual([
      "nifti-dicom-date/review/dicom.AcquisitionDate",
      "nifti-dicom-patient-id/review/dicom.PatientID",
      "nifti-dicom-patient-name/identifier/dicom.PatientName",
    ]);
  });

  test("an extension past vox_offset is corrupt; a 348-byte header without the magic is ANALYZE", async () => {
    const base = load("dicom-edited.nii");
    const dv = new DataView(base.buffer, base.byteOffset);
    // esize 112 at byte 352; make it run past vox_offset (464).
    const long = patched(base, 352, new Uint8Array(new Int32Array([128]).buffer));
    expect(dv.getInt32(352, true)).toBe(112);
    expect((await scan(long)).result).toMatchObject({ coverage: "partial", incomplete: "corrupt" });
    // The magic zeroed: the four text fields are still screened, nothing after them. ANALYZE's
    // `patient_id` (bytes 283 to 292) is not one of them: a person field unread (ADR 0153).
    const analyze = patched(await inflate(load("freetext-edited.nii.gz")), 344, [0, 0, 0, 0]);
    const read = (await scan(analyze)).result;
    expect(read).toMatchObject({ coverage: "partial", incomplete: "person-field-unread" });
    expect(kinds(read.findings)).toEqual(["local-user-path/review/nifti.descrip"]);
  });

  test("a sizeof_hdr that is neither 348 nor 540 is corrupt; an AppleDouble file is another format", async () => {
    const base = load("dicom-edited.nii");
    expect((await scan(patched(base, 0, [1, 2, 3, 4]))).result).toEqual({
      findings: [],
      coverage: "partial",
      incomplete: "corrupt",
    });
    const apple = new Uint8Array(4096);
    apple.set([0x00, 0x05, 0x16, 0x07]);
    expect((await scan(apple, { path: "sub-01/anat/._sub-01_T1w.nii.gz" })).result).toEqual({
      findings: [],
      coverage: "not-applicable",
    });
  });

  test("a file shorter than its header is corrupt; gzip is found by content, not name", async () => {
    for (const bytes of [load("dicom-edited.nii").subarray(0, 200), new Uint8Array(0)]) {
      expect((await scan(bytes)).result).toEqual({
        findings: [],
        coverage: "partial",
        incomplete: "corrupt",
      });
    }
    // A .nii.gz name over plain bytes, and a .nii name over gzip bytes, read the same.
    const plain = await scan(load("dicom-edited.nii"), { path: "sub-01/anat/sub-01_T1w.nii.gz" });
    expect(plain.result.findings.length).toBe(4);
    const gz = await scan(load("freetext-edited.nii.gz"), { path: "sub-01/anat/sub-01_T1w.nii" });
    expect(gz.result.findings.length).toBe(4);
  });

  test("a gzip name past 64 KiB, or a prefix past the inflate limit, is partial (person-field-unread)", async () => {
    // freetext-edited.nii.gz with its FNAME and FCOMMENT replaced by one 70,000-byte FNAME.
    const base = load("freetext-edited.nii.gz");
    const afterComment = base.indexOf(0, base.indexOf(0, 10) + 1) + 1;
    const long = new Uint8Array(10 + 70_001 + base.length - afterComment);
    long.set(base.subarray(0, 10));
    long[3] = 0x08;
    long.fill(0x61, 10, 10 + 70_000);
    long.set(base.subarray(afterComment), 10 + 70_001);
    expect((await scan(long)).result).toMatchObject({
      coverage: "partial",
      incomplete: "person-field-unread",
    });
    // The twin with a short FNAME is read.
    const short = new Uint8Array(10 + 2 + base.length - afterComment);
    short.set(base.subarray(0, 10));
    short[3] = 0x08;
    short[10] = 0x61;
    short.set(base.subarray(afterComment), 12);
    expect((await scan(short)).result.coverage).toBe("complete");
    // example4d needs 416 inflated bytes; under a 100-byte inflate limit it stops short.
    const limits = { ...NIFTI_READER.limits, maxInflatedBytes: 100 };
    expect((await scan(load("example4d.nii.gz"), { limits })).result).toMatchObject({
      coverage: "partial",
      incomplete: "person-field-unread",
    });
  });
});

/** One explicit-VR element, in either byte order (2-byte length VRs only). */
function explicit(group: number, element: number, vr: string, text: string, little = true) {
  const value = text.length % 2 ? `${text} ` : text;
  const out = new Uint8Array(8 + value.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, group, little);
  dv.setUint16(2, element, little);
  out.set([vr.charCodeAt(0), vr.charCodeAt(1)], 4);
  dv.setUint16(6, value.length, little);
  for (let i = 0; i < value.length; i++) out[8 + i] = value.charCodeAt(i);
  return out;
}

describe("the DICOM extension, round 2", () => {
  test("a JPEG baseline transfer syntax is read little-endian, to the pixel data", async () => {
    const { result } = await scan(load("dicom-jpeg.nii"));
    expect(result.coverage).toBe("complete");
    expect(kinds(result.findings)).toEqual([
      "nifti-dicom-patient-name/identifier/dicom.PatientName",
    ]);
  });

  test("with no transfer syntax, both byte orders are read even when the little-endian walk reads cleanly", async () => {
    // A big-endian PatientName whose length, 0x0202, reads the same both ways: the little-endian
    // walk reads it to the end too, as an element (1000,1000) that no rule reads.
    const data = explicit(0x0010, 0x0010, "PN", "Marlow^Quentin".padEnd(0x0202, " "), false);
    const walk = dicomElements(data);
    expect(walk.complete).toBe(true);
    expect(walk.elements.map((e) => [e.group, e.element])).toEqual([[0x1000, 0x1000]]);
    const { result } = await scan(withExtension(2, data));
    expect(result.coverage).toBe("complete");
    expect(kinds(result.findings)).toEqual([
      "nifti-dicom-patient-name/identifier/dicom.PatientName",
    ]);
  });

  test("every element with a rule fires under its own field word", async () => {
    // Written out here, not read from DICOM_RULES, so a rule changed there fails this test.
    const name = "Marlow^Quentin";
    const path = "copy to /home/qmarlow/out";
    const expected: [number, number, string, string, string][] = [
      [0x0010, 0x0010, name, "nifti-dicom-patient-name/identifier", "PatientName"],
      [0x0010, 0x1001, name, "nifti-dicom-patient-name/identifier", "OtherPatientNames"],
      [0x0010, 0x1005, name, "nifti-dicom-patient-name/identifier", "PatientBirthName"],
      [0x0010, 0x1060, name, "nifti-dicom-patient-name/identifier", "PatientMotherBirthName"],
      [0x0010, 0x0020, "MRN4471902", "nifti-dicom-patient-id/review", "PatientID"],
      [0x0010, 0x1000, "MRN4471902", "nifti-dicom-patient-id/review", "OtherPatientIDs"],
      [0x0010, 0x1040, "12 Elm Row", "nifti-dicom-patient-contact/identifier", "PatientAddress"],
      [
        0x0010,
        0x2154,
        "+1 555 0100 9999",
        "nifti-dicom-patient-contact/identifier",
        "PatientTelephoneNumbers",
      ],
      [0x0010, 0x0030, "19820417", "nifti-dicom-birthdate/identifier", "PatientBirthDate"],
      [0x0008, 0x0020, "20190312", "nifti-dicom-date/review", "StudyDate"],
      [0x0008, 0x0021, "20190312", "nifti-dicom-date/review", "SeriesDate"],
      [0x0008, 0x0022, "20190312", "nifti-dicom-date/review", "AcquisitionDate"],
      [0x0008, 0x0023, "20190312", "nifti-dicom-date/review", "ContentDate"],
      [0x0008, 0x002a, "20190312101500", "nifti-dicom-date/review", "AcquisitionDateTime"],
      [0x0020, 0x4000, path, "local-user-path/review", "ImageComments"],
      [0x0010, 0x4000, path, "local-user-path/review", "PatientComments"],
      [0x0008, 0x1030, path, "local-user-path/review", "StudyDescription"],
      [0x0008, 0x103e, path, "local-user-path/review", "SeriesDescription"],
      [0x0008, 0x1080, path, "local-user-path/review", "AdmittingDiagnosesDescription"],
      [0x0032, 0x1060, path, "local-user-path/review", "RequestedProcedureDescription"],
      [0x0040, 0x0007, path, "local-user-path/review", "ScheduledProcedureStepDescription"],
      [0x0040, 0x0254, path, "local-user-path/review", "PerformedProcedureStepDescription"],
    ];
    expect(DICOM_RULES.size).toBe(expected.length);
    for (const [group, element, value, kind, field] of expected) {
      const { result } = await scan(withExtension(2, explicit(group, element, "LO", value)));
      expect(result.coverage, field).toBe("complete");
      expect(kinds(result.findings), field).toEqual([`${kind}/dicom.${field}`]);
    }
  });
});

describe("extensions no rule reads (#2826)", () => {
  const text = new TextEncoder().encode('<xcede><subject name="Quintavius Hollberry"/></xcede>');

  test("an extension whose code can carry text, skipped unread, is person-field-unread", async () => {
    // XCEDE (8), MIND's identifier (18), CIFTI-2 (32), the ignore code (0) and an unregistered one.
    for (const code of [0, 8, 18, 32, 41]) {
      const { result } = await scan(withExtension(code, text));
      expect(result, `code ${code}`).toMatchObject({
        coverage: "partial",
        incomplete: "person-field-unread",
      });
    }
  });

  test("a numeric-only extension (b-values, directions, tensor, harmonics, frame timing) reads complete", async () => {
    expect([...NIFTI_BINARY_ECODES].sort((a, b) => a - b)).toEqual([20, 22, 24, 26, 34]);
    for (const code of NIFTI_BINARY_ECODES) {
      const { result } = await scan(withExtension(code, new Uint8Array(64)));
      expect(result, `code ${code}`).toEqual({ findings: [], coverage: "complete" });
    }
  });
});

describe("headers and gzip, round 1", () => {
  test("NIfTI-2 big-endian is read; a 540-byte header without NIfTI-2's magic is person-field-unread", async () => {
    const bytes = load("nifti2-bigendian.nii");
    const { result } = await scan(bytes);
    expect(result).toEqual({ findings: [], coverage: "complete" });
    // Without the magic its extensions are not read, and one can name a person (ADR 0153).
    const nomagic = patched(bytes, 4, [0, 0, 0, 0]);
    expect((await scan(nomagic)).result).toMatchObject({
      coverage: "partial",
      incomplete: "person-field-unread",
    });
  });

  test("a CIFTI-2 file without NIfTI-2's magic leaves its extension unread: person-field-unread", async () => {
    const bytes = load("row_major.dconn.nii");
    const header = await readNiftiHeader(bufferSource(bytes));
    expect(header.extensions).toEqual([{ code: 32, size: 944 }]);
    const nomagic = patched(bytes, 4, [0, 0, 0, 0]);
    const unread = await readNiftiHeader(bufferSource(nomagic));
    expect(unread.format).toBe("nifti2");
    expect(unread.extensions).toEqual([]);
    expect((await scan(nomagic)).result).toMatchObject({
      coverage: "partial",
      incomplete: "person-field-unread",
    });
  });

  test("a non-finite vox_offset with the extension flag set is corrupt; with the flag clear it is complete", async () => {
    const base = load("dicom-edited.nii");
    const nan = patched(base, 108, new Uint8Array(new Float32Array([Number.NaN]).buffer));
    expect((await scan(nan)).result).toMatchObject({ coverage: "partial", incomplete: "corrupt" });
    const clear = patched(nan, 348, [0]);
    expect((await scan(clear)).result.coverage).toBe("complete");
  });

  test("a gzip FEXTRA field is stepped over; a gzip header cut short is corrupt", async () => {
    // freetext-edited.nii.gz with a 6-byte FEXTRA field put before its FNAME.
    const base = load("freetext-edited.nii.gz");
    const extra = new Uint8Array(base.length + 8);
    extra.set(base.subarray(0, 10));
    extra[3] = (base[3] as number) | 0x04;
    extra.set([6, 0, 0x41, 0x42, 2, 0, 0, 0], 10);
    extra.set(base.subarray(10), 18);
    expect(kinds((await scan(extra)).result.findings)).toEqual(
      kinds((await scan(base)).result.findings),
    );
    // Cut inside its FNAME: no NUL ends it, and the file ends.
    expect((await scan(base.subarray(0, 20))).result).toEqual({
      findings: [],
      coverage: "partial",
      incomplete: "corrupt",
    });
  });
});

describe("the local screen", () => {
  test("a NIfTI file with a made-up patient holds the screen; its clean twin is read and clean", async () => {
    const description = JSON.stringify({ Name: "Fixture", BIDSVersion: "1.9.0" });
    const named = new Repo("nifti-named");
    named.file("dataset_description.json", description);
    named.file("sub-01/anat/sub-01_T1w.nii", load("dicom-edited.nii")).commit("data");
    const held = await screenLocalDataset(named.dir, { committed: true });
    expect(held.report.scan?.read_by_format?.nifti).toEqual({
      files: 1,
      read: 1,
      partial: 0,
      failed: 0,
    });
    expect(held.report.scan?.findings_by_kind).toMatchObject({
      "nifti-dicom-patient-name": 1,
      "nifti-dicom-birthdate": 1,
    });
    expect(held.report.scan?.status).not.toBe("clean");

    const clean = new Repo("nifti-clean");
    clean.file("dataset_description.json", description);
    clean.file("sub-01/anat/sub-01_T1w.nii", load("dicom-anonymized.nii")).commit("data");
    const whole = await screenLocalDataset(clean.dir, { committed: true });
    expect(whole.report.scan?.incomplete).toBe(false);
    expect(whole.report.scan?.unscreened_formats ?? {}).toEqual({});
    expect(whole.report.scan?.status).toBe("clean");
  });
});
