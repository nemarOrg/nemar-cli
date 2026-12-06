/**
 * The upload's push step is done only when the git-annex branch is on GitHub too (#2600).
 *
 * `pushToGitHub` reports "main pushed, git-annex branch refused" as a success with a warning.
 * The upload used to print that warning and stamp `github_push`, so the deposit ended with the
 * objects in S3, the pointers on `main`, and nothing on GitHub saying where the objects are: no
 * clone could get the data, and no re-run pushed the branch, because the stamp said it was done.
 *
 * Each case calls `pushMetadata` as the upload action does (the dataset path, the progress the
 * data steps returned, no extra expected remote) on a real git-annex repository whose `origin`
 * is a local bare repository. A refusal is that repository's own `hooks/update` refusing only
 * `refs/heads/git-annex`. The data sits in a real `directory` special remote named `nemar-s3`.
 * The answers are read from the progress file on disk and from the refs of `origin`, never from
 * the return value alone. No network, no NEMAR API, no S3.
 *
 * CI TIER: unit-pure. Offline: local git and git-annex only.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type UploadProgress,
  type UploadStep,
  initUploadProgress,
  markStepCompleted,
  readUploadProgress,
  writeUploadProgress,
} from "../src/lib/upload-progress";
import { pushMetadata } from "../src/lib/upload/finalize";
import { initDirectoryRemote, makeScratch, run, writeFile } from "./helpers/annex-repo";

setDefaultTimeout(120_000);

const VERSION = (await run(["git", "annex", "version", "--raw"])).stdout.trim();
console.log(`[upload-push-annex-branch] git-annex ${VERSION}`);

const scratch = makeScratch("nemar-upload-push-annex");
afterAll(() => scratch.cleanup());

const DATASET_ID = "nm099901";
const DATA_FILE = "sub-01/eeg/sub-01_task-rest_eeg.edf";
const BEFORE_PUSH: UploadStep[] = ["tracking", "s3_upload", "metadata_write", "dataset_save"];
const EARLIER_RUN_LINE = "was not pushed by an earlier run";
const BY_HAND_LINE = "Do not push the git-annex branch by hand";

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run(["git", ...args], cwd);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** The commit a ref names in `repo`, or null when the repository has no such ref. */
async function refOf(repo: string, ref: string): Promise<string | null> {
  const r = await run(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repo);
  return r.exitCode === 0 ? r.stdout.trim() : null;
}

async function branchesOf(repo: string): Promise<string[]> {
  const out = await git(repo, "for-each-ref", "--format=%(refname)", "refs/heads");
  return out === "" ? [] : out.split("\n").sort();
}

/** Every file under `dir` with its size and modification time: what a second send would change. */
function storeListing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const st = statSync(full);
        out.push(`${full.slice(dir.length)} ${st.size} ${st.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return out.sort();
}

const REFUSE_ANNEX_BRANCH = `#!/bin/sh
if [ "$1" = "refs/heads/git-annex" ]; then
  echo "refused by the test: $1" >&2
  exit 1
fi
exit 0
`;

function refuseAnnexBranch(bare: string): void {
  const hook = join(bare, "hooks", "update");
  mkdirSync(join(bare, "hooks"), { recursive: true });
  writeFileSync(hook, REFUSE_ANNEX_BRANCH);
  chmodSync(hook, 0o755);
}

function acceptEverything(bare: string): void {
  rmSync(join(bare, "hooks", "update"), { force: true });
}

let counter = 0;

/**
 * A deposit as the upload leaves it before its push step: one annexed recording committed and
 * copied to `nemar-s3`, `origin` an empty bare repository, and a progress file on disk stamped
 * up to the save. With `adjusted`, the work tree is on `adjusted/main(unlocked)`.
 */
async function depositBeforePush(name: string, options: { adjusted?: boolean } = {}) {
  counter += 1;
  const root = join(scratch.root, `${name}-${counter}`);
  const bare = join(root, "origin.git");
  const repo = join(root, "deposit");
  mkdirSync(bare, { recursive: true });
  mkdirSync(repo, { recursive: true });
  await git(bare, "init", "-q", "--bare", "-b", "main");
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "config", "user.email", "t@example.invalid");
  await git(repo, "config", "user.name", "Test");
  await git(repo, "annex", "init", "-q", "nemar-deposit");
  writeFile(repo, ".git/info/exclude", ".nemar/\n");
  writeFile(repo, "README.md", "readme\n");
  await git(repo, "add", "README.md");
  await git(repo, "commit", "-qm", "init");
  if (options.adjusted) await git(repo, "annex", "adjust", "--unlock");
  writeFile(repo, DATA_FILE, 20_000);
  await git(repo, "annex", "add", DATA_FILE);
  await git(repo, "commit", "-qm", "data");
  const store = await initDirectoryRemote(root, repo, "nemar-s3");
  await git(repo, "annex", "copy", "--to", "nemar-s3", DATA_FILE);
  const uuid = await git(repo, "config", "--get", "remote.nemar-s3.annex-uuid");
  await git(repo, "remote", "add", "origin", bare);

  const progress = initUploadProgress(repo, DATASET_ID, [{ path: DATA_FILE, size: 20_000 }]);
  for (const step of BEFORE_PUSH) markStepCompleted(progress, step);
  writeUploadProgress(repo, progress);
  return { root, bare, repo, store, uuid };
}

/** The progress file as the next invocation of the upload would read it. */
function progressOnDisk(repo: string): UploadProgress {
  const progress = readUploadProgress(repo);
  if (!progress) throw new Error("no readable upload progress on disk");
  return progress;
}

/** Call the step as the upload action does, returning its status and what it printed. */
async function runPushStep(
  repo: string,
  progress: UploadProgress,
): Promise<{ status: "ok" | "fail"; printed: string }> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => {
    lines.push(parts.join(" "));
  };
  try {
    const step = await pushMetadata(repo, progress, {});
    return { status: step.status, printed: lines.join("\n") };
  } finally {
    console.log = log;
  }
}

/** Whether a fresh clone of `bare` knows the recording is at the special remote `uuid`. */
async function cloneKnowsWhereTheDataIs(root: string, bare: string, uuid: string) {
  counter += 1;
  const clone = join(root, `clone-${counter}`);
  await git(root, "clone", "-q", bare, clone);
  const whereis = await run(["git", "annex", "whereis", "--json", DATA_FILE], clone);
  return whereis.stdout.includes(uuid);
}

describe.each([
  { layout: "a plain main branch", adjusted: false },
  { layout: "an adjusted branch (git annex adjust --unlock)", adjusted: true },
])(`origin refuses only the git-annex branch, $layout, git-annex ${VERSION}`, ({ adjusted }) => {
  test("the step fails unstamped with main on origin, and the re-run pushes the branch and sends no file", async () => {
    const { root, bare, repo, store, uuid } = await depositBeforePush("refused", { adjusted });
    refuseAnnexBranch(bare);

    const refused = await runPushStep(repo, progressOnDisk(repo));

    expect(refused.status).toBe("fail");
    expect(progressOnDisk(repo).completed_steps).toEqual(BEFORE_PUSH);
    // Main is on origin, as `main` whatever the local branch is called; the git-annex branch is not.
    expect(await branchesOf(bare)).toEqual(["refs/heads/main"]);
    expect(await refOf(bare, "refs/heads/main")).toBe(await refOf(repo, "HEAD"));
    expect(refused.printed).toContain("refused by the test");
    expect(refused.printed).toContain("a clone cannot get this data");
    expect(refused.printed).toContain("Re-run the same command");
    expect(refused.printed).toContain("nothing is copied again");
    expect(refused.printed).toContain(BY_HAND_LINE);
    // What the stamp used to hide: a clone has the pointer and no way to find the object.
    expect(await cloneKnowsWhereTheDataIs(root, bare, uuid)).toBe(false);

    // The same repository, re-run once origin takes the branch.
    acceptEverything(bare);
    const sentBefore = storeListing(store);
    expect(sentBefore.length).toBeGreaterThan(0);

    const rerun = await runPushStep(repo, progressOnDisk(repo));

    expect(rerun.status).toBe("ok");
    expect(progressOnDisk(repo).completed_steps).toEqual([...BEFORE_PUSH, "github_push"]);
    expect(await branchesOf(bare)).toEqual(["refs/heads/git-annex", "refs/heads/main"]);
    expect(await refOf(bare, "refs/heads/git-annex")).toBe(
      await refOf(repo, "refs/heads/git-annex"),
    );
    expect(await refOf(bare, "refs/heads/main")).toBe(await refOf(repo, "HEAD"));
    expect(storeListing(store)).toEqual(sentBefore);
    expect(await cloneKnowsWhereTheDataIs(root, bare, uuid)).toBe(true);
    expect(rerun.printed).not.toContain(BY_HAND_LINE);
  });
});

describe(`a recorded github_push stamp is read back before it is trusted, git-annex ${VERSION}`, () => {
  test("stamped by an older CLI while origin has no git-annex branch: the push runs", async () => {
    const { root, bare, repo, uuid } = await depositBeforePush("old-stamp");
    // What the older CLI left: main pushed, the git-annex branch refused, the step stamped.
    await git(repo, "push", "-q", "origin", "main");
    const stamped = progressOnDisk(repo);
    markStepCompleted(stamped, "github_push");
    writeUploadProgress(repo, stamped);
    expect(await branchesOf(bare)).toEqual(["refs/heads/main"]);

    const resumed = await runPushStep(repo, progressOnDisk(repo));

    expect(resumed.status).toBe("ok");
    expect(resumed.printed).toContain(EARLIER_RUN_LINE);
    expect(await refOf(bare, "refs/heads/git-annex")).toBe(
      await refOf(repo, "refs/heads/git-annex"),
    );
    expect(progressOnDisk(repo).completed_steps).toContain("github_push");
    expect(await cloneKnowsWhereTheDataIs(root, bare, uuid)).toBe(true);
  });

  test("stamped by an older CLI and origin still refuses: the stamp is cleared on disk", async () => {
    const { bare, repo } = await depositBeforePush("old-stamp-refused");
    await git(repo, "push", "-q", "origin", "main");
    const stamped = progressOnDisk(repo);
    markStepCompleted(stamped, "github_push");
    writeUploadProgress(repo, stamped);
    refuseAnnexBranch(bare);

    const resumed = await runPushStep(repo, progressOnDisk(repo));

    expect(resumed.status).toBe("fail");
    expect(resumed.printed).toContain(EARLIER_RUN_LINE);
    expect(resumed.printed).toContain(BY_HAND_LINE);
    expect(progressOnDisk(repo).completed_steps).toEqual(BEFORE_PUSH);
    expect(await refOf(bare, "refs/heads/git-annex")).toBeNull();
  });

  test("a clean push is stamped with no extra line, and its stamp is then trusted with no network", async () => {
    const { bare, repo } = await depositBeforePush("clean");

    const pushed = await runPushStep(repo, progressOnDisk(repo));

    expect(pushed.status).toBe("ok");
    expect(pushed.printed).toBe("");
    expect(progressOnDisk(repo).completed_steps).toEqual([...BEFORE_PUSH, "github_push"]);
    expect(await refOf(bare, "refs/heads/git-annex")).toBe(
      await refOf(repo, "refs/heads/git-annex"),
    );
    expect(await refOf(bare, "refs/heads/main")).toBe(await refOf(repo, "HEAD"));

    // A resumed run: origin now names a repository that does not exist, so any contact fails.
    await git(repo, "remote", "set-url", "origin", join(bare, "..", "gone.git"));
    const resumed = await runPushStep(repo, progressOnDisk(repo));

    expect(resumed.status).toBe("ok");
    expect(resumed.printed).toContain("GitHub push already completed");
    expect(resumed.printed).not.toContain(EARLIER_RUN_LINE);
    expect(progressOnDisk(repo).completed_steps).toContain("github_push");
  });

  test("a tracking ref git cannot read fails the step: it is never read as pushed", async () => {
    const { bare, repo } = await depositBeforePush("unreadable");
    await git(repo, "push", "-q", "origin", "main");
    const stamped = progressOnDisk(repo);
    markStepCompleted(stamped, "github_push");
    writeUploadProgress(repo, stamped);
    // A well-formed object id that names no object in this repository.
    writeFile(repo, ".git/refs/remotes/origin/git-annex", `${"1".repeat(40)}\n`);

    const resumed = await runPushStep(repo, progressOnDisk(repo));

    expect(resumed.status).toBe("fail");
    expect(resumed.printed).toContain("git show-ref refs/remotes/origin/git-annex failed");
    expect(resumed.printed).not.toContain("GitHub push already completed");
    expect(await refOf(bare, "refs/heads/git-annex")).toBeNull();
  });
});
