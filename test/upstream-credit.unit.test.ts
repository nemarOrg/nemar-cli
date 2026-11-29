/**
 * The credited part of the public-upstream batch acknowledgment (ADR 0086, amendment 2026-11-28,
 * owner): recording dates and partial reads of recordings are acknowledged when the dataset credits
 * its upstream in SourceDatasets or its attestation, the lineage read that upstream from its own
 * record, and its license is open. The finding counts below are those of queued screens
 * (dataset ids named); the closed kind table and the credit rule are each mutation-checked.
 *
 * CI TIER: unit-pure. Offline: pure functions only.
 */

import { describe, expect, test } from "bun:test";
import type { FindingKind } from "../shared/identifier-scan";
import {
  FINDING_KINDS,
  type ScreenReport,
  parseScreenReport,
} from "../shared/identifier-screen-report";
import type { LineageResult, LineageSource } from "../shared/license-lineage";
import {
  ACK_CREDITED_INCOMPLETE,
  ACK_CREDITED_KINDS,
  ACK_ELIGIBLE_KINDS,
  CREDIT_ORIGINS,
  type ScreenFacts,
  buildAckReason,
  lineageEligibility,
  screenEligibility,
} from "../shared/upstream-ack";

const HEAD = "88fd47fcb49b3cff4a1cdde8ec472682f87c543b";

function report(o: {
  status?: string;
  kinds: Partial<Record<FindingKind, number>>;
  reasons?: string[];
  byFile?: Partial<Record<FindingKind, number>>;
}): ScreenReport {
  const reasons = o.reasons ?? [];
  return parseScreenReport({
    version: 1,
    scanner: "identifier-scan@68bf651",
    head: HEAD,
    scan: {
      id: "nm000807",
      version: null,
      scanned_at: "2026-11-27T12:00:00.000Z",
      manifest_source: "clone",
      status: o.status ?? "review",
      incomplete: reasons.length > 0,
      incomplete_reasons: reasons,
      files: { total: 229, edf_bdf: 0, header_read: 0, header_read_failed: 0 },
      findings_by_kind: o.kinds,
      unscreened_formats: { "zip:.set": 31 },
      ...(o.byFile ? { edf_bdf_files_by_kind: o.byFile, edf_bdf_files_flagged: 1 } : {}),
    },
  });
}

function facts(r: ScreenReport): ScreenFacts {
  return {
    datasetId: "nm000807",
    exempt: false,
    requestStatus: "requested",
    acknowledged: false,
    screenState: r.scan?.status ?? null,
    report: r,
    exclusions: { measured: new Set(["nm000807"]), excluded: new Set<string>() },
  };
}

/** The upstream of nm000807 as the lineage reads it: Zenodo 1419151 through DataCite, CC BY 4.0. */
function zenodo(over: Partial<LineageSource> = {}): LineageSource {
  return {
    id: "10.5281/zenodo.1419151",
    resolver: "datacite",
    resource_type: "Dataset",
    title: null,
    creators: [],
    publisher: null,
    license: "cc-by",
    license_version: "4.0",
    raw: "Creative Commons Attribution 4.0",
    declared_licenses: [],
    evidence_url: "https://api.datacite.org/dois/10.5281/zenodo.1419151",
    status: "resolved",
    origin: "source_datasets",
    outcome: "compatible",
    ...over,
  } as LineageSource;
}

function lineage(outcome: LineageResult["outcome"], sources: LineageSource[]): LineageResult {
  return {
    outcome,
    inputs: { dataset_description: "read", nemar_metadata: "missing", readme: "read" },
    target_license: "cc-by",
    target_license_raw: "CC-BY-4.0",
    sources,
    resolver_version: "license-lineage/7",
    fetched_at: "2026-11-28T00:00:00.000Z",
  } as LineageResult;
}

describe("the closed table of recording dates", () => {
  test("is exactly the six acquisition-date kinds the readers parse", () => {
    expect([...ACK_CREDITED_KINDS].sort()).toEqual([
      "acq-time-dated",
      "brainvision-segment-date",
      "edf-recording-startdate",
      "edf-startdate",
      "nirx-header-date",
      "snirf-measurement-date",
    ]);
  });

  test("holds no free text, no path, no identifier and no unparsed date", () => {
    for (const k of FINDING_KINDS) {
      if (
        /freetext|name|technician|path|identifier|unparsed|nonascii|comment|marker|demographics|age|birth|code|recordnumber|label/.test(
          k,
        )
      ) {
        expect(ACK_CREDITED_KINDS.has(k)).toBe(false);
      }
    }
    expect(ACK_CREDITED_INCOMPLETE.has("json-oversize")).toBe(false);
    expect(ACK_CREDITED_INCOMPLETE.has("text-oversize")).toBe(false);
    expect(ACK_CREDITED_INCOMPLETE.has("history-unread")).toBe(false);
  });

  // Counts of queued screens: nm000657, nm000807, nm000478, nm000497, nm000660 (its date kind).
  const CASES: Array<[string, Partial<Record<FindingKind, number>>, string?]> = [
    ["nm000657", { "image-or-document-file": 6, "snirf-measurement-date": 129 }],
    ["nm000807", { "image-or-document-file": 3, "nirx-header-date": 31 }],
    ["nm000478", { "acq-time-dated": 4 }, "not-screened"],
    [
      "nm000497",
      { "edf-recording-startdate": 15, "edf-startdate": 15 },
      "clean-edf-only-others-unscreened",
    ],
    ["nm000660", { "image-or-document-file": 4, "brainvision-segment-date": 30 }],
  ];
  for (const [id, kinds, status] of CASES) {
    test(`${id}: each recording date is covered, and needs the credit`, () => {
      const e = screenEligibility(facts(report({ kinds, status })));
      expect(e.eligible).toBe(true);
      if (!e.eligible) return;
      expect(e.credited.kinds).toEqual(
        (Object.keys(kinds) as FindingKind[]).filter((k) => !ACK_ELIGIBLE_KINDS.has(k)).sort(),
      );
    });
  }

  test("a local user path, MATLAB free text or a NIRx subject field stays with a person", () => {
    for (const k of [
      "local-user-path",
      "mat-freetext",
      "nirx-subject-freetext",
      "edf-recording-freetext",
    ] as FindingKind[]) {
      // nm000529 (local-user-path), nm000769 (mat-freetext), nm000710 (nirx-subject-freetext).
      const r = report({ kinds: { "image-or-document-file": 4, "nirx-header-date": 96, [k]: 3 } });
      expect(screenEligibility(facts(r))).toEqual({ eligible: false, reason: "finding_kind" });
    }
  });

  test("a partial read of recordings is covered; an oversize sidecar or code file is not", () => {
    const limit = screenEligibility(
      facts(report({ kinds: { "image-or-document-file": 3 }, reasons: ["limit"] })),
    );
    expect(limit).toEqual({ eligible: true, credited: { kinds: [], reasons: ["limit"] } });
    for (const reasons of [["json-oversize"], ["text-oversize"], ["limit", "json-unread"]]) {
      expect(
        screenEligibility(facts(report({ kinds: { "image-or-document-file": 3 }, reasons }))),
      ).toEqual({
        eligible: false,
        reason: "screen_incomplete",
      });
    }
  });

  test("a flagged EDF/BDF file is covered only by its date kinds", () => {
    const dates = report({ kinds: { "edf-startdate": 6 }, byFile: { "edf-startdate": 6 } });
    expect(screenEligibility(facts(dates)).eligible).toBe(true);
    const code = report({ kinds: { "edf-startdate": 6 }, byFile: { "edf-patient-code": 1 } });
    expect(screenEligibility(facts(code))).toEqual({ eligible: false, reason: "finding_kind" });
  });
});

describe("the credit rule", () => {
  const need = { kinds: ["nirx-header-date"] as FindingKind[], reasons: [] };

  test("a source declared in SourceDatasets or the attestation is the credit", () => {
    for (const origin of CREDIT_ORIGINS) {
      const e = lineageEligibility(lineage("compatible", [zenodo({ origin })]), need);
      expect(e.eligible).toBe(true);
    }
  });

  test("a source found only in the README is not credited", () => {
    expect(lineageEligibility(lineage("compatible", [zenodo({ origin: "readme" })]), need)).toEqual(
      {
        eligible: false,
        reason: "lineage_not_credited",
      },
    );
    expect(
      lineageEligibility(lineage("compatible", [zenodo({ origin: "related_identifiers" })]), need),
    ).toEqual({ eligible: false, reason: "lineage_not_credited" });
    // The rule of 2026-11-25 (images, unread formats) still needs no credit.
    expect(lineageEligibility(lineage("compatible", [zenodo({ origin: "readme" })])).eligible).toBe(
      true,
    );
  });

  test("the credited source is the one named, even when a README source comes first", () => {
    const e = lineageEligibility(
      lineage("compatible", [zenodo({ id: "10.5281/zenodo.1", origin: "readme" }), zenodo()]),
      need,
    );
    expect(e.eligible && e.source.id).toBe("10.5281/zenodo.1419151");
  });

  test("an upstream whose license is not open is not eligible, credited or not", () => {
    const nd = zenodo({ license: "cc-by-nc-nd", outcome: "needs_permission" });
    expect(lineageEligibility(lineage("needs_permission", [nd]), need)).toEqual({
      eligible: false,
      reason: "lineage_outcome",
    });
  });

  test("the reason names the upstream, its license, the credit and the kinds", () => {
    const r = report({ kinds: { "image-or-document-file": 3, "nirx-header-date": 31 } });
    expect(buildAckReason(r, zenodo(), 0, need)).toBe(
      "public-upstream: same recordings as 10.5281/zenodo.1419151 (cc-by 4.0, read from datacite); not read by NEMAR: zip:.set; credited in SourceDatasets; recording dates acknowledged: nirx-header-date; images/documents acknowledged; policy https://docs.nemar.org/platform/identifier-screening/#public-upstream-acknowledgment",
    );
    expect(buildAckReason(r, zenodo({ origin: "attestation" }), 0, need)).toContain(
      "credited in the deposit attestation",
    );
  });
});
