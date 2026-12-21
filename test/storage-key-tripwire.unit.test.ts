/**
 * No dataset storage key is built by hand (ADR 0194, #3319).
 *
 * Where a dataset's data lives is `datasets.storage_location`, and `shared/storage-location.ts` is the
 * one module that turns it into a key. A key built anywhere else as `<id>/objects/...` names the
 * public root whatever the row says, so for an unpublished dataset it reads nothing, or writes private
 * data where the bucket policy does not hold it. This test reads the syntax tree of every TypeScript
 * file under `backend/src`, `src` and `shared` and fails on:
 *
 * - a template that puts a storage family right after an interpolated value (`${id}/objects/${key}`);
 * - the same thing concatenated, in TypeScript (`id + "/objects/"`) or in SQL (`dataset_id || '/zarr/'`);
 * - the same thing joined (`[id, "objects", key].join("/")`);
 * - the `prepublish/` segment spelled out.
 *
 * When it fails on yours: take the root from the dataset's row (`storageRootOf` in
 * `backend/src/services/storage-root.ts`), or `publicStorageRoot(id)` for code that is about the public
 * root by definition, and use the module's builder for the family. {@link ALLOWED} is for text that is
 * not a dataset storage key at all. It cannot see a key whose parts arrive in variables; the branded
 * `StorageRoot` type covers those.
 *
 * CI TIER: unit-pure. Reads the checkout's own source files.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const REPO = resolve(import.meta.dir, "..");
const TREES = ["backend/src", "src", "shared"];
const MODULE = "shared/storage-location.ts";

const FAMILY = "(?:objects|version|archives|zarr|qa|nemar-derivatives)";
/** A family that follows a value: `/objects/...`, or `/objects` at the end. */
const AFTER_VALUE = new RegExp(`^/${FAMILY}(?:/|$)`);
const FAMILY_WORD = new RegExp(`^/?${FAMILY}/?$`);
const IN_SQL = new RegExp(`\\|\\|\\s*'/${FAMILY}/`);
const STAGED = /(?:^|[/'"])prepublish\//;

/**
 * Files that build zarr data-plane URLs (`https://zarr.nemar.org/<id>/zarr/...`) or cut one out of a
 * request path. Such a URL names a dataset, not where it is stored; the Worker behind it reads the
 * location. Only the zarr family is allowed there.
 */
const ZARR_URL_FILES: readonly string[] = [
  "backend/src/mcp/index-reader.ts",
  "backend/src/routes/datasets/catalog.ts",
  "backend/src/routes/zarr-data.ts",
  "backend/src/services/anonymity-sweep.ts",
  "backend/src/services/cloudflare.ts",
  "backend/src/services/serving-index-staging.ts",
  "backend/src/services/zarr-catalog.ts",
  "backend/src/services/zarr-source-check.ts",
  "src/lib/zarr-engine/source.ts",
];

/** Single expressions that match and are no dataset storage key. */
const ALLOWED: ReadonlyArray<{ file: string; expression: string; why: string }> = [
  {
    file: "backend/src/services/s3.ts",
    expression: "`staging/pr-${prNumber}/${datasetId}/objects`",
    why: "a pull request's staging area, a sibling of the dataset roots",
  },
];

const HAND_BUILT_OTHER = new RegExp(`/${FAMILY.replace("|zarr", "")}(?:/|\\W|$)|prepublish/`);

function isAllowed(found: { file: string; expression: string }): boolean {
  if (ALLOWED.some((a) => a.file === found.file && a.expression === found.expression)) return true;
  return ZARR_URL_FILES.includes(found.file) && !HAND_BUILT_OTHER.test(found.expression);
}

/** Every hand-built key in one source text, as the source of the expression that builds it. */
function handBuiltKeys(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const textOf = (node: ts.Node) => node.getText(source).replace(/\s+/g, " ");
  const visit = (node: ts.Node): void => {
    if (ts.isTemplateExpression(node)) {
      const literals = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
      if (
        literals.slice(1).some((t) => AFTER_VALUE.test(t)) ||
        literals.some((t) => IN_SQL.test(t) || STAGED.test(t))
      ) {
        found.push(textOf(node));
      }
    } else if (ts.isStringLiteralLike(node)) {
      const plus = ts.isBinaryExpression(node.parent) && node.parent.right === node;
      const concatenated =
        plus && (node.parent as ts.BinaryExpression).operatorToken.kind === ts.SyntaxKind.PlusToken;
      if (
        IN_SQL.test(node.text) ||
        STAGED.test(node.text) ||
        (concatenated && AFTER_VALUE.test(node.text))
      ) {
        found.push(textOf(concatenated ? node.parent : node));
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "join" &&
      ts.isArrayLiteralExpression(node.expression.expression) &&
      node.expression.expression.elements
        .slice(1)
        .some((e) => ts.isStringLiteralLike(e) && FAMILY_WORD.test(e.text))
    ) {
      found.push(textOf(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function scanRepository(): Array<{ file: string; expression: string }> {
  const out: Array<{ file: string; expression: string }> = [];
  for (const tree of TREES) {
    for (const path of new Bun.Glob("**/*.{ts,tsx}").scanSync(join(REPO, tree))) {
      const file = `${tree}/${path}`;
      if (file === MODULE || path.includes("node_modules/") || path.endsWith(".d.ts")) continue;
      const text = readFileSync(join(REPO, file), "utf8");
      for (const expression of handBuiltKeys(file, text)) out.push({ file, expression });
    }
  }
  return out;
}

describe("the scan", () => {
  test.each([
    "const k = `${datasetId}/objects/${key}`;",
    "const k = `s3://${bucket}/${row.dataset_id}/version/v${v}.json`;",
    "const k = `${datasetId}/objects`;",
    "const k = `${id}/archives/`;",
    "const k = `${id}/nemar-derivatives/${folder}/`;",
    'const k = id + "/zarr/index.json";',
    'const k = id + "/qa/" + path;',
    'const k = [id, "objects", key].join("/");',
    "const sql = \"SELECT dataset_id || '/objects/' || key FROM t\";",
    "const k = `prepublish/${id}/`;",
    'const k = "prepublish/" + id;',
  ])("catches %s", (text) => {
    expect(handBuiltKeys("planted.ts", text)).toHaveLength(1);
  });

  test.each([
    "const k = objectKey(root, key);",
    "// `${datasetId}/objects/${key}` in a comment",
    "const re = /^\\/annex\\/objects\\//;",
    "const p = `/${datasetId}/${version}/manifest.json`;",
    "const p = `${dir}/versions/${v}`;",
    'const word = location === "prepublish";',
  ])("leaves %s alone", (text) => {
    expect(handBuiltKeys("planted.ts", text)).toEqual([]);
  });
});

describe("backend/src, src and shared", () => {
  const found = scanRepository();

  test("build no dataset storage key outside shared/storage-location.ts", () => {
    expect(found.filter((f) => !isAllowed(f))).toEqual([]);
  });

  test("every allowance is still needed", () => {
    const files = new Set(found.map((f) => f.file));
    expect(ZARR_URL_FILES.filter((file) => !files.has(file))).toEqual([]);
    expect(
      ALLOWED.filter((a) => !found.some((f) => f.file === a.file && f.expression === a.expression)),
    ).toEqual([]);
  });

  test("an allowed zarr URL file may still not build another family's key", () => {
    const file = ZARR_URL_FILES[0];
    expect(isAllowed({ file, expression: "`${base}/${id}/zarr/index.json`" })).toBe(true);
    expect(isAllowed({ file, expression: "`${id}/objects/${key}`" })).toBe(false);
    expect(isAllowed({ file, expression: "`prepublish/${id}/zarr/index.json`" })).toBe(false);
  });
});
