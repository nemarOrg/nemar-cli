/**
 * The callers of the account-claim purge, held to the list the module documents (#2691; the ADR
 * "An existing account is recovered by proving the iD it lists"), in the manner of
 * `oidc-cascade-callers.test.ts`.
 *
 * `ACCOUNT_CLAIMS_PURGE_SQL` (services/account-claim.ts) deletes an account's open claims, each a
 * live chance to attach an ORCID sign-in record and sign in. Every path that ends an account for
 * good runs it in its own batch; the docblock names those paths and spells their count, and the
 * count is load-bearing because the next person to add a path reads it to learn whether theirs is
 * one more. This test reads the syntax tree of `backend/src` and fails when the code and the list
 * differ in either direction:
 *
 *   - a use of the constant (however it is imported: by name, aliased, or through a namespace)
 *     inside a function the list does not name, and a listed function that no longer uses it;
 *   - a STRAY, which the list cannot describe: a use at module level, a re-export, a dynamic import
 *     of the module, or the purge statement written out by hand (`DELETE FROM account_claims`)
 *     anywhere outside the module;
 *   - a docblock whose spelled count is not the number of listed callers, or that has lost the
 *     sentence saying a key revocation and a role demotion are deliberately not callers;
 *   - a scan that stopped seeing: each way of reaching the constant is also run on a planted file.
 *
 * What it does not promise: a use that is present but never executed passes. The behavioral proof
 * that the two listed paths purge is in `orcid-account-claim.test.ts` ("the admin revocation and
 * the owner's soft delete purge the claims").
 *
 * CI TIER: unit-pure. Offline: it reads source files and runs nothing.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { ACCOUNT_CLAIMS_PURGE_CALLERS } from "../src/services/account-claim";
import {
  SRC,
  type Tree,
  createTree,
  foldString,
  parse,
  rel,
  resolveImport,
} from "./helpers/ts-scan";

// Each scan re-parses the backend source tree; a slow CI runner needs more than the default 5 seconds,
// as in oidc-cascade-callers.test.ts.
setDefaultTimeout(60_000);

const MODULE = join(SRC, "services/account-claim.ts");
const CONSTANT = "ACCOUNT_CLAIMS_PURGE_SQL";

interface Use {
  file: string;
  site: string;
}

interface Scan {
  uses: Use[];
  strays: string[];
}

/** The name of the function a node is in, or `(module)`. */
function siteOf(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
    if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name)) return n.name.text;
    if (
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
      ts.isVariableDeclaration(n.parent) &&
      ts.isIdentifier(n.parent.name)
    ) {
      return n.parent.name.text;
    }
  }
  return "(module)";
}

/** Every use of the purge in `backend/src` outside its module, and every stray. */
function scanPurge(tree: Tree): Scan {
  const uses: Use[] = [];
  const strays: string[] = [];
  for (const abs of tree.walk(SRC)) {
    if (abs === MODULE) continue;
    const sf = parse(tree, abs);
    const file = rel(abs);
    const names = new Set<string>();
    const namespaces = new Set<string>();
    const fromModule = (spec: ts.Expression) =>
      ts.isStringLiteral(spec) && resolveImport(tree, abs, spec.text) === MODULE;

    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && fromModule(st.moduleSpecifier)) {
        const clause = st.importClause;
        const bindings = clause?.namedBindings;
        if (clause?.name) strays.push(`${file}: default import of the module`);
        if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if ((el.propertyName ?? el.name).text === CONSTANT) names.add(el.name.text);
          }
        }
      }
      if (ts.isExportDeclaration(st) && st.moduleSpecifier && fromModule(st.moduleSpecifier)) {
        strays.push(`${file}: re-export of the module`);
      }
    }

    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = n.arguments[0];
        const spec = arg ? foldString(arg) : null;
        if (spec === null || resolveImport(tree, abs, spec) === MODULE) {
          strays.push(`${file}: dynamic import`);
        }
      }
      let used = false;
      if (ts.isIdentifier(n) && names.has(n.text)) {
        const p = n.parent;
        used = !(ts.isImportSpecifier(p) || (ts.isPropertyAccessExpression(p) && p.name === n));
      }
      if (
        ts.isPropertyAccessExpression(n) &&
        ts.isIdentifier(n.expression) &&
        namespaces.has(n.expression.text) &&
        n.name.text === CONSTANT
      ) {
        used = true;
      }
      if (used) {
        const site = siteOf(n);
        if (site === "(module)") strays.push(`${file}: module-level use`);
        else uses.push({ file, site });
      }
      const text = foldString(n);
      if (text !== null && /DELETE\s+FROM\s+account_claims/i.test(text)) {
        strays.push(`${file}: the purge written out by hand`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  const order = (a: Use, b: Use) => `${a.file} ${a.site}`.localeCompare(`${b.file} ${b.site}`);
  const unique = [...new Map(uses.map((u) => [`${u.file} ${u.site}`, u])).values()].sort(order);
  return { uses: unique, strays };
}

const listed = () =>
  ACCOUNT_CLAIMS_PURGE_CALLERS.map((c) => ({ file: c.file, site: c.site })).sort((a, b) =>
    `${a.file} ${a.site}`.localeCompare(`${b.file} ${b.site}`),
  );

const WORDS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5, SIX: 6 };

describe("the callers of ACCOUNT_CLAIMS_PURGE_SQL", () => {
  const real = scanPurge(createTree());

  test("the code uses it in exactly the functions the module lists", () => {
    expect(real.uses).toEqual(listed());
  });

  test("nothing else reaches the purge: no module-level use, no re-export, no hand-written copy", () => {
    expect(real.strays).toEqual([]);
  });

  test("the docblock spells the number of listed callers", () => {
    const source = readFileSync(MODULE, "utf8");
    const at = source.indexOf(`export const ${CONSTANT}`);
    const close = source.lastIndexOf("*/", at);
    const open = source.lastIndexOf("/**", close);
    const m = /\b(ONE|TWO|THREE|FOUR|FIVE|SIX) CALLERS?\b/.exec(source.slice(open, close));
    expect(m ? WORDS[m[1] as string] : null).toBe(ACCOUNT_CLAIMS_PURGE_CALLERS.length);
  });

  test("a key revocation and a role demotion are deliberately not callers, and the docblock says so", () => {
    const files = new Set(ACCOUNT_CLAIMS_PURGE_CALLERS.map((c) => c.file));
    for (const file of ["routes/auth-keys.ts", "services/docs-auth.ts", "routes/auth-web.ts"]) {
      expect(files.has(file)).toBe(false);
    }
    const source = readFileSync(MODULE, "utf8");
    expect(source).toContain("Not callers, deliberately: a key revocation and a role demotion.");
  });

  test("each listed caller names a function that exists in its file", () => {
    for (const c of ACCOUNT_CLAIMS_PURGE_CALLERS) {
      expect(readFileSync(join(SRC, c.file), "utf8")).toContain(`function ${c.site}(`);
    }
  });
});

describe("the scan fires on a planted violation", () => {
  const plant = (source: string) => scanPurge(createTree({ "routes/planted.ts": source }));
  const planted = (scan: Scan) => scan.strays.filter((s) => s.startsWith("routes/planted.ts"));
  const usedIn = (scan: Scan, site: string) =>
    scan.uses.some((u) => u.file === "routes/planted.ts" && u.site === site);

  test("a new caller is found, and so the list differs", () => {
    const scan = plant(`import { ACCOUNT_CLAIMS_PURGE_SQL } from "../services/account-claim";
export function aNewPath(db: D1Database, id: number) {
  return db.prepare(ACCOUNT_CLAIMS_PURGE_SQL).bind(id);
}`);
    expect(usedIn(scan, "aNewPath")).toBe(true);
    expect(scan.uses).not.toEqual(listed());
  });

  test("an aliased import, a namespace and an arrow function are followed", () => {
    const scan =
      plant(`import { ACCOUNT_CLAIMS_PURGE_SQL as purge } from "../services/account-claim";
import * as claims from "../services/account-claim.js";
export function viaAlias(db: D1Database) { return db.prepare(purge); }
export const viaNamespace = (db: D1Database) => db.prepare(claims.ACCOUNT_CLAIMS_PURGE_SQL);`);
    expect(usedIn(scan, "viaAlias")).toBe(true);
    expect(usedIn(scan, "viaNamespace")).toBe(true);
    expect(planted(scan)).toEqual([]);
  });

  test("a module-level use, a re-export, a dynamic import and a hand-written purge are strays", () => {
    for (const source of [
      'import { ACCOUNT_CLAIMS_PURGE_SQL } from "../services/account-claim";\nexport const sql = ACCOUNT_CLAIMS_PURGE_SQL;',
      'export { ACCOUNT_CLAIMS_PURGE_SQL } from "../services/account-claim";',
      'export async function lazy() { return import("../services/account-claim"); }',
      'export function copy(db: D1Database, id: number) { return db.prepare("DELETE FROM account_claims WHERE user_id = ?").bind(id); }',
      'export const split = "DELETE FROM " + "account_claims WHERE user_id = ?";',
    ]) {
      expect(planted(plant(source)).length, source).toBeGreaterThan(0);
    }
  });

  test("a mention in a comment, or a type import, is not a use", () => {
    const scan = plant(`// db.prepare(ACCOUNT_CLAIMS_PURGE_SQL)
import type { ClaimRow } from "../services/account-claim";

export const x: ClaimRow | null = null;`);
    expect(scan.uses.filter((u) => u.file === "routes/planted.ts")).toEqual([]);
    expect(planted(scan)).toEqual([]);
  });
});
