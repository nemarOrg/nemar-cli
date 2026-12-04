/**
 * The shared person-field rule (`shared/readers/person-fields.ts`): the qualified-`name` rule and
 * the `description` describing word (lead ruling on card A5). The rest of the rule is tested with
 * the HDF5 reader (`readers-hdf5-generic.test.ts`), which introduced it. The redaction markers
 * are checked here through the SNIRF/EEGLAB subject-ID rule and the NIRx person fields.
 *
 * CI TIER: unit-pure.
 */

import { describe, expect, test } from "bun:test";
import { scanNirxText } from "../shared/readers/nirx";
import {
  PERSON_FIELDS,
  REDACTION_MARKERS,
  isLocationField,
  isPersonField,
} from "../shared/readers/person-fields";
import { readSubjectId } from "../shared/readers/snirf";

describe("a qualified name is a thing's", () => {
  test("name after a word that is neither a person nor a describing word names a thing", () => {
    for (const f of [
      "LongName",
      "DepartmentName",
      "InstitutionalDepartmentName",
      "sensorLayoutName",
      "trialName",
      "long_name",
    ]) {
      expect(isPersonField(f), f).toBe(false);
    }
  });

  test("name after a person word stays the person's", () => {
    for (const f of [
      "ExperimenterName",
      "SubjectName",
      "PatientName",
      "ParticipantName",
      "operator_name",
    ]) {
      expect(isPersonField(f), f).toBe(true);
    }
    // A person word elsewhere in the field still makes it a person's.
    expect(isPersonField("SubjectLongName")).toBe(true);
  });

  test("description is a describing word", () => {
    expect(PERSON_FIELDS.describing).toContain("description");
    expect(isPersonField("SubjectArtefactDescription")).toBe(false);
    // The twin without it.
    expect(isPersonField("SubjectArtefact")).toBe(true);
  });
});

describe("location fields", () => {
  test("a last word of path, filepath, file, filename, dir or folder, or an original_ prefix", () => {
    for (const f of [
      "filepath",
      "filename",
      "SDfilepath",
      "chanfile",
      "hdmfile",
      "splinefile",
      "data_dir",
      "datadir",
      "OutputFolder",
      "save_path",
      "original_mff",
      "pwd",
      "cwd",
      "datapath",
      "SDpath",
    ]) {
      expect(isLocationField(f), f).toBe(true);
    }
  });

  test("other fields are not, words that only end alike included", () => {
    for (const f of [
      "comments",
      "PatientProfile",
      "profile",
      "redir",
      "nosedir",
      "setname",
      "path_length_m",
      "fileCount",
      "originality",
    ]) {
      expect(isLocationField(f), f).toBe(false);
    }
  });
});

describe("redaction markers", () => {
  test("the list is closed and lowercase", () => {
    expect([...REDACTION_MARKERS].sort()).toEqual(
      [
        "removed",
        "redacted",
        "anonymized",
        "anonymised",
        "anonymous",
        "none",
        "n/a",
        "unknown",
        "xxx",
        "deleted",
        "connected",
        "disconnected",
      ].sort(),
    );
  });

  test("a marker as a subject ID is nothing; a name is a name (SNIRF, EEGLAB)", () => {
    for (const marker of REDACTION_MARKERS) {
      expect(readSubjectId(marker, "sub-01/nirs/x.snirf"), marker).toBe("none");
      expect(readSubjectId(marker.toUpperCase(), "sub-01/nirs/x.snirf"), marker).toBe("none");
    }
    expect(readSubjectId("Hollberry", "sub-01/nirs/x.snirf")).toBe("name");
  });

  test("a marker in a NIRx person field is nothing; a name beside it still fires", () => {
    const inf = (value: string) => `[Subject Demographics]\nName="${value}"\nAge=0\n`;
    const scan = (value: string) =>
      scanNirxText(inf(value), "sub-01/nirs/x.inf", true).findings.map((f) => f.kind);
    for (const marker of REDACTION_MARKERS) expect(scan(marker), marker).toEqual([]);
    expect(scan("removed Quintavius Hollberry")).toEqual(["nirx-subject-name"]);
  });
});
