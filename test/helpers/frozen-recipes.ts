import {
  currentRelease,
  effectiveRecipe,
} from "../../backend/src/services/pipeline-release-resolve";
import { RECIPE_TRAITS, checkpointMapAt } from "../../shared/compute-recipes";
import { DEFAULT_COMPUTE_POLICY } from "../../shared/contract/compute";

const fallback = await currentRelease({ policy: DEFAULT_COMPUTE_POLICY });
if (fallback.kind !== "fallback") throw new Error("The default policy must select the fallback");

export const frozenRecipe = (name: string) => effectiveRecipe(name, fallback);

export function requiredFrozenRecipe(name: string) {
  const recipe = frozenRecipe(name);
  if (recipe === null) throw new Error(`No frozen recipe for ${name}`);
  return recipe;
}

export const frozenRecipes = RECIPE_TRAITS.map(({ name }) => requiredFrozenRecipe(name));

export function frozenCheckpointMap(name: unknown, version: unknown) {
  if (typeof name !== "string") return null;
  const recipe = frozenRecipe(name);
  return recipe === null ? null : checkpointMapAt(recipe, version);
}
