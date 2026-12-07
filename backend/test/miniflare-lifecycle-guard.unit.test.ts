/**
 * Every backend test file that starts a Miniflare keeps it through `keepMiniflareForFile`
 * (helpers/miniflare-lifecycle.ts), so a workerd that a timed-out test takes down is replaced for
 * the tests after it (#2434, #2859). A file that still starts its own instance is named in
 * ALLOWLIST with the reason it has not moved yet. The list shrinks as the families move, and an
 * entry whose file no longer starts an unkept instance fails here, so a moved file cannot stay
 * on the list.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const TEST_DIR = import.meta.dir;
const STARTS_MINIFLARE = /new\s+Miniflare\s*\(/;
const IMPORTS_HELPER = /from\s+["'][^"']*miniflare-lifecycle["']/;

/** Files that still start a Miniflare without the helper, with the reason each has not moved. */
const ALLOWLIST: Record<string, string> = {
  "admin-mesh-routes-d1.test.ts": "moved by T2",
  "enrich-mesh-mirror-d1.test.ts": "moved by T2",
  "mesh-alert-d1.test.ts": "moved by T2",
  "mesh-cron-d1.test.ts": "moved by T2",
  "mesh-lookup-d1.test.ts": "moved by T2",
  "mesh-public-route-d1.test.ts": "moved by T2",
  "mesh-sync-d1.test.ts": "moved by T2",
  "mesh-validate-mirror-d1.test.ts": "moved by T2",
  "helpers/neurobagel-harness.ts": "moved by T2",
  "d1-guard.test.ts": "moved by T3",
  "email-send-binding.test.ts": "moved by T3",
  "heartbeat-check-workerd.test.ts": "moved by T3",
  "identifier-screen-d1.test.ts": "moved by T3",
  "identifier-sweep-d1.test.ts": "moved by T3",
  "inbound-mail.test.ts": "moved by T3",
  "license-permission.test.ts": "moved by T3",
  "mail-admin-routes.test.ts": "moved by T3",
  "mail-screening.test.ts": "moved by T3",
  "news-media-routes.test.ts": "moved by T3",
  "oidc-cascade-d1.test.ts": "moved by T3",
  "oidc-jwks-memo-identity.test.ts": "moved by T3",
  "oidc-token-store.test.ts": "moved by T3",
  "private-site-rpc-entry.test.ts": "moved by T3",
  "publication-review-gate-d1.test.ts": "moved by T3",
  "publication-review-inputs.test.ts": "moved by T3",
  "publication-review-mail-d1.test.ts": "moved by T3",
  "quality-admin-route.test.ts": "moved by T3",
  "quality-admin-views.test.ts": "moved by T3",
  "quality-processing-route.test.ts": "moved by T3",
  "quality-route.test.ts": "moved by T3",
  "search-term-frequency-d1.test.ts": "moved by T3",
  "site-binding-identity.test.ts": "moved by T3",
  "test-account-sweep-d1.test.ts": "moved by T3",
  "ticket-retention.test.ts": "moved by T3",
  "tickets-ingest.test.ts": "moved by T3",
  "upstream-backfill-d1.test.ts": "moved by T3",
  "upstream-repull-admin-reads-d1.test.ts": "moved by T3",
  "upstream-repull-merge-sent-d1.test.ts": "moved by T3",
  "upstream-repull-scheduler-d1.test.ts": "moved by T3",
  "upstream-repull-weekly-d1.test.ts": "moved by T3",
  "upstream-status-d1.test.ts": "moved by T3",
};

/** Every TypeScript file under backend/test, relative to it. */
function sourceFiles(): string[] {
  return readdirSync(TEST_DIR, { recursive: true })
    .filter((file) => file.endsWith(".ts"))
    .sort();
}

/** True when the file starts a Miniflare and does not import the helper that keeps it. */
function startsUnkeptMiniflare(file: string): boolean {
  const source = readFileSync(join(TEST_DIR, file), "utf8");
  return STARTS_MINIFLARE.test(source) && !IMPORTS_HELPER.test(source);
}

describe("Miniflare instances are kept by the lifecycle helper", () => {
  test("the scan reads the test tree, including the helper's own test", () => {
    expect(sourceFiles()).toContain("miniflare-lifecycle.test.ts");
  });

  test("every test file that starts a Miniflare imports the helper or is on the allowlist", () => {
    const unguarded = sourceFiles().filter(
      (file) => startsUnkeptMiniflare(file) && !Object.hasOwn(ALLOWLIST, file),
    );
    expect(unguarded).toEqual([]);
  });

  test("every allowlisted file still starts an unkept Miniflare, so the list shrinks as files move", () => {
    const stale = Object.keys(ALLOWLIST).filter(
      (file) => !existsSync(join(TEST_DIR, file)) || !startsUnkeptMiniflare(file),
    );
    expect(stale).toEqual([]);
  });
});
