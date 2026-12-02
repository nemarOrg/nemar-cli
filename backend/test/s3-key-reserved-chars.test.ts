/**
 * `assertValidS3Key` refuses `#` and `?` (#1530), in every function that
 * builds a URL from a key, raw and URL-decoded.
 *
 * Both are structural delimiters to the WHATWG `URL` parser, and these
 * builders concatenate the key into a string before parsing it, so an
 * accepted key would be truncated at the delimiter (or would corrupt the
 * signed query string) rather than naming the object it claims to. The first
 * test shows that for real, so the rejection is pinned to the actual hazard
 * and not to a guess about it.
 */

import { describe, expect, test } from "bun:test";
import {
  type PresignedUrlOptions,
  buildPublicObjectUrl,
  fetchS3Object,
  generatePresignedGetUrl,
  generatePresignedPutUrls,
} from "../src/services/s3";

function options(): PresignedUrlOptions {
  return {
    bucket: "nemar",
    region: "us-east-2",
    accessKeyId: "AKIATEST",
    secretAccessKey: "secret",
  };
}

// Raw delimiter, and the percent-encoded form that only the decoded check sees.
const BAD_KEYS = [
  "nm000132/objects/SHA256E-s10--abcd#fragment.set",
  "nm000132/objects/SHA256E-s10--abcd?evil=1.set",
  "nm000132/objects/SHA256E-s10--abcd%23fragment.set",
  "nm000132/objects/SHA256E-s10--abcd%3Fevil=1.set",
  "#leading",
  "trailing?",
];

async function rejection(run: () => unknown): Promise<Error | undefined> {
  try {
    await run();
  } catch (err) {
    return err as Error;
  }
  return undefined;
}

describe("the hazard is real", () => {
  test("new URL truncates a concatenated key at # and ?", () => {
    const base = "https://nemar.s3.us-east-2.amazonaws.com/";
    expect(new URL(`${base}nm000132/objects/a#b.set`).pathname).toBe("/nm000132/objects/a");
    expect(new URL(`${base}nm000132/objects/a?b.set`).pathname).toBe("/nm000132/objects/a");
  });
});

describe("assertValidS3Key refuses # and ?", () => {
  for (const bad of BAD_KEYS) {
    test(`buildPublicObjectUrl: ${bad}`, async () => {
      const err = await rejection(() => buildPublicObjectUrl(options(), bad));
      expect(err?.message).toBe(`Invalid S3 key: ${bad}`);
    });

    test(`generatePresignedGetUrl: ${bad}`, async () => {
      const err = await rejection(() => generatePresignedGetUrl(options(), bad));
      expect(err?.message).toBe(`Invalid S3 key: ${bad}`);
    });

    test(`fetchS3Object: ${bad}`, async () => {
      const err = await rejection(() => fetchS3Object(options(), bad, { method: "HEAD" }));
      expect(err?.message).toBe(`Invalid S3 key: ${bad}`);
    });

    test(`generatePresignedPutUrls keeps its own wording: ${bad}`, async () => {
      const err = await rejection(() =>
        generatePresignedPutUrls(options(), { prefix: "xx000001/objects", files: [bad] }),
      );
      // The upload routes map this exact wording to a 400.
      expect(err?.message).toBe(`Invalid file path: ${bad}`);
    });
  }

  test("a clean key still passes everywhere", async () => {
    const key = "nm000132/objects/SHA256E-s10--abcd.set";
    expect(buildPublicObjectUrl(options(), key)).toContain(key);
    expect(await generatePresignedGetUrl(options(), key)).toContain(key);
    const urls = await generatePresignedPutUrls(options(), {
      prefix: "xx000001/objects",
      files: ["sub-01/eeg/sub-01_task-rest_eeg.edf"],
    });
    expect(Object.keys(urls)).toEqual(["sub-01/eeg/sub-01_task-rest_eeg.edf"]);
  });

  test("the existing rejections are unchanged", async () => {
    for (const bad of ["../etc/passwd", "/absolute", "a\\b", "x/..%2f..%2fetc"]) {
      const err = await rejection(() => buildPublicObjectUrl(options(), bad));
      expect(err?.message).toBe(`Invalid S3 key: ${bad}`);
    }
  });
});
