/**
 * git-annex service: GitHub auth, remotes, and clone credentials.
 *
 * Split from lib/git-annex.ts by concern (#908, epic #902); bodies moved
 * verbatim. getGitHubToken is exported for sibling modules (internal
 * wiring, pinned separately in test/git-annex-export-surface.unit.test.ts).
 *
 * Known duplication, kept deliberately (#921 triage): prereq.ts's
 * checkGitHubSSH and this module's private testGitHubSsh both probe
 * `ssh -T git@github.com`, but not identically. checkGitHubSSH short-circuits
 * on GH_TOKEN, accepts a new host key, waits 10 s and reads the "Hi <user>!"
 * greeting; testGitHubSsh keeps strict host-key checking, waits 5 s and
 * returns the stderr text that the configure-remote error message quotes.
 * One shared probe would change one caller's behavior, so they stay apart.
 */

import { isBoundedDatasetId } from "../admin-command.js";
import { DATASETS_ORG, adminGitHubToken, githubApiBase } from "../pr-review-approve.js";
import { runCommand } from "./run-command.js";

/**
 * Test if GitHub SSH access is configured and working
 *
 * Note: SSH test to GitHub returns exit code 1 even on success (GitHub's PTY restriction)
 * We check stderr for "successfully authenticated" message to confirm it works
 */
async function testGitHubSsh(): Promise<{ works: boolean; error?: string }> {
  try {
    const { exitCode, stderr } = await runCommand([
      "ssh",
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=5",
      "git@github.com",
    ]);

    const works = stderr.includes("successfully authenticated");
    if (!works) {
      console.warn("SSH test to github.com failed:", {
        exitCode,
        stderr: stderr.trim().slice(0, 500),
      });
    }
    return { works, error: works ? undefined : stderr.trim().slice(0, 500) };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.warn("SSH test exception:", errorMsg);
    return { works: false, error: errorMsg };
  }
}

/**
 * Get GitHub token from gh CLI
 */
export async function getGitHubToken(): Promise<{ token: string | null; error?: string }> {
  try {
    const { stdout, exitCode, stderr } = await runCommand(["gh", "auth", "token"], {
      sensitiveOutput: true,
    });

    if (exitCode !== 0) {
      console.warn("gh CLI returned non-zero exit code:", exitCode);
      console.warn("stderr:", stderr);
      return { token: null, error: `gh auth token failed: ${stderr.trim() || "unknown error"}` };
    }

    if (!stdout.trim()) {
      console.warn("gh auth token returned empty output");
      return { token: null, error: "gh CLI returned empty token" };
    }

    return { token: stdout.trim() };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("Failed to get GitHub token from gh CLI:", errorMsg);

    // Provide specific guidance based on error
    if (errorMsg.includes("ENOENT") || errorMsg.includes("not found")) {
      return { token: null, error: "gh CLI not installed (command not found)" };
    }

    return { token: null, error: `gh CLI error: ${errorMsg}` };
  }
}

/**
 * Verify that the gh CLI is authenticated as the expected GitHub user.
 * This is important because GitHub operations (accepting invitations, pushing)
 * must be done as the correct user.
 *
 * @param expectedUsername - The GitHub username the user should be authenticated as
 * @returns Verification result with the actual authenticated username if available
 */
export async function verifyGitHubAuth(expectedUsername?: string): Promise<{
  authenticated: boolean;
  username?: string;
  matches?: boolean;
  error?: string;
}> {
  try {
    // Check if gh CLI is authenticated and get the current user
    const { stdout, exitCode, stderr } = await runCommand(["gh", "api", "user", "--jq", ".login"]);

    if (exitCode !== 0) {
      // Check for specific error cases
      if (stderr.includes("not logged in") || stderr.includes("auth login")) {
        return {
          authenticated: false,
          error: "gh CLI not authenticated. Run 'gh auth login' to authenticate.",
        };
      }
      return {
        authenticated: false,
        error: `gh CLI error: ${stderr.trim() || "unknown error"}`,
      };
    }

    const actualUsername = stdout.trim();
    if (!actualUsername) {
      return {
        authenticated: false,
        error: "gh CLI returned empty username",
      };
    }

    // If expected username provided, check if it matches
    if (expectedUsername) {
      const matches = actualUsername.toLowerCase() === expectedUsername.toLowerCase();
      return {
        authenticated: true,
        username: actualUsername,
        matches,
        error: matches
          ? undefined
          : `gh CLI authenticated as '${actualUsername}', expected '${expectedUsername}'`,
      };
    }

    return {
      authenticated: true,
      username: actualUsername,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);

    if (errorMsg.includes("ENOENT") || errorMsg.includes("not found")) {
      return {
        authenticated: false,
        error: "gh CLI not installed. Install from https://cli.github.com/",
      };
    }

    return {
      authenticated: false,
      error: `Failed to verify gh CLI: ${errorMsg}`,
    };
  }
}

/**
 * Accept a pending GitHub repository invitation.
 *
 * After a dataset is created, the backend invites the user as a collaborator.
 * This function finds and accepts that invitation so the user can push without
 * manually accepting in the browser.
 *
 * @param repoFullName - The full repository name (e.g., "nemarDatasets/nm000123")
 * @returns Result indicating whether invitation was accepted
 */
export async function acceptGitHubInvitation(repoFullName: string): Promise<{
  accepted: boolean;
  error?: string;
  alreadyCollaborator?: boolean;
}> {
  // Validate repository name format to prevent injection
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repoFullName)) {
    return {
      accepted: false,
      error: `Invalid repository format: ${repoFullName}`,
    };
  }

  // List pending invitations for the current user
  // Note: We fetch all invitations and filter in JS to avoid jq injection
  const { stdout, exitCode, stderr } = await runCommand([
    "gh",
    "api",
    "/user/repository_invitations",
  ]);

  if (exitCode !== 0) {
    // Check for specific error cases
    if (stderr.includes("not logged in") || stderr.includes("auth login")) {
      return {
        accepted: false,
        error: "gh CLI not authenticated. Run 'gh auth login' to authenticate.",
      };
    }
    if (stderr.includes("API rate limit") || stderr.includes("403")) {
      return {
        accepted: false,
        error: "GitHub API rate limit exceeded. Please try again in a few minutes.",
      };
    }
    if (stderr.includes("ENOENT") || stderr.includes("not found")) {
      return {
        accepted: false,
        error: "gh CLI not installed. Install from https://cli.github.com/",
      };
    }
    return {
      accepted: false,
      error: `Failed to list invitations: ${stderr.trim() || "unknown error"}`,
    };
  }

  // Parse invitations and find the one for our repo
  let invitationId: number | null = null;
  try {
    const invitations = JSON.parse(stdout || "[]") as Array<{
      id: number;
      repository: { full_name: string };
    }>;
    const invitation = invitations.find((inv) => inv.repository.full_name === repoFullName);
    invitationId = invitation?.id ?? null;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("Failed to parse GitHub invitations response:", errorMsg);
    console.error("  Raw response (first 500 chars):", (stdout || "").slice(0, 500));
    return {
      accepted: false,
      error: `Failed to parse GitHub API response: ${errorMsg}`,
    };
  }

  // No invitation found - user might already be a collaborator
  if (!invitationId) {
    // Check if user already has access to the repo
    const { exitCode: checkExitCode } = await runCommand([
      "gh",
      "api",
      `/repos/${repoFullName}`,
      "--silent",
    ]);

    if (checkExitCode === 0) {
      return {
        accepted: true,
        alreadyCollaborator: true,
      };
    }

    return {
      accepted: false,
      error: `No pending invitation found for ${repoFullName}. You may need to accept it manually via GitHub.`,
    };
  }

  // Accept the invitation
  const { exitCode: acceptExitCode, stderr: acceptStderr } = await runCommand([
    "gh",
    "api",
    "--method",
    "PATCH",
    `/user/repository_invitations/${invitationId}`,
  ]);

  if (acceptExitCode !== 0) {
    return {
      accepted: false,
      error: `Failed to accept invitation: ${acceptStderr.trim() || "unknown error"}`,
    };
  }

  return { accepted: true };
}

/** One of the caller's own pending invitations to a dataset repository, as GitHub lists it. */
export interface DatasetInvitation {
  /** GitHub's id for the invitation, which is what accepting it names. */
  id: number;
  /** The repository's name, which is the dataset id. */
  datasetId: string;
  /** When GitHub created the invitation (ISO 8601), or null when GitHub sent no date. */
  createdAt: string | null;
  /** GitHub marks an invitation expired after 7 days; an expired one cannot be accepted. */
  expired: boolean;
}

/**
 * Why the invitations could not be read: `credentials` (no token: no `GH_TOKEN` and no signed-in
 * `gh`), `refused` (GitHub answered 4xx; `status` says which), `unavailable` (GitHub did not
 * answer, answered 5xx, or answered with a redirect, which is never followed), `unreadable` (a
 * 200 whose body is not the list GitHub documents, or more invitations than are read). Only the
 * last may be a fault of this program.
 */
export type DatasetInvitationsFailure = {
  ok: false;
  kind: "credentials" | "refused" | "unavailable" | "unreadable";
  error: string;
  status?: number;
};

export type DatasetInvitationsResult =
  | {
      ok: true;
      invitations: DatasetInvitation[];
      /**
       * Accept one listed invitation by GitHub's id for it, with the token the list was read
       * with. It sends whatever id it is given: the caller filters an expired invitation out.
       */
      accept(invitationId: number): Promise<{ accepted: boolean; error?: string }>;
    }
  | DatasetInvitationsFailure;

const INVITATIONS_PAGE_SIZE = 100;
/** A person with more open invitations than this is told the list could not be read in full. */
const INVITATIONS_MAX_PAGES = 10;
const INVITATIONS_TIMEOUT_MS = 20_000;

/**
 * One request to GitHub with the person's own token. A redirect is an error and is never
 * followed: the token is for GitHub's API origin and must not be carried to another one.
 */
function invitationFetch(url: string, token: string, method: "GET" | "PATCH"): Promise<Response> {
  return fetch(url, {
    method,
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "nemar-cli dataset invitations",
    },
    signal: AbortSignal.timeout(INVITATIONS_TIMEOUT_MS),
  });
}

/**
 * List the caller's pending repository invitations for dataset repositories (#2196), and hand
 * back the means to accept one.
 *
 * Read with the person's own GitHub credentials (`GH_TOKEN`, else the account `gh` is signed in
 * as), resolved once for the list and every accept; nothing is sent to NEMAR. The origin is
 * GitHub's unless the loopback-only test override names a stand-in. Only an invitation to a
 * repository of the datasets organization whose name is a dataset id is returned: another
 * owner's repository, or the organization's own `.github`, is not NEMAR's to show or accept. A
 * list that could not be read in full is a failure, never a shorter list: "no invitations" must
 * mean GitHub said so.
 */
export async function listDatasetInvitations(): Promise<DatasetInvitationsResult> {
  let base: string;
  try {
    base = githubApiBase();
  } catch (error) {
    return {
      ok: false,
      kind: "credentials",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const found = await adminGitHubToken();
  if (!found.ok) return { ok: false, kind: "credentials", error: found.reason };
  const token = found.token;

  const invitations: DatasetInvitation[] = [];
  for (let page = 1; ; page++) {
    if (page > INVITATIONS_MAX_PAGES) {
      return {
        ok: false,
        kind: "unreadable",
        error: `Failed to list invitations: more than ${INVITATIONS_MAX_PAGES * INVITATIONS_PAGE_SIZE} pending`,
      };
    }
    let entries: unknown;
    try {
      const res = await invitationFetch(
        `${base}/user/repository_invitations?per_page=${INVITATIONS_PAGE_SIZE}&page=${page}`,
        token,
        "GET",
      );
      if (!res.ok) {
        return {
          ok: false,
          kind: res.status >= 400 && res.status < 500 ? "refused" : "unavailable",
          error: `Failed to list invitations: HTTP ${res.status}`,
          status: res.status,
        };
      }
      entries = await res.json();
    } catch (error) {
      return {
        ok: false,
        kind: "unavailable",
        error: `Failed to list invitations: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (!Array.isArray(entries)) {
      return {
        ok: false,
        kind: "unreadable",
        error: "Failed to parse GitHub API response: not a list",
      };
    }
    for (const entry of entries) {
      const inv = entry as {
        id?: unknown;
        created_at?: unknown;
        expired?: unknown;
        repository?: { name?: unknown; owner?: { login?: unknown } };
      } | null;
      const owner = inv?.repository?.owner?.login;
      const name = inv?.repository?.name;
      if (typeof inv?.id !== "number" || typeof owner !== "string" || typeof name !== "string") {
        return {
          ok: false,
          kind: "unreadable",
          error: "Failed to parse GitHub API response: an invitation is malformed",
        };
      }
      // The whole owner, never a prefix of it: GitHub logins are case-insensitive, and another
      // account may be named to look like this one.
      if (owner.toLowerCase() !== DATASETS_ORG.toLowerCase()) continue;
      if (!isBoundedDatasetId(name)) continue;
      invitations.push({
        id: inv.id,
        datasetId: name,
        createdAt: typeof inv.created_at === "string" ? inv.created_at : null,
        expired: inv.expired === true,
      });
    }
    if (entries.length < INVITATIONS_PAGE_SIZE) break;
  }

  const accept = async (invitationId: number): Promise<{ accepted: boolean; error?: string }> => {
    if (!Number.isSafeInteger(invitationId) || invitationId <= 0) {
      return { accepted: false, error: `Invalid invitation id: ${invitationId}` };
    }
    try {
      const res = await invitationFetch(
        `${base}/user/repository_invitations/${invitationId}`,
        token,
        "PATCH",
      );
      if (!res.ok) {
        return { accepted: false, error: `Failed to accept invitation: HTTP ${res.status}` };
      }
      return { accepted: true };
    } catch (error) {
      return {
        accepted: false,
        error: `Failed to accept invitation: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };

  return { ok: true, invitations, accept };
}

export async function configureGitHubRemote(
  path: string,
  repoUrl: string,
  remoteName = "origin",
): Promise<{ success: boolean; error?: string }> {
  // Transform GitHub SSH URL based on environment and configuration
  // Priority: CI token > SSH > HTTPS with gh token
  let finalUrl = repoUrl;

  // CI/CD: Use HTTPS with GH_TOKEN
  if (process.env.GH_TOKEN && repoUrl.startsWith("git@github.com:")) {
    const token = process.env.GH_TOKEN.trim();
    if (!token || /\s/.test(token)) {
      return {
        success: false,
        error:
          "GH_TOKEN environment variable is set but appears malformed (empty or contains whitespace)",
      };
    }
    const repoPath = repoUrl.replace("git@github.com:", "");
    finalUrl = `https://github.com/${repoPath}`;
    // Set token via credential helper instead of embedding in URL
    await runCommand(
      [
        "git",
        "config",
        "credential.https://github.com.helper",
        `!printf 'username=x-access-token\\npassword=${token}'`,
      ],
      { cwd: path, redact: [token] },
    );
  }
  // Local: Try HTTPS via gh CLI token first (preferred), then SSH as fallback
  else if (repoUrl.startsWith("git@github.com:")) {
    const repoPath = repoUrl.replace("git@github.com:", "");

    const ghTokenResult = await getGitHubToken();

    if (ghTokenResult.token) {
      finalUrl = `https://github.com/${repoPath}`;
      // Set token via credential helper instead of embedding in URL
      await runCommand(
        [
          "git",
          "config",
          "credential.https://github.com.helper",
          `!printf 'username=x-access-token\\npassword=${ghTokenResult.token}'`,
        ],
        { cwd: path, redact: [ghTokenResult.token] },
      );
    } else {
      // HTTPS not available, try SSH as last resort
      const sshResult = await testGitHubSsh();

      if (sshResult.works) {
        finalUrl = repoUrl;
      } else {
        return {
          success: false,
          error: `GitHub authentication not configured.

gh CLI failed: ${ghTokenResult.error || "could not get token"}
SSH failed: ${sshResult.error || "could not connect"}

Fix one of these:
  1. Install and authenticate gh CLI (recommended):
     brew install gh && gh auth login

  2. Configure SSH for GitHub:
     ssh-keygen -t ed25519 -C "your@email.com"
     Add the public key to https://github.com/settings/keys
     Test with: ssh -T git@github.com`,
        };
      }
    }
  }

  try {
    // Check if remote already exists
    const { stdout } = await runCommand(["git", "remote", "get-url", remoteName], { cwd: path });

    if (stdout.trim()) {
      // Remote exists, update it
      const { stderr, exitCode } = await runCommand(
        ["git", "remote", "set-url", remoteName, finalUrl],
        { cwd: path },
      );

      if (exitCode !== 0) {
        return { success: false, error: stderr.trim() };
      }
    } else {
      // Remote doesn't exist, add it
      const { stderr, exitCode } = await runCommand(
        ["git", "remote", "add", remoteName, finalUrl],
        { cwd: path },
      );

      if (exitCode !== 0) {
        return { success: false, error: stderr.trim() };
      }
    }

    return { success: true };
  } catch (e) {
    return { success: false, error: (e as Error).message };
  }
}

/**
 * GitHub credential-helper config value that authenticates HTTPS git operations
 * with a token as the `x-access-token` user. Same shape `configureGitHubRemote`
 * persists; centralised so the clone path and the remote path can't drift.
 */
export function githubTokenCredentialHelper(token: string): string {
  return `!printf 'username=x-access-token\\npassword=${token}'`;
}

/**
 * Pure resolution of how to clone a GitHub repo given an optional token.
 *
 * A `git@github.com:` URL is rewritten to HTTPS and authenticated with the
 * token when one is supplied; the finalize phase of the OpenNeuro import runs
 * on a CI runner that has an HTTPS App token but no SSH key, so a raw SSH clone
 * fails with "Permission denied (publickey)" (nemarOrg/nemar-cli#768). Without a
 * usable token the SSH URL is returned unchanged so a developer's own key still
 * works. Non-SSH URLs (e.g. the public OpenNeuro HTTPS clone) pass through
 * untouched. A malformed token (empty, containing whitespace, or containing a
 * single quote that would break out of the `printf` helper string) is treated
 * as "no token" so a broken credential helper is never baked into the clone.
 */
export function resolveGitHubCloneAuth(
  repoUrl: string,
  token: string | null,
): { url: string; credentialHelper?: string } {
  if (!repoUrl.startsWith("git@github.com:")) return { url: repoUrl };
  const trimmed = token?.trim();
  // Whitespace or a single quote means the token can't be safely embedded in the
  // printf credential helper; treat as no token rather than emit a broken helper.
  if (!trimmed || /[\s']/.test(trimmed)) return { url: repoUrl };
  const repoPath = repoUrl.replace("git@github.com:", "");
  return {
    url: `https://github.com/${repoPath}`,
    credentialHelper: githubTokenCredentialHelper(trimmed),
  };
}
