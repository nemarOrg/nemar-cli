/**
 * An upstream re-pull's new version never passes through the approval's `data_unverified`
 * refusal (ADR 0156; ADR 0111: a re-pull is a reviewed delta merged on `main`, not a publication
 * request). The refusal lives in `runPublicationApproval`, and the only way into it is the
 * `/admin/publish/:id/approve` route. This pins both facts over the source, walking every runtime
 * import, so a re-pull module that one day reached the orchestrator, or a second caller, fails
 * here and must decide by the record, not by the `on` prefix, whether the gate applies.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const SRC = join(import.meta.dir, "../src");
const ORCHESTRATOR = join(SRC, "services/publication-orchestrator.ts");

/** The files a module imports at runtime (type-only imports skipped), resolved to paths. */
function runtimeImports(file: string): string[] {
  const clauses = /^(?:import|export)\s+(type\s+)?([^;]*?)\s*from\s*["'](\.[^"']*)["']/gm;
  const found: string[] = [];
  for (const [, typeOnly, clause, spec] of readFileSync(file, "utf8").matchAll(clauses)) {
    if (typeOnly) continue;
    const named = /^\{([\s\S]*)\}$/.exec((clause ?? "").trim());
    if (named?.[1]?.split(",").every((x) => x.trim() === "" || x.trim().startsWith("type "))) {
      continue;
    }
    const base = resolve(dirname(file), (spec ?? "").replace(/\.js$/, ""));
    const target = [`${base}.ts`, join(base, "index.ts")].find((c) => existsSync(c));
    if (target) found.push(target);
  }
  return found;
}

function closure(entry: string): Set<string> {
  const seen = new Set<string>([entry]);
  const queue = [entry];
  for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
    for (const next of runtimeImports(f)) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  );
}

describe("a re-pull's version is not an approval", () => {
  test("no upstream re-pull module reaches the orchestrator", () => {
    const repull = readdirSync(join(SRC, "services"))
      .filter((f) => f.startsWith("upstream-repull") && f.endsWith(".ts"))
      .map((f) => join(SRC, "services", f));
    expect(repull.length).toBeGreaterThan(5);
    for (const file of repull) {
      expect({ file, reaches: closure(file).has(ORCHESTRATOR) }).toEqual({ file, reaches: false });
    }
  });

  test("runPublicationApproval has one caller: the /approve route", () => {
    const callers = walk(SRC).filter(
      (f) => f !== ORCHESTRATOR && /\brunPublicationApproval\(/.test(readFileSync(f, "utf8")),
    );
    expect(callers.map((f) => f.slice(SRC.length + 1))).toEqual(["routes/admin/publish.ts"]);
    const route = readFileSync(join(SRC, "routes/admin/publish.ts"), "utf8");
    expect(route.match(/\brunPublicationApproval\(/g)).toHaveLength(1);
    expect(route).toContain('admin.post("/publish/:id/approve", zValidator(');
  });
});
