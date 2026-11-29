/**
 * The metadata completeness check's runner (`scripts/ci/metadata-quality.ts` and
 * `scripts/ci/metadata-quality-git.ts`; ADR 0146, epic #2524 phase 1a.2), over REAL git repositories
 * built in a temporary directory from the checker's synthetic fixture trees (test/fixtures/metadata-quality/),
 * annexed paths committed as real symlinks, tagged `v1.0.0`.
 *
 * One fact source, two entry points: for every fixture case, the input the runner reads from git gives
 * exactly the result the 1a.1 fixture helper's input gives for the same files and commit, and (apart from
 * the case whose reader index must name the real commit) exactly the 1a.1 golden once the real commit is
 * written as the fixture's. Then the edges the helper cannot reach: a text over the size cap, one that is
 * not UTF-8, a blob-less clone (every text `fetch_failed`, and no lazy fetch), the reader index's words,
 * the script's arguments, its public log line and its error report. Then (phase 1a.3) the conformance
 * reducer script, run as the workflow runs it over the runner's own report and the copied validator
 * outputs of test/fixtures/conformance/.
 *
 * CI TIER: process. It spawns git and the script.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  annexLists,
  main as annexMain,
  isAnnexLink,
  pruneSymlinks,
} from "../scripts/ci/conformance-annex";
import { buildReport, main, parseArgs } from "../scripts/ci/metadata-quality";
import {
  READER_INDEX_MAX_BYTES,
  TEXT_MAX_BYTES,
  collectInput,
  listTree,
  readTexts,
  readerFactsOf,
} from "../scripts/ci/metadata-quality-git";
import { listLines, listNul } from "../shared/conformance/reduce";
import { QUALITY_DOCUMENT_MAX_BYTES, parseQualityReport } from "../shared/contract/quality-records";
import { checkMetadata, inputSha256, requiredTexts } from "../shared/metadata-quality";
import {
  FIXTURE_CLOCK,
  FIXTURE_COMMIT,
  FIXTURE_DATASET,
  FIXTURE_ROOT,
  FIXTURE_VERSION,
  fixtureCases,
  fixtureFiles,
  inputFromFiles,
} from "./helpers/metadata-quality-fixture";

const REPO_ROOT = join(import.meta.dir, "..");
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const GIT_ENV = {
  PATH: process.env.PATH ?? "",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    env: { ...GIT_ENV, HOME: dir },
    encoding: "utf8",
  }).trim();
}

/** The annexed paths a case lists. */
function annexedOf(name: string): string[] {
  const file = join(FIXTURE_ROOT, name, "ANNEXED");
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "")
    : [];
}

/** A committed, tagged repository of files (texts by path), annexed paths as symlinks. */
function repoOf(files: Record<string, string | Uint8Array>, annexed: readonly string[] = []) {
  const dir = tmp("mq-runner-");
  git(dir, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(files)) {
    if (annexed.includes(path)) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  for (const path of annexed) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    // The target the fixture helper lists for an annexed path, so the two listings name the same blob.
    symlinkSync(`.git/annex/objects/${path}`, join(dir, path));
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "dataset");
  git(dir, "tag", "-a", "v1.0.0", "-m", "1.0.0");
  return { dir, commit: git(dir, "rev-parse", "HEAD") };
}

const serialize = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("the runner reproduces the 1a.1 results from real git repositories", () => {
  test("there are cases to run (the loop below is not vacuous)", () => {
    expect(fixtureCases().length).toBeGreaterThanOrEqual(10);
  });

  for (const name of fixtureCases()) {
    test(`${name}: the git input gives the helper's result, and the golden`, async () => {
      const annexed = annexedOf(name);
      const files = fixtureFiles(name);
      for (const path of annexed) files[path] ??= "";
      const { dir, commit } = repoOf(files, annexed);
      const readerFile = join(FIXTURE_ROOT, name, "reader-index.json");
      let readerIndex: Record<string, unknown> | null = existsSync(readerFile)
        ? JSON.parse(readFileSync(readerFile, "utf8"))
        : null;
      // An index of the fixture's own commit names the real commit here, so its facts are used.
      if (readerIndex !== null && readerIndex.source_commit === FIXTURE_COMMIT) {
        readerIndex = { ...readerIndex, source_commit: commit };
      }
      const bytes =
        readerIndex === null ? null : new TextEncoder().encode(JSON.stringify(readerIndex));

      const { input } = await collectInput(dir, {
        datasetId: FIXTURE_DATASET,
        version: FIXTURE_VERSION,
        commit,
        readerIndex: bytes,
        computedAt: FIXTURE_CLOCK,
      });
      const viaGit = checkMetadata(input, await inputSha256(input));

      const helper = {
        ...(await inputFromFiles(files, { annexed, readerIndex })),
        sourceCommit: commit,
      };
      const viaHelper = checkMetadata(helper, await inputSha256(helper));
      expect(serialize(viaGit)).toBe(serialize(viaHelper));
      // The texts the runner gave are exactly the ones the checker names.
      expect([...input.texts.keys()].sort()).toEqual(requiredTexts(input.tree));

      if (readerIndex === null || readerIndex.source_commit !== commit) {
        const golden = readFileSync(join(FIXTURE_ROOT, name, "expected.json"), "utf8");
        expect(serialize(viaGit).replaceAll(commit, FIXTURE_COMMIT)).toBe(golden);
      }
    });
  }
});

describe("what the git reader gives, at its edges", () => {
  test("a symlink and a gitlink are listed with their modes; nothing else of a tree", () => {
    const { dir, commit } = repoOf({ "dataset_description.json": "{}" }, [
      "sub-01/eeg/sub-01_eeg.edf",
    ]);
    const tree = listTree(dir, commit);
    expect(tree.map((e) => [e.path, e.mode])).toEqual([
      ["dataset_description.json", "100644"],
      ["sub-01/eeg/sub-01_eeg.edf", "120000"],
    ]);
  });

  test("a text over the cap is too_large, and one that is not UTF-8 is not_utf8", () => {
    const big = "x".repeat(TEXT_MAX_BYTES + 1);
    const { dir, commit } = repoOf({
      "participants.tsv": big,
      "dataset_description.json": new Uint8Array([0x7b, 0xff, 0x7d]),
      "README.md": "fine",
    });
    const tree = listTree(dir, commit);
    const texts = readTexts(dir, tree, [
      "README.md",
      "dataset_description.json",
      "participants.tsv",
    ]);
    expect(Object.fromEntries(texts)).toEqual({
      "README.md": { kind: "text", text: "fine" },
      "dataset_description.json": { kind: "unreadable", reason: "not_utf8" },
      "participants.tsv": { kind: "unreadable", reason: "too_large" },
    });
  });

  test("in a blob-less clone every text is fetch_failed, and nothing is fetched to read it", async () => {
    const served = repoOf(fixtureFiles("eeg-complete"));
    git(served.dir, "config", "uploadpack.allowFilter", "true");
    const clone = tmp("mq-clone-");
    git(clone, "clone", "-q", "--filter=blob:none", "--no-checkout", `file://${served.dir}`, "c");
    const dir = join(clone, "c");
    const before = git(dir, "count-objects", "-v");
    const { input } = await collectInput(dir, {
      datasetId: FIXTURE_DATASET,
      version: FIXTURE_VERSION,
      commit: served.commit,
      readerIndex: null,
      computedAt: FIXTURE_CLOCK,
    });
    expect(input.texts.size).toBeGreaterThan(5);
    for (const t of input.texts.values())
      expect(t).toEqual({ kind: "unreadable", reason: "fetch_failed" });
    expect(git(dir, "count-objects", "-v")).toBe(before);
  });

  test("the reader index's words: none, too large, not JSON, not an index; read with its digest", async () => {
    expect((await readerFactsOf(null)).word).toBe("reader_not_run");
    expect((await readerFactsOf(new Uint8Array(READER_INDEX_MAX_BYTES + 1))).word).toBe(
      "index_too_large",
    );
    expect((await readerFactsOf(new TextEncoder().encode("{"))).word).toBe("index_invalid");
    expect((await readerFactsOf(new TextEncoder().encode('{"format":"other"}'))).word).toBe(
      "index_invalid",
    );
    const raw = readFileSync(join(FIXTURE_ROOT, "reader-match", "reader-index.json"));
    const read = await readerFactsOf(new Uint8Array(raw));
    expect(read.word).toBe("read");
    expect(read.facts?.indexSha256).toBe(new Bun.CryptoHasher("sha256").update(raw).digest("hex"));
  });
});

describe("the script", () => {
  const TOOL = "7".repeat(40);

  test("arguments are checked, each by its word", () => {
    const good = [
      "--repo-dir",
      "/r",
      "--out",
      "/o",
      "--commit",
      "a".repeat(40),
      "--tool-commit",
      TOOL,
      "--dataset",
      "nm099981",
      "--version",
      "1.0.0",
    ];
    expect(parseArgs(good)).toMatchObject({ datasetId: "nm099981", readerIndex: null });
    const set = (k: string, v: string) => good.map((x, i) => (good[i - 1] === k ? v : x));
    expect(parseArgs(set("--commit", "A".repeat(40)))).toEqual({ error: "commit_malformed" });
    expect(parseArgs(set("--dataset", "ds000001"))).toEqual({ error: "dataset_malformed" });
    expect(parseArgs(set("--version", "v1.0.0"))).toEqual({ error: "version_malformed" });
    expect(parseArgs(set("--tool-commit", "x"))).toEqual({ error: "tool_commit_malformed" });
    expect(parseArgs(["--commit", "a".repeat(40)])).toEqual({ error: "repo_dir_and_out_required" });
  });

  test("run as the workflow runs it: a report the contract accepts, and a log of words and counts", () => {
    const { dir, commit } = repoOf(fixtureFiles("eeg-complete"));
    const out = join(tmp("mq-out-"), "report.json");
    const res = spawnSync(
      "bun",
      [
        "run",
        "scripts/ci/metadata-quality.ts",
        "--repo-dir",
        dir,
        "--commit",
        commit,
        "--dataset",
        "nm099981",
        "--version",
        "1.0.0",
        "--tool-commit",
        TOOL,
        "--out",
        out,
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: dir } },
    );
    expect(res.status, res.stderr).toBe(0);
    const report = JSON.parse(readFileSync(out, "utf8"));
    expect(parseQualityReport(report).ok).toBe(true);
    expect(report).toMatchObject({
      dataset_id: "nm099981",
      version: "1.0.0",
      outcome: "reported",
      source_commit: commit,
      tool_commit: TOOL,
    });
    const golden = JSON.parse(
      readFileSync(join(FIXTURE_ROOT, "eeg-complete", "expected.json"), "utf8"),
    );
    expect(report.documents.metadataQuality.items).toEqual(golden.document.items);
    expect(report.facts.metadataQuality.profiles).toEqual(golden.profiles);
    expect(report.documents.metadataQuality.provenance.computed_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    );
    // One line, the id, the version, counts and words: no path, file name or value of the dataset.
    const log = res.stdout.trim();
    expect(log).toMatch(
      /^metadata-quality: nm099981@1\.0\.0 reported recordings=6 items=\d+ texts=\d+ unreadable=0 reader=reader_not_run \(\d+ bytes\)$/,
    );
    for (const s of ["sub-", "task-", ".json", ".tsv", dir]) expect(log).not.toContain(s);
  });

  test("a checker that cannot read its repository writes the checker_failed report, and says only that", async () => {
    const args = parseArgs([
      "--repo-dir",
      join(tmp("mq-missing-"), "nothing-here"),
      "--out",
      "/dev/null",
      "--commit",
      "a".repeat(40),
      "--tool-commit",
      TOOL,
      "--dataset",
      "nm099981",
      "--version",
      "1.0.0",
    ]);
    if ("error" in args) throw new Error(args.error);
    const { report, summary } = await buildReport(args);
    expect(report).toEqual({
      dataset_id: "nm099981",
      version: "1.0.0",
      outcome: "error",
      error: "checker_failed",
    });
    expect(summary).toBe("error checker_failed");
    expect(parseQualityReport(report).ok).toBe(true);
  });

  test("bad arguments exit 2 and write nothing", async () => {
    const errors: string[] = [];
    const real = console.error;
    console.error = (...a: unknown[]) => void errors.push(a.join(" "));
    try {
      expect(await main(["--repo-dir", "/r"])).toBe(2);
    } finally {
      console.error = real;
    }
    expect(errors).toEqual(["metadata-quality: repo_dir_and_out_required"]);
  });
});

describe("the conformance reducer script (phase 1a.3)", () => {
  const TOOL = "7".repeat(40);
  const CONFORMANCE_FIXTURES = join(import.meta.dir, "fixtures", "conformance");

  /** The metadata report of a real repository, as the check step writes it, in a fresh directory. */
  function metadataReport(): { dir: string; report: string } {
    const { dir: repo, commit } = repoOf(fixtureFiles("eeg-complete"));
    const dir = tmp("mq-conf-");
    const report = join(dir, "report.json");
    const res = spawnSync(
      "bun",
      [
        "run",
        "scripts/ci/metadata-quality.ts",
        "--repo-dir",
        repo,
        "--commit",
        commit,
        "--dataset",
        "nm099981",
        "--version",
        "1.0.0",
        "--tool-commit",
        TOOL,
        "--out",
        report,
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: repo } },
    );
    expect(res.status, res.stderr).toBe(0);
    return { dir, report };
  }

  /**
   * Run the script as the workflow does over a conformance fixture case's three files, the annex lists
   * rewritten NUL-delimited as the collect step writes them (the fixtures keep the deployed check's
   * newline form). `missing` leaves out the named inputs, as a failed step would.
   */
  function reduce(report: string, fixture: string | null, missing: string[] = []) {
    const none = tmp("mq-none-");
    const at = (f: string) => {
      if (fixture === null || missing.includes(f)) return join(none, f);
      const src = join(CONFORMANCE_FIXTURES, fixture, f);
      if (f === "validation.json") return src;
      const nul = join(tmp("mq-nul-"), f);
      writeFileSync(nul, listLines(readFileSync(src, "utf8")).join("\0"));
      return nul;
    };
    return spawnSync(
      "bun",
      [
        "run",
        "scripts/ci/conformance.ts",
        "--report",
        report,
        "--validation",
        at("validation.json"),
        "--annex-files",
        at("annex-files.txt"),
        "--annex-unresolved",
        at("annex-unresolved.txt"),
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: tmpdir() } },
    );
  }

  const pin = JSON.parse(readFileSync(join(REPO_ROOT, "validator-version.json"), "utf8")).version;

  test("a validator output is added as the conformance document, at the tool's pinned validator", () => {
    const { report } = metadataReport();
    const res = reduce(report, "annex-mixed");
    expect(res.status, res.stderr).toBe(0);
    const r = JSON.parse(readFileSync(report, "utf8"));
    expect(parseQualityReport(r).ok).toBe(true);
    const doc = r.documents.conformance;
    const want = JSON.parse(
      readFileSync(join(CONFORMANCE_FIXTURES, "annex-mixed", "expected.json"), "utf8"),
    ).reduction;
    expect(doc.issues).toEqual(want.issues);
    expect(doc.counts).toEqual(want.counts);
    expect(doc.provenance).toMatchObject({
      checker: { name: "nemar-conformance", version: "1.0.0" },
      validator: { name: "@bids/validator", version: pin },
      dataset_version: "1.0.0",
      source_commit: r.source_commit,
    });
    expect(r.facts.conformance).toEqual({ skipped: { annex_unreadable: 2 } });
    expect(r.facts.metadataQuality.conformance_failure).toBeUndefined();
    const log = res.stdout.trim();
    expect(log).toMatch(
      new RegExp(
        `^conformance: nm099981@1\\.0\\.0 nemar-conformance validator=${pin.replaceAll(".", "\\.")} passed=false errors=2 warnings=2 codes=4 truncated=0 annex_unreadable=2$`,
      ),
    );
    for (const s of ["sub-", ".tsv", ".json", "Planted"]) expect(log).not.toContain(s);
  });

  test("every copied fixture output gives a report the contract accepts: a document, or a failure word", () => {
    for (const name of readdirSync(CONFORMANCE_FIXTURES).sort()) {
      const { report } = metadataReport();
      const res = reduce(report, name);
      expect(res.status, `${name}: ${res.stderr}`).toBe(0);
      const r = JSON.parse(readFileSync(report, "utf8"));
      expect(parseQualityReport(r).ok, name).toBe(true);
      const want = JSON.parse(
        readFileSync(join(CONFORMANCE_FIXTURES, name, "expected.json"), "utf8"),
      ).reduction;
      if ("failed" in want) {
        expect(r.documents.conformance, name).toBeUndefined();
        expect(r.facts.metadataQuality.conformance_failure, name).toBe(want.failed);
        expect(res.stdout, name).toContain(`failed ${want.failed}`);
      } else {
        expect(r.documents.conformance.passed, name).toBe(want.passed);
      }
    }
  });

  test("no validator output: validator_failed, and the metadata document is untouched", () => {
    const { report } = metadataReport();
    const before = JSON.parse(readFileSync(report, "utf8"));
    const res = reduce(report, null);
    expect(res.status, res.stderr).toBe(0);
    const r = JSON.parse(readFileSync(report, "utf8"));
    expect(r.documents).toEqual(before.documents);
    expect(r.facts.metadataQuality).toEqual({
      ...before.facts.metadataQuality,
      conformance_failure: "validator_failed",
    });
  });

  test("an error report is left as it is", () => {
    const dir = tmp("mq-conf-");
    const report = join(dir, "report.json");
    const error = {
      dataset_id: "nm099981",
      version: "1.0.0",
      outcome: "error",
      error: "tag_mismatch",
    };
    writeFileSync(report, JSON.stringify(error));
    const res = reduce(report, "pass");
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(readFileSync(report, "utf8"))).toEqual(error);
    expect(res.stdout).toContain("unchanged (no record)");
  });

  test("no report at all is left alone, and bad arguments exit 2", () => {
    const res = reduce(join(tmp("mq-conf-"), "absent.json"), "pass");
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("no report to add to");
    const bad = spawnSync("bun", ["run", "scripts/ci/conformance.ts", "--report", "/r"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("conformance: paths_required");
  });
});

describe("the conformance stage's edges (review round 1)", () => {
  const TOOL = "7".repeat(40);

  function report(): string {
    const { dir: repo, commit } = repoOf(fixtureFiles("eeg-complete"));
    const out = join(tmp("mq-edge-"), "report.json");
    const res = spawnSync(
      "bun",
      [
        "run",
        "scripts/ci/metadata-quality.ts",
        "--repo-dir",
        repo,
        "--commit",
        commit,
        "--dataset",
        "nm099981",
        "--version",
        "1.0.0",
        "--tool-commit",
        TOOL,
        "--out",
        out,
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: repo } },
    );
    expect(res.status, res.stderr).toBe(0);
    return out;
  }

  function run(reportPath: string, files: Record<string, string | null>) {
    const dir = tmp("mq-edge-in-");
    const path = (name: string) => {
      const p = join(dir, name);
      const text = files[name];
      if (text !== null && text !== undefined) writeFileSync(p, text);
      return p;
    };
    return spawnSync(
      "bun",
      [
        "run",
        "scripts/ci/conformance.ts",
        "--report",
        reportPath,
        "--validation",
        path("validation.json"),
        "--annex-files",
        path("annex-files"),
        "--annex-unresolved",
        path("annex-unresolved"),
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: tmpdir() } },
    );
  }

  const SUMMARY = { schemaVersion: "1.2.7" };

  test("a missing annex list is validator_failed, never a record that counts every annex error as real", () => {
    const validation = JSON.stringify({
      issues: { issues: [{ code: "JSON_INVALID", severity: "error", location: "/a.json" }] },
      summary: SUMMARY,
    });
    for (const absent of ["annex-files", "annex-unresolved"]) {
      const r = report();
      const files: Record<string, string | null> = {
        "validation.json": validation,
        "annex-files": "/a.json",
        "annex-unresolved": "/a.json",
      };
      files[absent] = null;
      const res = run(r, files);
      expect(res.status, res.stderr).toBe(0);
      const out = JSON.parse(readFileSync(r, "utf8"));
      expect(out.documents.conformance, absent).toBeUndefined();
      expect(out.facts.metadataQuality.conformance_failure, absent).toBe("validator_failed");
    }
  });

  test("600 codes of the longest shape still give a stored document under the 64 KiB cap, truncated", () => {
    const issues = Array.from({ length: 600 }, (_, i) => ({
      code: `C${String(i).padStart(4, "0")}${"X".repeat(91)}`,
      subCode: `S${"y".repeat(95)}`,
      severity: "warning",
      location: `/f-${i}`,
    }));
    const r = report();
    const res = run(r, {
      "validation.json": JSON.stringify({ issues: { issues }, summary: SUMMARY }),
      "annex-files": "",
      "annex-unresolved": "",
    });
    expect(res.status, res.stderr).toBe(0);
    const out = JSON.parse(readFileSync(r, "utf8"));
    expect(parseQualityReport(out).ok).toBe(true);
    const doc = out.documents.conformance;
    expect(new TextEncoder().encode(JSON.stringify(doc)).length).toBeLessThanOrEqual(
      QUALITY_DOCUMENT_MAX_BYTES,
    );
    expect(doc.issues.length).toBeLessThan(512);
    expect(doc.issues.length + doc.issues_truncated).toBe(600);
    expect(doc.counts.warning).toBe(600);
  });

  /** A real repository with annexed symlinks, a symlink named with a newline, and a pointer look-alike. */
  function annexRepo(): { dir: string; commit: string } {
    const dir = tmp("mq-annex-");
    git(dir, "init", "-q", "-b", "main");
    const key = (n: string) => `SHA256E-s9--${n.repeat(64).slice(0, 64)}.edf`;
    const link = (path: string, k: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      const depth = path.split("/").length - 1;
      symlinkSync(`${"../".repeat(depth)}.git/annex/objects/aa/bb/${k}/${k}`, join(dir, path));
    };
    link("sub-01/eeg/a.edf", key("a"));
    link("sub-01/eeg/b\nc.edf", key("b"));
    mkdirSync(join(dir, "sub-01", "eeg"), { recursive: true });
    // A regular tracked file whose CONTENT looks like an annex pointer: it stays a regular file.
    writeFileSync(
      join(dir, "sub-01", "eeg", "sub-01_events.tsv"),
      "/annex/objects/SHA256E-s9--ccc.tsv\n",
    );
    // A symlink that is not into the annex.
    symlinkSync("README", join(dir, "LINK"));
    writeFileSync(join(dir, "README"), "readme\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "dataset");
    const commit = git(dir, "rev-parse", "HEAD");
    // The git-annex branch knows a's key only.
    git(dir, "checkout", "-q", "--orphan", "git-annex");
    git(dir, "rm", "-rq", "--cached", ".");
    mkdirSync(join(dir, "123", "456"), { recursive: true });
    writeFileSync(join(dir, "123", "456", `${key("a")}.log.rmet`), "x\n");
    git(dir, "add", "123");
    git(dir, "commit", "-q", "-m", "annex");
    git(dir, "checkout", "-q", "-f", "main");
    return { dir, commit };
  }

  test("annex lists come from git: symlinks into the annex only, a newline in a name kept, a look-alike regular file not annexed", () => {
    const { dir, commit } = annexRepo();
    expect(annexLists(dir, commit)).toEqual({
      files: ["/sub-01/eeg/a.edf", "/sub-01/eeg/b\nc.edf"],
      unresolved: ["/sub-01/eeg/b\nc.edf"],
    });
  });

  test("the collect script writes them NUL-delimited, and the reducer reads them so: a look-alike's error stays real", () => {
    const { dir, commit } = annexRepo();
    const out = tmp("mq-annex-out-");
    const logged: string[] = [];
    const real = console.log;
    console.log = (...a: unknown[]) => void logged.push(a.join(" "));
    try {
      expect(
        annexMain([
          "--repo-dir",
          dir,
          "--commit",
          commit,
          "--out-files",
          join(out, "annex-files"),
          "--out-unresolved",
          join(out, "annex-unresolved"),
        ]),
      ).toBe(0);
    } finally {
      console.log = real;
    }
    expect(logged).toEqual(["conformance-annex: 2 annex pointers, 1 unreadable"]);
    const files = readFileSync(join(out, "annex-files"), "utf8");
    expect(listNul(files)).toEqual(["/sub-01/eeg/a.edf", "/sub-01/eeg/b\nc.edf"]);
    const r = report();
    const res = run(r, {
      "validation.json": JSON.stringify({
        issues: {
          issues: [
            // On the unreadable annexed file with a newline in its name: set apart.
            {
              code: "NIFTI_HEADER_UNREADABLE",
              severity: "error",
              location: "/sub-01/eeg/b\nc.edf",
            },
            // On the regular file that only looks like a pointer: real.
            {
              code: "TSV_COLUMN_MISSING",
              severity: "error",
              location: "/sub-01/eeg/sub-01_events.tsv",
            },
          ],
        },
        summary: SUMMARY,
      }),
      "annex-files": files,
      "annex-unresolved": readFileSync(join(out, "annex-unresolved"), "utf8"),
    });
    expect(res.status, res.stderr).toBe(0);
    const doc = JSON.parse(readFileSync(r, "utf8"));
    expect(doc.documents.conformance.issues).toEqual([
      { code: "TSV_COLUMN_MISSING", sub_code: null, severity: "error", count: 1 },
    ]);
    expect(doc.facts.conformance).toEqual({ skipped: { annex_unreadable: 1 } });
  });

  test("the collect script writes nothing when git cannot list the commit, and bad arguments exit 2", () => {
    const out = tmp("mq-annex-out-");
    const real = console.log;
    const realErr = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      expect(
        annexMain([
          "--repo-dir",
          tmp("mq-empty-"),
          "--commit",
          "a".repeat(40),
          "--out-files",
          join(out, "f"),
          "--out-unresolved",
          join(out, "u"),
        ]),
      ).toBe(1);
      expect(annexMain(["--repo-dir", "/r"])).toBe(2);
    } finally {
      console.log = real;
      console.error = realErr;
    }
    expect(existsSync(join(out, "f"))).toBe(false);
  });
});

describe("the tree's symlinks before the validator (review round 2)", () => {
  test("an annex link is one whose literal target stays lexically inside .git/annex/objects/", () => {
    expect(isAnnexLink("sub-01/eeg/a.edf", "../../.git/annex/objects/aa/bb/K/K")).toBe(true);
    expect(isAnnexLink("a.edf", ".git/annex/objects/aa/bb/K/K")).toBe(true);
    expect(isAnnexLink("sub-01/a.edf", "../.git/annex/objects/../../../etc/passwd")).toBe(false);
    expect(isAnnexLink("sub-01/a.edf", "../../.git/annex/objects/aa/K")).toBe(false);
    expect(isAnnexLink("a.edf", "/repo/.git/annex/objects/aa/K")).toBe(false);
    expect(isAnnexLink("a.edf", "/")).toBe(false);
    expect(isAnnexLink("a.edf", "README")).toBe(false);
    expect(isAnnexLink("a.edf", ".git/config")).toBe(false);
  });

  test("pruning deletes every other symlink, never following one, and keeps files and annex links", () => {
    const dir = tmp("mq-prune-");
    const tree = join(dir, "repo");
    mkdirSync(join(tree, "sub-01", "eeg"), { recursive: true });
    mkdirSync(join(tree, ".git"), { recursive: true });
    writeFileSync(join(dir, "secret.json"), "{}");
    writeFileSync(join(tree, "README"), "readme\n");
    symlinkSync("../../.git/annex/objects/aa/bb/K/K", join(tree, "sub-01", "eeg", "a.edf"));
    symlinkSync(join(dir, "secret.json"), join(tree, "sub-01", "outside.json"));
    symlinkSync("/", join(tree, "root"));
    symlinkSync(
      "../../.git/annex/objects/../../../secret.json",
      join(tree, "sub-01", "eeg", "b.edf"),
    );
    symlinkSync("README", join(tree, "inside-link"));
    // A link inside .git is not the dataset's (checkout writes none) and is not walked.
    symlinkSync("/", join(tree, ".git", "kept"));
    expect(pruneSymlinks(tree)).toBe(4);
    expect(lstatSync(join(tree, "sub-01", "eeg", "a.edf")).isSymbolicLink()).toBe(true);
    for (const gone of ["sub-01/outside.json", "root", "sub-01/eeg/b.edf", "inside-link"]) {
      expect(() => lstatSync(join(tree, gone)), gone).toThrow();
    }
    expect(readFileSync(join(tree, "README"), "utf8")).toBe("readme\n");
    expect(existsSync(join(dir, "secret.json"))).toBe(true);
  });

  test("the count reaches the conformance facts", async () => {
    const { report, summary } = await (await import("../scripts/ci/conformance")).addConformance(
      {
        dataset_id: "nm099981",
        version: "1.0.0",
        outcome: "reported",
        source_commit: "c".repeat(40),
        tool_commit: "7".repeat(40),
        documents: { metadataQuality: {} },
        facts: {
          metadataQuality: {
            recordings: { total: 0, by_datatype: {} },
            reader: null,
            profiles: {},
          },
        },
      },
      {
        validationText: JSON.stringify({
          issues: { issues: [] },
          summary: { schemaVersion: "1.2.7" },
        }),
        annexFiles: "",
        annexUnresolved: "",
        validatorVersion: "3.0.2",
        symlinksRemoved: "3",
      },
    );
    expect(summary).toContain("passed=true");
    expect((report as { facts: { conformance: unknown } }).facts.conformance).toEqual({
      skipped: { annex_unreadable: 0 },
      symlinks_removed: 3,
    });
  });
});
