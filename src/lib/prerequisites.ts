/**
 * Prerequisite checks per CLI command + a full environment ("doctor") check.
 *
 * NEMAR relies on external tools (git, git-annex, gh, aws, deno) that aren't
 * bundled with the CLI. This module detects them, reports versions, and gives
 * platform-specific install guidance (macOS, Linux, AND Windows) so users —
 * especially on Windows, where these tools are hardest to get — find out what's
 * missing early (at `nemar doctor`, install time, and signup) instead of failing
 * mid-upload.
 */

import { runCommand } from "./git-annex/run-command.js";

export type NemarCommand =
  | "upload"
  | "download"
  | "clone"
  | "push"
  | "publish"
  | "update"
  | "release";

interface ToolCheck {
  name: string;
  /** What the tool is needed for (shown by `nemar doctor`). */
  purpose: string;
  /** Command and args to test installation, e.g. ["git-annex", "version"] */
  cmd: string[];
  /** Required for the core upload/validate/download workflow. */
  required: boolean;
  installInstructions: {
    macos: string;
    linux: string;
    windows: string;
  };
}

const TOOL_CHECKS: Record<string, ToolCheck> = {
  git: {
    name: "git",
    purpose: "version control for dataset metadata",
    cmd: ["git", "--version"],
    required: true,
    installInstructions: {
      macos: "brew install git  (or install Xcode Command Line Tools)",
      linux: "sudo apt-get install git  OR  sudo dnf install git",
      windows: "winget install Git.Git  (or https://git-scm.com/download/win)",
    },
  },
  "git-annex": {
    name: "git-annex",
    purpose: "large-file data transfer (upload/download)",
    cmd: ["git-annex", "version"],
    required: true,
    installInstructions: {
      macos: "brew install git-annex",
      linux: "sudo apt-get install git-annex  OR  sudo dnf install git-annex",
      windows: "Download the installer from https://git-annex.branchable.com/install/Windows/",
    },
  },
  gh: {
    name: "GitHub CLI (gh)",
    purpose: "GitHub authentication + repository operations",
    cmd: ["gh", "--version"],
    required: true,
    installInstructions: {
      macos: "brew install gh",
      linux: "See https://cli.github.com/manual/installation",
      windows: "winget install GitHub.cli  (or: scoop install gh)",
    },
  },
  aws: {
    name: "AWS CLI",
    purpose: "S3 data upload/download",
    cmd: ["aws", "--version"],
    required: true,
    installInstructions: {
      macos: "brew install awscli",
      linux: "pip install awscli  OR  sudo snap install aws-cli --classic",
      windows: "winget install Amazon.AWSCLI  (or the MSI from https://aws.amazon.com/cli/)",
    },
  },
  deno: {
    name: "Deno",
    purpose: "BIDS validation",
    cmd: ["deno", "--version"],
    required: true,
    installInstructions: {
      macos: "brew install deno  (or: curl -fsSL https://deno.land/install.sh | sh)",
      linux: "curl -fsSL https://deno.land/install.sh | sh",
      windows: "winget install DenoLand.Deno  (or: irm https://deno.land/install.ps1 | iex)",
    },
  },
};

/**
 * Required tools per command. `deno` is included for `upload` (it drives BIDS
 * validation) so the pre-flight prerequisite check is consistent with deno's
 * `required: true` in TOOL_CHECKS; the upload path also checks it inline via
 * checkDenoInstalled() for a validation-specific message.
 */
const COMMAND_TOOLS: Record<NemarCommand, string[]> = {
  upload: ["git-annex", "gh", "aws", "deno"],
  download: ["gh"],
  clone: ["git", "gh"],
  push: ["git-annex", "gh", "aws"],
  publish: ["gh", "aws"],
  update: ["git", "gh"],
  release: ["git", "gh"],
};

/**
 * Why a command needs a tool, where the tool's own `purpose` does not say it; printed under the
 * tool when it is missing.
 *
 * `push` and `aws` (#2675): on git-annex 10.20261113 and later a clone's `nemar-s3` remote is
 * unverified until NEMAR vouches for it, and a copy with NEMAR upload credentials vouches by
 * reading the bucket's annex-uuid marker with the aws CLI (`expectedForCopy` in
 * src/lib/git-annex/remote-verify.ts, `readBucketAnnexUuid` in s3-remote.ts). Without aws that
 * read fails, NEMAR does not vouch, and git-annex refuses the copy. Older git-annex and
 * environment credentials never read the marker, but this table has no conditional form, so push
 * requires aws for everyone.
 */
const COMMAND_TOOL_REASONS: Partial<Record<NemarCommand, Readonly<Record<string, string>>>> = {
  push: {
    aws: "nemar dataset push reads the dataset's S3 bucket marker with the AWS CLI before it copies data (git-annex 10.20261113 and later refuse the copy without that check)",
  },
};

export type Platform = "macos" | "linux" | "windows";

/** Map process.platform to our instruction keys. */
export function currentPlatform(): Platform {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}

/** Platform-specific install instruction for a tool. Exported for testing. */
export function getInstallInstruction(
  tool: Pick<ToolCheck, "installInstructions">,
  platform: Platform = currentPlatform(),
): string {
  return tool.installInstructions[platform];
}

/**
 * Best-effort version extraction from a `--version` style output.
 *
 * KEEP, not a semver conversion (epic #1225 phase 6 audit): the result is
 * only ever displayed by `nemar doctor` (ToolStatus.version, printed as-is
 * in src/commands/doctor.ts), never parsed further or compared against
 * anything. Converting to `semver.coerce()` would normalize a two-component
 * version like "1.40" to "1.40.0" and change what `nemar doctor` prints, for
 * no comparison it would ever feed. Verified: no caller of `checkAllTools()`,
 * `probeTool()`, or `ToolStatus.version` does anything but display it.
 */
export function parseVersion(output: string): string | undefined {
  const match = output.match(/(\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : undefined;
}

/**
 * Cap on a single `--version` probe. Review finding (#1257): before this,
 * `checkAllTools()` had no timeout and now runs before every `--debug`
 * command (see `primeEnvironmentSnapshot` in lib/debug-log.ts) as well as
 * `nemar doctor` itself, so a hung `aws --version` (a wedged credential
 * helper, a broken PATH shim) hung the whole CLI rather than just failing
 * one command's prerequisite check.
 */
const DEFAULT_PROBE_TIMEOUT_MS = 4000;

/**
 * Read fresh on every probe (not a module-level constant) so a test can
 * override it via `TEST_PROBE_TIMEOUT_MS` without racing this
 * module's own import-time caching -- `bun test` runs test/ and
 * backend/test in one shared process (see MEMORY:
 * bun-test-shared-process-root-and-backend), so a module-level const set
 * once at import would already be frozen by the time a later test tried to
 * override it.
 */
function getProbeTimeoutMs(): number {
  const override = Number(process.env.TEST_PROBE_TIMEOUT_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_PROBE_TIMEOUT_MS;
}

async function probeTool(
  toolCheck: ToolCheck,
): Promise<{ available: boolean; version?: string; timedOut?: boolean }> {
  try {
    const { exitCode, stdout, timedOut } = await runCommand(toolCheck.cmd, {
      timeout: getProbeTimeoutMs(),
    });
    if (timedOut) return { available: false, timedOut: true };
    if (exitCode !== 0) return { available: false };
    return { available: true, version: parseVersion(stdout) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("ENOENT") && !msg.includes("not found")) {
      console.error(`  Warning: ${toolCheck.name} check failed unexpectedly: ${msg}`);
    }
    return { available: false };
  }
}

export interface ToolStatus {
  key: string;
  name: string;
  purpose: string;
  required: boolean;
  available: boolean;
  version?: string;
  /** The probe hit the timeout rather than confirming absence. */
  timedOut?: boolean;
  installInstruction: string;
}

/**
 * Probe every known external tool in parallel. Used by `nemar doctor`, the
 * install-time check, and the signup warning.
 */
export async function checkAllTools(): Promise<ToolStatus[]> {
  const entries = Object.entries(TOOL_CHECKS);
  return Promise.all(
    entries.map(async ([key, check]) => {
      const { available, version, timedOut } = await probeTool(check);
      return {
        key,
        name: check.name,
        purpose: check.purpose,
        required: check.required,
        available,
        version,
        timedOut,
        installInstruction: getInstallInstruction(check),
      };
    }),
  );
}

/**
 * Non-fatal heads-up about missing tools. Prints warnings and returns the
 * missing required tools; never throws or exits. Used at signup so users learn
 * what they'll need for upload/validation before they get there.
 */
export async function warnMissingPrerequisites(): Promise<ToolStatus[]> {
  const statuses = await checkAllTools();
  const missing = statuses.filter((s) => s.required && !s.available);
  if (missing.length === 0) return [];

  console.warn("\nHeads up: some tools NEMAR needs for uploading/validating aren't installed yet:");
  for (const tool of missing) {
    console.warn(`  - ${tool.name} (${tool.purpose})`);
    console.warn(`      Install: ${tool.installInstruction}`);
  }
  console.warn("Run `nemar doctor` anytime to re-check. You can finish signup without them.\n");
  return missing;
}

export interface PrerequisiteFailure {
  tool: string;
  installInstruction: string;
  /** Why this command needs the tool, when `COMMAND_TOOL_REASONS` says. */
  reason?: string;
}

/**
 * Check prerequisites for a given command. Throws (with install guidance) if any
 * required tool is CONFIRMED missing (ran and failed, or ENOENT). Runs all
 * checks in parallel for speed.
 *
 * A timed-out probe is deliberately NOT treated as a confirmed absence
 * (review finding, PR #1257): `probeTool`'s PROBE_TIMEOUT_MS exists to keep
 * `nemar doctor`/the `--debug` snapshot from hanging on a wedged `--version`
 * call, but reusing that same signal here to hard-fail
 * upload/download/clone/push/publish/update/release would fail a command
 * for a tool that is actually installed and just slow to answer once (a
 * cold antivirus scan on first exec, a credential helper doing a network
 * round-trip, a slow network home directory) -- worse than the thing this
 * gate exists to prevent. A timed-out tool gets one warning line instead,
 * and the real command proceeds; if the tool genuinely isn't there, ITS
 * OWN invocation fails naturally and with a much more specific error than
 * this pre-flight gate could produce anyway.
 */
export async function checkPrerequisitesForCommand(command: NemarCommand): Promise<void> {
  const toolKeys = COMMAND_TOOLS[command];
  const reasons = COMMAND_TOOL_REASONS[command] ?? {};
  const checks = toolKeys.flatMap((key) => {
    const check = TOOL_CHECKS[key];
    return check ? [{ key, check }] : [];
  });

  const results = await Promise.all(
    checks.map(async ({ key, check }) => {
      const probe = await probeTool(check);
      return { key, check, available: probe.available, timedOut: probe.timedOut };
    }),
  );

  for (const r of results) {
    if (r.timedOut && r.check.required) {
      console.warn(
        `Warning: ${r.check.name} did not respond to a version check in time; continuing anyway.`,
      );
    }
  }

  const failures: PrerequisiteFailure[] = results
    .filter((r) => !r.available && !r.timedOut && r.check.required)
    .map((r) => ({
      tool: r.check.name,
      installInstruction: getInstallInstruction(r.check),
      reason: reasons[r.key],
    }));

  if (failures.length === 0) return;

  const lines = ["\nMissing required tools:"];
  for (const failure of failures) {
    lines.push(`  ${failure.tool} not installed`);
    if (failure.reason) lines.push(`    Why: ${failure.reason}`);
    lines.push(`    Install: ${failure.installInstruction}`);
  }
  throw new Error(lines.join("\n"));
}
