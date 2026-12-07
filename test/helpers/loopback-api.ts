/**
 * The check every shared spawn helper makes before it starts a child: the API address that child
 * will use is on this machine (#2935).
 *
 * The CLI's first request in every command is the pre-action notices read. With no
 * `TEST_API_URL` and a config the CLI reads no `apiUrl` from (`{}`, say), that request goes to
 * the CLI's production default, and a test that meant to be hermetic has reached production. One
 * test did exactly that until #2932 fixed it. So a helper refuses the child before it starts, and
 * the test fails naming the address, instead of finding out afterwards.
 *
 * {@link childApiUrl} does not reimplement how the CLI picks its address: it asks the CLI's own
 * `getApiUrl` (`src/lib/api/client.ts`), with the child's override and a copy of the child's
 * `config.json`, so the CLI's migrations (a flat config with credentials becomes an account; a
 * flat `apiUrl` with nothing else is dropped) run on the copy and never on the child's file. No
 * config directory means the developer's own config, which is never read here.
 */

import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getApiUrl } from "../../src/lib/api/client";

/** The override `getApiUrl` prefers (`API_URL_OVERRIDE_ENV` in `src/lib/api/client.ts`). */
const OVERRIDE = "TEST_API_URL";

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];

function hostnameOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.hostname
      : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `url` is an http(s) address on a loopback host. */
export function isLoopbackUrl(url: string): boolean {
  const host = hostnameOf(url);
  return host !== undefined && LOOPBACK_HOSTNAMES.has(host);
}

/**
 * Whether `url` names a host under `.invalid`, which RFC 6761 reserves so that it never resolves:
 * no direct connection to it can be made. A proxy can still receive the request, so the run-time
 * check accepts such a name only when the child has no proxy beyond this machine. A test that
 * proves the CLI refuses a foreign API before sending anything names one.
 */
export function isInvalidName(url: string): boolean {
  return hostnameOf(url)?.endsWith(".invalid") === true;
}

/** A proxy variable in `env` that names a host beyond this machine, if any. */
function outwardProxy(env: Record<string, string | undefined>): string | undefined {
  for (const name of PROXY_VARIABLES) {
    for (const key of [name, name.toLowerCase()]) {
      const value = env[key];
      if (value && !isLoopbackUrl(value)) return `${key}=${value}`;
    }
  }
  return undefined;
}

/**
 * The API address a CLI child started with `env` would send its requests to, as the CLI's own
 * `getApiUrl` answers it, with where it came from. Undefined when no config directory is set.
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
  const copy = mkdtempSync(join(tmpdir(), "nemar-loopback-api-"));
  // getApiUrl reads both variables on each call; this process's own values are put back before
  // anything else can run, since the call is synchronous.
  const saved = { dir: process.env.NEMAR_CONFIG_DIR, override: process.env[OVERRIDE] };
  try {
    if (existsSync(file)) copyFileSync(file, join(copy, "config.json"));
    process.env.NEMAR_CONFIG_DIR = copy;
    Reflect.deleteProperty(process.env, OVERRIDE);
    try {
      return { url: getApiUrl(), from: `${file} as the CLI reads it` };
    } catch (error) {
      return { url: undefined, from: `${file} (the CLI cannot read it: ${String(error)})` };
    }
  } finally {
    if (saved.dir === undefined) Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
    else process.env.NEMAR_CONFIG_DIR = saved.dir;
    if (saved.override === undefined) Reflect.deleteProperty(process.env, OVERRIDE);
    else process.env[OVERRIDE] = saved.override;
    rmSync(copy, { recursive: true, force: true });
  }
}

/**
 * Throw unless a CLI child started with `env` would reach only a loopback API (or a `.invalid`
 * name, with no proxy beyond this machine). `helper` names the caller in the message.
 */
export function assertLoopbackApi(env: Record<string, string | undefined>, helper: string): void {
  const { url, from } = childApiUrl(env);
  const proxy = outwardProxy(env);
  const allowed =
    url !== undefined && (isLoopbackUrl(url) || (isInvalidName(url) && proxy === undefined));
  if (!allowed) {
    const why = url !== undefined && isInvalidName(url) ? `; the child has ${proxy}` : "";
    throw new Error(
      `${helper}: refusing to start the CLI: its API address would be ${url ?? "unknown"} (from ${from})${why}. Store a loopback apiUrl in the isolated config's active account, or set ${OVERRIDE} to the stand-in.`,
    );
  }
}
