/**
 * The check every shared spawn helper makes before it starts a child: the API address that child
 * will use is on this machine (#2935).
 *
 * The CLI's first request in every command is the pre-action notices read. With no
 * `TEST_API_URL` and a config whose active account stores no `apiUrl` (`{}`, say), that request
 * goes to the CLI's production default, and a test that meant to be hermetic has reached
 * production. One test did exactly that until #2932 fixed it. So a helper refuses the child
 * before it starts, and the test fails naming the address, instead of finding out afterwards.
 *
 * {@link childApiUrl} resolves the address the way `getApiUrl` in `src/lib/api/client.ts` does
 * for a source checkout: `TEST_API_URL` when it is set, otherwise the stored `apiUrl` of the
 * config's active account. Nothing else counts: no config directory means the developer's own
 * config, and a config that cannot be read confirms nothing.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The override `getApiUrl` prefers (`API_URL_OVERRIDE_ENV` in `src/lib/api/client.ts`). */
const OVERRIDE = "TEST_API_URL";

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Whether `url` is an http(s) address a request cannot leave this machine for: a loopback host,
 * or a name under `.invalid`, which RFC 6761 reserves so that it never resolves (a test that
 * proves the CLI refuses a foreign API before sending anything names one).
 */
export function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (LOOPBACK_HOSTNAMES.has(parsed.hostname) || parsed.hostname.endsWith(".invalid"))
    );
  } catch {
    return false;
  }
}

/**
 * The API address a CLI child started with `env` would send its requests to, with where it came
 * from; `url` is undefined when nothing names one, which for the CLI means production.
 */
export function childApiUrl(env: Record<string, string | undefined>): {
  url: string | undefined;
  from: string;
} {
  const override = env[OVERRIDE];
  if (override) return { url: override, from: OVERRIDE };
  const dir = env.NEMAR_CONFIG_DIR;
  if (!dir) return { url: undefined, from: "no NEMAR_CONFIG_DIR (the developer's own config)" };
  const file = join(dir, "config.json");
  if (!existsSync(file)) return { url: undefined, from: `${file} (absent)` };
  let config: { apiUrl?: unknown; activeAccount?: unknown; accounts?: unknown };
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { url: undefined, from: `${file} (not JSON)` };
  }
  const accounts = config.accounts as Record<string, { apiUrl?: unknown }> | undefined;
  const stored =
    accounts && typeof config.activeAccount === "string"
      ? accounts[config.activeAccount]?.apiUrl
      : config.apiUrl;
  return { url: typeof stored === "string" ? stored : undefined, from: file };
}

/**
 * Throw unless a CLI child started with `env` would reach only a loopback API. `helper` names the
 * caller in the message.
 */
export function assertLoopbackApi(env: Record<string, string | undefined>, helper: string): void {
  const { url, from } = childApiUrl(env);
  if (url === undefined || !isLoopbackUrl(url)) {
    throw new Error(
      `${helper}: refusing to start the CLI: its API address would be ${url ?? "the production default"} (from ${from}). Store a loopback apiUrl in the isolated config, or set ${OVERRIDE} to the stand-in.`,
    );
  }
}
