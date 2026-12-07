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
 * `config.json`, so the CLI's migrations run on the copy and never on the child's file. Those
 * migrations decide which `apiUrl` counts: a flat config with an `apiKey` or `username` becomes an
 * account that keeps its `apiUrl`; a flat `apiUrl` alone is ignored (the CLI uses production); a
 * flat `apiUrl` beside `accounts` is dropped. No config directory means the developer's own
 * config, which is never read here.
 *
 * A proxy in the child's environment carries any request out, loopback ones included (Bun sends
 * 127.0.0.1 and localhost through it unless `NO_PROXY` covers them), so a proxy beyond this
 * machine is refused unless `NO_PROXY` covers the API's host.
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
 * check applies the same proxy rule to it as to a loopback host. A test that proves the CLI
 * refuses a foreign API before sending anything names one.
 */
export function isInvalidName(url: string): boolean {
  return hostnameOf(url)?.endsWith(".invalid") === true;
}

/** A proxy variable in `env` that names a host beyond this machine, if any, as `NAME=value`. */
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
 * Whether the child's `NO_PROXY` (either case) keeps requests to `url` off the proxy: an entry
 * `*`, or an entry naming the URL's host exactly (a port on the entry is ignored).
 */
function noProxyCovers(env: Record<string, string | undefined>, url: string): boolean {
  const host = hostnameOf(url)?.replace(/^\[|\]$/g, "");
  if (host === undefined) return false;
  const entries = [env.NO_PROXY, env.no_proxy]
    .filter((v): v is string => typeof v === "string")
    .flatMap((v) => v.split(","))
    .map((e) => e.trim())
    .filter((e) => e !== "");
  return entries.some((entry) => {
    if (entry === "*") return true;
    const bare = entry.startsWith("[") ? entry.replace(/\]:\d+$/, "]") : entry.replace(/:\d+$/, "");
    return bare.replace(/^\[|\]$/g, "") === host;
  });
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
  const present = existsSync(file);
  const copy = mkdtempSync(join(tmpdir(), "nemar-guard-copy-"));
  // getApiUrl reads both variables on each call; this process's own values are put back before
  // anything else can run, since the call is synchronous. The CLI's migrations report on
  // console.error; that is muted for the call, the child's own run prints its own.
  const saved = { dir: process.env.NEMAR_CONFIG_DIR, override: process.env[OVERRIDE] };
  const savedError = console.error;
  try {
    if (present) copyFileSync(file, join(copy, "config.json"));
    process.env.NEMAR_CONFIG_DIR = copy;
    Reflect.deleteProperty(process.env, OVERRIDE);
    console.error = () => {};
    try {
      const url = getApiUrl();
      return { url, from: present ? `${file} as the CLI reads it` : `${file} (absent)` };
    } catch (error) {
      const why = String(error instanceof Error ? error.message : error).replaceAll(
        join(copy, "config.json"),
        file,
      );
      return { url: undefined, from: `${file} (the CLI cannot read it: ${why})` };
    }
  } finally {
    console.error = savedError;
    if (saved.dir === undefined) Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
    else process.env.NEMAR_CONFIG_DIR = saved.dir;
    if (saved.override === undefined) Reflect.deleteProperty(process.env, OVERRIDE);
    else process.env[OVERRIDE] = saved.override;
    rmSync(copy, { recursive: true, force: true });
  }
}

/**
 * Throw unless a CLI child started with `env` would reach only a loopback API or a `.invalid`
 * name, and no proxy beyond this machine would carry it there (one is allowed only when the
 * child's `NO_PROXY` covers the API's host). `helper` names the caller in the message.
 */
export function assertLoopbackApi(env: Record<string, string | undefined>, helper: string): void {
  const { url, from } = childApiUrl(env);
  const proxy = outwardProxy(env);
  const local = url !== undefined && (isLoopbackUrl(url) || isInvalidName(url));
  const proxied = local && proxy !== undefined && !noProxyCovers(env, url);
  if (!local || proxied) {
    const why = proxied ? `; the child has ${proxy} and no NO_PROXY entry for its host` : "";
    throw new Error(
      `${helper}: refusing to start the CLI: its API address would be ${url ?? "unknown"} (from ${from})${why}. Store a loopback apiUrl in the isolated config's active account, or set ${OVERRIDE} to the stand-in.`,
    );
  }
}
