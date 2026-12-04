/**
 * The owner's decision of 2026-12-03 (ADR 0153): the recording dates of the FIF, NIfTI and MEF3
 * readers are acknowledged under the credited rule like the other date readers', by the batch
 * acknowledgment and the server's own alike. Dates only, never names: the credited kinds are an
 * explicit allowlist here, so a birthdate or name kind can never slip in by its spelling.
 *
 * Their kinds and reader ids arrive with the reader pull requests (#2725, #2727, #2728); the day one
 * exists in the scanner, it must be in the tables, and this fails until it is.
 *
 * The lead's rule of 2026-12-03: a reader joins `ACK_DATE_READERS` only if no credited incomplete
 * reason can hide a person field. Each date reader names here the reasons its unread person fields
 * are reported under (FIF: `person-field-unread` for a name, id, comment or description tag that is
 * not a string or is cut, or a walk a bound stopped before the measurement info closed; MEF3:
 * `encrypted`, since section 3 holds the subject's names; NIfTI: the DICOM extension's patient
 * elements and any extension left unread; SNIRF: a metaDataTags entry unread or a walk cut; NIRx
 * and BrainVision: a subject block, comment or marker description cut, a file past its byte limit,
 * or a file they cannot place; EDF: none, since it reads the fixed 256-byte header whole or fails,
 * and its annotations and signal labels are out of scope, #2827, as ADR 0153 says), and none of
 * them may be credited.
 *
 * This table checks the declared constants only. The behavior is enforced by the reader tests
 * (`test/readers-*.test.ts`, which build each file that leaves a person field unread) and by the
 * per-reader tests in `backend/test/import-auto-ack.test.ts`, which hold a mirror whose report
 * carries a date reader's own verdict on such a file.
 *
 * CI TIER: unit-pure. Offline: it reads module constants only.
 */

import { describe, expect, test } from "bun:test";
import { READER_IDS } from "../shared/identifier-readers";
import { FINDING_KINDS } from "../shared/identifier-screen-report";
import {
  ACK_CREDITED_INCOMPLETE,
  ACK_CREDITED_KINDS,
  ACK_DATE_READERS,
} from "../shared/upstream-ack";

/** The owner's three, each date kind with its reader. */
const DECIDED: ReadonlyArray<readonly [kind: string, reader: string]> = [
  ["fif-meas-date", "fif"],
  ["nifti-dicom-date", "nifti"],
  ["mef3-start-date", "mef3"],
];

/** The recording-date kinds credited before 2026-12-03 (ADR 0086, amendment of 2026-11-28). */
const CREDITED_BEFORE = [
  "edf-startdate",
  "edf-recording-startdate",
  "snirf-measurement-date",
  "nirx-header-date",
  "brainvision-segment-date",
  "acq-time-dated",
];

/**
 * The incomplete reasons under which each new date reader reports a person field it did not read.
 * A reader joining `ACK_DATE_READERS` without an entry here fails, so the question is asked.
 */
const PERSON_FIELD_REASONS: Readonly<Record<string, readonly string[]>> = {
  edf: [],
  snirf: ["person-field-unread"],
  nirx: ["person-field-unread"],
  brainvision: ["person-field-unread"],
  fif: ["person-field-unread"],
  nifti: ["person-field-unread"],
  mef3: ["encrypted", "person-field-unread"],
};

const kinds: readonly string[] = FINDING_KINDS;
const readers: readonly string[] = READER_IDS;

describe("the FIF, NIfTI and MEF3 dates are acknowledged once they exist, and nothing else", () => {
  for (const [kind, reader] of DECIDED) {
    test(`${kind} and the ${reader} reader`, () => {
      const credited: ReadonlySet<string> = ACK_CREDITED_KINDS;
      if (kinds.includes(kind)) expect(credited.has(kind)).toBe(true);
      if (readers.includes(reader)) expect(ACK_DATE_READERS.has(reader)).toBe(true);
    });
  }

  test("the credited kinds are exactly the allowlist of recording dates", () => {
    const allowed = [
      ...CREDITED_BEFORE,
      ...DECIDED.map(([k]) => k).filter((k) => kinds.includes(k)),
    ].sort();
    const credited: string[] = [...ACK_CREDITED_KINDS];
    expect(credited.sort()).toEqual(allowed);
  });

  test("no credited incomplete reason can hide a person field of a date reader", () => {
    for (const reader of ACK_DATE_READERS) {
      const reasons = PERSON_FIELD_REASONS[reader];
      expect(reasons, `${reader} names its person-field reasons`).toBeDefined();
      for (const r of reasons ?? []) expect(ACK_CREDITED_INCOMPLETE.has(r)).toBe(false);
    }
    expect(ACK_CREDITED_INCOMPLETE.has("person-field-unread")).toBe(false);
    expect(ACK_CREDITED_INCOMPLETE.has("encrypted")).toBe(false);
  });
});
