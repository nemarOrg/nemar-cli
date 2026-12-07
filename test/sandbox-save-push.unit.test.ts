/**
 * The sandbox command's save-and-push step, against a real repository.
 *
 * `saveDataset` and `pushToGitHub` report failure in their result rather than by
 * throwing, so the command must read both results: a save that failed closed, or a push
 * that was refused or only half worked, may not end as a plain "Pushed to GitHub", and
 * the step that failed is named.
 *
 * `pushSandboxStep` is the command's step as `nemar sandbox` runs it: a git-annex branch the
 * remote refuses fails the step with exit code 1 and the recovery words `dataset upload` prints
 * (#2919), instead of "Pushed to GitHub (with warning)" and on to finalize.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pushSandboxStep, saveAndPush } from "../src/commands/sandbox";
import { resetReportedExit, wasReportedExit } from "../src/lib/debug-log";
import { makeScratch, newDatasetRepo, run, writeFile } from "./helpers/annex-repo";

setDefaultTimeout(60_000);

const scratch = makeScratch("nemar-sandbox-save-push");

beforeAll(async () => {
  const probe = await run(["git", "annex", "version"]);
  if (probe.exitCode !== 0) throw new Error("git-annex is required for this test file");
});
afterAll(() => scratch.cleanup());

/** A dataset with one tracked-by-git file and a real bare repository as `origin`. */
async function withOrigin(name: string) {
  const dir = await newDatasetRepo(scratch.root, name);
  writeFile(dir, "dataset_description.json", '{"Name":"sandbox"}');
  const origin = join(scratch.root, `${name}-origin.git`);
  expect((await run(["git", "init", "-q", "--bare", origin])).exitCode).toBe(0);
  expect((await run(["git", "remote", "add", "origin", origin], dir)).exitCode).toBe(0);
  return { dir, origin };
}

/** Make `origin` refuse the git-annex branch the way a protected branch would. */
function refuseAnnexBranch(origin: string): void {
  const hook = join(origin, "hooks", "pre-receive");
  writeFileSync(
    hook,
    '#!/bin/sh\nwhile read old new ref; do [ "$ref" = "refs/heads/git-annex" ] && { echo "git-annex branch refused" >&2; exit 1; }; done\nexit 0\n',
  );
  chmodSync(hook, 0o755);
}

describe("saveAndPush", () => {
  test("control: a dataset with an origin is saved and pushed, with nothing to warn about", async () => {
    const { dir, origin } = await withOrigin("control");
    const result = await saveAndPush(dir, "Initial sandbox training upload");
    expect(result).toEqual({ ok: true });
    const pushed = await run(["git", "ls-tree", "-r", "--name-only", "main"], origin);
    expect(pushed.stdout).toContain("dataset_description.json");
  });

  test("a push that is refused is reported as the push step, not printed as pushed", async () => {
    // Guards the check of pushToGitHub's result. No origin exists, so the push fails and
    // returns `{ success: false }`; awaiting it and moving on printed "Pushed to GitHub".
    const dir = await newDatasetRepo(scratch.root, "no-origin");
    writeFile(dir, "dataset_description.json", '{"Name":"sandbox"}');
    const result = await saveAndPush(dir, "Initial sandbox training upload");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.step).toBe("push");
    expect(result.error.length).toBeGreaterThan(0);
  });

  test("a save that fails closed is reported as the save step, and nothing is pushed after it", async () => {
    // Guards the check of saveDataset's result. A directory that is not a repository makes
    // the save fail; if the failure were ignored the push would run against whatever is there.
    const notARepo = join(scratch.root, "not-a-repo");
    writeFile(notARepo, "x.json", "{}");
    const result = await saveAndPush(notARepo, "Initial sandbox training upload");
    expect(result).toMatchObject({ ok: false, step: "save" });
  });

  test("a push where the main branch landed and the git-annex branch did not carries the warning", async () => {
    // Guards `warning`. pushToGitHub answers `{ success: true, warning }` when the main
    // branch was pushed and the git-annex branch was not ("Clone operations may have
    // issues"); dropping it printed a plain success. The bare origin here refuses the
    // git-annex branch the way a protected branch would.
    const { dir, origin } = await withOrigin("annex-branch-refused");
    refuseAnnexBranch(origin);

    const result = await saveAndPush(dir, "Initial sandbox training upload");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.warning).toContain("Main branch pushed, but git-annex branch failed");
    expect(result.warning).toContain("git-annex branch refused");
    const pushed = await run(["git", "ls-tree", "-r", "--name-only", "main"], origin);
    expect(pushed.stdout).toContain("dataset_description.json");
  });
});

describe("pushSandboxStep", () => {
  /** What the step printed through console.log, captured for one call. */
  async function step(dir: string): Promise<{ ok: boolean; printed: string }> {
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    try {
      const ok = await pushSandboxStep(dir, undefined, {});
      return { ok, printed: lines.join("\n") };
    } finally {
      log.mockRestore();
    }
  }

  // The step sets the process-wide exit code on failure; each case starts from 0 and puts it back.
  beforeEach(() => {
    process.exitCode = 0;
    resetReportedExit();
  });
  afterEach(() => {
    process.exitCode = 0;
    resetReportedExit();
  });

  test("control: a clean push passes the step and leaves the exit code alone", async () => {
    const { dir, origin } = await withOrigin("step-control");
    const { ok, printed } = await step(dir);
    expect(ok).toBe(true);
    expect(process.exitCode).toBe(0);
    expect(printed).not.toContain("git-annex branch");
    expect((await run(["git", "rev-parse", "--verify", "git-annex"], origin)).exitCode).toBe(0);
  });

  test("a refused git-annex branch fails the step with exit 1 and the upload's recovery words", async () => {
    const { dir, origin } = await withOrigin("step-annex-refused");
    refuseAnnexBranch(origin);

    const { ok, printed } = await step(dir);

    expect(ok).toBe(false);
    expect(process.exitCode).toBe(1);
    // Unmarked, as the upload's refused branch is: the exit hook keeps its "--debug" hint.
    expect(wasReportedExit()).toBe(false);
    expect(printed).toContain("git-annex branch refused");
    expect(printed).toContain(
      "The S3 copies are not recorded on GitHub yet, so a clone cannot get this data.",
    );
    expect(printed).toContain("Re-run 'nemar sandbox'");
    expect(printed).toContain("Do not push the git-annex branch by hand.");
    // The refusal is real: main landed, the git-annex branch did not.
    expect((await run(["git", "rev-parse", "--verify", "main"], origin)).exitCode).toBe(0);
    expect((await run(["git", "rev-parse", "--verify", "git-annex"], origin)).exitCode).not.toBe(0);
  });

  test("a push with no origin to push to fails the step with exit 1", async () => {
    const dir = await newDatasetRepo(scratch.root, "step-no-origin");
    writeFile(dir, "dataset_description.json", '{"Name":"sandbox"}');
    const { ok } = await step(dir);
    expect(ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(wasReportedExit()).toBe(false);
  });
});
