/**
 * The declared update command moves a global install across a 0.x minor version, and the command
 * the banner used to print does not (#2212).
 *
 * The banner printed `bun update -g nemar-cli`. A person on 0.8.75 ran it, it exited 0, and the
 * installation stayed on 0.8.75 while 0.10.25 was current: `bun install -g <name>` records a caret
 * range (`^0.8.75`) in Bun's global `package.json`, `bun update -g` stays inside the recorded
 * range, and in a 0.x package a caret range does not admit the next minor. This file runs both
 * command forms with the real `bun` and reads the installed version after each.
 *
 * The registry is a `Bun.serve` on 127.0.0.1 that serves one fixture package, which is not the
 * CLI and has no dependencies; `BUN_INSTALL`, `HOME`, Bun's cache and the temporary directory are
 * all inside one fresh directory; the child's environment is built from nothing. That
 * environment names the loopback registry as the only registry and a proxy on a closed loopback
 * port for every other host, so a lookup that strayed to another host would fail instead of
 * leaving the machine. The registry also records every request, and the last test fails on a
 * path it does not serve.
 *
 * Before the declared command runs, the test removes Bun's cache directory. Bun keeps a
 * registry manifest on disk and resolves `latest` from that copy for some minutes (Bun 1.4.3 does
 * so whatever `Cache-Control` the registry sent, and then asks the registry nothing), so an
 * install made seconds after the first one would not see the newer release at all. A person who
 * reads the banner installed long ago; an absent manifest is their situation. The declared
 * command itself runs exactly as shipped, with no cache flag.
 *
 * The tests are sequential steps of one scenario (install, old command, declared command,
 * request log): each depends on the state the one before left, so one of them selected alone
 * with `-t` fails or proves nothing. Run the file whole.
 *
 * The declared command is built by `cliUpdateCommand`, the function the banner calls, with the
 * fixture's name in place of the package's, so the command form under test is the shipped one.
 *
 * CI TIER: process. It spawns `bun` several times and serves a registry on a loopback port.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_PACKAGE_NAME, cliUpdateCommand } from "../shared/cli-update";

/** Not the CLI's name, and not a name anyone would publish. */
const FIXTURE = "nemar-update-proof-fixture";
const OLD = "0.8.0";
const NEW = "0.10.0";

const TIMEOUT_MS = 60_000;
const DEAD_PROXY = "http://127.0.0.1:9";

let root: string;
let env: Record<string, string>;
let server: ReturnType<typeof Bun.serve>;
/** The versions the registry lists; `latest` is the last one. */
let published: string[] = [];
const tarballs = new Map<string, Uint8Array>();
const requests: string[] = [];
const unserved: string[] = [];
/** Every child started here, so that one still running when the suite ends is killed. */
const children: ReturnType<typeof Bun.spawn>[] = [];

/** Run the real `bun` with the built environment. Async, because the registry is in this process. */
async function bun(args: string[], cwd: string): Promise<{ exitCode: number; output: string }> {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  children.push(child);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout as ReadableStream).text(),
    new Response(child.stderr as ReadableStream).text(),
    child.exited,
  ]);
  return { exitCode, output: stdout + stderr };
}

/** Run a printed command line. Every form under test starts with `bun` and has no quoting. */
async function runCommandLine(line: string): Promise<{ exitCode: number; output: string }> {
  const [program, ...args] = line.split(" ");
  expect(program).toBe("bun");
  return bun(args, join(root, "home"));
}

/** The version of the fixture that is installed globally, read from its own package.json. */
function installedVersion(): string {
  const manifest = join(root, "bun", "install", "global", "node_modules", FIXTURE, "package.json");
  return (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
}

/** The range Bun recorded for the fixture in its global package.json. */
function recordedRange(): string {
  const manifest = join(root, "bun", "install", "global", "package.json");
  const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
    dependencies?: Record<string, string>;
  };
  return parsed.dependencies?.[FIXTURE] ?? "";
}

function packument(): Response {
  const versions: Record<string, unknown> = {};
  for (const version of published) {
    const tarball = tarballs.get(version) as Uint8Array;
    versions[version] = {
      name: FIXTURE,
      version,
      main: "index.js",
      dist: {
        tarball: `http://127.0.0.1:${server.port}/tarballs/${version}.tgz`,
        shasum: createHash("sha1").update(tarball).digest("hex"),
        integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
      },
    };
  }
  return Response.json({
    name: FIXTURE,
    "dist-tags": { latest: published[published.length - 1] },
    versions,
  });
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "nemar-update-proof-")));
  for (const dir of ["home", "bun", "cache", "tmp"]) mkdirSync(join(root, dir));
  env = {
    PATH: "/usr/bin:/bin",
    HOME: join(root, "home"),
    BUN_INSTALL: join(root, "bun"),
    BUN_INSTALL_CACHE_DIR: join(root, "cache"),
    TMPDIR: join(root, "tmp"),
    NO_COLOR: "1",
    // Port 9 (discard) is closed on a loopback interface: a request for any other host is sent
    // to this proxy and fails. The registry's own address is exempt.
    HTTP_PROXY: DEAD_PROXY,
    HTTPS_PROXY: DEAD_PROXY,
    http_proxy: DEAD_PROXY,
    https_proxy: DEAD_PROXY,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  };

  // The two releases of the fixture, packed by `bun pm pack` (no registry is configured yet,
  // and packing asks for none).
  for (const version of [OLD, NEW]) {
    const dir = join(root, `fixture-${version}`);
    mkdirSync(dir);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: FIXTURE, version, main: "index.js" }),
    );
    writeFileSync(join(dir, "index.js"), `module.exports = ${JSON.stringify(version)};\n`);
    const packed = await bun(["pm", "pack", "--destination", dir], dir);
    if (packed.exitCode !== 0) throw new Error(`bun pm pack failed: ${packed.output}`);
    const tgz = readdirSync(dir).find((f) => f.endsWith(".tgz"));
    if (!tgz) throw new Error(`bun pm pack wrote no tarball: ${packed.output}`);
    tarballs.set(version, new Uint8Array(readFileSync(join(dir, tgz))));
  }

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(path);
      if (path === `/${FIXTURE}`) return packument();
      const tarball = tarballs.get(path.match(/^\/tarballs\/(.+)\.tgz$/)?.[1] ?? "");
      if (tarball) return new Response(tarball);
      unserved.push(path);
      return new Response("not found", { status: 404 });
    },
  });
  env.BUN_CONFIG_REGISTRY = `http://127.0.0.1:${server.port}/`;
}, TIMEOUT_MS);

afterAll(() => {
  for (const child of children) {
    if (child.exitCode === null) child.kill();
  }
  server?.stop(true);
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("updating a global install across a 0.x minor version (#2212)", () => {
  test("the fixture is not the CLI, and the declared command is an install of the latest tag", () => {
    expect(FIXTURE).not.toBe(CLI_PACKAGE_NAME);
    expect(cliUpdateCommand("bun")).toBe("bun install -g nemar-cli@latest");
    expect(cliUpdateCommand("bun", FIXTURE)).toBe(`bun install -g ${FIXTURE}@latest`);
  });

  test(
    `the plain install a person once ran leaves ${OLD} under a caret range`,
    async () => {
      published = [OLD];
      const installed = await runCommandLine(`bun install -g ${FIXTURE}`);
      expect(installed.exitCode, installed.output).toBe(0);
      expect(installedVersion()).toBe(OLD);
      // The whole defect follows from this recorded range.
      expect(recordedRange()).toBe(`^${OLD}`);
    },
    TIMEOUT_MS,
  );

  test(
    `the old banner's command exits 0 and leaves ${OLD} installed once ${NEW} is the latest`,
    async () => {
      published = [OLD, NEW];
      const before = requests.length;
      const updated = await runCommandLine(`bun update -g ${FIXTURE}`);
      expect(updated.exitCode, updated.output).toBe(0);
      // It did ask the registry, and the answer listed the newer release: it stayed by choice.
      expect(requests.slice(before)).toContain(`/${FIXTURE}`);
      expect(installedVersion()).toBe(OLD);
      expect(recordedRange()).toBe(`^${OLD}`);
    },
    TIMEOUT_MS,
  );

  test(
    `the declared command installs ${NEW} and rewrites the recorded range`,
    async () => {
      expect(installedVersion()).toBe(OLD);
      // Time has passed since the first install: no manifest is left on disk (see the header).
      rmSync(join(root, "cache"), { recursive: true, force: true });
      const before = requests.length;
      const updated = await runCommandLine(cliUpdateCommand("bun", FIXTURE));
      expect(updated.exitCode, updated.output).toBe(0);
      expect(requests.slice(before)).toContain(`/${FIXTURE}`);
      expect(installedVersion()).toBe(NEW);
      expect(recordedRange()).toBe(`^${NEW}`);
    },
    TIMEOUT_MS,
  );

  test("every request reached the loopback registry and was one it serves", () => {
    expect(requests).toContain(`/tarballs/${OLD}.tgz`);
    expect(requests).toContain(`/tarballs/${NEW}.tgz`);
    expect(unserved).toEqual([]);
  });
});
