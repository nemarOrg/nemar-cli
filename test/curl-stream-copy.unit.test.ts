/**
 * Direct tests of curlStreamCopy's copy-integrity gates (#967 code-review
 * follow-up on the initial fix). Uses a real local Bun.serve() HTTP server
 * as the "OpenNeuro" source -- not a mock -- so the download + size
 * verification runs against genuine bytes over a genuine HTTP request via
 * the real `curl` binary. The final `aws s3 cp` upload step is stubbed at
 * the process-PATH boundary: a real executable script stands in for `aws`
 * (same PATH-substitution technique test/upload-steps.unit.test.ts uses for
 * missing/present tools), so the test needs neither AWS credentials nor a
 * real bucket, and we can assert the upload only fires on the pass paths.
 * No live backend, no network beyond loopback -- pure tier.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UPSTREAM_REFUSAL_PHRASE, isUpstreamObjectRefusal } from "../shared/upstream-refusal";
import { OPENNEURO_UPSTREAM_MARKER, formatCopyFailureMessage } from "../src/lib/import-openneuro";
import { batchServerSideCopy, curlStreamCopy } from "../src/lib/s3-server-copy";

const REGION = "us-east-2";

let requestCount = 0;
let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
const bodies: Record<string, string> = {
  full: "x".repeat(1000), // pairs with the -s1000-- keys below
  short: "x".repeat(10), // shorter than a -s1000-- declared size
  empty: "",
};

let binDir: string;
let awsLogFile: string;
let previousPath: string | undefined;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      requestCount++;
      const path = new URL(req.url).pathname.slice(1);
      if (path === "forbidden") return new Response("Access Denied", { status: 403 });
      if (path === "unavailable") return new Response("Slow Down", { status: 503 });
      const body = bodies[path];
      if (body === undefined) return new Response("not found", { status: 404 });
      return new Response(body);
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;

  // A real `aws` stand-in: logs its argv and exits 0 (or simulates an
  // AccessDenied failure when the destination URI contains `deny-dest` or the
  // source URI contains `deny-src`, and a HeadObject 500 when the source URI
  // contains `err-src`). Prepended onto PATH so `curl` resolves to the real
  // system binary.
  binDir = mkdtempSync(join(tmpdir(), "nemar-fake-aws-"));
  awsLogFile = join(binDir, "aws-invocations.log");
  writeFileSync(awsLogFile, "");
  writeFileSync(
    join(binDir, "aws"),
    [
      "#!/bin/sh",
      `echo "$@" >> ${JSON.stringify(awsLogFile)}`,
      'case "$*" in',
      '  *deny-src*) echo "fatal error: An error occurred (403) when calling the HeadObject operation: Forbidden" >&2; exit 1 ;;',
      '  *err-src*) echo "fatal error: An error occurred (500) when calling the HeadObject operation: Internal Server Error" >&2; exit 1 ;;',
      '  *deny-dest*) echo "upload failed: An error occurred (AccessDenied) when calling the PutObject operation: Access Denied" >&2; exit 1 ;;',
      "esac",
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(binDir, "aws"), 0o755);
  previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath ?? ""}`;
});

afterAll(() => {
  server.stop(true);
  // Guarded restore (#1175): assigning `undefined` to a process.env key
  // coerces to the literal string "undefined" instead of deleting it, which
  // would poison PATH for every test running later in the same `bun test`
  // process (test/ + backend/test/ share one process at the root).
  if (previousPath === undefined) delete process.env.PATH;
  else process.env.PATH = previousPath;
  rmSync(binDir, { recursive: true, force: true });
});

beforeEach(() => {
  requestCount = 0;
  writeFileSync(awsLogFile, "");
});

function awsInvocations(): string[] {
  return readFileSync(awsLogFile, "utf-8").split("\n").filter(Boolean);
}

describe("curlStreamCopy", () => {
  test("correct-size download uploads and reports success", async () => {
    const destUri = "s3://nemar/on1/objects/SHA256E-s1000--ok.edf";
    const result = await curlStreamCopy(`${baseUrl}/full`, destUri, REGION);
    expect(result.success).toBe(true);
    expect(requestCount).toBe(1);
    const invocations = awsInvocations();
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toContain(destUri);
  });

  test("truncated/mismatched body is rejected and never uploaded", async () => {
    const destUri = "s3://nemar/on1/objects/SHA256E-s1000--truncated.edf";
    const result = await curlStreamCopy(`${baseUrl}/short`, destUri, REGION);
    expect(result.success).toBe(false);
    expect(result.error).toContain("1000");
    expect(awsInvocations()).toHaveLength(0);
  });

  test("empty body with a positive declared size is rejected and never uploaded", async () => {
    const destUri = "s3://nemar/on1/objects/SHA256E-s1000--empty.edf";
    const result = await curlStreamCopy(`${baseUrl}/empty`, destUri, REGION);
    expect(result.success).toBe(false);
    expect(result.error).toContain("empty");
    expect(awsInvocations()).toHaveLength(0);
  });

  test("a genuinely 0-byte declared key accepts an empty body (review fix #1)", async () => {
    const destUri = "s3://nemar/on1/objects/SHA256E-s0--reallyempty.edf";
    const result = await curlStreamCopy(`${baseUrl}/empty`, destUri, REGION);
    expect(result.success).toBe(true);
    const invocations = awsInvocations();
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toContain(destUri);
  });

  test("an oversize declared size is rejected by the buffer guard without fetching", async () => {
    // 6GB declared, past MAX_FALLBACK_BUFFER_BYTES (5GB) -- must fail before
    // curl ever runs (review fix #2b: disk-exhaustion guard).
    const destUri = "s3://nemar/on1/objects/SHA256E-s6000000000--huge.edf";
    const result = await curlStreamCopy(`${baseUrl}/full`, destUri, REGION);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exceeds|limit/i);
    expect(result.upstreamDenied).toBeUndefined();
    expect(requestCount).toBe(0); // never hit the source
    expect(awsInvocations()).toHaveLength(0); // never attempted the upload
  });

  test("HTTP 403 on the unauthenticated upstream URL sets upstreamDenied and reports 403", async () => {
    const destUri = "s3://nemar/on1/objects/SHA256E-s1000--denied.snirf";
    const result = await curlStreamCopy(`${baseUrl}/forbidden`, destUri, REGION);
    expect(result.success).toBe(false);
    expect(result.upstreamDenied).toBe(true);
    expect(result.error).toContain("403");
    expect(awsInvocations()).toHaveLength(0);
  });

  test("HTTP 404 on the upstream URL does NOT set upstreamDenied", async () => {
    const destUri = "s3://nemar/on1/objects/SHA256E-s1000--missing.snirf";
    const result = await curlStreamCopy(`${baseUrl}/missing`, destUri, REGION);
    expect(result.success).toBe(false);
    expect(result.upstreamDenied).toBeUndefined();
    expect(result.error).toContain("404");
  });

  test("NEMAR destination AccessDenied after a 200 upstream download does NOT set upstreamDenied", async () => {
    // Broken NEMAR IAM credentials must not be misclassified as an OpenNeuro 403.
    const destUri = "s3://nemar/deny-dest/objects/SHA256E-s1000--ok.snirf";
    const result = await curlStreamCopy(`${baseUrl}/full`, destUri, REGION);
    expect(result.success).toBe(false);
    expect(result.upstreamDenied).toBeUndefined();
    expect(result.error).toContain("AccessDenied");
    expect(awsInvocations()).toHaveLength(1);
  });

  test("batchServerSideCopy propagates upstreamDenied and copyShard formats the upstream marker", async () => {
    const result = await batchServerSideCopy(
      [
        {
          key: "SHA256E-s1000--denied.snirf",
          source: { bucket: "openneuro.org", key: "deny-src/sub-01_nirs.snirf" },
          httpUrl: `${baseUrl}/forbidden`,
          destUri: "s3://nemar/on1/objects/SHA256E-s1000--denied.snirf",
        },
      ],
      REGION,
      1,
    );
    expect(result.copied).toBe(0);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].upstreamDenied).toBe(true);
    expect(result.failed[0].error).toContain("403");

    const line = formatCopyFailureMessage("copy 0/8", result.failed, 1);
    expect(line).toStartWith(OPENNEURO_UPSTREAM_MARKER);
    // The wording changed with ADR 0158's amendment of 2026-12-05: the line carries the one
    // refusal phrase the retry lanes read, in place of "1 returned HTTP 403 from OpenNeuro".
    expect(line).toBe(
      `${OPENNEURO_UPSTREAM_MARKER} [copy 0/8] 1 of 1 files failed (${UPSTREAM_REFUSAL_PHRASE}: an anonymous read of each returned HTTP 403, or 404 after a signed 403)`,
    );

    const nonDenied = formatCopyFailureMessage("copy 0/8", [{ upstreamDenied: undefined }], 1);
    expect(nonDenied).toBe("[copy 0/8] 1 of 1 files failed");
  });

  test("one upstream 403 among destination AccessDenied failures gives no upstream marker", async () => {
    // Our own IAM fault must not be classified, mailed and parked as OpenNeuro's: the marker is
    // all or nothing over the failed objects of a shard.
    const destDenied = (name: string) => ({
      key: `SHA256E-s1000--${name}.snirf`,
      source: { bucket: "openneuro.org", key: `ds1/${name}.snirf` },
      httpUrl: `${baseUrl}/full`,
      destUri: `s3://nemar/deny-dest/objects/SHA256E-s1000--${name}.snirf`,
    });
    const result = await batchServerSideCopy(
      [
        {
          key: "SHA256E-s1000--denied.snirf",
          source: { bucket: "openneuro.org", key: "deny-src/sub-01_nirs.snirf" },
          httpUrl: `${baseUrl}/forbidden`,
          destUri: "s3://nemar/on1/objects/SHA256E-s1000--denied.snirf",
        },
        destDenied("a"),
        destDenied("b"),
      ],
      REGION,
      3,
    );
    expect(result.copied).toBe(0);
    expect(result.failed.map((f) => f.upstreamDenied === true)).toEqual([true, false, false]);
    expect(result.failed[1].error).toContain("AccessDenied");

    const line = formatCopyFailureMessage("copy 0/8", result.failed, 3);
    expect(line).not.toContain(OPENNEURO_UPSTREAM_MARKER);
    expect(line).toStartWith("[copy 0/8] 3 of 3 files failed (1 of them refused by OpenNeuro");

    // The same shard with only its refused object failing does get the marker.
    expect(formatCopyFailureMessage("copy 0/8", result.failed.slice(0, 1), 3)).toStartWith(
      `${OPENNEURO_UPSTREAM_MARKER} [copy 0/8] 1 of 3 files failed`,
    );
  });
});

// Which upstream answers are a refusal (ADR 0158, amendment of 2026-12-05). The CLI decides per
// object from the two reads it made (`upstreamDenied`); the Worker decides from the error text the
// CLI wrote (`isUpstreamObjectRefusal`, the function the Worker runs). Both must give one answer for
// one object, so each case below asserts both on the output of the real `curl`.
describe("an upstream refusal is a 403 or a 404 behind a signed 403, never a 5xx", () => {
  const SIGNED_403 =
    "server-side failed (fatal error: An error occurred (403) when calling the HeadObject operation: Forbidden)";
  const copyOne = async (sourceKey: string | null, path: string) => {
    const key = "SHA256E-s1000--object.snirf";
    const result = await batchServerSideCopy(
      [
        {
          key,
          source: sourceKey === null ? null : { bucket: "openneuro.org", key: sourceKey },
          httpUrl: path.startsWith("http") ? path : `${baseUrl}/${path}`,
          destUri: `s3://nemar/on1/objects/${key}`,
        },
      ],
      REGION,
      1,
      undefined,
      1,
    );
    expect(result.copied).toBe(0);
    expect(result.failed).toHaveLength(1);
    const [failure] = result.failed;
    const shardLine = formatCopyFailureMessage("copy 0/8", result.failed, 1);
    // What the workflow's copy reporter posts for a shard WITHOUT the marker: the failure line
    // and the object lines after it, on one line.
    const objectText = `[copy 0/8] 1 of 1 files failed ${key}: ${failure.error}`;
    return {
      error: failure.error,
      denied: failure.upstreamDenied === true,
      marked: shardLine.startsWith(OPENNEURO_UPSTREAM_MARKER),
      textRule: isUpstreamObjectRefusal(objectText),
    };
  };

  test("signed 403, then an anonymous 403: a refusal on both sides", async () => {
    expect(await copyOne("deny-src/a.snirf", "forbidden")).toEqual({
      error: `${SIGNED_403}; fallback failed (curl: (22) The requested URL returned error: 403)`,
      denied: true,
      marked: true,
      textRule: true,
    });
  });

  test("signed 403, then an anonymous 404: a refusal on both sides", async () => {
    expect(await copyOne("deny-src/a.snirf", "missing")).toEqual({
      error: `${SIGNED_403}; fallback failed (curl: (22) The requested URL returned error: 404)`,
      denied: true,
      marked: true,
      textRule: true,
    });
  });

  test("signed 403, then an anonymous 503: not a refusal, no marker, the ordinary retry path", async () => {
    expect(await copyOne("deny-src/a.snirf", "unavailable")).toEqual({
      error: `${SIGNED_403}; fallback failed (curl: (22) The requested URL returned error: 503)`,
      denied: false,
      marked: false,
      textRule: false,
    });
  });

  test("signed 403, then no HTTP answer at all (connection refused): not a refusal", async () => {
    // A port nothing listens on: the server is started and stopped to get one.
    const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
    const url = `http://127.0.0.1:${closed.port}/object`;
    closed.stop(true);
    const outcome = await copyOne("deny-src/a.snirf", url);
    expect(outcome.error).toStartWith(`${SIGNED_403}; fallback failed (curl: (7) `);
    expect(outcome).toMatchObject({ denied: false, marked: false, textRule: false });
  });

  test("an anonymous 404 that does NOT follow a signed 403 is not a refusal", async () => {
    // The signed read failed for another reason (a 500), or there was no S3 source to sign for.
    const afterSigned500 = await copyOne("err-src/a.snirf", "missing");
    expect(afterSigned500.error).toContain("(500) when calling the HeadObject operation");
    expect(afterSigned500).toMatchObject({ denied: false, marked: false, textRule: false });
    const noSource = await copyOne(null, "missing");
    expect(noSource.error).toStartWith("server-side failed (no S3 source); fallback failed (");
    expect(noSource).toMatchObject({ denied: false, marked: false, textRule: false });
  });

  test("curlStreamCopy reports the anonymous status, and none when there was no HTTP answer", async () => {
    const dest = "s3://nemar/on1/objects/SHA256E-s1000--status.snirf";
    expect((await curlStreamCopy(`${baseUrl}/forbidden`, dest, REGION)).upstreamStatus).toBe(403);
    expect((await curlStreamCopy(`${baseUrl}/missing`, dest, REGION)).upstreamStatus).toBe(404);
    const unavailable = await curlStreamCopy(`${baseUrl}/unavailable`, dest, REGION);
    expect(unavailable.upstreamStatus).toBe(503);
    expect(unavailable.upstreamDenied).toBeUndefined();
    expect(unavailable.error).toContain("503");
    const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
    const url = `http://127.0.0.1:${closed.port}/object`;
    closed.stop(true);
    const refusedConnection = await curlStreamCopy(url, dest, REGION);
    expect(refusedConnection.success).toBe(false);
    expect(refusedConnection.upstreamStatus).toBeUndefined();
    expect(refusedConnection.upstreamDenied).toBeUndefined();
  });
});
