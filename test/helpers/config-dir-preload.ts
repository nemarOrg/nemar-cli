/**
 * Preloaded for every `bun test` run (bunfig.toml and backend/bunfig.toml): a test process that
 * has no NEMAR_CONFIG_DIR gets a fresh temporary one, so no test reads or writes the developer's
 * real ~/.config/nemar (#1349).
 *
 * Why here and not only in test/setup.ts. setup.ts does the same thing, but only for the files
 * that import it; a file that does not, and any child process it spawns with `...process.env`,
 * resolved the real directory through src/lib/config.ts. In CI the unit-pure shards plant an
 * unreadable sentinel there (scripts/ci/home-sentinel.sh), and seven such files failed on it
 * with EACCES. A caller that sets NEMAR_CONFIG_DIR keeps what it set.
 *
 * **The shared directory holds no API key.** Every file in the process, and every child it spawns
 * with `...process.env`, reads the directory made here, so a key one test writes into it signs in
 * every later test in every later file. That is how a dev key reached the production data host
 * (#2822): a live suite stored the admin key here, and a clone test in another file ran signed in
 * without asking to. So after every test, in every file, the hook below looks at this directory's
 * `config.json`; if it holds an `apiKey`, it removes the key and fails that test. A test that
 * needs a stored key makes a directory of its own (`test/helpers/nemar-account.ts`, or the
 * pattern in `test/publish-list-api.test.ts`). Measured with bun 1.4.5: an `afterEach` registered
 * in a preload runs after every test of every file in a multi-file run, nested `describe`s too,
 * and a throw there fails the test. Only a directory this preload made is watched: a caller that
 * names its own NEMAR_CONFIG_DIR is not sharing one by accident.
 * `test/config-dir-preload-guard.unit.test.ts` runs a fixture through `bun test` to prove it.
 */

import { afterEach } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The start of the message a test fails with; the guard's own test matches it. */
export const SHARED_CONFIG_KEY_MESSAGE =
  "config-dir-preload: this test left an API key in the shared test NEMAR_CONFIG_DIR";

let sharedConfigDir: string | undefined;

if (!process.env.NEMAR_CONFIG_DIR) {
  sharedConfigDir = mkdtempSync(join(tmpdir(), "nemar-test-cfg-"));
  process.env.NEMAR_CONFIG_DIR = sharedConfigDir;
}

type Stored = { apiKey?: unknown; accounts?: Record<string, { apiKey?: unknown } | null> };

function hasKey(holder: { apiKey?: unknown } | null | undefined): boolean {
  return typeof holder?.apiKey === "string" && holder.apiKey !== "";
}

/** Remove every stored key from the shared config. True when there was one. */
function removeStoredKeys(file: string): boolean {
  let stored: Stored;
  try {
    stored = JSON.parse(readFileSync(file, "utf8")) as Stored;
  } catch {
    return false; // no file yet, or not JSON: no key a later test could read either
  }
  if (stored === null || typeof stored !== "object") return false;
  let found = false;
  if (hasKey(stored)) {
    found = true;
    delete stored.apiKey;
  }
  for (const account of Object.values(stored.accounts ?? {})) {
    if (account && typeof account === "object" && hasKey(account)) {
      found = true;
      delete account.apiKey;
    }
  }
  if (found) writeFileSync(file, `${JSON.stringify(stored, null, "\t")}\n`, { mode: 0o600 });
  return found;
}

if (sharedConfigDir !== undefined) {
  const file = join(sharedConfigDir, "config.json");
  afterEach(() => {
    if (removeStoredKeys(file)) {
      throw new Error(
        `${SHARED_CONFIG_KEY_MESSAGE} (${file}); the key was removed. Every later test in this process would run signed in with it (#2822). Store a key only in a config directory of the test's own (test/helpers/nemar-account.ts).`,
      );
    }
  });
}
