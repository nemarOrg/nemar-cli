/**
 * No test that spawns the CLI writes it a config that sends it past this machine (#2935).
 *
 * The CLI's first request in every command is the pre-action notices read, sent to the API
 * override variable ({@link OVERRIDE}) when the child has it and otherwise to the stored `apiUrl` of the config's active account, whose
 * default is production. A test once spawned the CLI with an isolated config holding `{}` and no
 * override, and every run sent `GET /notices` to the production API. The shared spawn helpers
 * now refuse such a child at run time (`test/helpers/loopback-api.ts`); this scan holds the same
 * rule for the tests that write their own config, before anything runs.
 *
 * It reads every `.ts` file under `test/` that starts the CLI (names `src/index.ts`, or imports a
 * shared spawn helper) and finds each write of a `config.json`. A write passes when:
 *  - an `apiUrl` is named in the call or above it in the function that makes it (where the object
 *    or the function's parameters are built), or the file hands the override to its children,
 *    which the CLI prefers over any stored address; and
 *  - every http(s) address written as a literal in the call, or given to the override, is
 *    loopback.
 *
 * Out of scope, by design: files that import `./setup`. That is the live tier, whose children
 * inherit the override that `test/setup.ts` decides (`test/live-target.ts`: the declared
 * target, or a dead loopback address when that target is production). And a scan of text proves
 * that an address is named near the write, not what it evaluates to: the helpers' run-time check
 * is what sees the value.
 *
 * The variable's name is built, never written out in this file: the workflow routes any test file
 * that spells it to the live tier.
 *
 * CI TIER: unit-pure. Offline: it reads source files from disk and runs nothing.
 */
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { assertLoopbackApi, isLoopbackUrl } from "./helpers/loopback-api";

const ROOT = new URL("..", import.meta.url).pathname;
const WINDOW = 15;

const STARTS_CLI =
  /src\/index\.ts|["'`]src["'`]\s*,\s*["'`]index\.ts["'`]|from\s+["']\.\/helpers\/(?:isolated-cli|pending-cli|admin-publish-cli|repull-pr-world|zarr-engine-standin)["']/;
const LIVE_TIER = /from\s+["']\.\/setup["']/;
/** The environment variable the CLI prefers over any stored address (`API_URL_OVERRIDE_ENV`). */
const OVERRIDE = ["TEST", "API", "URL"].join("_");
const HANDS_OVERRIDE = new RegExp(`\\b${OVERRIDE}\\s*:|\\[API_URL_OVERRIDE_ENV\\]\\s*:`);
const OVERRIDE_LITERAL = new RegExp(
  `\\b${OVERRIDE}\\s*:\\s*["'\`](https?:\\/\\/[^"'\`\\s]+)["'\`]`,
  "g",
);
const URL_LITERAL = /["'`](https?:\/\/[^"'`\s]+)/g;
/** A line that starts a function: a declaration, or an arrow or method whose body opens on it. */
const FUNCTION_START =
  /\bfunction\b|=>\s*\{\s*$|^\s*(?:async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*(?::[^{]*)?\{\s*$/;
const WRITE = /\b(?:writeFileSync|Bun\.write)\s*\(/g;
/** A name assigned a path that ends in the CLI's config file: `const configFile = join(d, "config.json")`. */
const CONFIG_PATH_NAME = /\b([A-Za-z_$][\w$]*)\s*[:=]\s*[^;\n]*["'`]config\.json["'`]/g;

/** The argument text of the call whose opening parenthesis ends just before `open`. */
function callAt(text: string, open: number): string {
  let depth = 1;
  let i = open;
  while (i < text.length && depth > 0) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    i++;
  }
  return text.slice(open, i);
}

/** The first argument of a call's text (after its opening parenthesis), up to the first top-level comma. */
function firstArgument(args: string): string {
  let depth = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) return args.slice(0, i);
  }
  return args;
}

/**
 * The lines above line index `at` that belong to the function it sits in: back to the line that
 * starts that function, which is included (its parameters may carry the address), and never more
 * than {@link WINDOW} lines. A file-level write gets none.
 */
function enclosingLines(lines: string[], at: number): string[] {
  for (let i = at - 1; i >= Math.max(0, at - WINDOW); i--) {
    if (/^\S/.test(lines[i]) && !/^[})\]]/.test(lines[i])) {
      return FUNCTION_START.test(lines[i]) ? lines.slice(i, at) : [];
    }
    if (FUNCTION_START.test(lines[i])) return lines.slice(i, at);
  }
  return lines.slice(Math.max(0, at - WINDOW), at);
}

/** A literal address with each template placeholder (`${server.port}`) read as a digit. */
function hostOf(literal: string): string {
  return literal.replace(/\$\{[^}]*\}/g, "1");
}

/** What is wrong with the CLI configs `text` writes, as `file:line: reason` lines. */
function findings(file: string, text: string): string[] {
  if (!STARTS_CLI.test(text) || LIVE_TIER.test(text)) return [];
  const out: string[] = [];
  const lineOf = (index: number) => text.slice(0, index).split("\n").length;
  const handsOverride = HANDS_OVERRIDE.test(text);
  for (const m of text.matchAll(OVERRIDE_LITERAL)) {
    if (!isLoopbackUrl(hostOf(m[1]))) {
      out.push(`${file}:${lineOf(m.index)}: ${OVERRIDE} is not loopback: ${m[1]}`);
    }
  }
  const configNames = new Set([...text.matchAll(CONFIG_PATH_NAME)].map((m) => m[1]));
  const lines = text.split("\n");
  for (const m of text.matchAll(WRITE)) {
    const call = callAt(text, m.index + m[0].length);
    const target = firstArgument(call);
    const lastName = /([A-Za-z_$][\w$]*)\s*(?:\(\s*\))?\s*$/.exec(target.trim())?.[1];
    const isConfig =
      (/["'`]config\.json["'`]/.test(target) && !/\.nemar/.test(target)) ||
      (lastName !== undefined && configNames.has(lastName));
    if (!isConfig) continue;
    const line = lineOf(m.index);
    for (const u of call.matchAll(URL_LITERAL)) {
      if (!isLoopbackUrl(hostOf(u[1]))) out.push(`${file}:${line}: the config names ${u[1]}`);
    }
    const before = enclosingLines(lines, line - 1).join("\n");
    if (!/\bapiUrl\b/.test(call) && !/\bapiUrl\b/.test(before) && !handsOverride) {
      out.push(
        `${file}:${line}: writes a CLI config with no apiUrl, and the file sets no ${OVERRIDE}`,
      );
    }
  }
  return out;
}

function testFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".ts")) out.push(path);
    }
  };
  walk(join(ROOT, "test"));
  // This file holds the bad shapes as text, for the cases that prove the scan can fail.
  return out.filter((path) => path !== import.meta.path);
}

const SPAWN_LINE = 'const r = spawn({ cmd: ["bun", "run", join(ROOT, "src", "index.ts")] });';

describe("spawned CLI configs", () => {
  test("the scan flags the config that reached production: {} and no override", () => {
    const text = `${SPAWN_LINE}\nwriteFileSync(join(dir, "config.json"), "{}");\n`;
    expect(findings("t.ts", text)).toEqual([
      `t.ts:2: writes a CLI config with no apiUrl, and the file sets no ${OVERRIDE}`,
    ]);
  });

  test("the scan flags a stored address that is not loopback, and an override that is not", () => {
    const text = [
      SPAWN_LINE,
      'const configFile = join(dir, "config.json");',
      'writeFileSync(configFile, JSON.stringify({ apiUrl: "https://api.nemar.org" }));',
      `const env = { ${OVERRIDE}: "https://example.com" };`,
    ].join("\n");
    expect(findings("t.ts", text)).toEqual([
      `t.ts:4: ${OVERRIDE} is not loopback: https://example.com`,
      "t.ts:3: the config names https://api.nemar.org",
    ]);
  });

  test("the scan passes a loopback apiUrl, an override, and a file that does not start the CLI", () => {
    const stored = `${SPAWN_LINE}\nwriteFileSync(join(d, "config.json"), JSON.stringify({ apiUrl: "http://127.0.0.1:1" }));`;
    const overridden = `${SPAWN_LINE}\nwriteFileSync(join(d, "config.json"), "{}");\nconst env = { ${OVERRIDE}: url };`;
    const noCli = 'writeFileSync(join(d, "config.json"), "{}");';
    expect(findings("t.ts", stored)).toEqual([]);
    expect(findings("t.ts", overridden)).toEqual([]);
    expect(findings("t.ts", noCli)).toEqual([]);
  });

  const files = testFiles();
  const scanned = files.filter((f) => {
    const text = readFileSync(f, "utf8");
    return STARTS_CLI.test(text) && !LIVE_TIER.test(text) && /["'`]config\.json["'`]/.test(text);
  });

  test("the scan finds the spawn tests that write a config, so an empty comparison cannot pass", () => {
    expect(scanned.length).toBeGreaterThan(40);
  });

  test("no spawn test writes a CLI config that sends the CLI past this machine", () => {
    const found = files.flatMap((f) => findings(relative(ROOT, f), readFileSync(f, "utf8")));
    expect(found).toEqual([]);
  });
});

describe("assertLoopbackApi, the shared spawn helpers' check", () => {
  const scratch = mkdtempSync(join(tmpdir(), "nemar-loopback-api-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  let n = 0;
  /** A config directory holding `content` as its config.json, or none when `content` is null. */
  const dir = (content: string | null): string => {
    const made = join(scratch, String(n++));
    mkdirSync(made);
    if (content !== null) writeFileSync(join(made, "config.json"), content);
    return made;
  };
  const account = (apiUrl?: string) =>
    JSON.stringify({
      activeAccount: "a",
      accounts: { a: { apiKey: "k", ...(apiUrl ? { apiUrl } : {}) } },
    });
  const refuses = (env: Record<string, string | undefined>) =>
    expect(() => assertLoopbackApi(env, "t")).toThrow("refusing to start the CLI");

  test("refuses the config that reached production: {} and no override", () => {
    refuses({ NEMAR_CONFIG_DIR: dir("{}") });
  });

  test("refuses an account with no apiUrl, a foreign one, no config file, no config directory, and an unreadable file", () => {
    refuses({ NEMAR_CONFIG_DIR: dir(account()) });
    refuses({ NEMAR_CONFIG_DIR: dir(account("https://api.nemar.org")) });
    refuses({ NEMAR_CONFIG_DIR: dir(null) });
    refuses({});
    refuses({ NEMAR_CONFIG_DIR: dir("{garbage") });
  });

  test("refuses a foreign override even over a loopback config, as the CLI prefers the override", () => {
    refuses({
      NEMAR_CONFIG_DIR: dir(account("http://127.0.0.1:1")),
      [OVERRIDE]: "https://nemar-api-dev.sccn-org.workers.dev",
    });
  });

  test("passes a loopback account, the legacy single-account shape, and a loopback override", () => {
    assertLoopbackApi({ NEMAR_CONFIG_DIR: dir(account("http://localhost:4000")) }, "t");
    assertLoopbackApi(
      { NEMAR_CONFIG_DIR: dir(JSON.stringify({ apiUrl: "http://127.0.0.1:9" })) },
      "t",
    );
    assertLoopbackApi({ NEMAR_CONFIG_DIR: dir("{}"), [OVERRIDE]: "http://[::1]:5" }, "t");
    assertLoopbackApi(
      { NEMAR_CONFIG_DIR: dir("{}"), [OVERRIDE]: "https://api.nemar.org.x.invalid" },
      "t",
    );
  });
});
