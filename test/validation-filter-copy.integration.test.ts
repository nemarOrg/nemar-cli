/**
 * The annex filter in scripts/validator/compare-gating.sh is a copy of the one in the central
 * validation workflow (nemarDatasets/.github, run-bids-validation.yml), and nothing used to check
 * the copy (#1866). Two checks now do.
 *
 * This file checks the script against test/fixtures/validation-filter/run-bids-validation.yml, a
 * vendored copy of the deployed workflow (git blob 50a2504c, main of 2026-12-02). The text must
 * match line for line: the flags the validator runs with, the pointer-collection step, and the
 * classification jq. validation-filter-drift.integration.test.ts checks that the vendored copy
 * still matches the deployed workflow. When the central filter changes, update the vendored copy
 * and the two functions in the script together.
 *
 * The behavior test runs the real script with the real jq and git, over a dataset laid out the
 * way the central classification distinguishes, with a stand-in validator that prints a fixed
 * report: the filter is what is under test, and the validator's own output is the input to it. No
 * network, so it needs only GNU find (`gfind` on macOS) and skips without it.
 *
 * CI TIER: integration. It is named so (*.integration.test.ts) because test/unit-pure-timings.json
 * would otherwise need an entry for it.
 */

import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type FilterSurface,
  extractFilterSurface,
  scriptDifferences,
  surfaceDifferences,
} from "./helpers/validation-filter";

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "scripts/validator/compare-gating.sh");
const VENDORED = join(ROOT, "test/fixtures/validation-filter/run-bids-validation.yml");

const scriptText = readFileSync(SCRIPT, "utf-8");
const vendoredText = readFileSync(VENDORED, "utf-8");
const surface = extractFilterSurface(vendoredText);

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});
function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

describe("the vendored central workflow", () => {
  test("yields a gate with all three parts, so an empty comparison cannot pass", () => {
    expect(surface.flags).toContain("--ignoreWarnings");
    expect(surface.collect.some((line) => line.includes("-printf"))).toBe(true);
    expect(surface.collect.some((line) => line.includes("-size -1024c"))).toBe(true);
    expect(surface.classify.length).toBeGreaterThan(30);
    expect(surface.classify.some((line) => line.startsWith("ANNEX_CONTENT_READ_CODES="))).toBe(
      true,
    );
    expect(surface.classify.some((line) => line.startsWith("ANNEX_PATH_ONLY_CODES="))).toBe(true);
    expect(surface.classify.at(-1)).toContain("errors-classified.json");
  });
});

describe("compare-gating.sh carries the central filter", () => {
  test("the validator flags, the pointer collection and the classification match line for line", () => {
    expect(scriptDifferences(scriptText, surface)).toEqual([]);
  });

  // The guard has to see each kind of change, or a green run says nothing. Each case changes the
  // vendored copy the way a central edit would and expects the script to be reported as stale.
  describe("a change to the central filter is reported", () => {
    const changed = (from: string, to: string): FilterSurface => {
      expect(vendoredText).toContain(from);
      return extractFilterSurface(vendoredText.replace(from, to));
    };

    test("in the find expression", () => {
      const next = changed("-size -1024c", "-size -2048c");
      expect(scriptDifferences(scriptText, next).join("\n")).toContain("pointer collection step");
    });

    test("in a code list", () => {
      const next = changed('"TSV_EQUAL_ROWS",', "");
      expect(scriptDifferences(scriptText, next).join("\n")).toContain("classification");
    });

    test("in the jq program", () => {
      const next = changed(
        'elif $c == "FILE_READ" then "skipped"',
        'elif $c == "FILE_READ" then "annex_real"',
      );
      expect(scriptDifferences(scriptText, next).join("\n")).toContain("classification");
    });

    test("in the validator flags", () => {
      const next = changed("--json --ignoreWarnings --max-rows -1", "--json --max-rows -1");
      expect(scriptDifferences(scriptText, next).join("\n")).toContain("validator flags");
    });

    test("when a step is removed, or the classification is restructured, the comparison throws", () => {
      expect(() =>
        extractFilterSurface(
          vendoredText.replace(
            "- name: Collect git-annex pointer files",
            "- name: Collect pointers",
          ),
        ),
      ).toThrow(/no step "Collect git-annex pointer files"/);
      expect(() =>
        extractFilterSurface(
          vendoredText.replace(
            "for f in annex-files annex-unresolved; do",
            "for f in annex-files; do",
          ),
        ),
      ).toThrow(/no longer holds the classification/);
    });
  });

  test("two copies of the workflow that differ only outside the gate are the same gate", () => {
    const other = extractFilterSurface(
      vendoredText.replace("timeout-minutes: 120", "timeout-minutes: 90"),
    );
    expect(surfaceDifferences(other, surface)).toEqual([]);
  });
});

/** A report of the shape the validator prints. */
function report(
  issues: { code: string; location: string; severity?: string; subCode?: string }[],
): string {
  return JSON.stringify({
    issues: {
      issues: issues.map((issue) => ({ severity: "error", issueMessage: "stand-in", ...issue })),
    },
  });
}

function git(cwd: string, ...args: string[]): void {
  const proc = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: cwd,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
}

const hasGnuFind = ["gfind", "find"].some(
  (name) =>
    Bun.spawnSync([name, ".", "-maxdepth", "0", "-printf", ""], { cwd: ROOT }).exitCode === 0,
);

describe("compare-gating.sh applies the central classification", () => {
  test.skipIf(!hasGnuFind)(
    "counts what the central workflow counts, not every error away from an annex pointer",
    () => {
      const dataset = join(freshDir("filter-behavior-"), "ds");
      const eeg = join(dataset, "sub-01/eeg");
      const tracked = join(dataset, "sub-02/eeg");
      mkdirSync(eeg, { recursive: true });
      mkdirSync(tracked, { recursive: true });
      git(dataset, "init", "--quiet", "-b", "trunk");

      // Annexed symlinks. The first has its content on a special remote (a .log.rmet entry on the
      // git-annex branch), so the validator reads it; the second has none, so it sees an empty file.
      const readableKey = "SHA256E-s9--aa.json";
      const unreadableKey = "SHA256E-s9--bb.edf";
      symlinkSync(
        `../../.git/annex/objects/aa/${readableKey}/${readableKey}`,
        join(dataset, "sub-01/readable.json"),
      );
      symlinkSync(
        `../../../.git/annex/objects/bb/${unreadableKey}/${unreadableKey}`,
        join(eeg, "sub-01_task-a_eeg.edf"),
      );
      symlinkSync(
        `../../../.git/annex/objects/bb/${unreadableKey}/${unreadableKey}`,
        join(eeg, "sub-01_task-c_eeg.edf"),
      );
      // A pointer file, which the validator never reads, and an annexed sidecar that is one.
      writeFileSync(join(dataset, "sub-01/pointer.json"), "/annex/objects/SHA256E-s9--cc.json\n");
      writeFileSync(join(eeg, "sub-01_task-a_eeg.json"), "/annex/objects/SHA256E-s9--dd.json\n");
      // Tracked, readable files, in a directory with no annexed sidecar.
      writeFileSync(join(tracked, "sub-02_task-b_eeg.edf"), "0".repeat(2000));
      writeFileSync(join(tracked, "sub-02_task-b_eeg.json"), "{}\n");
      git(dataset, "add", "-A");
      git(dataset, "commit", "--quiet", "-m", "dataset");
      git(dataset, "checkout", "--quiet", "--orphan", "git-annex");
      git(dataset, "rm", "-r", "-f", "--quiet", ".");
      mkdirSync(join(dataset, "aa/bb"), { recursive: true });
      writeFileSync(join(dataset, "aa/bb", `${readableKey}.log.rmet`), "0 remote\n");
      git(dataset, "add", "-A");
      git(dataset, "commit", "--quiet", "-m", "annex");
      git(dataset, "checkout", "--quiet", "-f", "trunk");

      const issues = [
        // Skipped: the validator could not read these files.
        { code: "FILE_READ", location: "/sub-01/eeg/sub-01_task-c_eeg.edf" },
        { code: "JSON_INVALID", location: "/sub-01/pointer.json" },
        // Skipped: a key a sidecar that cannot be read would supply (rule d), even on a tracked file.
        {
          code: "SIDECAR_KEY_REQUIRED",
          subCode: "TaskName",
          location: "/sub-01/eeg/sub-01_task-a_eeg.edf",
        },
        // Counted: a path-only code on an annex file; the same code for a sidecar nothing hides;
        // an error on a file whose content was readable; an error on a tracked file; a plain error.
        { code: "EMPTY_FILE", location: "/sub-01/eeg/sub-01_task-c_eeg.edf" },
        {
          code: "SIDECAR_KEY_REQUIRED",
          subCode: "TaskName",
          location: "/sub-02/eeg/sub-02_task-b_eeg.edf",
        },
        { code: "JSON_INVALID", location: "/sub-01/readable.json" },
        { code: "TSV_EQUAL_ROWS", location: "/participants.tsv" },
        // Not an error at all.
        { code: "EMPTY_FILE", location: "/README", severity: "warning" },
      ];

      const bin = freshDir("filter-behavior-bin-");
      const reportFile = join(bin, "report.json");
      writeFileSync(reportFile, report(issues));
      // The stand-in validator: prints the fixed report and exits 16, which is "errors found".
      writeFileSync(join(bin, "deno"), `#!/bin/sh\ncat "${reportFile}"\nexit 16\n`);
      chmodSync(join(bin, "deno"), 0o755);

      const out = freshDir("filter-behavior-out-");
      const proc = Bun.spawnSync(
        [
          "bash",
          SCRIPT,
          "--old",
          "1.0.0",
          "--new",
          "1.0.1",
          "--ids",
          "",
          "--local",
          dataset,
          "--out",
          out,
        ],
        {
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            TMPDIR: freshDir("filter-behavior-tmp-"),
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(proc.stderr.toString()).toBe("");
      expect(proc.exitCode).toBe(0);

      const gating = readFileSync(join(out, "run/ds.1.0.1.gating"), "utf-8").trim().split("\n");
      expect(gating).toEqual(
        [
          "EMPTY_FILE\t-\t/sub-01/eeg/sub-01_task-c_eeg.edf",
          "JSON_INVALID\t-\t/sub-01/readable.json",
          "SIDECAR_KEY_REQUIRED\tTaskName\t/sub-02/eeg/sub-02_task-b_eeg.edf",
          "TSV_EQUAL_ROWS\t-\t/participants.tsv",
        ].sort(),
      );
      expect(readFileSync(join(out, "results.tsv"), "utf-8")).toContain(
        "ds\tcompared\t4\t4\tno\t-",
      );
    },
    60_000,
  );
});
