/**
 * The chunked copy under a refreshing credential source (#3069): credentials are resolved before
 * each `git annex copy` starts, and chunks are bounded by content bytes so no one process outlives
 * a session. The copies run against a real git-annex directory remote; the source is a plain
 * function that counts its calls.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { resolveS3CredentialSource } from "../src/lib/aws-credential-source";
import { gitAnnexAdd } from "../src/lib/git-annex/init";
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
  beforeAll(async () => {
    const probe = await run(["git", "annex", "version"]);
    if (probe.exitCode !== 0) throw new Error("git-annex is required for this test file");
  });
  afterAll(() => scratch.cleanup());

  test("credentials are resolved before each byte-bounded chunk", async () => {
    const dir = await makeRepo(scratch.root, "per-chunk");
    const files = ["sub-01/eeg/a.edf", "sub-01/eeg/b.edf", "sub-02/eeg/c.edf"];
    for (const f of files) writeFile(dir, f, "x".repeat(100));
    expect((await gitAnnexAdd(dir, files)).success).toBe(true);
    await initDirectoryRemote(scratch.root, dir, "store");

    let resolutions = 0;
    const source = async () => {
      resolutions += 1;
      return { accessKeyId: "AKIASOURCE", secretAccessKey: SECRET };
    };
    const result = await copyPathsToAnnexRemote(dir, "store", files, 2, source, {
      maxChunkBytes: 150,
    });
    expect(result.success).toBe(true);
    expect(result.filesCopied).toBe(3);
    // One for the remote check before the copy, then one per chunk: 100 bytes each, 150 a chunk.
    expect(resolutions).toBe(4);
    expect(await listAnnexedPaths(dir, "store")).toEqual(new Set(files));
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
