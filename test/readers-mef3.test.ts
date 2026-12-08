/**
 * The MEF3 reader (`shared/readers/mef3.ts`, card R3 of the openneuro-24h plan).
 *
 * The files read here are real public MEF3 segments from OpenNeuro, or copies with made-up values
 * (`test/fixtures/mef3/README.md`); every `.tmet` has the fields pymef printed for it beside it
 * (`<file>.oracle.json`, from `scripts/dev/mef3-oracle.py`). Rules over one field are also
 * checked on real bytes edited here, each with a twin that differs in one thing. Files are read
 * through the registry's page cache and limits.
 *
 * CI TIER: unit-pure. Offline.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  READERS,
  type RangeSource,
  type ReaderLimits,
  bufferSource,
  cachedSource,
  companionsOf,
  formatCoverage,
  readerFor,
} from "../shared/identifier-readers";
import { readRecordings } from "../shared/identifier-report-builder";
import { DATE_KINDS, DIRECT_KINDS, type Finding } from "../shared/identifier-scan";
import { KIND_COPY, READER_LABEL } from "../shared/identifier-screen-copy";
import {
  MEF3_METADATA_BYTES,
  MEF3_READER,
  type Mef3Metadata,
  isMef3Placeholder,
  mef3StartDate,
  readMef3Metadata,
  scanMef3Metadata,
} from "../shared/readers/mef3";
import { screenLocalDataset } from "../src/lib/dataset-screen";
import { Repo, cleanScratch } from "./helpers/dataset-screen-fixture";

afterAll(cleanScratch);

const DIR = join(import.meta.dir, "fixtures", "mef3");

/** Every fixture file, relative to the fixture directory. */
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [relative(DIR, full)];
  });
}
const FILES = walk(DIR).sort();
const TMETS = FILES.filter((f) => f.endsWith(".tmet"));

/** The `.tmet` of the fixture whose path holds `part`. */
const tmetOf = (part: string) => TMETS.find((f) => f.includes(part)) as string;
const REAL_C02 = TMETS.find((f) => f.startsWith("sub-c02_")) as string;
const REAL_2 = tmetOf("DigitalInput10");
const EDITED = (name: string) => tmetOf(`${name}.timd/`);
const load = (path: string) => new Uint8Array(readFileSync(join(DIR, path)));

/** Scan bytes through the registry's page cache, recording every range asked. */
async function scan(bytes: Uint8Array, path: string, limits: ReaderLimits = MEF3_READER.limits) {
  const ranges: [number, number][] = [];
  const logged: RangeSource = {
    size: bytes.length,
    read: async (offset, length) => {
      ranges.push([offset, length]);
      return bytes.slice(offset, Math.min(bytes.length, offset + length));
    },
  };
  const cached = cachedSource(logged, limits);
  const result = await MEF3_READER.scan(cached, path, limits);
  return { result, ranges };
}

const kinds = (findings: Finding[]) => findings.map((f) => `${f.kind}/${f.severity}`).sort();

/** The parsed metadata of bytes that are MEF3. */
function metadataOf(bytes: Uint8Array): Mef3Metadata {
  const reading = readMef3Metadata(bytes);
  if (reading.kind !== "metadata") throw new Error(reading.kind);
  return reading.metadata;
}

/** A copy of `bytes` with UTF-8 `text` written over a field, padded with NULs. */
function withText(bytes: Uint8Array, offset: number, size: number, text: string): Uint8Array {
  const out = bytes.slice();
  out.fill(0, offset, offset + size);
  out.set(new TextEncoder().encode(text), offset);
  return out;
}

/** A copy of `bytes` with a 64-bit integer written at `offset`. */
function withInt64(bytes: Uint8Array, offset: number, value: bigint): Uint8Array {
  const out = bytes.slice();
  new DataView(out.buffer).setBigInt64(offset, value, true);
  return out;
}

const SUBJECT_NAME_1 = 13_340;
const SUBJECT_ID = 13_596;
const SUBJECT_NAME_2 = 13_468;
const SESSION_NAME = 308;
const RECORDING_LOCATION = 13_724;
const START_TIME = 16;
const RECORDING_TIME_OFFSET = 13_312;
const NO_ENTRY = -(2n ** 63n);
/** 2024-04-05T12:00:00Z and 2024-01-01T12:00:00Z, in microseconds. */
const APRIL_5 = 1_712_318_400_000_000n;
const JANUARY_1 = 1_704_110_400_000_000n;

describe("registration and copy", () => {
  test(".tmet is MEF3's, and claims the .tdat and .tidx beside it, never the records", () => {
    expect(readerFor("sub-01/ieeg/a.mefd/x.timd/x-000000.segd/x-000000.tmet")?.id).toBe("mef3");
    expect(readerFor("sub-01/ieeg/a.mefd/x.timd/x-000000.segd/x-000000.tdat")).toBeNull();
    expect(readerFor("sub-01/ieeg/a.mefd/x.timd/x-000000.segd/x-000000.tidx")).toBeNull();
    expect(READERS).toContain(MEF3_READER);
    const segment = "a.mefd/x.timd/x-000000.segd/x-000000";
    const { claimed, missing } = companionsOf([
      `${segment}.tmet`,
      `${segment}.tdat`,
      `${segment}.tidx`,
      `${segment}.rdat`,
      `${segment}.ridx`,
    ]);
    expect([...claimed].sort()).toEqual([`${segment}.tdat`, `${segment}.tidx`]);
    expect(missing.size).toBe(0);
  });

  test("every new kind has its copy; the name is direct and the start date is a date kind", () => {
    for (const kind of [
      "mef3-subject-name",
      "mef3-subject-id",
      "mef3-freetext",
      "mef3-start-date",
    ] as const) {
      expect(KIND_COPY[kind].statement).toContain("MEF3");
      expect(KIND_COPY[kind].anchor).toBe(`kind-${kind}`);
    }
    expect(KIND_COPY["mef3-start-date"].read).toContain(".tdat");
    expect(KIND_COPY["mef3-start-date"].read).toContain(".rdat");
    expect(KIND_COPY["mef3-start-date"].read).toContain(".vmet");
    expect(DIRECT_KINDS.has("mef3-subject-name")).toBe(true);
    expect(DIRECT_KINDS.has("mef3-subject-id")).toBe(false);
    expect(DATE_KINDS.has("mef3-start-date")).toBe(true);
    expect(DATE_KINDS.has("mef3-freetext")).toBe(false);
    expect(READER_LABEL.mef3).toBe("MEF3");
  });
});

describe("the fields equal pymef's", () => {
  test("every fixture has its oracle file", () => {
    expect(TMETS.length).toBe(7);
    for (const tmet of TMETS) expect(FILES).toContain(`${tmet}.oracle.json`);
  });

  for (const tmet of TMETS) {
    test(tmet.split("/").pop() as string, () => {
      const oracle = JSON.parse(readFileSync(join(DIR, `${tmet}.oracle.json`), "utf8"));
      const m = metadataOf(load(tmet));
      const ours: Record<string, unknown> = {
        file_type_string: m.fileType,
        mef_version_major: m.versionMajor,
        mef_version_minor: m.versionMinor,
        byte_order_code: m.byteOrder,
        start_time: m.startTime,
        end_time: m.endTime,
        channel_name: m.channelName,
        session_name: m.sessionName,
        anonymized_name: m.anonymizedName,
        section_2_encryption: m.section2Encryption,
        section_3_encryption: m.section3Encryption,
        channel_description: m.section2?.channelDescription,
        session_description: m.section2?.sessionDescription,
        reference_description: m.section2?.referenceDescription,
        recording_time_offset: m.section3?.recordingTimeOffset,
        GMT_offset: m.section3?.gmtOffset,
        subject_name_1: m.section3?.subjectName1,
        subject_name_2: m.section3?.subjectName2,
        subject_ID: m.section3?.subjectId,
        recording_location: m.section3?.recordingLocation,
      };
      if (m.section3Encryption !== null && m.section3Encryption > 0) {
        // pymef, given no password, prints an encrypted section's bytes as if they were text;
        // the reader does not read them, and without the offset the times cannot be put back.
        expect(m.section3).toBeNull();
        expect(m.storedStartTime).toBeLessThan(0);
        expect(m.startTime).toBeNull();
        for (const key of [
          "recording_time_offset",
          "GMT_offset",
          "subject_name_1",
          "subject_name_2",
          "subject_ID",
          "recording_location",
          "start_time",
          "end_time",
        ]) {
          delete oracle[key];
          delete ours[key];
        }
      }
      expect(ours).toEqual(oracle);
    });
  }
});

describe("the real and edited files", () => {
  test("the real files are complete: a start date in one, nothing in the other", async () => {
    const c02 = await scan(load(REAL_C02), REAL_C02);
    expect(c02.result.coverage).toBe("complete");
    expect(kinds(c02.result.findings)).toEqual(["mef3-start-date/review"]);
    // ds004977 names its sessions `sub-<pre-BIDS code>_ses-..._ieeg_...`, not after the directory:
    // a code, which the session-name rule leaves alone. Its times are at 1 January 1970, which is
    // no date finding.
    const two = await scan(load(REAL_2), REAL_2);
    expect(two.result.coverage).toBe("complete");
    expect(metadataOf(load(REAL_2)).sessionName.startsWith("sub-")).toBe(true);
    expect(metadataOf(load(REAL_2)).sessionName).not.toBe("sub-2_ses-ieeg01_task-ccep_run-12_ieeg");
    expect(two.result.findings).toEqual([]);
  });

  test("made-up names are identifiers, and so is the made-up ID, which reads as a name", async () => {
    const { result } = await scan(load(EDITED("subject")), EDITED("subject"));
    expect(result.coverage).toBe("complete");
    expect(kinds(result.findings)).toEqual([
      "mef3-start-date/review",
      "mef3-subject-name/identifier",
      "mef3-subject-name/identifier",
      "mef3-subject-name/identifier",
    ]);
    expect(result.findings.map((f) => f.field).sort()).toEqual([
      "mef3.start_time",
      "mef3.subject_ID",
      "mef3.subject_name_1",
      "mef3.subject_name_2",
    ]);
  });

  test.each([
    ["visible", "Avery"],
    ["after a NUL", "\0Avery"],
  ])("MEF3 name fields aggregate while a subject ID %s stays blocking", async (_, subjectId) => {
    const base = load(REAL_2);
    const entries = Array.from({ length: 5 }, (_, i) => {
      const path = `sub-0${i + 1}/ieeg/run.mefd/channel.timd/channel.tmet`;
      let bytes = withText(base, SUBJECT_NAME_1, 128, "Marlow\0Marlow");
      bytes = withText(bytes, SUBJECT_NAME_2, 128, `Kendal\0Hidden${i}`);
      bytes = withText(bytes, SUBJECT_ID, 128, subjectId);
      bytes = withText(bytes, 564, 256, "Morrow");
      return { path, bytes, size: bytes.length };
    });
    const outcome = await readRecordings({
      entries,
      paths: entries.flatMap(({ path }) => [
        path,
        path.replace(/\.tmet$/, ".tdat"),
        path.replace(/\.tmet$/, ".tidx"),
      ]),
      open: (entry) => bufferSource(entry.bytes),
      concurrency: 2,
      now: () => 0,
      datasetTimeMs: 60_000,
      failureClass: () => "unexpected",
    });
    expect(outcome.tallies.mef3.read).toBe(5);
    const names = outcome.findings.filter((f) => f.kind === "constant-name");
    expect(names.map((f) => f.field).sort()).toEqual([
      "mef3.anonymized_name",
      "mef3.subject_name_1",
    ]);
    expect(names.every((f) => f.severity === "review" && f.constantName?.subjectCount === 5)).toBe(
      true,
    );
    const direct = outcome.findings.filter((f) => f.kind === "mef3-subject-name");
    expect(direct.map((f) => [f.field, f.severity]).sort()).toEqual([
      ...Array(5).fill(["mef3.subject_ID", "identifier"]),
      ...Array(5).fill(["mef3.subject_name_2", "identifier"]),
    ]);
  });

  test("a phone number, a home path and an email address are free-text findings", async () => {
    const { result } = await scan(load(EDITED("freetext")), EDITED("freetext"));
    expect(kinds(result.findings)).toEqual([
      "mef3-freetext/review",
      "mef3-freetext/review",
      "mef3-freetext/review",
      "mef3-start-date/review",
    ]);
    expect(result.findings.map((f) => f.field).sort()).toEqual([
      "mef3.channel_description",
      "mef3.recording_location",
      "mef3.session_description",
      "mef3.start_time",
    ]);
  });

  test("findings carry shapes and fixed field words, never a value", async () => {
    for (const name of ["subject", "freetext"]) {
      const { result } = await scan(load(EDITED(name)), EDITED(name));
      const text = JSON.stringify(result.findings);
      for (const value of ["Avery", "Marlow", "amarlow", "example.org", "555", "2024"]) {
        expect(text).not.toContain(value);
      }
    }
  });

  test("an encrypted section 3 is partial (encrypted), never read; section 2 still is", async () => {
    // The edited copy holds a made-up name in section 3, marked encrypted at level 2. It is the
    // only encrypted coverage there is: no public MEF3 file is encrypted (the encryption bytes of
    // one .tmet in each of the 640 public OpenNeuro sessions are -1, -2 or 0, 0), and an encrypted
    // file cannot be made without meflib's AES; the reader never decrypts, so the flag is enough.
    const { result } = await scan(load(EDITED("encrypted")), EDITED("encrypted"));
    expect(result.coverage).toBe("partial");
    expect(result.incomplete).toBe("encrypted");
    expect(result.findings).toEqual([]);
    // Section 2 in the clear still gets its rules.
    const path = "/Users/amarlow/mef";
    const s2 = withText(load(EDITED("encrypted")), 4608, 2048, `copied from ${path}`);
    const read = await scan(s2, EDITED("encrypted"));
    expect(read.result.incomplete).toBe("encrypted");
    expect(kinds(read.result.findings)).toEqual(["mef3-freetext/review"]);
    // Section 2 encrypted too: nothing of it is read.
    const both = s2.slice();
    both[1024] = 1;
    const none = await scan(both, EDITED("encrypted"));
    expect(none.result.incomplete).toBe("encrypted");
    expect(none.result.findings).toEqual([]);
  });

  test("section 2 encrypted alone is partial (encrypted): section 3 is still read, section 2 not", async () => {
    // The clear edited copies, with section 2 marked encrypted at level 1.
    const subject = load(EDITED("subject")).slice();
    subject[1024] = 1;
    const names = await scan(subject, EDITED("subject"));
    expect(names.result.coverage).toBe("partial");
    expect(names.result.incomplete).toBe("encrypted");
    const fields = names.result.findings.map((f) => `${f.kind}/${f.field}`).sort();
    expect(fields).toContain("mef3-subject-name/mef3.subject_name_1");
    expect(fields).toContain("mef3-subject-name/mef3.subject_name_2");
    expect(fields.some((f) => f.startsWith("mef3-freetext"))).toBe(false);
    // The free-text copy: the location (section 3) still fires, the descriptions (section 2) not.
    const freetext = load(EDITED("freetext")).slice();
    freetext[1024] = 1;
    const text = await scan(freetext, EDITED("freetext"));
    expect(text.result.incomplete).toBe("encrypted");
    expect(
      text.result.findings.filter((f) => f.kind === "mef3-freetext").map((f) => f.field),
    ).toEqual(["mef3.recording_location"]);
  });

  test("a byte that is not UTF-8 decodes to U+FFFD, as the oracle decodes it", async () => {
    // The edited copy holds `Ward`, the byte 0xFF, `4` in recording_location (section 3).
    const m = metadataOf(load(EDITED("utf8")));
    expect(m.section3?.recordingLocation).toBe("Ward\uFFFD4");
    const oracle = JSON.parse(readFileSync(join(DIR, `${EDITED("utf8")}.oracle.json`), "utf8"));
    expect(oracle.recording_location).toBe("Ward\uFFFD4");
    const { result } = await scan(load(EDITED("utf8")), EDITED("utf8"));
    expect(result.coverage).toBe("complete");
    expect(kinds(result.findings)).toEqual(["mef3-start-date/review"]);
  });

  test("the decrypted mark (-1, -2) some writers leave on disk is in the clear", () => {
    const m = metadataOf(load(REAL_C02));
    expect([m.section2Encryption, m.section3Encryption]).toEqual([-1, -2]);
    expect(m.section2).not.toBeNull();
    expect(m.section3).not.toBeNull();
    expect(m.unread).toBeUndefined();
  });
});

describe("the rules", () => {
  // ds004977's segment, its session name set to its directory's so that it fires nothing itself.
  const base = withText(load(REAL_2), SESSION_NAME, 256, "sub-2_ses-ieeg01_task-ccep_run-12_ieeg");
  const PATH = REAL_2;

  test("subject names: any value but a placeholder or the BIDS label is an identifier", () => {
    const fires = (value: string) =>
      kinds(scanMef3Metadata(metadataOf(withText(base, SUBJECT_NAME_1, 128, value)), PATH));
    expect(fires("Avery")).toEqual(["mef3-subject-name/identifier"]);
    expect(fires("P12")).toEqual(["mef3-subject-name/identifier"]);
    // Names in any script, and of one character, are names.
    expect(fires("王")).toEqual(["mef3-subject-name/identifier"]);
    expect(fires("A")).toEqual(["mef3-subject-name/identifier"]);
    const second = (value: string) =>
      scanMef3Metadata(metadataOf(withText(base, SUBJECT_NAME_2, 128, value)), PATH);
    const accented = second("Ólafsdóttir");
    expect(kinds(accented)).toEqual(["mef3-subject-name/identifier"]);
    expect(accented[0]?.field).toBe("mef3.subject_name_2");
    expect(
      metadataOf(withText(base, SUBJECT_NAME_2, 128, "Ólafsdóttir")).section3?.subjectName2,
    ).toBe("Ólafsdóttir");
    for (const placeholder of [
      "",
      "not_entered",
      "None",
      " n/a ",
      "x",
      "anonymous",
      "2",
      "sub-2",
    ]) {
      expect(fires(placeholder), placeholder).toEqual([]);
    }
    expect(isMef3Placeholder("sub-2", "sub-3/ieeg/a.tmet")).toBe(false);
  });

  test("subject ID: a name is an identifier; a code, the label or a placeholder nothing; other text review", () => {
    const found = (value: string) =>
      scanMef3Metadata(metadataOf(withText(base, SUBJECT_ID, 128, value)), PATH);
    const fires = (value: string) => kinds(found(value));
    expect(fires("Marlow")).toEqual(["mef3-subject-name/identifier"]);
    expect(found("Marlow")[0]?.field).toBe("mef3.subject_ID");
    expect(fires("Avery Marlow")).toEqual(["mef3-subject-name/identifier"]);
    expect(fires("RESP0123")).toEqual(["mef3-subject-id/review"]);
    expect(found("RESP0123")[0]?.field).toBe("mef3.subject_ID");
    for (const nothing of ["not_entered", "None", "sub-2", "2", "P12", "S0012"]) {
      expect(fires(nothing), nothing).toEqual([]);
    }
  });

  test("session name: a name in any part is an identifier; codes, BIDS entities and lowercase words are not", () => {
    const found = (value: string) =>
      scanMef3Metadata(metadataOf(withText(base, SESSION_NAME, 256, value)), PATH);
    const fires = (value: string) => found(value).map((f) => `${f.kind}/${f.severity}/${f.field}`);
    expect(fires("Marlow")).toEqual(["mef3-subject-name/identifier/mef3.session_name"]);
    expect(fires("Avery Marlow")).toEqual(["mef3-subject-name/identifier/mef3.session_name"]);
    // Names joined by punctuation, or in the subject entity, are names all the same.
    for (const named of [
      "sub-Marlow_ses-01",
      "sub-marlow_ses-01",
      "Avery_Marlow",
      "Marlow,Avery",
      "Marlow;ses-01",
      "run-01_Marie-Claire",
      "王_ses-01",
    ]) {
      expect(fires(named), named).toEqual(["mef3-subject-name/identifier/mef3.session_name"]);
    }
    // Shaped as ds004977's: a pre-BIDS lab code in a BIDS-like name. Under subject_ID this text is
    // for review; as a session name it fires nothing.
    expect(fires("sub-RESP0123_ses-ieeg01_task-ccep_run-12_ieeg_original")).toEqual([]);
    expect(
      kinds(scanMef3Metadata(metadataOf(withText(base, SUBJECT_ID, 128, "RESP0123")), PATH)),
    ).toEqual(["mef3-subject-id/review"]);
    for (const nothing of [
      "",
      "RESP0123",
      "SUB-2_ses-ieeg01_task-ccep_run-12_IEEG",
      // ds004624's shape: the subject entity is the path's label; the others are study words.
      "sub-2_ses-Longterm_task-Stimulation_acq-Stim612001_run-72_ieeg",
      "sub-2_ses-ieeg01_task-ccep_run-12_ieeg",
      "sub-2",
      "not_entered",
      "S0012",
    ]) {
      expect(fires(nothing), nothing).toEqual([]);
    }
    // Both real files' session names fire nothing (ds004624: the directory's own BIDS name;
    // ds004977: a pre-BIDS lab code in a BIDS-like name).
    expect(scanMef3Metadata(metadataOf(load(REAL_C02)), REAL_C02).map((f) => f.field)).toEqual([
      "mef3.start_time",
    ]);
    expect(scanMef3Metadata(metadataOf(load(REAL_2)), REAL_2)).toEqual([]);
  });

  test("session name: the subject entity that is the path's own label is not a finding", () => {
    const path =
      "sub-Marlow/ieeg/sub-Marlow_task-rest_ieeg.mefd/c.timd/c-000000.segd/c-000000.tmet";
    const bytes = withText(base, SESSION_NAME, 256, "sub-Marlow_ses-01_task-rest");
    expect(scanMef3Metadata(metadataOf(bytes), path)).toEqual([]);
    const other = "sub-Avery/ieeg/a.mefd/c.timd/c-000000.segd/c-000000.tmet";
    expect(scanMef3Metadata(metadataOf(bytes), other).map((f) => f.field)).toEqual([
      "mef3.session_name",
    ]);
  });

  test("session name: a name is a name even when the session directory carries it", () => {
    const path = "sub-2/ieeg/Marlow.mefd/c.timd/c-000000.segd/c-000000.tmet";
    const found = scanMef3Metadata(metadataOf(withText(base, SESSION_NAME, 256, "Marlow")), path);
    expect(found.map((f) => `${f.kind}/${f.severity}/${f.field}`)).toEqual([
      "mef3-subject-name/identifier/mef3.session_name",
    ]);
  });

  test("free text: a contact or a home path fires once per field; other text does not", () => {
    const fires = (value: string) =>
      kinds(scanMef3Metadata(metadataOf(withText(base, RECORDING_LOCATION, 512, value)), PATH));
    expect(fires("Mayo Clinic, Rochester MN")).toEqual([]);
    expect(fires("ask a.marlow@example.org")).toEqual(["mef3-freetext/review"]);
    expect(fires("/home/amarlow and a.marlow@example.org")).toEqual(["mef3-freetext/review"]);
    expect(fires("tel +1 555 010 0123")).toEqual(["mef3-freetext/review"]);
  });

  test("channel_name and reference_description are not scanned", () => {
    let bytes = withText(base, 52, 256, "a.marlow@example.org");
    bytes = withText(bytes, 6664, 2048, "/Users/amarlow");
    expect(scanMef3Metadata(metadataOf(bytes), PATH)).toEqual([]);
  });

  test("anonymized_name: the subject-ID rule's name reading; a code or the label is nothing, a name fires", () => {
    const found = (value: string) =>
      scanMef3Metadata(metadataOf(withText(base, 564, 256, value)), PATH);
    const named = found("Marlow");
    expect(kinds(named)).toEqual(["mef3-subject-name/identifier"]);
    expect(named[0]?.field).toBe("mef3.anonymized_name");
    for (const nothing of ["", "not_entered", "anonymized", "sub-2", "MAYO_017", "P12"]) {
      expect(found(nothing), nothing).toEqual([]);
    }
    // A code is what the field is for: nothing, where subject_ID would ask for a review.
    expect(found("ANON-0042_b")).toEqual([]);
  });

  test("a subject field blanked at its first byte still fires on what follows the NUL", () => {
    // A NUL written over the first byte of a name: the visible text is empty, the name is not.
    const blanked = (offset: number, name: string) => {
      const bytes = withText(base, offset, 128, `x${name}`);
      bytes[offset] = 0;
      return scanMef3Metadata(metadataOf(bytes), PATH);
    };
    for (const [offset, field] of [
      [SUBJECT_NAME_1, "mef3.subject_name_1"],
      [SUBJECT_NAME_2, "mef3.subject_name_2"],
      [SUBJECT_ID, "mef3.subject_ID"],
      [564, "mef3.anonymized_name"],
    ] as const) {
      const found = blanked(offset, "Marlow");
      expect({ field, kinds: kinds(found), at: found.map((f) => f.field) }).toEqual({
        field,
        kinds: ["mef3-subject-name/identifier"],
        at: [field],
      });
      expect(JSON.stringify(found)).not.toContain("Marlow");
    }
    // A placeholder with NULs after it, and a name followed by more of itself: one finding.
    expect(
      scanMef3Metadata(metadataOf(withText(base, SUBJECT_NAME_1, 128, "not_entered")), PATH),
    ).toEqual([]);
    const both = withText(base, SUBJECT_NAME_1, 128, "Avery");
    both[SUBJECT_NAME_1 + 10] = 0x4d;
    expect(kinds(scanMef3Metadata(metadataOf(both), PATH))).toEqual([
      "mef3-subject-name/identifier",
    ]);
    // Text after the NUL of a field that is not a subject's (the recording location) is not read.
    const location = withText(base, RECORDING_LOCATION, 512, "Ward 4");
    location[RECORDING_LOCATION + 20] = 0x4d;
    expect(scanMef3Metadata(metadataOf(location), PATH)).toEqual([]);
  });

  test("start time: a day is a date finding; 1 January, no time and an offset not in the file are not", () => {
    const at = (stored: bigint, offset?: bigint) => {
      let bytes = withInt64(base, START_TIME, stored);
      if (offset !== undefined) bytes = withInt64(bytes, RECORDING_TIME_OFFSET, offset);
      return metadataOf(bytes);
    };
    expect(mef3StartDate(at(APRIL_5))).toBe("2024-04-05");
    expect(mef3StartDate(at(JANUARY_1))).toBeNull();
    expect(mef3StartDate(at(0n))).toBeNull();
    expect(mef3StartDate(at(NO_ENTRY))).toBeNull();
    // Negative: the offset was subtracted. With no offset entered it cannot be added back.
    expect(mef3StartDate(at(-APRIL_5, NO_ENTRY))).toBeNull();
    // An offset of 0 was subtracted: what a reader shows is the stored time, negated.
    expect(mef3StartDate(at(-APRIL_5, 0n))).toBe("2024-04-05");
    // An offset in the clear is added back, as every MEF3 reader shows it.
    const day = 86_400_000_000n;
    expect(mef3StartDate(at(-(APRIL_5 - 3n * day), 3n * day))).toBe("2024-04-05");
    const found = scanMef3Metadata(at(APRIL_5), PATH);
    expect(kinds(found)).toEqual(["mef3-start-date/review"]);
    expect(found[0]?.field).toBe("mef3.start_time");
  });

  test("the edited offset copy shows its date a year on, as pymef does", () => {
    const m = metadataOf(load(EDITED("offset")));
    expect(m.section3?.recordingTimeOffset).toBe(31_536_000_000_000);
    expect(mef3StartDate(m)).toBe("2025-04-05");
  });
});

describe("shape and bounds", () => {
  test("one read of the metadata's 16 KiB, from offset 0", async () => {
    const { ranges } = await scan(load(REAL_C02), REAL_C02);
    expect(ranges).toEqual([[0, MEF3_METADATA_BYTES]]);
  });

  test("a file cut short is partial (person-field-unread) with what it holds; too short to tell is corrupt", async () => {
    const subject = load(EDITED("subject"));
    // Cut inside section 3: the names are not there, section 2 and the header are.
    const cut = await scan(subject.slice(0, 13_400), EDITED("subject"));
    expect(cut.result.coverage).toBe("partial");
    expect(cut.result.incomplete).toBe("person-field-unread");
    // The recording time offset is in the file, so the start date is the one a reader shows.
    expect(kinds(cut.result.findings)).toEqual(["mef3-start-date/review"]);
    const freetext = await scan(load(EDITED("freetext")).slice(0, 13_400), EDITED("freetext"));
    expect(freetext.result.incomplete).toBe("person-field-unread");
    expect(kinds(freetext.result.findings)).toEqual([
      "mef3-freetext/review",
      "mef3-freetext/review",
      "mef3-start-date/review",
    ]);
    const tiny = await scan(subject.slice(0, 10), EDITED("subject"));
    expect(tiny.result.coverage).toBe("partial");
    expect(tiny.result.incomplete).toBe("corrupt");
  });

  test("another format is not-applicable; another version or byte order leaves every person field unread", async () => {
    const xml = new TextEncoder().encode(
      '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code></Error>',
    );
    expect((await scan(xml, REAL_2)).result.coverage).toBe("not-applicable");
    const v2 = load(REAL_2).slice();
    v2[13] = 2;
    expect((await scan(v2, REAL_2)).result).toEqual({
      findings: [],
      coverage: "partial",
      incomplete: "person-field-unread",
    });
    const big = load(REAL_2).slice();
    big[15] = 0;
    expect((await scan(big, REAL_2)).result.incomplete).toBe("person-field-unread");
  });

  /** Read a session as the screen does, logging every file opened and every range read. */
  async function screenSession(files: string[], limits?: ReaderLimits) {
    const opened: string[] = [];
    const readers = limits ? [{ ...MEF3_READER, limits }] : READERS;
    const entries = files.map((path) => ({ path, size: statSync(join(DIR, path)).size }));
    const outcome = await readRecordings({
      entries,
      paths: files,
      readers,
      open: (entry) => {
        opened.push(entry.path);
        return bufferSource(load(entry.path));
      },
      concurrency: 2,
      now: () => 0,
      datasetTimeMs: 60_000,
      failureClass: (e) => (e instanceof Error ? e.name : "x"),
    });
    return { outcome, opened };
  }

  test("the screen opens the .tmet files only: never a .tdat or a .tidx", async () => {
    const { outcome, opened } = await screenSession(FILES.filter((f) => !f.endsWith(".json")));
    expect(opened.sort()).toEqual([...TMETS].sort());
    expect(opened.some((p) => p.endsWith(".tdat") || p.endsWith(".tidx"))).toBe(false);
    expect(outcome.tallies.mef3).toEqual({ files: 7, read: 6, partial: 1, failed: 0 });
    expect([...outcome.reasons]).toEqual(["encrypted"]);
    expect(outcome.companionMissing).toBe(0);
  });

  test("past the byte limit the file is partial (person-field-unread), with no finding", async () => {
    const limits = { ...MEF3_READER.limits, maxBytes: 1024 };
    const { outcome } = await screenSession([EDITED("subject")], limits);
    expect(outcome.tallies.mef3).toEqual({ files: 1, read: 0, partial: 1, failed: 0 });
    // The source's refusal is counted `limit` by the registry; the reader names what it left.
    expect([...outcome.reasons].sort()).toEqual(["limit", "person-field-unread"]);
    expect(outcome.findings).toEqual([]);
    const direct = await scan(load(EDITED("subject")), EDITED("subject"), limits);
    expect(direct.result).toEqual({
      findings: [],
      coverage: "partial",
      incomplete: "person-field-unread",
    });
  });

  test("each person field decides its own cut: unread inside it, read before it, corrupt past them all", async () => {
    // Lead ruling of 2026-12-03 (ADR 0157): a field that can name a person and was not read is
    // never a reason an acknowledgment credits. A name in every person field; each cut ends inside
    // one field, so the fields before it are read and fire, and that one is unread.
    const fields: [field: string, offset: number, size: number, value: string][] = [
      ["mef3.session_name", SESSION_NAME, 256, "Marlow"],
      ["mef3.anonymized_name", 564, 256, "Avery"],
      ["mef3.channel_description", 2560, 2048, "copied from /Users/amarlow/mef"],
      ["mef3.session_description", 4608, 2048, "ask a.marlow@example.org"],
      ["mef3.subject_name_1", SUBJECT_NAME_1, 128, "Avery"],
      ["mef3.subject_name_2", SUBJECT_NAME_2, 128, "Marlow"],
      ["mef3.subject_ID", SUBJECT_ID, 128, "Marlow"],
      ["mef3.recording_location", RECORDING_LOCATION, 512, "/home/amarlow/ward"],
    ];
    let named: Uint8Array = load(EDITED("subject"));
    for (const [, offset, size, value] of fields) named = withText(named, offset, size, value);
    expect(named.length).toBe(MEF3_METADATA_BYTES);
    const fired = (findings: Finding[]) =>
      findings
        .filter((f) => f.kind !== "mef3-start-date")
        .map((f) => f.field)
        .sort();
    for (const [i, [field, offset]] of fields.entries()) {
      const { result } = await scan(named.slice(0, offset + 10), EDITED("subject"));
      expect({ field, incomplete: result.incomplete, fired: fired(result.findings) }).toEqual({
        field,
        incomplete: "person-field-unread",
        fired: fields
          .slice(0, i)
          .map(([f]) => f)
          .sort(),
      });
    }
    // Past the last person field and short of the layout's end: every field read, `corrupt`.
    const past = await scan(named.slice(0, RECORDING_LOCATION + 512), EDITED("subject"));
    expect(past.result.incomplete).toBe("corrupt");
    expect(fired(past.result.findings)).toEqual(fields.map(([f]) => f).sort());
    const whole = await scan(named, EDITED("subject"));
    expect(whole.result.coverage).toBe("complete");
    expect(fired(whole.result.findings)).toEqual(fields.map(([f]) => f).sort());
  });

  test("an encrypted section stays encrypted, even when the file is also cut short", async () => {
    const both = load(EDITED("encrypted")).slice(0, SUBJECT_NAME_1 + 10);
    const { result } = await scan(both, EDITED("encrypted"));
    expect(result).toMatchObject({ coverage: "partial", incomplete: "encrypted" });
  });

  test("coverage: a session of segments is read in full; records or a lone .tdat leave .mefd/ unread", () => {
    const segments = FILES.filter((f) => !f.endsWith(".json") && f.startsWith("sub-2_"));
    expect(formatCoverage(segments)).toEqual({ byReader: { mef3: 1 }, unscreened: {} });
    const session = "sub-2_ses-ieeg01_task-ccep_run-12_ieeg.mefd";
    const records = [...segments, `${session}/${session.replace(".mefd", "")}.rdat`];
    expect(formatCoverage(records).unscreened).toEqual({ ".mefd/": 1 });
    const lone = [...segments, `${session}/Other.timd/Other-000000.segd/Other-000000.tdat`];
    expect(formatCoverage(lone).unscreened).toEqual({ ".mefd/": 1 });
  });

  test("the local screen: dates only for the real session, direct identifiers for the names", async () => {
    const description = JSON.stringify({ Name: "Fixture", BIDSVersion: "1.9.0" });
    const into = (repo: Repo, prefix: string) => {
      for (const f of FILES.filter((p) => p.startsWith(prefix) && !p.endsWith(".json"))) {
        repo.file(`sub-c02/ieeg/${f}`, load(f));
      }
      return repo;
    };
    const real = into(new Repo("mef3-real"), "sub-c02_ses-").file(
      "dataset_description.json",
      description,
    );
    real.commit("data");
    const clear = await screenLocalDataset(real.dir, { committed: true });
    expect(clear.report.scan?.status).toBe("dates-only");
    expect(clear.report.scan?.findings_by_kind).toEqual({ "mef3-start-date": 1 });
    expect(clear.report.scan?.read_by_format?.mef3).toEqual({
      files: 1,
      read: 1,
      partial: 0,
      failed: 0,
    });
    expect(clear.report.scan?.unscreened_formats ?? {}).toEqual({});

    const named = new Repo("mef3-named");
    named.file("dataset_description.json", description);
    const subject = FILES.filter((p) => p.includes("subject.timd/"));
    for (const f of subject) named.file(`sub-c02/ieeg/${f}`, load(f));
    named.commit("data");
    const held = await screenLocalDataset(named.dir, { committed: true });
    expect(held.report.scan?.status).toBe("direct-identifiers");
    expect(held.report.scan?.findings_by_kind?.["mef3-subject-name"]).toBe(3);
  });
});
