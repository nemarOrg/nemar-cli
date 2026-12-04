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
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.NEMAR_CONFIG_DIR) {
  process.env.NEMAR_CONFIG_DIR = mkdtempSync(join(tmpdir(), "nemar-test-cfg-"));
}
