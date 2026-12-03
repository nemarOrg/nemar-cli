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
  NIFTI_MAX_HEADER_BYTES,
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
const oracleShape = (h: NiftiHeader) => ({
  endian: h.endian,
  extensions: h.extensions,
  fields: h.fields,
  format: h.format,
  vox_offset: h.voxOffset,
  ...(h.gzip ? { gzip: h.gzip } : {}),
});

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
    expect(DIRECT_KINDS.has("nifti-dicom-patient-id")).toBe(false);
    expect(DATE_KINDS.has("nifti-dicom-date")).toBe(true);
    expect(READER_LABEL.nifti).toContain("faces unchecked");
  });
});

describe("the oracle", () => {
  const files = readdirSync(DIR).filter((f) => /\.nii(\.gz)?$/.test(f));

  test("every fixture has its oracle output", () => {
    expect(files.length).toBe(9);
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
      "row_major.dconn.nii",
      "anatomical-header.nii",
      "ds008462-T1w-header.nii.gz",
    ]) {
      const { result, cached } = await scan(load(name));
      expect(result.coverage, name).toBe("complete");
      expect(cached.limited, name).toBe(false);
      expect(result.findings, name).toEqual([]);
    }
  });

  test("an extension code no rule reads (CIFTI-2, 32) is skipped and counted", async () => {
    const header = await readNiftiHeader(bufferSource(load("row_major.dconn.nii")));
    expect(header.extensions).toEqual([{ code: 32, size: 944 }]);
    expect(header.skipped).toBe(1);
    expect(header.texts).toEqual([]);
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
        "nifti-dicom-date/review/dicom.date",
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

  test("extensions running past the 1 MiB cap are partial (limit); the same within it are complete", async () => {
    // A copy of dicom-edited.nii whose comment extension and vox_offset reach past the cap.
    const base = load("dicom-edited.nii");
    const build = (extBytes: number) => {
      const out = new Uint8Array(352 + extBytes + 8);
      out.set(base.subarray(0, 348));
      const dv = new DataView(out.buffer);
      dv.setFloat32(108, 352 + extBytes, true);
      out[348] = 1;
      dv.setInt32(352, extBytes, true);
      dv.setInt32(356, 6, true);
      return out;
    };
    const within = await scan(build(4096));
    expect(within.result.coverage).toBe("complete");
    const past = build(NIFTI_MAX_HEADER_BYTES + 16);
    const { src, ends } = logged(past);
    const result = await NIFTI_READER.scan(src, PATH, NIFTI_READER.limits);
    expect(result).toMatchObject({ coverage: "partial", incomplete: "limit" });
    expect(Math.max(...ends)).toBeLessThanOrEqual(NIFTI_MAX_HEADER_BYTES);
    // The twin whose one extension claims to run 16 bytes past vox_offset: its head says so before
    // the cap is reached, so it is corrupt, not a limit.
    const overrun = past.slice();
    new DataView(overrun.buffer).setInt32(352, NIFTI_MAX_HEADER_BYTES + 32, true);
    expect((await scan(overrun)).result).toMatchObject({
      coverage: "partial",
      incomplete: "corrupt",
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
      "nifti-dicom-date/review/dicom.date",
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
    // The magic zeroed: the four text fields are still screened, nothing after them.
    const analyze = patched(await inflate(load("freetext-edited.nii.gz")), 344, [0, 0, 0, 0]);
    const read = (await scan(analyze)).result;
    expect(read).toMatchObject({ coverage: "partial", incomplete: "unsupported-version" });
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

  test("a gzip name past 64 KiB, or a prefix past the inflate limit, is partial (limit)", async () => {
    // freetext-edited.nii.gz with its FNAME and FCOMMENT replaced by one 70,000-byte FNAME.
    const base = load("freetext-edited.nii.gz");
    const afterComment = base.indexOf(0, base.indexOf(0, 10) + 1) + 1;
    const long = new Uint8Array(10 + 70_001 + base.length - afterComment);
    long.set(base.subarray(0, 10));
    long[3] = 0x08;
    long.fill(0x61, 10, 10 + 70_000);
    long.set(base.subarray(afterComment), 10 + 70_001);
    expect((await scan(long)).result).toMatchObject({ coverage: "partial", incomplete: "limit" });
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
      incomplete: "limit",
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
