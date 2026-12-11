import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initOrEnableSpecialRemote } from "../src/lib/git-annex/s3-remote.js";

const REPO_ROOT = join(import.meta.dir, "..");
const tempDirs: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("upload resume and attestation (#3062, #3061)", () => {
  test("nemar dataset attestation updates upstream_source via PUT /datasets/:id/attestation (#3061)", async () => {
    let receivedPath = "";
    let receivedMethod = "";
    let receivedBody: Record<string, unknown> | null = null;

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "PUT" && url.pathname === "/datasets/nm001189/attestation") {
          receivedPath = url.pathname;
          receivedMethod = req.method;
          receivedBody = (await req.json()) as Record<string, unknown>;
          return Response.json({ recorded: true });
        }
        return Response.json({});
      },
    });
    servers.push(server);

    const cfgDir = makeTempDir("nemar-attest-cfg-");
    writeFileSync(
      join(cfgDir, "config.json"),
      JSON.stringify({
        apiKey: "nm_test_local_key",
        activeAccount: "test",
        accounts: {
          test: {
            apiKey: "nm_test_local_key",
            apiUrl: `http://127.0.0.1:${server.port}`,
            username: "test",
          },
        },
      }),
    );

    const proc = Bun.spawn(
      [
        process.execPath,
        "run",
        join(REPO_ROOT, "src/index.ts"),
        "dataset",
        "attestation",
        "nm001189",
        "--deposit-type",
        "redistribution",
        "--key-status",
        "destroyed",
        "--confirm-deidentified",
        "--affirm-no-duplicate",
        "--upstream-source",
        "10.5281/zenodo.11048929",
        "--json",
      ],
      {
        cwd: REPO_ROOT,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: cfgDir,
          NEMAR_CONFIG_DIR: cfgDir,
          NEMAR_API_KEY: "nm_test_local_key",
          NEMAR_API_URL: `http://127.0.0.1:${server.port}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    expect(exitCode, stderr).toBe(0);
    expect(receivedMethod).toBe("PUT");
    expect(receivedPath).toBe("/datasets/nm001189/attestation");
    expect(receivedBody).toEqual({
      attestation: {
        deposit_type: "redistribution",
        key_status: "destroyed",
        deidentified: true,
        no_duplicate: true,
        upstream_source: "10.5281/zenodo.11048929",
      },
    });
    const parsed = JSON.parse(stdout) as { dataset_id: string; recorded: boolean };
    expect(parsed.dataset_id).toBe("nm001189");
    expect(parsed.recorded).toBe(true);
  }, 30_000);

  test("initOrEnableSpecialRemote retries with sameuuid=yes on annex-uuid conflict (#3062)", async () => {
    const workDir = makeTempDir("nemar-s3-init-");
    const binDir = makeTempDir("nemar-s3-bin-");
    const logFile = join(workDir, "git-calls.log");

    // Shim `git` to simulate `annex info` (not found) and `annex initremote`
    // failing with the S3 annex-uuid conflict unless `sameuuid=yes` is passed.
    const gitShim = join(binDir, "git");
    writeFileSync(
      gitShim,
      `#!/bin/sh
echo "$*" >> "${logFile}"
if [ "$1" = "annex" ] && [ "$2" = "info" ]; then
  exit 1
fi
if [ "$1" = "annex" ] && [ "$2" = "initremote" ]; then
  case "$*" in
    *sameuuid=yes*) exit 0 ;;
    *)
      echo "git-annex: The bucket already exists, and its annex-uuid file indicates it is used by a different special remote." >&2
      exit 1
      ;;
  esac
fi
exit 0
`,
    );
    chmodSync(gitShim, 0o755);

    const res = await initOrEnableSpecialRemote(
      workDir,
      "nemar-s3",
      ["type=S3", "bucket=nemar", "fileprefix=nm001419/objects/"],
      { PATH: `${binDir}:${process.env.PATH ?? ""}` },
    );

    expect(res.success).toBe(true);
    const calls = await Bun.file(logFile).text();
    expect(calls).toContain("annex initremote nemar-s3 type=S3 bucket=nemar fileprefix=nm001419/objects/ sameuuid=yes");
  });
});
