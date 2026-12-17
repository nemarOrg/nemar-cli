/** CI TIER: unit-pure. Reads checked-in TypeScript and the recipe traits. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { RECIPE_TRAITS, findRecipe } from "../shared/compute-recipes";

const root = join(import.meta.dir, "..");
const registry = "shared/compute-recipes.ts";
const backfill = "backend/src/services/compute-derivatives.ts";
const allowed = [
  // Declares the frozen table and implements the two lookups.
  registry,
  // Resolves pointerless dispatch, promotion diffs and historical checkpoint maps.
  "backend/src/services/pipeline-release-resolve.ts",
  // Fills in legacy derivative rows created before they carried a checkpoint map.
  backfill,
].sort();
const reader = /\b(?:fallbackRecipe|recipeCheckpointMap|FROZEN_RECIPE_RELEASES)\b/;
const source = (path: string) => readFileSync(join(root, path), "utf8");

function parse(path: string) {
  return ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true);
}

test("only the recipe registry, release resolver and legacy backfill read frozen values", () => {
  const glob = new Bun.Glob("**/*.ts");
  const files = ["backend/src", "shared", "src"].flatMap((dir) =>
    [...glob.scanSync({ cwd: join(root, dir) })].map((file) => `${dir}/${file}`),
  );
  expect(files.filter((file) => reader.test(source(file))).sort()).toEqual(allowed);
});

test("the legacy backfill takes its versions directly from the frozen table", () => {
  const file = parse(backfill);
  const usesOutsideBackfill = file.statements.filter(
    (statement) =>
      !ts.isImportDeclaration(statement) &&
      !(ts.isFunctionDeclaration(statement) && statement.name?.text === "backfillCheckpointMaps") &&
      reader.test(statement.getText(file)),
  );
  expect(usesOutsideBackfill.map((statement) => statement.getText(file))).toEqual([]);
  const fill = file.statements.find(
    (statement) =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === "backfillCheckpointMaps",
  );
  expect(fill?.getText(file)).toMatch(/Object\.entries\(FROZEN_RECIPE_RELEASES\)/);
});

test("findRecipe exposes only traits", () => {
  const file = parse(registry);
  const find = file.statements.find(
    (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === "findRecipe",
  );
  expect(find && ts.isFunctionDeclaration(find) && find.type?.getText(file)).toBe(
    "RecipeTraits | null",
  );
  for (const traits of RECIPE_TRAITS) {
    const recipe = findRecipe(traits.name);
    expect(recipe).toBe(traits);
    for (const key of ["version", "engine", "checkpoints", "retired"]) {
      expect(recipe).not.toHaveProperty(key);
    }
  }
});
