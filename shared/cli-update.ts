/**
 * The one declaration of how a person updates the NEMAR CLI.
 *
 * The update banner (`src/lib/update-check.ts`) and every Worker message that tells a person to
 * update read the command from here. The banner used to print `bun update -g nemar-cli`, which
 * exits 0 and changes nothing across a minor version: Bun records a caret range (`^0.8.75`) in its
 * global `package.json`, an update stays inside that range, and for a 0.x package a caret range
 * does not admit the next minor. An install of the `latest` tag ignores the recorded range and
 * rewrites it, which `test/update-command-crosses-minor.test.ts` proves against the real `bun`.
 * The Worker's messages named `nemar@latest`, and `nemar` is not this package.
 *
 * `test/update-command-single-declaration.unit.test.ts` fails on a second copy of an update
 * command anywhere in `src/`, `backend/src/` or `shared/`.
 *
 * Imported by the CLI and by the Worker, so this module imports nothing.
 */

/** The package's name on the npm registry. */
export const CLI_PACKAGE_NAME = "nemar-cli";

/** How the running CLI was installed, as far as its script path tells. */
export type CliInstallMethod = "bunx" | "bun" | "npm";

/**
 * The command that moves an installation of `packageName` to the latest release, whatever version
 * it is on. `bun` is also the answer for an installation that was not recognized (a source
 * checkout, a path that names no package manager).
 *
 * `packageName` is a parameter only so that the proof test can run this exact command form
 * against a fixture package; every caller in the product takes the default.
 */
export function cliUpdateCommand(
  method: CliInstallMethod = "bun",
  packageName: string = CLI_PACKAGE_NAME,
): string {
  switch (method) {
    case "bunx":
      return `bunx ${packageName}@latest`;
    case "npm":
      return `npm install -g ${packageName}@latest`;
    case "bun":
      return `bun install -g ${packageName}@latest`;
  }
}
