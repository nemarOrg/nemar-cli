/**
 * Every test file that starts a Miniflare keeps it through the lifecycle helper
 * (helpers/miniflare-lifecycle.ts), so a workerd that a timed-out test takes down is replaced for the
 * tests after it (#2434, #2859).
 *
 * The check reads the syntax tree of backend/test and test/, the trees the pure tier runs. A
 * `new Miniflare(` must sit inside a `keepMiniflareForFile(...)` or `MiniflareKeeper.start(...)` call,
 * or inside the function that such a call receives as its `start`. A file that constructs one
 * outside that shape is named in ALLOWLIST with the card that moves it; an allowlisted file that no
 * longer does fails here too, so the list shrinks as the families move. The Miniflare import must be
 * the plain name: an alias, a namespace import, a require or a variable bound to it defeats the
 * syntax check, so each of those fails outright.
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
  /** Import, require or binding shapes the syntax check cannot follow. */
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

function scan(file: string): Scan {
  const refused: string[] = [];
  const text = readFileSync(join(REPO, file), "utf8");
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
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isIdentifier(node.initializer) &&
      node.initializer.text === "Miniflare"
    ) {
      refused.push("variable bound to Miniflare");
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { unkept: constructions.filter((node) => !isKept(node, starts)).length, refused };
}

describe("Miniflare instances are kept by the lifecycle helper", () => {
  const files = sourceFiles();
  const scans = new Map(files.map((file) => [file, scan(file)]));

  test("the scan reads both test trees, including the helper's own test and a root CLI test", () => {
    expect(files).toContain("backend/test/miniflare-lifecycle.test.ts");
    expect(files).toContain("test/admin-compute-derivatives-cli.test.ts");
  });

  test("no Miniflare import is aliased, namespaced, required or bound to a variable", () => {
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
});
