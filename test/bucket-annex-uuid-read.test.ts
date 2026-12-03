/**
 * The bucket's annex-uuid marker is read by the CLI itself, with no `aws` CLI (PR #2697, owner
 * 2026-12-03; #2675, #2686, #2694).
 *
 * `readBucketAnnexUuid` is what every caller that vouches for an S3 remote with credentials
 * (`verifyExpectedRemotes` from push, upload finalize, update, release, sandbox, normalize, fleet
 * and the admin revert) and the #1320 preflight (`preflightBucketAnnexUuid`) ask, so this pins its
 * contract: `{ uuid }` when the marker is there, `{ uuid: null }` when the listing shows it is not,
 * and `{ error }` whenever it cannot tell. The entry points themselves are driven against the same
 * stand-in by test/git-annex-unverified-remote.test.ts, test/import-annex-uuid-preflight.test.ts and
 * test/push-upload-unverified-remote.test.ts, unedited.
 *
 * Real throughout: the local S3 stand-in (test/scrub/helpers/s3-standin.ts) answers real signed
 * HTTP requests on loopback, and every read below runs with a PATH that holds no `aws`, so a read
 * that still needed the CLI fails here. The signature is checked by an independent Signature
 * Version 4 computation with node:crypto, not by the library that made it.
 *
 * CI TIER: unit-pure. One in-process stand-in on 127.0.0.1; no subprocess and no other network.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBucketAnnexUuid } from "../src/lib/git-annex/s3-remote";
import { type S3Standin, startS3Standin } from "./scrub/helpers/s3-standin";

const BUCKET = "nemar";
const REGION = "us-east-2";
const UUID = "4a1b2c3d-1111-4222-8333-944455566677";
const CREDS = {
  AWS_ACCESS_KEY_ID: "ASIAMARKERREADTEST01",
  AWS_SECRET_ACCESS_KEY: "markerReadTestSecretKeyNotARealOne000001",
  AWS_SESSION_TOKEN: "marker-read-test-session-token",
};

interface Seen {
  method: string;
  url: string;
  headers: Headers;
}

let standin: S3Standin;
let seen: Seen[] = [];
let emptyBin: string;
let n = 0;

beforeAll(() => {
  standin = startS3Standin({
    region: REGION,
    onRequest: (req) => seen.push({ method: req.method, url: req.url, headers: req.headers }),
  });
  emptyBin = mkdtempSync(join(tmpdir(), "nemar-no-aws-"));
});

afterAll(() => {
  standin.stop();
  rmSync(emptyBin, { recursive: true, force: true });
});

/** A prefix no other test uses. */
function freshPrefix(): string {
  n += 1;
  return `nm0999${String(n).padStart(2, "0")}/objects`;
}

/** Restore one environment variable as it was (assigning `undefined` would store the string). */
function restore(name: string, value: string | undefined): void {
  if (value === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = value;
}

/** Run `fn` with a PATH that holds no `aws` (nor anything else). */
async function withoutAws<T>(fn: () => Promise<T>): Promise<T> {
  const saved = process.env.PATH;
  process.env.PATH = emptyBin;
  try {
    return await fn();
  } finally {
    restore("PATH", saved);
  }
}

function read(prefix: string, env: Record<string, string> = {}, timeoutMs?: number) {
  return withoutAws(() =>
    readBucketAnnexUuid({
      bucket: BUCKET,
      prefix,
      region: REGION,
      env: { ...CREDS, NEMAR_TEST_S3_ENDPOINT: standin.url, ...env },
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    }),
  );
}

function putMarker(prefix: string, text: string, key = "annex-uuid"): void {
  standin.putObject(BUCKET, `${prefix}/${key}`, new TextEncoder().encode(text));
}

// --- An independent Signature Version 4 check ----------------------------------------------------

const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const hmac = (key: string | Buffer, s: string) => createHmac("sha256", key).update(s).digest();
const rfc3986 = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * Whether `req` carries a valid AWS Signature Version 4 for `secret` in `region` and service s3:
 * the canonical request rebuilt from what arrived, the signing key derived from the secret, and
 * the signature compared. Also returns the credential scope it was signed for.
 */
function verifySigV4(req: Seen, secret: string): { valid: boolean; scope: string } {
  const auth = req.headers.get("authorization") ?? "";
  const m =
    /^AWS4-HMAC-SHA256 Credential=[^/]+\/([^,]+), SignedHeaders=([^,]+), Signature=([0-9a-f]+)$/.exec(
      auth,
    );
  if (!m) return { valid: false, scope: "" };
  const scope = m[1] as string;
  const signedHeaders = (m[2] as string).split(";");
  const [date, region, service] = scope.split("/") as [string, string, string];
  const url = new URL(req.url);
  const query = [...url.searchParams]
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const headers = signedHeaders
    .map((h) => `${h}:${(req.headers.get(h) ?? "").trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const canonical = [
    req.method,
    url.pathname,
    query,
    headers,
    signedHeaders.join(";"),
    req.headers.get("x-amz-content-sha256") ?? "",
  ].join("\n");
  const toSign = [
    "AWS4-HMAC-SHA256",
    req.headers.get("x-amz-date") ?? "",
    scope,
    sha256hex(canonical),
  ].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), "aws4_request");
  return { valid: createHmac("sha256", key).update(toSign).digest("hex") === m[3], scope };
}

// --- The contract ----------------------------------------------------------------------------------

describe("readBucketAnnexUuid reads the marker itself, with no aws CLI on PATH", () => {
  test("a marker that is there: its uuid, listed first and read second", async () => {
    const prefix = freshPrefix();
    putMarker(prefix, `${UUID}\n`);
    seen = [];
    expect(await read(prefix)).toEqual({ uuid: UUID });
    expect(seen.map((r) => r.method)).toEqual(["GET", "GET"]);
    const [listing, object] = seen.map((r) => new URL(r.url)) as [URL, URL];
    expect(listing.pathname).toBe(`/${BUCKET}/`);
    expect(listing.searchParams.get("list-type")).toBe("2");
    expect(listing.searchParams.get("prefix")).toBe(`${prefix}/annex-uuid`);
    expect(object.pathname).toBe(`/${BUCKET}/${prefix}/annex-uuid`);
  });

  test("a marker that is not there: null, and nothing is read", async () => {
    const prefix = freshPrefix();
    seen = [];
    expect(await read(prefix)).toEqual({ uuid: null });
    expect(seen).toHaveLength(1);
  });

  test("only the exact key counts: a longer key beside it is not the marker", async () => {
    const prefix = freshPrefix();
    putMarker(prefix, "not-the-marker\n", "annex-uuid.old");
    expect(await read(prefix)).toEqual({ uuid: null });
    putMarker(prefix, UUID);
    expect(await read(prefix)).toEqual({ uuid: UUID });
  });

  test("a marker hidden by a delete marker is not there", async () => {
    const prefix = freshPrefix();
    putMarker(prefix, UUID);
    standin.putDeleteMarker(BUCKET, `${prefix}/annex-uuid`);
    expect(await read(prefix)).toEqual({ uuid: null });
  });

  test("both requests are signed with the credentials given, for the region given", async () => {
    const prefix = freshPrefix();
    putMarker(prefix, UUID);
    const saved = {
      id: process.env.AWS_ACCESS_KEY_ID,
      secret: process.env.AWS_SECRET_ACCESS_KEY,
      token: process.env.AWS_SESSION_TOKEN,
    };
    // The process carries other credentials: `env`'s are the ones used, the token included.
    process.env.AWS_ACCESS_KEY_ID = "AKIAPROCESSENVTEST01";
    process.env.AWS_SECRET_ACCESS_KEY = "processEnvSecretThatMustNotBeUsed0000001";
    process.env.AWS_SESSION_TOKEN = "process-env-token-that-must-not-be-used";
    try {
      seen = [];
      const before = standin.log.length;
      expect(await read(prefix)).toEqual({ uuid: UUID });
      expect(seen).toHaveLength(2);
      for (const req of seen) {
        const checked = verifySigV4(req, CREDS.AWS_SECRET_ACCESS_KEY);
        expect(checked.valid).toBe(true);
        expect(checked.scope).toMatch(/^\d{8}\/us-east-2\/s3\/aws4_request$/);
        expect(verifySigV4(req, "processEnvSecretThatMustNotBeUsed0000001").valid).toBe(false);
      }
      const logged = standin.log.slice(before);
      const tokenPrint = createHash("sha256").update(CREDS.AWS_SESSION_TOKEN).digest("hex");
      expect(logged.map((e) => [e.op, e.keyId, e.sessionTokenFingerprint])).toEqual([
        ["ListObjectsV2", CREDS.AWS_ACCESS_KEY_ID, tokenPrint],
        ["GetObject", CREDS.AWS_ACCESS_KEY_ID, tokenPrint],
      ]);

      // Without credentials in `env`, the process's are used, as the CLI would have inherited.
      seen = [];
      const fromProcess = await withoutAws(() =>
        readBucketAnnexUuid({
          bucket: BUCKET,
          prefix,
          region: REGION,
          env: { NEMAR_TEST_S3_ENDPOINT: standin.url },
        }),
      );
      expect(fromProcess).toEqual({ uuid: UUID });
      expect(verifySigV4(seen[0] as Seen, "processEnvSecretThatMustNotBeUsed0000001").valid).toBe(
        true,
      );
    } finally {
      restore("AWS_ACCESS_KEY_ID", saved.id);
      restore("AWS_SECRET_ACCESS_KEY", saved.secret);
      restore("AWS_SESSION_TOKEN", saved.token);
    }
  });

  test("no credentials anywhere: it cannot tell, and nothing is sent", async () => {
    const saved = { id: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY };
    Reflect.deleteProperty(process.env, "AWS_ACCESS_KEY_ID");
    Reflect.deleteProperty(process.env, "AWS_SECRET_ACCESS_KEY");
    try {
      seen = [];
      const result = await withoutAws(() =>
        readBucketAnnexUuid({
          bucket: BUCKET,
          prefix: freshPrefix(),
          region: REGION,
          env: { NEMAR_TEST_S3_ENDPOINT: standin.url },
        }),
      );
      expect("error" in result && result.error).toContain("no AWS credentials");
      expect(seen).toHaveLength(0);
    } finally {
      restore("AWS_ACCESS_KEY_ID", saved.id);
      restore("AWS_SECRET_ACCESS_KEY", saved.secret);
    }
  });

  test("AWS_ENDPOINT_URL and AWS_ENDPOINT_URL_S3 are never followed", async () => {
    const prefix = freshPrefix();
    putMarker(prefix, UUID);
    // A port nothing listens on: a read that followed either variable would fail.
    expect(
      await read(prefix, {
        AWS_ENDPOINT_URL: "http://127.0.0.1:9",
        AWS_ENDPOINT_URL_S3: "http://127.0.0.1:9",
      }),
    ).toEqual({
      uuid: UUID,
    });
  });
});

describe("readBucketAnnexUuid says it cannot tell, and never guesses", () => {
  test("a 403 on the listing or on the marker is an error naming the status and S3's code", async () => {
    const prefix = freshPrefix();
    putMarker(prefix, UUID);
    standin.inject("ListObjectsV2", { code: "AccessDenied", status: 403, times: 1 });
    const listing = await read(prefix);
    expect(listing).toEqual({
      error: `listing s3://${BUCKET}/${prefix}/annex-uuid failed: HTTP 403 AccessDenied`,
    });
    standin.inject("GetObject", { code: "AccessDenied", status: 403, times: 1 });
    const reading = await read(prefix);
    expect(reading).toEqual({
      error: `reading s3://${BUCKET}/${prefix}/annex-uuid failed: HTTP 403 AccessDenied`,
    });
    standin.clearFaults();
    expect(await read(prefix)).toEqual({ uuid: UUID });
  });

  test("a 5xx is not retried: one request, and an error", async () => {
    const prefix = freshPrefix();
    standin.inject("ListObjectsV2", { code: "InternalError", status: 500, times: 1 });
    seen = [];
    const result = await read(prefix);
    expect("error" in result && result.error).toContain("HTTP 500 InternalError");
    expect(seen).toHaveLength(1);
    standin.clearFaults();
  });

  test("a listing that is not a bucket listing is unreadable, not absent", async () => {
    const prefix = freshPrefix();
    // A 200 whose body is an error document, not a ListBucketResult.
    standin.inject("ListObjectsV2", { code: "SlowDown", status: 200, times: 1 });
    const result = await read(prefix);
    expect(result).toEqual({
      error: `listing s3://${BUCKET}/${prefix}/annex-uuid was unreadable: the answer is not a bucket listing`,
    });
    standin.clearFaults();
  });

  test("an empty marker, or one larger than a uuid could be, is an error", async () => {
    const empty = freshPrefix();
    putMarker(empty, "\n");
    expect(await read(empty)).toEqual({
      error: `reading s3://${BUCKET}/${empty}/annex-uuid failed: the marker is empty`,
    });
    const large = freshPrefix();
    putMarker(large, "x".repeat(4096));
    expect(await read(large)).toEqual({
      error: `reading s3://${BUCKET}/${large}/annex-uuid failed: the answer is larger than 1024 bytes`,
    });
  });

  test("a bucket that does not answer in time is an error, within the bound", async () => {
    const prefix = freshPrefix();
    standin.stallNext("GET", 5_000, 1);
    const started = performance.now();
    const result = await read(prefix, {}, 200);
    expect(result).toEqual({
      error: `listing s3://${BUCKET}/${prefix}/annex-uuid failed: no answer within 200 ms`,
    });
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test("an endpoint nobody answers on is an error", async () => {
    const result = await read(freshPrefix(), { NEMAR_TEST_S3_ENDPOINT: "http://127.0.0.1:9" });
    expect("error" in result && result.error).toMatch(/^listing s3:\/\/nemar\/.+ failed: /);
  });
});
