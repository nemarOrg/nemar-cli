/**
 * Regression test for #2877: multi-file recording formats (BrainVision .vhdr/.vmrk,
 * NIRx .hdr/.inf) must be counted once per primary anchor file, not once per
 * companion header file, in both structuralSummary and formatCoverage.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTree, structuralSummary } from "../scripts/ci/publication-review-evidence";
import { formatCoverage } from "../shared/identifier-readers";

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createMultifileFixture(): { dir: string; head: string; rawPaths: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "nemar-2877-"));
  tempDirs.push(dir);

  writeFileSync(
    join(dir, "dataset_description.json"),
    JSON.stringify({ Name: "Multifile count fixture", BIDSVersion: "1.9.0", License: "CC0" }),
  );
  writeFileSync(join(dir, "README"), "Two BrainVision and one NIRx recording.\n");

  const rawPaths: string[] = [];
  for (const s of ["01", "02"]) {
    const relDir = `sub-${s}/eeg`;
    const base = `sub-${s}_task-rest_eeg`;
    mkdirSync(join(dir, relDir), { recursive: true });
    writeFileSync(
      join(dir, relDir, `${base}.vhdr`),
      `Brain Vision Data Exchange Header File Version 1.0\n\n[Common Infos]\nDataFile=${base}.eeg\nMarkerFile=${base}.vmrk\n`,
    );
    writeFileSync(
      join(dir, relDir, `${base}.vmrk`),
      `Brain Vision Data Exchange Marker File, Version 1.0\n\n[Common Infos]\nDataFile=${base}.eeg\n`,
    );
    writeFileSync(join(dir, relDir, `${base}.eeg`), new Uint8Array(64));
    rawPaths.push(`${relDir}/${base}.vhdr`, `${relDir}/${base}.vmrk`, `${relDir}/${base}.eeg`);
  }

  const nirxDir = "sub-03/nirs";
  const nirxBase = "sub-03_task-rest_nirs";
  mkdirSync(join(dir, nirxDir), { recursive: true });
  writeFileSync(join(dir, nirxDir, `${nirxBase}.hdr`), "[GeneralInfo]\nFileName=\"sub-03\"\n");
  writeFileSync(join(dir, nirxDir, `${nirxBase}.inf`), "[SubjectInfo]\nName=\"\"\n");
  writeFileSync(join(dir, nirxDir, `${nirxBase}.wl1`), "0 0\n");
  writeFileSync(join(dir, nirxDir, `${nirxBase}.wl2`), "0 0\n");
  writeFileSync(join(dir, nirxDir, `${nirxBase}.evt`), "0\t1\n");
  writeFileSync(join(dir, nirxDir, `${nirxBase}.dat`), "0\n");
  rawPaths.push(
    `${nirxDir}/${nirxBase}.hdr`,
    `${nirxDir}/${nirxBase}.inf`,
    `${nirxDir}/${nirxBase}.wl1`,
    `${nirxDir}/${nirxBase}.wl2`,
    `${nirxDir}/${nirxBase}.evt`,
    `${nirxDir}/${nirxBase}.dat`,
  );

  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "fixture");
  const head = git(dir, "rev-parse", "HEAD");
  return { dir, head, rawPaths };
}

describe("multi-file recording counts (#2877)", () => {
  test("structuralSummary and formatCoverage count each BrainVision and NIRx recording once", async () => {
    const { dir, head, rawPaths } = createMultifileFixture();
    const coverage = formatCoverage(rawPaths);
    expect(coverage.byReader.brainvision).toBe(2);
    expect(coverage.byReader.nirx).toBe(1);

    const summary = structuralSummary(dir, await readTree(dir, head));
    expect(summary.recordings).toBe(3);
    expect(summary.formats).toEqual({ ".vhdr": 2, ".hdr": 1 });
  });
});
