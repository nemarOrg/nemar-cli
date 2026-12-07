/**
 * Every test file that starts a Miniflare keeps it through the lifecycle helper
 * (helpers/miniflare-lifecycle.ts), so a workerd that a timed-out test takes down is replaced for the
 * tests after it (#2434, #2859).
 *
 * The check reads the syntax tree of backend/test and test/, the trees the pure tier runs. A
 * `new Miniflare(` must sit inside a `keepMiniflareForFile(...)` or `MiniflareKeeper.start(...)` call,
 * or inside the function that such a call receives as its `start`. A file that constructs one outside
 * that shape is named in ALLOWLIST with the card that moves it; an allowlisted file that no longer does
 * fails here too, so the list shrinks as the families move. Every other use of the name Miniflare fails
 * unless it is a type reference or an import specifier: an alias, a namespace or default import, a
 * require, a dynamic import, a subclass, a parenthesised or called class, a property read, a value
 * argument or an export each defeat the syntax check, and the cases below name each shape.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/** The repository root: this file sits in backend/test. */
const REPO = join(import.meta.dir, "../..");
const TREES = ["backend/test", "test"];

/** Files that still construct a Miniflare outside a helper start, each with the card that moves it. */
const ALLOWLIST: Record<string, string> = {
  "backend/test/admin-mesh-routes-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/enrich-mesh-mirror-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/mesh-alert-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/mesh-cron-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/mesh-lookup-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/mesh-public-route-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/mesh-sync-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/mesh-validate-mirror-d1.test.ts": "moves in card T2 of #2859",
  "backend/test/helpers/neurobagel-harness.ts": "moves in card T2 of #2859",
  "backend/test/d1-guard.test.ts": "moves in card T3 of #2859",
  "backend/test/email-send-binding.test.ts": "moves in card T3 of #2859",
  "backend/test/heartbeat-check-workerd.test.ts": "moves in card T3 of #2859",
  "backend/test/identifier-screen-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/identifier-sweep-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/inbound-mail.test.ts": "moves in card T3 of #2859",
  "backend/test/license-permission.test.ts": "moves in card T3 of #2859",
  "backend/test/mail-admin-routes.test.ts": "moves in card T3 of #2859",
  "backend/test/mail-screening.test.ts": "moves in card T3 of #2859",
  "backend/test/news-media-routes.test.ts": "moves in card T3 of #2859",
  "backend/test/oidc-cascade-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/oidc-jwks-memo-identity.test.ts": "moves in card T3 of #2859",
  "backend/test/oidc-token-store.test.ts": "moves in card T3 of #2859",
  "backend/test/private-site-rpc-entry.test.ts": "moves in card T3 of #2859",
  "backend/test/publication-review-gate-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/publication-review-inputs.test.ts": "moves in card T3 of #2859",
  "backend/test/publication-review-mail-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/quality-admin-route.test.ts": "moves in card T3 of #2859",
  "backend/test/quality-admin-views.test.ts": "moves in card T3 of #2859",
  "backend/test/quality-processing-route.test.ts": "moves in card T3 of #2859",
  "backend/test/quality-route.test.ts": "moves in card T3 of #2859",
  "backend/test/search-term-frequency-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/site-binding-identity.test.ts": "moves in card T3 of #2859",
  "backend/test/test-account-sweep-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/ticket-retention.test.ts": "moves in card T3 of #2859",
  "backend/test/tickets-ingest.test.ts": "moves in card T3 of #2859",
  "backend/test/upstream-backfill-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/upstream-repull-admin-reads-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/upstream-repull-merge-sent-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/upstream-repull-scheduler-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/upstream-repull-weekly-d1.test.ts": "moves in card T3 of #2859",
  "backend/test/upstream-status-d1.test.ts": "moves in card T3 of #2859",
};

interface Scan {
  /** Constructions of Miniflare that are not inside a helper start. */
  unkept: number;
  /** Uses of the name the syntax check cannot follow: aliases, namespaces, requires and value uses. */
  refused: string[];
}

/** Every TypeScript file in the trees, as a repo-relative path. */
function sourceFiles(): string[] {
  return TREES.flatMap((tree) =>
    readdirSync(join(REPO, tree), { recursive: true })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => `${tree}/${file}`),
  ).sort();
}

/** `keepMiniflareForFile(...)`, or `MiniflareKeeper.start(...)`. */
function isKeeperCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === "keepMiniflareForFile";
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "MiniflareKeeper" &&
    callee.name.text === "start"
  );
}

/** The functions a keeper call receives as its `start`: `start: name` or the shorthand `start`. */
function startNamesOf(call: ts.CallExpression, into: Set<string>): void {
  const options = call.arguments[0];
  if (!options || !ts.isObjectLiteralExpression(options)) return;
  for (const property of options.properties) {
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === "start") {
      into.add("start");
    }
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "start" &&
      ts.isIdentifier(property.initializer)
    ) {
      into.add(property.initializer.text);
    }
  }
}

/** Whether a construction is inside a helper start: lexically in a keeper call, or in a start function. */
function isKept(node: ts.Node, starts: Set<string>): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (isKeeperCall(current)) return true;
    if (
      (ts.isVariableDeclaration(current) || ts.isFunctionDeclaration(current)) &&
      current.name &&
      ts.isIdentifier(current.name) &&
      starts.has(current.name.text)
    ) {
      return true;
    }
  }
  return false;
}

/** Whether an entity name is a type: the path of a type reference, a type query or an import type. */
function inTypePath(name: ts.EntityName): boolean {
  let top: ts.Node = name;
  while (ts.isQualifiedName(top.parent)) top = top.parent;
  const up = top.parent;
  return ts.isTypeReferenceNode(up) || ts.isTypeQueryNode(up) || ts.isImportTypeNode(up);
}

/**
 * Why a use of the name Miniflare is refused, or null when it is sanctioned: a construction (checked by
 * its keeper in `scanSource`), a type, or an import specifier (an alias is refused on its own there).
 */
function refusedUse(id: ts.Identifier): string | null {
  const parent = id.parent;
  if (ts.isNewExpression(parent) && parent.expression === id) return null;
  if (ts.isImportSpecifier(parent)) return null;
  if (ts.isTypeReferenceNode(parent) && parent.typeName === id) return null;
  if (ts.isTypeQueryNode(parent) && parent.exprName === id) return null;
  if (ts.isQualifiedName(parent) && inTypePath(parent)) return null;
  if (ts.isVariableDeclaration(parent)) return "variable bound to Miniflare";
  if (ts.isExpressionWithTypeArguments(parent)) return "subclass or heritage of Miniflare";
  if (ts.isParenthesizedExpression(parent)) return "parenthesized use of Miniflare";
  if (ts.isCallExpression(parent) && parent.expression === id)
    return "call of Miniflare without new";
  if (ts.isPropertyAccessExpression(parent)) return "property access of Miniflare";
  if (ts.isExportSpecifier(parent)) return "export of Miniflare";
  return "other value use of Miniflare";
}

/** The guard's reading of one file's text: its constructions outside a helper start, and its refused uses. */
function scanSource(file: string, text: string): Scan {
  const refused: string[] = [];
  if (!/miniflare/i.test(text)) return { unkept: 0, refused };
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const starts = new Set<string>();
  const constructions: ts.NewExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "miniflare"
    ) {
      const clause = node.importClause;
      if (clause && !clause.isTypeOnly) {
        if (clause.name) refused.push("default import from miniflare");
        const named = clause.namedBindings;
        if (named && ts.isNamespaceImport(named)) refused.push("namespace import from miniflare");
        if (named && ts.isNamedImports(named)) {
          for (const element of named.elements) {
            if (element.propertyName && !element.isTypeOnly) {
              refused.push(
                `aliased import from miniflare: ${element.propertyName.text} as ${element.name.text}`,
              );
            }
          }
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const first = node.arguments[0];
      const fromMiniflare =
        first !== undefined && ts.isStringLiteral(first) && first.text === "miniflare";
      const loads =
        (ts.isIdentifier(node.expression) && node.expression.text === "require") ||
        node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (fromMiniflare && loads) refused.push("require or import() of miniflare");
      if (isKeeperCall(node)) startNamesOf(node, starts);
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Miniflare"
    ) {
      constructions.push(node);
    }
    if (ts.isIdentifier(node) && node.text === "Miniflare") {
      const why = refusedUse(node);
      if (why) refused.push(why);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { unkept: constructions.filter((node) => !isKept(node, starts)).length, refused };
}

function scan(file: string): Scan {
  return scanSource(file, readFileSync(join(REPO, file), "utf8"));
}

/** Shapes the check must refuse: the shape, a source that uses it, and words its refusal must carry. */
const REFUSED: [string, string, string][] = [
  [
    "a subclass through a heritage clause",
    'import { Miniflare } from "miniflare";\nexport class Keeper extends Miniflare {}\n',
    "subclass or heritage",
  ],
  [
    "a parenthesised callee",
    'import { Miniflare } from "miniflare";\nexport const mf = new (Miniflare)({ modules: true });\n',
    "parenthesized use",
  ],
  [
    "a variable bound to the class",
    'import { Miniflare } from "miniflare";\nconst Ctor = Miniflare;\nexport const mf = new Ctor({});\n',
    "variable bound",
  ],
  [
    "an aliased import",
    'import { Miniflare as Ctor } from "miniflare";\nexport const mf = new Ctor({});\n',
    "aliased import",
  ],
  [
    "a namespace import",
    'import * as miniflare from "miniflare";\nexport const mf = new miniflare.Miniflare({});\n',
    "namespace import",
  ],
  [
    "a default import",
    'import Miniflare from "miniflare";\nexport const mf = new Miniflare({});\n',
    "default import",
  ],
  [
    "a require",
    'const { Miniflare } = require("miniflare");\nexport const mf = new Miniflare({});\n',
    "require or import()",
  ],
  [
    "a dynamic import",
    'export async function load() {\n  const { Miniflare } = await import("miniflare");\n  return new Miniflare({});\n}\n',
    "require or import()",
  ],
  ["a property read", "export const mf = new globalThis.Miniflare({});\n", "property access"],
  [
    "a call without new",
    'import { Miniflare } from "miniflare";\nexport const mf = Miniflare({});\n',
    "without new",
  ],
  [
    "a value argument",
    'import { Miniflare } from "miniflare";\nregister(Miniflare);\n',
    "other value use",
  ],
  [
    "an export",
    'import { Miniflare } from "miniflare";\nexport { Miniflare };\n',
    "export of Miniflare",
  ],
];

/** Shapes the check accepts: the shape, a source that uses it, and the constructions it leaves unkept. */
const ACCEPTED: [string, string, number][] = [
  [
    "a construction inside a keeper call",
    'import { keepMiniflareForFile } from "./helpers/miniflare-lifecycle";\n' +
      'import { Miniflare } from "miniflare";\n' +
      "export const kept = keepMiniflareForFile({\n" +
      "  start: async () => ({ mf: new Miniflare({ modules: true }) }),\n" +
      "  probe: async () => {},\n" +
      "});\n",
    0,
  ],
  [
    "a named start function",
    'import { keepMiniflareForFile } from "./helpers/miniflare-lifecycle";\n' +
      'import { Miniflare } from "miniflare";\n' +
      "async function startIt() {\n" +
      "  return { mf: new Miniflare({ modules: true }) };\n" +
      "}\n" +
      "export const kept = keepMiniflareForFile({ start: startIt, probe: async () => {} });\n",
    0,
  ],
  [
    "a construction outside any helper",
    'import { Miniflare } from "miniflare";\nexport const mf = new Miniflare({ modules: true });\n',
    1,
  ],
  [
    "a type reference, an indexed type and a type query",
    'import type { Miniflare } from "miniflare";\n' +
      'export type D1 = Awaited<ReturnType<Miniflare["getD1Database"]>>;\n' +
      "export type Ctor = typeof Miniflare;\n",
    0,
  ],
];

describe("Miniflare instances are kept by the lifecycle helper", () => {
  const files = sourceFiles();
  const scans = new Map(files.map((file) => [file, scan(file)]));

  test("the scan reads both test trees, including the helper's own test and a root CLI test", () => {
    expect(files).toContain("backend/test/miniflare-lifecycle.test.ts");
    expect(files).toContain("test/admin-compute-derivatives-cli.test.ts");
  });

  test("no use of the Miniflare name is refused in any scanned file", () => {
    const refused = files.flatMap((file) =>
      (scans.get(file)?.refused ?? []).map((why) => `${file}: ${why}`),
    );
    expect(refused).toEqual([]);
  });

  test("every construction outside a helper start is on the allowlist", () => {
    const unguarded = files.filter(
      (file) => (scans.get(file)?.unkept ?? 0) > 0 && !Object.hasOwn(ALLOWLIST, file),
    );
    expect(unguarded).toEqual([]);
  });

  test("every allowlisted file still constructs one outside a helper start, so the list shrinks as files move", () => {
    const stale = Object.keys(ALLOWLIST).filter(
      (file) =>
        !files.includes(file) || !existsSync(join(REPO, file)) || scans.get(file)?.unkept === 0,
    );
    expect(stale).toEqual([]);
  });

  test.each(REFUSED)("refuses %s", (_shape, source, words) => {
    expect(scanSource("fixture.ts", source).refused.join("\n")).toContain(words);
  });

  test.each(ACCEPTED)("accepts %s", (_shape, source, unkept) => {
    expect(scanSource("fixture.ts", source)).toEqual({ unkept, refused: [] });
  });
});
