/**
 * The install docs (#1449): `bun install -g nemar-cli` can leave the `nemar` command without its
 * executable bit on some Bun versions (the reporter hit it on two machines), and the README must
 * say so and give the one-line fix. The published tarball itself ships `dist/index.js` without the
 * bit (the build rewrites the file through `sed` and `mv`); Bun 1.4.x sets the bit at link time, so the
 * workaround is documented rather than reproduced here.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const README = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8");

const section = (heading: string): string => {
  const start = README.indexOf(heading);
  if (start === -1) return "";
  const rest = README.slice(start + heading.length);
  const next = rest.search(/\n#{2,3} /);
  return next === -1 ? rest : rest.slice(0, next);
};

describe("README install docs (#1449)", () => {
  const installIssues = section("### Installation Issues");

  test("Troubleshooting has an Installation Issues section", () => {
    expect(installIssues).not.toBe("");
  });

  test("it names the permission-denied symptom and the chmod fix", () => {
    expect(installIssues).toContain("permission denied");
    expect(installIssues).toContain('chmod +x "$(bun pm bin -g)/nemar"');
  });

  test("the Installation section points at it", () => {
    const install = section("\n## Installation\n");
    expect(install).toContain("bun install -g nemar-cli");
    expect(install).toContain("(#installation-issues)");
  });
});
