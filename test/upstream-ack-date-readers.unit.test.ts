/**
 * The owner's decision of 2026-12-03 (ADR 0153): the recording dates of the FIF, NIfTI and MEF3
 * readers are acknowledged under the credited rule like the other date readers', by the batch
 * acknowledgment and the server's own alike. Their kinds and reader ids arrive with the reader pull
 * requests (#2725, #2727, #2728); the day one exists in the scanner, it must be in the tables.
 *
 * Until then each pair is absent from both and this passes; it fails the moment a kind or a reader
 * id lands in `FINDING_KINDS` or `READER_IDS` without its entry in `ACK_CREDITED_KINDS` or
 * `ACK_DATE_READERS`. Names and birthdays never qualify: only these three date kinds are named.
 *
 * CI TIER: unit-pure. Offline: it reads module constants only.
 */

import { describe, expect, test } from "bun:test";
import { READER_IDS } from "../shared/identifier-readers";
import { FINDING_KINDS } from "../shared/identifier-screen-report";
import { ACK_CREDITED_KINDS, ACK_DATE_READERS } from "../shared/upstream-ack";

/** The owner's three, each date kind with its reader. */
const DECIDED: ReadonlyArray<readonly [kind: string, reader: string]> = [
  ["fif-meas-date", "fif"],
  ["nifti-dicom-date", "nifti"],
  ["mef3-start-date", "mef3"],
];

describe("the FIF, NIfTI and MEF3 dates are acknowledged once they exist", () => {
  for (const [kind, reader] of DECIDED) {
    test(`${kind} and the ${reader} reader`, () => {
      const kinds: readonly string[] = FINDING_KINDS;
      const readers: readonly string[] = READER_IDS;
      const credited: ReadonlySet<string> = ACK_CREDITED_KINDS;
      if (kinds.includes(kind)) expect(credited.has(kind)).toBe(true);
      if (readers.includes(reader)) expect(ACK_DATE_READERS.has(reader)).toBe(true);
    });
  }

  test("no other kind is credited by this rule: the table holds only date kinds", () => {
    for (const k of ACK_CREDITED_KINDS) expect(k).toMatch(/date|acq-time/);
  });
});
