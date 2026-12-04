/**
 * The CLI offers one `--<category> <bool>` option per admin alert category the backend declares:
 * the real `nemar admin users email-preferences update --help` output is read against
 * `ADMIN_ALERT_CATEGORIES`, so a category added to the backend without its CLI option (or the
 * reverse) fails here, with no second hand-kept list.
 *
 * The CLI is spawned from source with an environment built from nothing: a PATH to find `bun`,
 * and a fresh home and config directory, so no real key or account is read. `--help` makes no
 * request.
 *
 * MUTATIONS (each fails a test below): delete the `--mesh-alerts` option from
 * `src/commands/admin.ts`; add a category to `ADMIN_ALERT_CATEGORIES` without an option.
 *
 * CI TIER: unit-pure. It spawns the CLI but reaches no backend: `--help` makes no request.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import { ADMIN_ALERT_CATEGORIES } from "../backend/src/services/email";

const CLI_ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const REPO_ROOT = join(import.meta.dir, "..");

let home: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "nemar-alert-options-"));
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

async function help(): Promise<{ stdout: string; exitCode: number }> {
  const proc = spawn({
    cmd: ["bun", "run", CLI_ENTRY, "admin", "users", "email-preferences", "update", "--help"],
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      NEMAR_CONFIG_DIR: home,
      NEMAR_NO_UPDATE_CHECK: "1",
      NO_COLOR: "1",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  return { stdout, exitCode: await proc.exited };
}

describe("email-preferences update --help", () => {
  test("offers one --<category> <bool> option per admin alert category", async () => {
    const r = await help();
    expect(r.exitCode).toBe(0);
    const options = new Set(
      [...r.stdout.matchAll(/^\s+(--[a-z-]+) <bool>/gm)].map((m) => m[1] as string),
    );
    for (const category of ADMIN_ALERT_CATEGORIES) {
      expect(options.has(`--${category.replaceAll("_", "-")}`)).toBe(true);
    }
    expect(options.has("--mesh-alerts")).toBe(true);
  });
});
