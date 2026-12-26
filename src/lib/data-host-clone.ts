/**
 * Cloning a dataset from an authenticated NEMAR data host, and recognizing such a clone later
 * (ADR 0114). Which backend holds a dataset is `src/lib/backends.ts`'s to find.
 *
 * A data host serves a dataset's git repository behind the same access check as the API, at the
 * `git` route of its descriptor, and its annexed objects at `<origin>/o/<id>/<key>`. The CLI
 * reaches the repository with a git credential helper (`nemar auth git-credential`) set for that one
 * origin, and the objects through the `git-annex-remote-nemar` special remote that the
 * repository declares in its `git-annex` branch with `autoenable=true`.
 *
 * Nothing here sends the API key: the helper and the special remote do, each only to an origin on
 * the allow-list in `src/lib/data-hosts.ts`.
 */

import { constants, accessSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { BackendPath } from "../../shared/contract/backend.js";
import { type DataHostOptions, type VettedOrigin, dataHostOriginOfUrl } from "./data-hosts.js";
import { ANNEX_CLONE_DESCRIPTION } from "./git-annex/init.js";
import { runCommand } from "./git-annex/run-command.js";
import { plain } from "./terminal-text.js";

/** `NEMAR_CREDENTIAL_HELPER` named something that is not a program. */
export class CredentialHelperError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialHelperError";
  }
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The shell command git runs as the credential helper: `!nemar auth git-credential`.
 *
 * `NEMAR_CREDENTIAL_HELPER` names the program in place of `nemar` (an unusual install, or a test
 * whose `nemar` is not on `PATH`); the arguments `auth git-credential` are still added. It must
 * be an absolute path to an executable file, or a bare command word with no `/` (letters,
 * digits, `.`, `_`, `-`); anything else throws {@link CredentialHelperError}, because the value
 * ends up in the clone's `.git/config` and is run by git through a shell.
 *
 * Without it, `nemar` is used when it is on `PATH` (looked up in `env`'s `PATH`), since a bare
 * name survives a reinstall, and the running program's own path when it is not.
 */
export function credentialHelperCommand(
  env: Record<string, string | undefined> = process.env,
): string {
  const override = env.NEMAR_CREDENTIAL_HELPER?.trim();
  if (override) {
    if (isAbsolute(override)) {
      if (!isExecutableFile(override)) {
        throw new CredentialHelperError(
          "NEMAR_CREDENTIAL_HELPER is not an executable file; give an absolute path to the program or a bare command name.",
        );
      }
      return `!${shellQuote(override)} auth git-credential`;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(override)) {
      throw new CredentialHelperError(
        "NEMAR_CREDENTIAL_HELPER must be an absolute path to an executable or a bare command name with no slash.",
      );
    }
    return `!${override} auth git-credential`;
  }
  if (Bun.which("nemar", { PATH: env.PATH ?? "" })) return "!nemar auth git-credential";
  const script = process.argv[1];
  if (script) return `!${shellQuote(process.execPath)} ${shellQuote(script)} auth git-credential`;
  return "!nemar auth git-credential";
}

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export interface DataHostCloneResult {
  success: boolean;
  error?: string;
}

/**
 * Clone the repository at `path` of the data host `origin` into `outputPath` and initialize
 * git-annex.
 *
 * The credential helper is passed with the clone's own `-c`, which git uses for the fetch and
 * keeps in the clone's config (`credential.<origin>.helper`, scoped to the origin), preceded by
 * an empty helper that resets the list git has collected from lower-priority files: without it
 * a keychain helper configured for all hosts would be offered the key to store. The key itself
 * is never written anywhere.
 */
export async function cloneFromDataHost(
  origin: VettedOrigin,
  path: BackendPath,
  outputPath: string,
  helper: string = credentialHelperCommand(),
): Promise<DataHostCloneResult> {
  const helperKey = `credential.${origin}.helper`;
  // `clone -c`, after the subcommand: git applies it to the new repository before it fetches
  // and keeps it in that repository's config. (`git -c ... clone` would apply to this run only.)
  const clone = await runCommand([
    "git",
    "clone",
    "-c",
    `${helperKey}=`,
    "-c",
    `${helperKey}=${helper}`,
    `${origin}${path}`,
    outputPath,
  ]);
  if (clone.exitCode !== 0) {
    return { success: false, error: plain(clone.stderr).trim() || "Failed to clone dataset" };
  }

  // A user's clone, so it autoenables the repository's `nemar` remote, which downloads need (the
  // clone policy of #2675). git-annex 10.20261113 and later leaves it `automatic`, which still
  // lets `git annex get` read from it; only a write or a push waits on `verifyremote`.
  const init = await runCommand(["git", "annex", "init", ANNEX_CLONE_DESCRIPTION], {
    cwd: outputPath,
  });
  if (init.exitCode !== 0) {
    const check = await runCommand(["git", "annex", "info"], { cwd: outputPath });
    if (check.exitCode !== 0) {
      return {
        success: false,
        error: `Cloned repository but git-annex initialization failed: ${plain(init.stderr).trim()}`,
      };
    }
  }
  return { success: true };
}

/** True when the repository has a remote whose special remote program is `git-annex-remote-nemar`. */
export async function declaresNemarRemote(repoPath: string): Promise<boolean> {
  const { stdout, exitCode } = await runCommand(
    ["git", "config", "--get-regexp", "^remote\\..+\\.annex-externaltype$"],
    { cwd: repoPath },
  );
  if (exitCode !== 0) return false;
  return stdout.split("\n").some((line) => line.trim().split(/\s+/)[1]?.toLowerCase() === "nemar");
}

/** True when the special remote program git-annex would run is on `PATH` (the one in `env`). */
export function specialRemoteOnPath(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Bun.which("git-annex-remote-nemar", { PATH: env.PATH ?? "" }) !== null;
}

/**
 * The allow-listed data host that the repository at `repoPath` was cloned from, or null for every
 * other clone, judged by the origin of its `origin` URL alone. The path is not judged, because
 * where a backend keeps its repositories is its descriptor's to say. Nothing else in the repository
 * is consulted: it is the user's own clone, but the decision to send the key still rests on the
 * origin being on the CLI's list.
 */
export async function detectDataHostClone(
  repoPath: string,
  options: DataHostOptions = {},
): Promise<VettedOrigin | null> {
  const { stdout, exitCode } = await runCommand(["git", "remote", "get-url", "origin"], {
    cwd: repoPath,
  });
  return exitCode === 0 ? dataHostOriginOfUrl(stdout.trim(), options) : null;
}
