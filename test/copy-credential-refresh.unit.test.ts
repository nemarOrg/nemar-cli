/**
 * The chunked copy under a refreshing credential source (#3069): credentials are resolved before
 * each `git annex copy` starts, and chunks are bounded by content bytes so no one process outlives
 * a session, and a chunk that fails under a refreshing source is retried once with a forced
 * session. The copies run against a real git-annex directory remote through a logging wrapper
 * (see `annexWrapper`); the source is a plain function that counts its calls.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { which } from "bun";
import { resolveS3CredentialSource } from "../src/lib/aws-credential-source";
import { gitAnnexAdd } from "../src/lib/git-annex/init";
import type { S3Credentials } from "../src/lib/git-annex/s3-remote";
import { chunkPathsByContentBytes, copyPathsToAnnexRemote } from "../src/lib/git-annex/transfer";
import { annexCopyUpload, resolveTransferCredentials } from "../src/lib/import-normalize";
import { listAnnexedPaths } from "../src/lib/upload/transfer";
import {
  initDirectoryRemote,
  newDatasetRepo as makeRepo,
  makeScratch,
  run,
  writeFile,
} from "./helpers/annex-repo";

setDefaultTimeout(60_000);

const SECRET = "standinSecretAccessKeyValue0123456789";

describe("chunkPathsByContentBytes", () => {
  const GiB = 1024 ** 3;

  test("chunks hold at most 2 GiB of content by default, in order", () => {
    const items = [
      { path: "a", bytes: GiB },
      { path: "b", bytes: GiB },
      { path: "c", bytes: 1 },
      { path: "d", bytes: GiB / 2 },
    ];
    expect(chunkPathsByContentBytes(items)).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  test("a file larger than the bound is a chunk of its own", () => {
    const items = [
      { path: "small", bytes: 10 },
      { path: "huge", bytes: 5 * GiB },
      { path: "after", bytes: 10 },
    ];
    expect(chunkPathsByContentBytes(items)).toEqual([["small"], ["huge"], ["after"]]);
  });

  test("an empty list makes no chunk, and zero-byte paths share one", () => {
    expect(chunkPathsByContentBytes([])).toEqual([]);
    expect(
      chunkPathsByContentBytes([
        { path: "x", bytes: 0 },
        { path: "y", bytes: 0 },
      ]),
    ).toEqual([["x", "y"]]);
  });
});

describe("a refreshing source in a real git-annex copy", () => {
  const scratch = makeScratch("nemar-aws-credential-source");
  let realAnnex = "";
  beforeAll(async () => {
    const probe = await run(["git", "annex", "version"]);
    if (probe.exitCode !== 0) throw new Error("git-annex is required for this test file");
    realAnnex = which("git-annex") ?? "";
    if (!realAnnex) throw new Error("git-annex is not on PATH");
  });
  afterAll(() => scratch.cleanup());

  /**
   * A `git-annex` wrapper first on PATH: it logs, per invocation, the subcommand and the
   * AWS_ACCESS_KEY_ID it was started with, fails the next `copy` runs while its failure counter is
   * above zero (as an expired session would: exit 1, nothing moved), and otherwise runs the real
   * git-annex with the same arguments. git finds `git annex` on PATH (no git-annex in its
   * exec-path), so every copy goes through it and does real work.
   */
  function annexWrapper(name: string): {
    copies: () => string[];
    failNextCopies: (n: number) => void;
    use: <T>(body: () => Promise<T>) => Promise<T>;
  } {
    const dir = join(scratch.root, `wrapper-${name}`);
    mkdirSync(dir, { recursive: true });
    const log = join(dir, "log");
    const fails = join(dir, "fails");
    writeFileSync(log, "");
    writeFileSync(fails, "0");
    writeFileSync(
      join(dir, "git-annex"),
      `#!/bin/sh
echo "$1 \${AWS_ACCESS_KEY_ID:-none}" >> "${log}"
if [ "$1" = "copy" ]; then
  n=$(cat "${fails}")
  if [ "$n" -gt 0 ]; then
    echo $((n - 1)) > "${fails}"
    echo "stand-in: ExpiredToken" >&2
    exit 1
  fi
fi
exec "${realAnnex}" "$@"
`,
    );
    chmodSync(join(dir, "git-annex"), 0o755);
    return {
      copies: () =>
        readFileSync(log, "utf8")
          .split("\n")
          .filter((l) => l.startsWith("copy "))
          .map((l) => l.slice("copy ".length)),
      failNextCopies: (n) => writeFileSync(fails, String(n)),
      use: async (body) => {
        const path = process.env.PATH;
        process.env.PATH = `${dir}:${path ?? ""}`;
        try {
          return await body();
        } finally {
          process.env.PATH = path;
        }
      },
    };
  }

  /** A refreshing source that hands out AKIA0001, AKIA0002, ... and records each request. */
  function countingSource(): {
    source: (request?: { force?: boolean }) => Promise<S3Credentials>;
    forced: boolean[];
  } {
    const forced: boolean[] = [];
    return {
      forced,
      source: async (request = {}) => {
        forced.push(request.force === true);
        return {
          accessKeyId: `AKIA${String(forced.length).padStart(4, "0")}`,
          secretAccessKey: SECRET,
        };
      },
    };
  }

  async function threeFileRepo(name: string): Promise<{ dir: string; files: string[] }> {
    const dir = await makeRepo(scratch.root, name);
    const files = ["sub-01/eeg/a.edf", "sub-01/eeg/b.edf", "sub-02/eeg/c.edf"];
    for (const f of files) writeFile(dir, f, "x".repeat(100));
    expect((await gitAnnexAdd(dir, files)).success).toBe(true);
    await initDirectoryRemote(scratch.root, dir, "store");
    return { dir, files };
  }

  test("each byte-bounded chunk's copy runs with the session resolved for it", async () => {
    const { dir, files } = await threeFileRepo("per-chunk");
    const annex = annexWrapper("per-chunk");
    const { source, forced } = countingSource();
    const result = await annex.use(() =>
      copyPathsToAnnexRemote(dir, "store", files, 2, source, { maxChunkBytes: 150 }),
    );
    expect(result.success).toBe(true);
    expect(result.filesCopied).toBe(3);
    // AKIA0001 is the remote check before the copy; then one session per chunk (100 bytes each,
    // 150 a chunk), each reaching its own git annex copy.
    expect(annex.copies()).toEqual(["AKIA0002", "AKIA0003", "AKIA0004"]);
    expect(forced).toEqual([false, false, false, false]);
    expect(await listAnnexedPaths(dir, "store")).toEqual(new Set(files));
  });

  test("a static source keeps argv-only chunking: one copy, whatever the byte bound", async () => {
    const { dir, files } = await threeFileRepo("static");
    const annex = annexWrapper("static");
    const result = await annex.use(() =>
      copyPathsToAnnexRemote(
        dir,
        "store",
        files,
        2,
        { accessKeyId: "AKIASTATIC", secretAccessKey: SECRET },
        { maxChunkBytes: 150 },
      ),
    );
    expect(result.success).toBe(true);
    expect(annex.copies()).toEqual(["AKIASTATIC"]);
  });

  test("a chunk that fails is run once more with a session fetched anew", async () => {
    const { dir, files } = await threeFileRepo("retry");
    const annex = annexWrapper("retry");
    annex.failNextCopies(1);
    const { source, forced } = countingSource();
    const result = await annex.use(() => copyPathsToAnnexRemote(dir, "store", files, 2, source));
    expect(result.success, result.error).toBe(true);
    expect(result.filesCopied).toBe(3);
    expect(annex.copies()).toEqual(["AKIA0002", "AKIA0003"]);
    // The retry's session was forced past the cache.
    expect(forced).toEqual([false, false, true]);
    expect(await listAnnexedPaths(dir, "store")).toEqual(new Set(files));
  });

  test("a chunk that fails again after the retry is reported, and not retried a third time", async () => {
    const { dir, files } = await threeFileRepo("retry-fails");
    const annex = annexWrapper("retry-fails");
    annex.failNextCopies(2);
    const { source } = countingSource();
    const result = await annex.use(() => copyPathsToAnnexRemote(dir, "store", files, 2, source));
    expect(result.success).toBe(false);
    expect(result.error).toContain("retried once with a refreshed AWS session");
    expect(annex.copies()).toHaveLength(2);
  });

  test("a static source is not retried", async () => {
    const { dir, files } = await threeFileRepo("static-fails");
    const annex = annexWrapper("static-fails");
    annex.failNextCopies(1);
    const result = await annex.use(() =>
      copyPathsToAnnexRemote(dir, "store", files, 2, {
        accessKeyId: "AKIASTATIC",
        secretAccessKey: SECRET,
      }),
    );
    expect(result.success).toBe(false);
    expect(annex.copies()).toEqual(["AKIASTATIC"]);
  });

  test("the import's upload resolves a refreshing source and checks each session", async () => {
    const dir = await makeRepo(scratch.root, "upload-checks");
    writeFile(dir, "sub-01/eeg/a.edf", "y".repeat(100));
    expect((await gitAnnexAdd(dir, ["sub-01/eeg/a.edf"])).success).toBe(true);
    await initDirectoryRemote(scratch.root, dir, "store");

    const tokenless = async () => ({ accessKeyId: "ASIANOTOKEN", secretAccessKey: SECRET });
    const checked = resolveTransferCredentials(tokenless);
    expect(typeof checked).toBe("function");
    await expect(resolveS3CredentialSource(checked)).rejects.toThrow(/no session token/);

    let resolutions = 0;
    const upload = annexCopyUpload({
      credentials: async () => {
        resolutions += 1;
        return { accessKeyId: "AKIASOURCE", secretAccessKey: SECRET };
      },
    });
    const done = await upload({
      datasetPath: dir,
      files: [{ path: "sub-01/eeg/a.edf", key: "unused-by-the-upload", size: 100 }],
      remoteName: "store",
    });
    expect(done.copied).toBe(1);
    expect(resolutions).toBeGreaterThanOrEqual(2);
  });
});
