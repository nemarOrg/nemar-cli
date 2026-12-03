/**
 * `fetchS3Object` sends its signed request past the zone's cache (#2656).
 *
 * Suspected cause of #2656: a signed HEAD for an extension the zone caches by
 * default (`.gz`, `.jpg`) goes through that cache, a miss may reach S3 as a
 * GET, and the SigV4 signature made for HEAD no longer matches. The fix sends
 * the signed request with `cache: "no-store"`, which bypasses the cache for an
 * origin outside Cloudflare, and must not change what was signed.
 *
 * Each test drives the real function against the local S3 stand-in
 * (`helpers/s3-manifest-standin.ts`), with the objects stored private so the
 * stand-in refuses an unsigned request. A pass-through recorder on `fetch`
 * keeps the `Request` the function hands to the runtime and forwards it
 * unchanged to the real `fetch`, so the assertions read what was sent:
 *
 *  - its `cache` is `no-store` (Bun exposes `Request.cache`, so this is a pin
 *    on the object sent, not on the source text);
 *  - its method, URL and headers, `Authorization` included, are exactly the
 *    ones aws4fetch produces for the same method, URL, `Range` and
 *    `X-Amz-Date`, so the signature is the one made before the option was
 *    applied;
 *  - the stand-in received it signed, with the same method, and answered it.
 *
 * The stand-in does not log header values, so the signature is compared on
 * the `Request` handed to `fetch`, which Bun sends as is.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { AwsClient } from "aws4fetch";
import { type PresignedUrlOptions, fetchS3Object } from "../src/services/s3";
import { type S3ManifestStandin, startS3ManifestStandin } from "./helpers/s3-manifest-standin";

let s3: S3ManifestStandin;

function options(): PresignedUrlOptions {
  return {
    bucket: "nemar",
    region: "us-east-2",
    accessKeyId: "AKIATEST",
    secretAccessKey: "secret",
    endpointUrl: s3.url,
  };
}

/** A git-annex SHA256E key for `body`, the shape the data plane fetches. */
function annexKey(body: Uint8Array, extension: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(body);
  return `SHA256E-s${body.length}--${hasher.digest("hex")}${extension}`;
}

const GZ_BODY = new TextEncoder().encode("onset\tduration\n0.0\t1.5\n1.5\t2.0\n");
const JPG_BODY = new TextEncoder().encode("jpeg bytes stand here for a photo of the cap\n");
const GZ_KEY = `nm000254/objects/${annexKey(GZ_BODY, ".tsv.gz")}`;
const JPG_KEY = `on003825/objects/${annexKey(JPG_BODY, ".jpg")}`;

beforeAll(() => {
  s3 = startS3ManifestStandin();
  s3.put(`/${GZ_KEY}`, GZ_BODY, { private: true });
  s3.put(`/${JPG_KEY}`, JPG_BODY, { private: true });
});

afterAll(() => {
  s3.stop();
});

const realFetch = globalThis.fetch;
const sent: Request[] = [];

afterEach(() => {
  globalThis.fetch = realFetch;
  sent.length = 0;
});

/** Record the `Request` the function sends and forward it to the real `fetch`. */
function recordSent(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!(input instanceof Request) || init !== undefined) {
      throw new Error("fetchS3Object is expected to send one Request object and no init");
    }
    sent.push(input);
    return realFetch(input);
  }) as typeof fetch;
}

/** What aws4fetch signs for this method, URL and `Range` at the sent request's date. */
async function expectedSigned(
  method: "GET" | "HEAD",
  key: string,
  amzDate: string,
  range?: string,
): Promise<Request> {
  const o = options();
  const client = new AwsClient({
    accessKeyId: o.accessKeyId,
    secretAccessKey: o.secretAccessKey,
    region: o.region,
    service: "s3",
  });
  return client.sign(`${s3.url}/${key}`, {
    method,
    headers: range ? { Range: range } : undefined,
    aws: { datetime: amzDate },
  });
}

/** The headers aws4fetch signs for an S3 GET or HEAD with no body. */
const SIGNED_HEADERS = "SignedHeaders=host;x-amz-content-sha256;x-amz-date,";

function headerEntries(request: Request): [string, string][] {
  return [...request.headers.entries()].sort(([a], [b]) => a.localeCompare(b));
}

describe("fetchS3Object sends the signed request with cache no-store", () => {
  test("a signed HEAD for a .gz object: no-store, still HEAD, same signature", async () => {
    recordSent();
    const response = await fetchS3Object(options(), GZ_KEY, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(String(GZ_BODY.length));

    expect(sent).toHaveLength(1);
    const request = sent[0] as Request;
    expect(request.cache).toBe("no-store");
    expect(request.method).toBe("HEAD");
    expect(request.url).toBe(`${s3.url}/${GZ_KEY}`);

    const amzDate = request.headers.get("x-amz-date");
    expect(amzDate).toMatch(/^\d{8}T\d{6}Z$/);
    const expected = await expectedSigned("HEAD", GZ_KEY, amzDate as string);
    expect(request.headers.get("authorization")).toBe(expected.headers.get("authorization"));
    expect(headerEntries(request)).toEqual(headerEntries(expected));
    // The headers Workers add for no-store are sent unsigned; nothing new is signed.
    expect(request.headers.get("authorization")).toContain(SIGNED_HEADERS);

    const arrived = s3.log.filter((entry) => entry.path === `/${GZ_KEY}`);
    expect(arrived).toEqual([
      {
        method: "HEAD",
        path: `/${GZ_KEY}`,
        ifNoneMatch: null,
        signed: true,
        status: 200,
        bytesSent: 0,
      },
    ]);
  });

  test("a signed ranged GET for a .jpg object: no-store, same Range, same signature", async () => {
    recordSent();
    const range = "bytes=5-14";
    const response = await fetchS3Object(options(), JPG_KEY, { method: "GET", range });

    expect(response.status).toBe(206);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPG_BODY.slice(5, 15));

    expect(sent).toHaveLength(1);
    const request = sent[0] as Request;
    expect(request.cache).toBe("no-store");
    expect(request.method).toBe("GET");
    expect(request.url).toBe(`${s3.url}/${JPG_KEY}`);
    expect(request.headers.get("range")).toBe(range);

    const amzDate = request.headers.get("x-amz-date");
    expect(amzDate).toMatch(/^\d{8}T\d{6}Z$/);
    const expected = await expectedSigned("GET", JPG_KEY, amzDate as string, range);
    expect(request.headers.get("authorization")).toBe(expected.headers.get("authorization"));
    expect(headerEntries(request)).toEqual(headerEntries(expected));
    // aws4fetch never signs `Range`; the list is the same as for the HEAD.
    expect(request.headers.get("authorization")).toContain(SIGNED_HEADERS);

    const arrived = s3.log.filter((entry) => entry.path === `/${JPG_KEY}`);
    expect(arrived).toEqual([
      {
        method: "GET",
        path: `/${JPG_KEY}`,
        ifNoneMatch: null,
        signed: true,
        status: 206,
        bytesSent: 10,
      },
    ]);
  });
});
