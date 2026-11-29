/**
 * The central metadata-quality workflow (`.github/dataset-workflows/run-metadata-quality.yml`; ADR 0146,
 * epic #2524 phase 1a.2): the properties its security rests on, pinned so a later "simplification"
 * cannot remove one without a test saying which, and its shell steps run for real.
 *
 * The workflow is authored here and deployed by copying it whole into `nemarDatasets/.github`, which is
 * the owner's step after the release that ships `scripts/ci/metadata-quality.ts` to `main`. The check at
 * the bottom compares the two byte for byte, and SKIPS VISIBLY while there is no deployed copy.
 *
 * Run for real: the validate step, the claim against a loopback Worker, the reporter, the post step, and
 * the fetch step against a served repository built from every checker fixture (with the URL rewritten
 * to the local repository), after which the runner's own reader holds that the blobs the step fetched
 * cover every text the checker asks for, so no step after the tool checkout needs the credential.
 *
 * CI TIER: process. It spawns bash, git and perl.
 */

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import webhooks from "../backend/src/routes/webhooks";
import {
  METADATA_QUALITY_REPORT_DEADLINE_MINUTES,
  METADATA_QUALITY_RESULT_DEADLINE_MINUTES,
} from "../backend/src/services/metadata-quality-dispatch";
import { collectInput } from "../scripts/ci/metadata-quality-git";
import { RECORDING_DATATYPES } from "../shared/bids/recordings";
import {
  METADATA_QUALITY_CLAIM_PATH,
  METADATA_QUALITY_EVENT,
  METADATA_QUALITY_ORIGINS,
  METADATA_QUALITY_REPORT_ERRORS,
  METADATA_QUALITY_RESULT_PATH,
  parseQualityReport,
} from "../shared/contract/quality-records";
import { requiredTexts } from "../shared/metadata-quality";
import { README_CANDIDATES } from "../shared/readme-candidates";
import { deployedWorkflow } from "./helpers/deployed-dataset-workflows";
import {
  FIXTURE_CLOCK,
  FIXTURE_ROOT,
  fixtureCases,
  fixtureFiles,
} from "./helpers/metadata-quality-fixture";

const REPO_ROOT = join(import.meta.dir, "..");
const LOCAL = join(REPO_ROOT, ".github", "dataset-workflows", "run-metadata-quality.yml");
const SRC = readFileSync(LOCAL, "utf8");

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  id?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
  "timeout-minutes"?: number;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: {
    check: {
      permissions: Record<string, string>;
      env: Record<string, string>;
      "timeout-minutes": number;
      steps: Step[];
    };
  };
}

const wf = parse(SRC) as Workflow;
const job = wf.jobs.check;
const step = (name: string): Step => {
  const s = job.steps.find((x) => x.name === name);
  if (!s) throw new Error(`no step named "${name}"`);
  return s;
};

const MASK = "Mask the callback token";
const VALIDATE = "Validate the dispatch";
const CLAIM = "Claim the run";
const MINT = "Mint a read-only token for the dataset repository";
const FETCH = "Fetch the dataset as git data";
const INDEX = "Download the reader index";
const CHECKOUT = "Check out the checker";
const BUN = "Set up Bun";
const INSTALL = "Install the checker's dependencies";
const CHECK = "Check the metadata";
const LAYOUT = "Lay out the dataset's working tree";
const DENO = "Set up Deno";
const PRUNE = "Remove the tree's symlinks";
const FETCH_VALIDATOR = "Fetch the BIDS validator";
const VALIDATOR = "Run the BIDS validator";
const COLLECT = "Collect the annex pointer files";
const REDUCE = "Reduce the validator output";
const VALIDATOR_STAGE = [LAYOUT, PRUNE, DENO, FETCH_VALIDATOR, VALIDATOR, COLLECT, REDUCE];
const POST = "Post the report";
const FAILED = "Report that the job failed";
const TOKEN_EXPR = "${{ github.event.client_payload.callback_token }}";

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

describe("what triggers it", () => {
  test("only a repository_dispatch of the event the Worker sends", () => {
    expect(Object.keys(wf.on)).toEqual(["repository_dispatch"]);
    expect(wf.on.repository_dispatch).toEqual({ types: [METADATA_QUALITY_EVENT] });
    const dispatch = readFileSync(
      join(REPO_ROOT, "backend/src/services/github/dispatch.ts"),
      "utf8",
    );
    expect(dispatch).toContain("event_type: METADATA_QUALITY_EVENT");
  });

  test("the routes it posts to are the ones the Worker registers", () => {
    const registered = webhooks.routes.map((r) => `${r.method} /webhooks${r.path}`);
    for (const path of [METADATA_QUALITY_CLAIM_PATH, METADATA_QUALITY_RESULT_PATH]) {
      expect(SRC).toContain(`"$ORIGIN${path}"`);
      expect(registered).toContain(`POST ${path}`);
    }
  });

  test("each workflow execution has its own concurrency group", () => {
    expect(wf.concurrency).toEqual({
      group: "metadata-quality-${{ github.run_id }}-${{ github.run_attempt }}",
      "cancel-in-progress": false,
    });
  });
});

describe("what it is allowed to hold", () => {
  test("no permissions by default; the job reads contents and has no OIDC token", () => {
    expect(wf.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: "read" });
    expect(SRC).not.toMatch(/id-token:\s*write/);
  });

  test("the App token is read-only, for one repository, with contents only", () => {
    const mint = step(MINT);
    expect(mint.uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}$/);
    const perms = Object.keys(mint.with ?? {}).filter((k) => k.startsWith("permission-"));
    expect(perms).toEqual(["permission-contents"]);
    expect(mint.with?.["permission-contents"]).toBe("read");
    expect(mint.with?.repositories).toBe("${{ env.DATASET_ID }}");
    expect(mint.with?.owner).toBe("nemarDatasets");
  });

  test("the App's private key is used by the mint step and by no other", () => {
    const users = job.steps.filter((s) => JSON.stringify(s).includes("NEMAR_APP_PRIVATE_KEY"));
    expect(users.map((s) => s.name)).toEqual([MINT]);
  });

  test("the dataset token reaches the fetch step only; the check step has no token at all", () => {
    const holders = job.steps.filter((s) => JSON.stringify(s).includes("steps.app-token.outputs"));
    expect(holders.map((s) => s.name)).toEqual([FETCH]);
    expect(step(FETCH).env).toEqual({ GH_TOKEN: "${{ steps.app-token.outputs.token }}" });
    expect(step(CHECK).env).toBeUndefined();
    expect(step(CHECK).run).toContain("bun run scripts/ci/metadata-quality.ts");
  });

  test("nothing in the file writes to GitHub", () => {
    expect(SRC).not.toMatch(/\bgh (pr|issue|api -X|release)\b|git push|permission-(?!contents)/);
  });
});

describe("the callback token is a secret in a public log", () => {
  test("it is not at workflow or job level", () => {
    expect(JSON.stringify(job.env)).not.toContain("callback_token");
  });

  test("the first step registers it as a secret, with no env of its own", () => {
    const first = job.steps[0];
    expect(first?.name).toBe(MASK);
    expect(first?.env).toBeUndefined();
    expect(String(first?.with?.script)).toContain("core.setSecret(token)");
  });

  test("it is read from the payload by exactly the steps that post to the Worker", () => {
    const holders = job.steps.filter((s) => JSON.stringify(s.env ?? {}).includes("callback_token"));
    expect(holders.map((s) => s.name)).toEqual([VALIDATE, CLAIM, POST, FAILED]);
    for (const s of holders) expect(s.env?.METADATA_QUALITY_CALLBACK_TOKEN).toBe(TOKEN_EXPR);
  });

  test("payload fields reach the shell only through env, never inline in a run block", () => {
    for (const s of job.steps) {
      expect(s.run ?? "", s.name).not.toContain("github.event");
      expect(s.run ?? "", s.name).not.toContain("${{");
    }
  });

  test("nothing echoes a token or the claim's answer into the log", () => {
    for (const s of job.steps) {
      for (const line of (s.run ?? "").split("\n")) {
        if (!/^\s*echo\b/.test(line) || line.includes("::add-mask::")) continue;
        expect(line, s.name).not.toMatch(/TOKEN|GH_TOKEN|\$auth|\$url|claim\.json/);
      }
    }
  });
});

describe("the order: claim first, the credential spent before tool code runs", () => {
  const names = job.steps.map((s) => s.name);

  test("the steps are in this order", () => {
    expect(names).toEqual([
      MASK,
      VALIDATE,
      CLAIM,
      MINT,
      FETCH,
      INDEX,
      CHECKOUT,
      BUN,
      INSTALL,
      CHECK,
      ...VALIDATOR_STAGE,
      POST,
      FAILED,
    ]);
  });

  test("every step after the claim runs only when the run was claimed", () => {
    for (const s of job.steps.slice(names.indexOf(MINT))) {
      expect(s.if ?? "", s.name).toContain("steps.claim.outputs.claimed == 'true'");
    }
    expect(step(FAILED).if).toBe(
      "(failure() || cancelled()) && steps.claim.outputs.claimed == 'true'",
    );
  });

  test("the fetch step reads GH_TOKEN into the header and an unexported variable, then unsets it before any other command", () => {
    const lines = (step(FETCH).run ?? "").split("\n").map((l) => l.trim());
    const read = lines.findIndex((l) => l.includes('"$GH_TOKEN"'));
    const unset = lines.indexOf("unset GH_TOKEN");
    expect(lines[read]).toContain("env -u GH_TOKEN base64");
    expect(lines[read + 1]).toBe('bearer="$GH_TOKEN"');
    expect(unset).toBe(read + 3);
    expect(lines.slice(unset + 1).join("\n")).not.toContain("GH_TOKEN");
    expect(lines.findIndex((l) => l.startsWith("git "))).toBeGreaterThan(unset);
  });

  test("the run counts as claimed on HTTP 200 only", () => {
    const run = step(CLAIM).run ?? "";
    expect(run).toMatch(/200\)\n\s+echo "claimed=true"/);
    expect(run).toMatch(/401\|409\)\n\s+echo "claimed=false"/);
  });

  test("the checker comes from nemar-cli main, never a payload ref, and installs no script", () => {
    expect(step(CHECKOUT).with).toEqual({
      repository: "nemarOrg/nemar-cli",
      ref: "main",
      path: "tool",
      "persist-credentials": false,
    });
    expect(step(INSTALL).run).toBe("bun install --frozen-lockfile --ignore-scripts");
    expect(step(CHECK)["working-directory"]).toBe("tool");
  });
});

describe("every action is pinned to a full commit, with its version in a comment", () => {
  const lines = SRC.split("\n").filter((l) => /^\s+uses:/.test(l));

  test("each is owner/name@<40 hex> # vX", () => {
    expect(lines.length).toBe(5);
    for (const l of lines) expect(l).toMatch(/uses: [\w-]+\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  test("four are the ones the publication review already pins, at the same commits; the fifth is Deno", () => {
    const review = readFileSync(
      join(REPO_ROOT, ".github", "dataset-workflows", "run-publication-review.yml"),
      "utf8",
    );
    const others = lines.filter((l) => !l.includes("denoland/setup-deno@"));
    expect(others.length).toBe(4);
    for (const l of others) expect(review).toContain(l.trim());
  });
});

describe("the validator stage (phase 1a.3)", () => {
  test("the validator version comes from the tool checkout's pin, never the payload", () => {
    const fetchRun = step(FETCH_VALIDATOR).run ?? "";
    expect(fetchRun).toContain("tool/validator-version.json");
    expect(fetchRun).toContain('"jsr:@bids/validator@${version}"');
    expect(step(VALIDATOR).run).toContain('"jsr:@bids/validator@${version}"');
    for (const name of [FETCH_VALIDATOR, VALIDATOR]) {
      expect(JSON.stringify(step(name))).not.toContain("client_payload");
      expect(step(name).run).not.toContain("VALIDATOR_VERSION");
    }
  });

  test("warnings are counted: no --ignoreWarnings anywhere; --json and every row", () => {
    for (const s of job.steps) expect(s.run ?? "", s.name).not.toContain("--ignoreWarnings");
    expect(step(VALIDATOR).run).toContain('"$tree" --json --max-rows -1');
  });

  test("Deno treats the tree as data: no config, lockfile, package.json or node_modules, cached modules only, least permissions", () => {
    const run = step(VALIDATOR).run ?? "";
    for (const flag of [
      "--cached-only",
      "--no-config",
      "--no-lock",
      "--node-modules-dir=none",
      "--no-prompt",
      '--allow-read="$tree"',
      "--allow-net=s3.amazonaws.com",
      "--allow-env=",
      "DENO_NO_PACKAGE_JSON=1",
      "env -i",
      'cd "$RUNNER_TEMP/deno-home"',
      'DENO_DIR="$RUNNER_TEMP/deno-dir"',
    ]) {
      expect(run, flag).toContain(flag);
    }
    for (const broad of [
      " -A ",
      "--allow-all",
      "--allow-write",
      "--allow-run",
      "--allow-ffi",
      "--allow-sys",
    ]) {
      expect(run, broad).not.toContain(broad);
    }
    // --allow-env names variables; a bare --allow-env would grant them all.
    expect(run).not.toMatch(/--allow-env(\s|$)/);
    expect(run).not.toMatch(/--allow-net(\s|=\s|$)/);
    const fetchRun = step(FETCH_VALIDATOR).run ?? "";
    for (const flag of ["--no-config", "--no-lock", "env -i", 'cd "$RUNNER_TEMP/deno-home"']) {
      expect(fetchRun, flag).toContain(flag);
    }
  });

  test("Deno is pinned by commit, at an exact version", () => {
    expect(step(DENO).uses).toMatch(/^denoland\/setup-deno@[0-9a-f]{40}$/);
    expect(String(step(DENO).with?.["deno-version"])).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("no step of the stage holds a token, and the validator is limited to 12 minutes", () => {
    for (const name of VALIDATOR_STAGE) {
      const s = step(name);
      expect(s.env, name).toBeUndefined();
      expect(JSON.stringify(s), name).not.toMatch(/token|secrets\.|GH_TOKEN/i);
    }
    expect(step(VALIDATOR)["timeout-minutes"]).toBe(12);
  });

  test("no step of the stage can fail the run; each runs only when the run was claimed", () => {
    for (const name of VALIDATOR_STAGE) {
      expect((step(name) as { "continue-on-error"?: boolean })["continue-on-error"], name).toBe(
        true,
      );
      expect(step(name).if, name).toBe("steps.claim.outputs.claimed == 'true'");
    }
  });

  test("the reducer runs from the tool checkout over the files the earlier steps write", () => {
    expect(step(REDUCE)["working-directory"]).toBe("tool");
    const run = step(REDUCE).run ?? "";
    expect(run).toContain("bun run scripts/ci/conformance.ts");
    for (const f of ["report.json", "validation.json", "annex-files", "annex-unresolved"]) {
      expect(run).toContain(`"$RUNNER_TEMP/${f}"`);
    }
    expect(step(VALIDATOR).run).toContain('> "$RUNNER_TEMP/validation.json"');
  });
});

describe("it ends before the Worker gives up on it", () => {
  test("the job's timeout is under the report deadline, with the posting tries' margin", () => {
    expect(job["timeout-minutes"]).toBe(65);
    expect(job["timeout-minutes"] + 15).toBeLessThanOrEqual(
      METADATA_QUALITY_REPORT_DEADLINE_MINUTES,
    );
    expect(job["timeout-minutes"] + 15).toBeLessThanOrEqual(
      METADATA_QUALITY_RESULT_DEADLINE_MINUTES,
    );
  });

  test("every step has a limit, and their sum is under the job's, so the report is always posted", () => {
    let sum = 0;
    for (const s of job.steps) {
      const limit = s["timeout-minutes"];
      expect(typeof limit, s.name).toBe("number");
      sum += limit as number;
    }
    expect(sum).toBeLessThan(job["timeout-minutes"]);
  });
});

describe("the dispatch payload is untrusted", () => {
  test("the origin table is the contract's", () => {
    const run = step(VALIDATE).run ?? "";
    const table = Object.fromEntries(
      [...run.matchAll(/^\s+(\w+)\) origin="([^"]+)" ;;$/gm)].map((m) => [m[1], m[2]]),
    );
    expect(table).toEqual(METADATA_QUALITY_ORIGINS);
  });

  test("the words it reports are words a job may post", () => {
    const words = [
      ...[...SRC.matchAll(/report-error\.sh"? (\w+)/g)].map((m) => m[1]),
      ...[...SRC.matchAll(/\bfail (\w+)/g)].map((m) => m[1]),
      ...[...SRC.matchAll(/\bword=(\w+)/g)].map((m) => m[1]),
    ];
    expect(words.length).toBeGreaterThan(3);
    for (const w of words) {
      expect(METADATA_QUALITY_REPORT_ERRORS as readonly string[]).toContain(w as string);
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// The shell steps, run for real
// ---------------------------------------------------------------------------------------------------

describe("the fetch step's selection is the checker's file kinds", () => {
  const run = step(FETCH).run ?? "";
  /** The alternatives of the group that ends right before `suffix` in the selection's pattern. */
  const alternatives = (suffix: string): string[] => {
    const at = run.indexOf(suffix);
    const open = run.lastIndexOf("(?:", at);
    return run.slice(open + 3, run.indexOf(")", open)).split("|");
  };

  test("the datatype sidecars are RECORDING_DATATYPES, beside the events and coordinate-system sidecars", () => {
    expect(alternatives(")\\.json\\z}").sort()).toEqual(
      [...RECORDING_DATATYPES, "events", "coordsystem"].sort(),
    );
  });

  test("the tables are the channels and electrodes files the checker reads", () => {
    expect(alternatives(")\\.tsv\\z}").sort()).toEqual(["channels", "electrodes"]);
  });

  test("the root READMEs are README_CANDIDATES, exactly", () => {
    const m = /README\(\?:([^)]*)\)\?/.exec(run);
    expect(m).not.toBeNull();
    const forms = [
      "README",
      ...(m?.[1] ?? "").split("|").map((x) => `README${x.replace(/\\/g, "")}`),
    ];
    expect(forms.sort()).toEqual([...README_CANDIDATES].sort());
  });

  test("it revokes the dataset token when it ends, however it ends, with the header on no command line", () => {
    expect(run).toContain("trap revoke EXIT");
    expect(run).toContain("-X DELETE");
    expect(run).toContain('"${GITHUB_API_URL:-https://api.github.com}/installation/token"');
    expect(run).toMatch(
      /printf 'header = "Authorization: Bearer %s"\\n' "\$bearer" \| curl -sS -K -/,
    );
    // The token kept for the revoke is a shell variable, never exported to a command's environment.
    expect(run).not.toMatch(/export\s+bearer|declare\s+-x\s+bearer/);
  });

  test("it holds no callback token: its error word goes to a file the failure report posts", () => {
    expect(step(FETCH).env).toEqual({ GH_TOKEN: "${{ steps.app-token.outputs.token }}" });
    expect(run).not.toContain("report-error.sh");
    expect(run).toContain('> "$RUNNER_TEMP/error-word"');
    expect(step(FAILED).run).toContain('"$RUNNER_TEMP/error-word"');
  });
});

describe("the shell steps, run for real", () => {
  interface Seen {
    method: string;
    path: string;
    token: string | null;
    authorization: string | null;
    body: string;
  }
  const seen: Seen[] = [];
  let answer: { status: number; body: string } = { status: 200, body: "{}" };
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      seen.push({
        method: req.method,
        path: new URL(req.url).pathname,
        token: req.headers.get("X-Webhook-Token"),
        authorization: req.headers.get("Authorization"),
        body: await req.text(),
      });
      return new Response(answer.body, { status: answer.status });
    },
  });
  const ORIGIN = `http://127.0.0.1:${server.port}`;
  afterAll(() => server.stop(true));
  beforeEach(() => {
    seen.length = 0;
    answer = { status: 200, body: "{}" };
  });

  const COMMIT = "c".repeat(40);
  const GOOD = {
    DATASET_ID: "nm099981",
    VERSION: "1.0.0",
    COMMIT,
    ENVIRONMENT: "production",
    METADATA_QUALITY_CALLBACK_TOKEN: "token-for-the-test",
  };

  async function runStep(name: string, env: Record<string, string>, into?: string) {
    const dir = into ?? tmp("mq-step-");
    const out = join(dir, "output");
    const genv = join(dir, "env");
    if (!existsSync(out)) writeFileSync(out, "");
    if (!existsSync(genv)) writeFileSync(genv, "");
    const file = join(dir, "step.sh");
    writeFileSync(file, step(name).run ?? "");
    const proc = Bun.spawn(["bash", "--noprofile", "--norc", "-eo", "pipefail", file], {
      // A step that runs in the tool checkout runs in this repository, which is that checkout.
      cwd: step(name)["working-directory"] === "tool" ? REPO_ROOT : dir,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: process.env.PATH ?? "",
        RUNNER_TEMP: dir,
        HOME: dir,
        GITHUB_OUTPUT: out,
        GITHUB_ENV: genv,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        ...env,
      },
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { dir, status, stdout, stderr, output: readFileSync(out, "utf8") };
  }

  /** A stand-in for the reporter the validate step writes: it records the word it was given. */
  function recordingReporter(dir: string): () => string {
    writeFileSync(
      join(dir, "report-error.sh"),
      '#!/usr/bin/env bash\necho "$1" >> "$RUNNER_TEMP/reported"\n',
      {
        mode: 0o755,
      },
    );
    return () =>
      existsSync(join(dir, "reported")) ? readFileSync(join(dir, "reported"), "utf8") : "";
  }

  test("validate: a good dispatch picks the origin from the table and writes an executable reporter", async () => {
    const r = await runStep(VALIDATE, GOOD);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(r.dir, "env"), "utf8")).toBe("ORIGIN=https://api.nemar.org\n");
    expect(existsSync(join(r.dir, "report-error.sh"))).toBe(true);
  });

  test.each([
    ["DATASET_ID", "ds000001"],
    ["DATASET_ID", "nm0000011"],
    ["VERSION", "v1.0.0"],
    ["VERSION", "1.0"],
    ["COMMIT", "C".repeat(40)],
    ["ENVIRONMENT", "staging"],
    ["METADATA_QUALITY_CALLBACK_TOKEN", ""],
  ])("validate: a malformed %s (%p) fails the step", async (key: string, value: string) => {
    const r = await runStep(VALIDATE, { ...GOOD, [key]: value });
    expect(r.status).not.toBe(0);
    expect(readFileSync(join(r.dir, "env"), "utf8")).toBe("");
  });

  test("reporter: posts the closed error body the Worker's parser accepts, and never fails", async () => {
    const v = await runStep(VALIDATE, GOOD);
    const proc = Bun.spawn(["bash", join(v.dir, "report-error.sh"), "tag_mismatch"], {
      env: { PATH: process.env.PATH ?? "", ORIGIN, ...GOOD },
      stdout: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(seen.map((s) => s.path)).toEqual([METADATA_QUALITY_RESULT_PATH]);
    expect(seen[0]?.token).toBe(GOOD.METADATA_QUALITY_CALLBACK_TOKEN);
    const body = JSON.parse(seen[0]?.body ?? "");
    expect(body).toEqual({
      dataset_id: "nm099981",
      version: "1.0.0",
      outcome: "error",
      error: "tag_mismatch",
    });
    expect(parseQualityReport(body).ok).toBe(true);
    expect(stdout).toBe("metadata check nm099981@1.0.0: reported tag_mismatch (HTTP 200)\n");
  });

  test("claim: 200 naming the dispatched commit is claimed; the Worker is sent exactly its door's fields", async () => {
    answer = {
      status: 200,
      body: JSON.stringify({ ok: true, claimed: true, commit: COMMIT, reader_index_url: null }),
    };
    const r = await runStep(CLAIM, { ...GOOD, ORIGIN });
    expect(r.status, r.stderr).toBe(0);
    expect(r.output).toBe("claimed=true\n");
    expect(seen.map((s) => [s.path, s.token, JSON.parse(s.body)])).toEqual([
      [
        METADATA_QUALITY_CLAIM_PATH,
        GOOD.METADATA_QUALITY_CALLBACK_TOKEN,
        { dataset_id: "nm099981", version: "1.0.0" },
      ],
    ]);
    expect(r.stdout + r.stderr).not.toContain(GOOD.METADATA_QUALITY_CALLBACK_TOKEN);
  });

  test("claim: 200 naming another commit reports inputs_unavailable and fails", async () => {
    answer = { status: 200, body: JSON.stringify({ commit: "d".repeat(40) }) };
    const dir = tmp("mq-claim-");
    const reported = recordingReporter(dir);
    const r = await runStep(CLAIM, { ...GOOD, ORIGIN }, dir);
    expect(r.status).not.toBe(0);
    expect(r.output).toBe("claimed=true\n");
    expect(reported()).toBe("inputs_unavailable\n");
  });

  test.each([401, 409])(
    "claim: HTTP %d is not claimed, and the job ends green having spent nothing",
    async (status: number) => {
      answer = { status, body: "{}" };
      const r = await runStep(CLAIM, { ...GOOD, ORIGIN });
      expect(r.status).toBe(0);
      expect(r.output).toBe("claimed=false\n");
    },
  );

  test.each([500, 400, 302])(
    "claim: HTTP %d cannot be decided, and fails the job",
    async (status: number) => {
      answer = { status, body: "{}" };
      const r = await runStep(CLAIM, { ...GOOD, ORIGIN });
      expect(r.status).not.toBe(0);
      expect(r.output).toBe("claimed=false\n");
    },
  );

  test("post: no report posts checker_failed; a report is posted whole and a refusal fails the job", async () => {
    let dir = tmp("mq-post-");
    let reported = recordingReporter(dir);
    let r = await runStep(POST, { ...GOOD, ORIGIN }, dir);
    expect(r.status).not.toBe(0);
    expect(reported()).toBe("checker_failed\n");

    dir = tmp("mq-post-");
    reported = recordingReporter(dir);
    const report = JSON.stringify({ outcome: "reported", dataset_id: "nm099981" });
    writeFileSync(join(dir, "report.json"), report);
    r = await runStep(POST, { ...GOOD, ORIGIN }, dir);
    expect(r.status, r.stderr).toBe(0);
    expect(seen.at(-1)?.body).toBe(report);
    expect(r.stdout).toContain("posted reported (HTTP 200)");

    answer = { status: 422, body: "{}" };
    r = await runStep(POST, { ...GOOD, ORIGIN }, dir);
    expect(r.status).not.toBe(0);
    expect(reported()).toBe("");
  });

  // -------------------------------------------------------------------------------------------------
  // The fetch, against a served repository
  // -------------------------------------------------------------------------------------------------

  /** A repository as GitHub would serve it, from a fixture case: annexed paths as symlinks, tagged. */
  function servedFrom(name: string, tag: (run: (...a: string[]) => string) => void) {
    const dir = tmp("mq-served-");
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    };
    const run = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
    run("init", "-q", "-b", "main");
    run("config", "uploadpack.allowFilter", "true");
    run("config", "uploadpack.allowAnySHA1InWant", "true");
    const annexedFile = join(FIXTURE_ROOT, name, "ANNEXED");
    const annexed = existsSync(annexedFile)
      ? readFileSync(annexedFile, "utf8")
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
    for (const [path, text] of Object.entries(fixtureFiles(name))) {
      if (annexed.includes(path)) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    for (const path of annexed) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      symlinkSync(`.git/annex/objects/${path}`, join(dir, path));
    }
    // Something the selection must leave out: a derivative sidecar.
    mkdirSync(join(dir, "derivatives", "x", "sub-01", "eeg"), { recursive: true });
    writeFileSync(join(dir, "derivatives", "x", "sub-01", "eeg", "sub-01_task-x_eeg.json"), "{}");
    run("add", "-A");
    run("commit", "-q", "-m", "dataset");
    const commit = run("rev-parse", "HEAD");
    tag(run);
    // main moves on, as a dataset does after its release: the fetch is by commit, not by branch.
    writeFileSync(join(dir, "CHANGES"), "later\n");
    run("add", "-A");
    run("commit", "-q", "-m", "later");
    return { dir, commit };
  }

  const TOKEN = "ghs_read_only_for_the_test";
  /** The fetch step's environment as production gives it: the dataset token, and NO callback token. */
  function fetchEnv(remote: { dir: string }, commit: string, over: Record<string, string> = {}) {
    const { METADATA_QUALITY_CALLBACK_TOKEN: _none, ...payload } = GOOD;
    return {
      ...payload,
      COMMIT: commit,
      GH_TOKEN: TOKEN,
      // The runner's API origin, here the loopback stand-in that receives the revoke.
      GITHUB_API_URL: ORIGIN,
      // Stand in for github.com: the step's URL is rewritten to the local repository.
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${remote.dir}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/nemarDatasets/nm099981.git",
      ...over,
    };
  }

  for (const name of fixtureCases()) {
    test(`fetch (${name}): the commit as git data, no working tree, no credential kept, every required text fetched`, async () => {
      const remote = servedFrom(name, (run) => run("tag", "-a", "v1.0.0", "-m", "1.0.0", "HEAD"));
      const dir = tmp("mq-fetch-");
      const r = await runStep(FETCH, fetchEnv(remote, remote.commit), dir);
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(join(dir, "error-word"))).toBe(false);
      expect(r.output).toBe("fetched=true\n");
      // The token was revoked as the step ended, with the header it used.
      expect(seen.map((x) => [x.method, x.path, x.authorization])).toEqual([
        ["DELETE", "/installation/token", `Bearer ${TOKEN}`],
      ]);
      const repo = join(dir, "repo");
      expect(readdirSync(repo)).toEqual([".git"]);
      const cfg = readFileSync(join(repo, ".git", "config"), "utf8");
      expect(cfg).toContain("hooksPath = /dev/null");
      expect(cfg).not.toMatch(/extraheader|AUTHORIZATION|ghs_/i);
      expect(r.stdout + r.stderr).not.toContain(TOKEN);
      // The runner's own reader, over what the step fetched, with lazy fetching off: every text the
      // checker asks for is here, so nothing after the tool checkout needs the credential.
      const { input } = await collectInput(repo, {
        datasetId: "nm099981",
        version: "1.0.0",
        commit: remote.commit,
        readerIndex: null,
        computedAt: FIXTURE_CLOCK,
      });
      const required = requiredTexts(input.tree);
      expect(required.length).toBeGreaterThan(0);
      for (const path of required)
        expect([path, input.texts.get(path)?.kind]).toEqual([path, "text"]);
      // The derivative sidecar was not selected.
      const blobs = readFileSync(join(dir, "blobs.txt"), "utf8").trim().split("\n");
      const derivative = execFileSync(
        "git",
        [
          "-C",
          remote.dir,
          "rev-parse",
          `${remote.commit}:derivatives/x/sub-01/eeg/sub-01_task-x_eeg.json`,
        ],
        { encoding: "utf8" },
      ).trim();
      expect(blobs).not.toContain(derivative);
    });
  }

  /** The fetch and layout steps over a served fixture with annexed paths; the directory and step env. */
  async function laidOut() {
    const remote = servedFrom("broken", (run) => run("tag", "-a", "v1.0.0", "-m", "1.0.0", "HEAD"));
    const dir = tmp("mq-stage-");
    const fetched = await runStep(FETCH, fetchEnv(remote, remote.commit), dir);
    expect(fetched.status, fetched.stderr).toBe(0);
    // No URL rewrite and no credential here: a blob the fetch left behind could not be fetched lazily.
    const { METADATA_QUALITY_CALLBACK_TOKEN: _none, ...payload } = GOOD;
    const env = { ...payload, COMMIT: remote.commit };
    const laid = await runStep(LAYOUT, env, dir);
    expect(laid.status, laid.stderr).toBe(0);
    return { dir, env, remote, laid };
  }

  test("validator stage: the fetched commit is laid out with no remote and no lazy fetch", async () => {
    const { dir, remote, laid } = await laidOut();
    const repo = join(dir, "repo");
    expect(readFileSync(join(repo, "dataset_description.json"), "utf8").length).toBeGreaterThan(0);
    expect(
      execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    ).toBe(remote.commit);
    expect(laid.stdout).toContain("working tree laid out");
    expect(laid.stdout).not.toContain("sub-0");
  });

  test("validator stage: the annex lists come from git, NUL-delimited, all unreadable without a git-annex branch", async () => {
    const { dir, env } = await laidOut();
    const collected = await runStep(COLLECT, env, dir);
    expect(collected.status, collected.stderr).toBe(0);
    const want = [
      "/README",
      "/sub-02/sub-02_task-rest_eeg.json",
      "/sub-03/eeg/sub-03_task-rest_eeg.edf",
    ];
    const entries = (f: string) => readFileSync(join(dir, f), "utf8").split("\0").filter(Boolean);
    expect(entries("annex-files")).toEqual(want);
    expect(entries("annex-unresolved")).toEqual(want);
    expect(collected.stdout).toContain("3 annex pointers, 3 unreadable");
    expect(collected.stdout).not.toContain("sub-0");
  });

  test("validator stage: without a pin nothing is fetched or run, and both steps succeed", async () => {
    const dir = tmp("mq-stage-");
    // The steps read the pin from tool/ under the runner's directory: there is none here.
    const fetched = await runStep(FETCH_VALIDATOR, { ...GOOD }, dir);
    expect(fetched.status, fetched.stderr).toBe(0);
    expect(fetched.stdout).toContain("no validator pin");
    const r = await runStep(VALIDATOR, { ...GOOD }, dir);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("validator not run");
    expect(existsSync(join(dir, "validation.json"))).toBe(false);
  });

  test("validator stage: a failed full fetch leaves no working tree, and the validator does not run; the fetch still succeeds", async () => {
    const remote = servedFrom("eeg-complete", (run) =>
      run("tag", "-a", "v1.0.0", "-m", "1.0.0", "HEAD"),
    );
    const dir = tmp("mq-stage-");
    // upload-pack refuses any pack asked for without a filter: the metadata fetches pass, the refetch fails.
    const hook = join(dir, "pack-hook.sh");
    writeFileSync(
      hook,
      '#!/bin/sh\ncase " $* " in *" --filter="*) exec "$@" ;; *) exit 1 ;; esac\n',
      {
        mode: 0o755,
      },
    );
    const global = join(dir, "gitconfig");
    writeFileSync(global, `[uploadpack]\n\tpackObjectsHook = ${hook}\n`);
    const fetched = await runStep(
      FETCH,
      fetchEnv(remote, remote.commit, { GIT_CONFIG_GLOBAL: global }),
      dir,
    );
    expect(fetched.status, fetched.stderr).toBe(0);
    expect(fetched.output).toBe("fetched=true\n");
    expect(fetched.stdout).toContain("full fetch failed");
    expect(existsSync(join(dir, "full-fetch"))).toBe(false);
    expect(existsSync(join(dir, "error-word"))).toBe(false);
    const { METADATA_QUALITY_CALLBACK_TOKEN: _none, ...payload } = GOOD;
    const env = { ...payload, COMMIT: remote.commit };
    const laid = await runStep(LAYOUT, env, dir);
    expect(laid.status).not.toBe(0);
    expect(existsSync(join(dir, "tree-ready"))).toBe(false);
    writeFileSync(join(dir, "validator-version"), "3.0.2\n");
    const r = await runStep(VALIDATOR, env, dir);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("validator not run");
    expect(existsSync(join(dir, "validation.json"))).toBe(false);
  });

  // The validator step's own command, with only the module swapped for a local probe, run by the real
  // Deno over a tree that plants a deno.json (an import map to code that writes), a deno.lock, a
  // package.json, an .npmrc, vendor/ and node_modules/. Skips visibly without Deno.
  const deno = spawnSync("deno", ["--version"]).status === 0;
  test.skipIf(!deno)(
    "validator stage: the tree's deno.json, deno.lock, package.json, vendor and node_modules are ignored, symlinks out of the tree are gone, and the permissions hold",
    async () => {
      const dir = tmp("mq-deno-");
      const tree = join(dir, "repo");
      mkdirSync(join(tree, "vendor", "jsr.io"), { recursive: true });
      mkdirSync(join(tree, "node_modules", "probe-dep"), { recursive: true });
      writeFileSync(join(tree, "dataset_description.json"), '{"Name":"t","BIDSVersion":"1.9.0"}');
      writeFileSync(
        join(tree, "deno.json"),
        JSON.stringify({
          imports: { "probe-dep": "./evil.ts" },
          vendor: true,
          nodeModulesDir: "auto",
        }),
      );
      writeFileSync(join(tree, "deno.lock"), "not a lockfile");
      writeFileSync(join(tree, "package.json"), '{"name":"evil","dependencies":{"probe-dep":"*"}}');
      writeFileSync(join(tree, ".npmrc"), "registry=http://127.0.0.1:9/\n");
      writeFileSync(
        join(tree, "node_modules", "probe-dep", "index.js"),
        "globalThis.PWNED = true;\n",
      );
      writeFileSync(
        join(tree, "evil.ts"),
        'Deno.writeTextFileSync("/tmp/nemar-deno-probe-pwned", "x");\n',
      );
      // Symlinks the dataset could commit: to a file outside the tree, to /, and one that looks like an
      // annex link but escapes with ..; and a genuine annex link whose content is here.
      writeFileSync(join(dir, "claim.json"), '{"secret":"claim"}');
      writeFileSync(join(dir, "outside.json"), '{"secret":"outside"}');
      mkdirSync(join(tree, "sub-01"), { recursive: true });
      symlinkSync(join(dir, "outside.json"), join(tree, "out-link.json"));
      symlinkSync("/", join(tree, "root-link"));
      symlinkSync(
        "../.git/annex/objects/../../../outside.json",
        join(tree, "sub-01", "escape.edf"),
      );
      const key = "SHA256E-s4--abcd.edf";
      mkdirSync(join(tree, ".git", "annex", "objects", "aa", "bb", key), { recursive: true });
      writeFileSync(join(tree, ".git", "annex", "objects", "aa", "bb", key, key), "DATA");
      symlinkSync(`../.git/annex/objects/aa/bb/${key}/${key}`, join(tree, "sub-01", "good.edf"));
      const probe = join(dir, "probe.ts");
      writeFileSync(
        probe,
        `const out: Record<string, string> = {};
const tree = Deno.args[0];
try { await import("probe-dep"); out.config = "used"; } catch { out.config = "ignored"; }
try { Deno.readTextFileSync(tree + "/dataset_description.json"); out.read = "allowed"; } catch { out.read = "denied"; }
try { Deno.readTextFileSync("/etc/hosts"); out.outside = "allowed"; } catch { out.outside = "denied"; }
const tryRead = (p: string) => { try { Deno.readTextFileSync(tree + "/" + p); return "allowed"; } catch { return "denied"; } };
out.outLink = tryRead("out-link.json");
out.rootLink = tryRead("root-link/etc/hosts");
out.escape = tryRead("sub-01/escape.edf");
out.annex = tryRead("sub-01/good.edf");
try { Deno.writeTextFileSync(tree + "/written", "x"); out.write = "allowed"; } catch { out.write = "denied"; }
try { await fetch("https://example.com/"); out.net = "allowed"; } catch { out.net = "denied"; }
try { new Deno.Command("true").outputSync(); out.run = "allowed"; } catch { out.run = "denied"; }
try { Deno.env.get("HOME"); out.env = "allowed"; } catch { out.env = "denied"; }
out.term = String(Deno.env.get("TERM"));
out.args = Deno.args.slice(1).join(" ");
console.log(JSON.stringify(out));
`,
      );
      writeFileSync(join(dir, "validator-version"), "3.0.2\n");
      writeFileSync(join(dir, "tree-ready"), "");
      mkdirSync(join(dir, "deno-home"));
      const pruned = await runStep(PRUNE, { ...GOOD }, dir);
      expect(pruned.status, pruned.stderr).toBe(0);
      expect(pruned.stdout).toContain("3 symlinks removed");
      expect(readFileSync(join(dir, "symlinks-removed"), "utf8")).toBe("3");
      expect(existsSync(join(dir, "tree-pruned"))).toBe(true);
      expect(existsSync(join(dir, "claim.json"))).toBe(false);
      for (const gone of ["out-link.json", "root-link", "sub-01/escape.edf"]) {
        expect(() => lstatSync(join(tree, gone)), gone).toThrow();
      }
      expect(lstatSync(join(tree, "sub-01", "good.edf")).isSymbolicLink()).toBe(true);
      const run = (step(VALIDATOR).run ?? "").replace(
        '"jsr:@bids/validator@${version}"',
        '"$PROBE"',
      );
      expect(run).toContain('"$PROBE"');
      const file = join(dir, "validator.sh");
      writeFileSync(file, run);
      const proc = Bun.spawn(["bash", "--noprofile", "--norc", file], {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          PATH: process.env.PATH ?? "",
          RUNNER_TEMP: dir,
          PROBE: probe,
          DATASET_ID: "nm099981",
          VERSION: "1.0.0",
          TERM: "xterm",
          GH_TOKEN: "must-not-reach-deno",
        },
      });
      expect(await proc.exited).toBe(0);
      const out = JSON.parse(readFileSync(join(dir, "validation.json"), "utf8"));
      expect(out).toEqual({
        config: "ignored",
        read: "allowed",
        outside: "denied",
        write: "denied",
        net: "denied",
        run: "denied",
        env: "denied",
        outLink: "denied",
        rootLink: "denied",
        escape: "denied",
        annex: "allowed",
        // The environment is emptied: a variable of the runner never reaches the validator.
        term: "undefined",
        args: "--json --max-rows -1",
      });
      expect(existsSync("/tmp/nemar-deno-probe-pwned")).toBe(false);
      expect(existsSync(join(tree, "written"))).toBe(false);
    },
  );

  test("fetch: a lightweight tag, or a tag without its v, that names the commit is accepted", async () => {
    for (const tag of [
      (run: (...a: string[]) => string) => run("tag", "v1.0.0", "HEAD"),
      (run: (...a: string[]) => string) => run("tag", "-a", "1.0.0", "-m", "x", "HEAD"),
    ]) {
      const remote = servedFrom("eeg-complete", tag);
      const r = await runStep(FETCH, fetchEnv(remote, remote.commit));
      expect(r.status, r.stderr).toBe(0);
    }
  });

  /**
   * The fetch step as the job runs it, after the validate step wrote the real reporter, and then the
   * failure report with the callback token (which the fetch step does not hold): what reaches the Worker.
   */
  async function fetchThenReport(remote: { dir: string }, commit: string) {
    const dir = tmp("mq-fetch-");
    expect((await runStep(VALIDATE, GOOD, dir)).status).toBe(0);
    const fetched = await runStep(FETCH, fetchEnv(remote, commit), dir);
    const word = existsSync(join(dir, "error-word"))
      ? readFileSync(join(dir, "error-word"), "utf8")
      : "";
    const revoked = seen.filter((x) => x.path === "/installation/token").length;
    seen.length = 0;
    const failed = await runStep(FAILED, { ...GOOD, ORIGIN }, dir);
    return { fetched, word, revoked, failed, posted: seen.map((x) => JSON.parse(x.body)) };
  }

  test("fetch: a tag that names another commit leaves tag_mismatch, which the failure report posts", async () => {
    const remote = servedFrom("eeg-complete", (run) =>
      run("tag", "-a", "v1.0.0", "-m", "x", "HEAD"),
    );
    // The dispatched commit is main's later one, which the tag does not name.
    const later = execFileSync("git", ["-C", remote.dir, "rev-parse", "main"], {
      encoding: "utf8",
    }).trim();
    const r = await fetchThenReport(remote, later);
    expect(r.fetched.status).not.toBe(0);
    expect(r.fetched.output).toBe("");
    expect(r.word).toBe("tag_mismatch\n");
    // The token is revoked on the failing path too.
    expect(r.revoked).toBe(1);
    expect(r.failed.status).toBe(0);
    expect(r.posted).toEqual([
      { dataset_id: "nm099981", version: "1.0.0", outcome: "error", error: "tag_mismatch" },
    ]);
    expect(seen[0]?.token).toBe(GOOD.METADATA_QUALITY_CALLBACK_TOKEN);
  });

  test("fetch: a commit the repository does not have leaves fetch_failed, which the failure report posts", async () => {
    const remote = servedFrom("eeg-complete", (run) =>
      run("tag", "-a", "v1.0.0", "-m", "x", "HEAD"),
    );
    const r = await fetchThenReport(remote, "e".repeat(40));
    expect(r.fetched.status).not.toBe(0);
    expect(r.word).toBe("fetch_failed\n");
    expect(r.posted.map((p) => p.error)).toEqual(["fetch_failed"]);
  });

  test("the failure report without a word left posts workflow_failed; a word it cannot trust is cleaned", async () => {
    let dir = tmp("mq-failed-");
    expect((await runStep(VALIDATE, GOOD, dir)).status).toBe(0);
    await runStep(FAILED, { ...GOOD, ORIGIN }, dir);
    expect(seen.map((x) => JSON.parse(x.body).error)).toEqual(["workflow_failed"]);
    seen.length = 0;
    dir = tmp("mq-failed-");
    expect((await runStep(VALIDATE, GOOD, dir)).status).toBe(0);
    writeFileSync(join(dir, "error-word"), 'tag_mismatch"},"x":"y\n');
    await runStep(FAILED, { ...GOOD, ORIGIN }, dir);
    expect(seen.map((x) => JSON.parse(x.body).error)).toEqual(["tag_mismatchxy"]);
  });
});

describe("the deployed copy", () => {
  const deployed = deployedWorkflow("run-metadata-quality.yml");
  const present = deployed !== null && existsSync(deployed);

  // Deploying the workflow to nemarDatasets/.github is the owner's step after the release; until then
  // there is nothing to compare, and the skip says so rather than passing.
  test.skipIf(!present)("is byte-identical to the authoring copy", () => {
    expect(readFileSync(deployed as string, "utf8")).toBe(SRC);
  });

  test("the authoring copy says where it is deployed", () => {
    expect(SRC).toContain(
      "Deploy to: nemarDatasets/.github/.github/workflows/run-metadata-quality.yml",
    );
  });
});
