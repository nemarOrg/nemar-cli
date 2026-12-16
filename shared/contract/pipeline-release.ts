import { z } from "zod";
import {
  COMPUTE_RECIPES,
  type ComputeRecipe,
  type DeclarableCheckpoint,
  RECIPE_INPUTS,
  STANDARD_CHECKPOINTS,
  findRecipe,
} from "../compute-recipes.js";
import {
  COMPUTE_IMAGE_DIGEST_RE,
  COMPUTE_IMAGE_REF_RE,
  PIPELINE_RELEASE_HASH_RE,
  PIPELINE_RELEASE_LABEL_RE,
} from "./compute.js";

export const PIPELINE_RELEASE_FORMAT = "nemar.pipeline-release.v1";
export const MANIFEST_V0 = "nemar.recipe-version.v0";
export const FIRST_PARTY_IMAGE_REPOSITORY = "ghcr.io/nemarorg/nemar-python";
export const PIPELINE_RELEASE_PREFIX = "pipeline-releases/";

export const releaseObjectKey = (digest: string): string =>
  `${PIPELINE_RELEASE_PREFIX}${digest.slice("sha256:".length)}.json`;

export const manifestText = (raw: string): string => (raw.endsWith("\n") ? raw.slice(0, -1) : raw);

export async function manifestSha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const flavor = z.enum(["cpu", "cuda"]);
const versionLabel = z.string().regex(PIPELINE_RELEASE_LABEL_RE);
const checkpoints = z
  .array(
    z
      .object({
        checkpoint: z.custom<DeclarableCheckpoint>((value) =>
          STANDARD_CHECKPOINTS.some((name) => name !== "stored" && name === value),
        ),
        steps: z.array(z.string().min(1).max(64)).min(1),
      })
      .strict(),
  )
  .nonempty();
const inputs = z.array(z.enum(RECIPE_INPUTS)).nonempty();

type ReleaseRecipe = Pick<ComputeRecipe, "engine" | "version" | "inputs" | "checkpoints">;
export interface ReleaseManifest {
  format: typeof MANIFEST_V0;
  flavor: z.infer<typeof flavor>;
  recipes: Record<string, ReleaseRecipe>;
}

function jsonObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function namesMatch(record: Record<string, unknown>, names: readonly string[]): boolean {
  return (
    Object.keys(record).length === names.length &&
    names.every((name) => Object.hasOwn(record, name))
  );
}

/** Read the image's own print without changing the bytes that were hashed. */
export function parseManifestV0(
  text: string,
): { ok: true; manifest: ReleaseManifest } | { ok: false; field: string } {
  const invalid = (field: string) => ({ ok: false as const, field });
  let raw: Record<string, unknown> | null;
  try {
    raw = jsonObject(JSON.parse(text));
  } catch {
    return invalid("manifest");
  }
  if (!raw) return invalid("manifest");
  const kind = flavor.safeParse(raw.flavor);
  if (!kind.success) return invalid("flavor");
  if (typeof raw.eegprep !== "string" || `eegprep@${raw.eegprep}`.length > 64)
    return invalid("eegprep");
  if (/[^ -~]/.test(raw.eegprep)) return invalid("eegprep");
  const versions = jsonObject(raw.recipes);
  const names = Object.keys(versions ?? {});
  if (!versions || !names.length) return invalid("recipes");
  const offered = jsonObject(raw.inputs);
  if (!offered || !namesMatch(offered, names)) return invalid("inputs");
  const declared = jsonObject(raw.checkpoints);
  if (!declared || !namesMatch(declared, names)) return invalid("checkpoints");

  const recipes: Record<string, ReleaseRecipe> = Object.create(null);
  for (const name of names) {
    const version = versionLabel.safeParse(versions[name]);
    if (!version.success) return invalid("recipes");
    const kinds = inputs.safeParse(offered[name]);
    if (!kinds.success || new Set(kinds.data).size !== kinds.data.length) return invalid("inputs");
    const list = checkpoints.safeParse(declared[name]);
    if (!list.success) return invalid("checkpoints");
    let previous = -1;
    const seen = new Set<string>();
    for (const entry of list.data) {
      const order = STANDARD_CHECKPOINTS.indexOf(entry.checkpoint);
      if (order <= previous) return invalid("checkpoints");
      previous = order;
      for (const step of entry.steps) {
        if (seen.has(step)) return invalid("checkpoints");
        seen.add(step);
      }
    }
    recipes[name] = {
      version: version.data,
      engine: `eegprep@${raw.eegprep}`,
      inputs: kinds.data,
      checkpoints: list.data,
    };
  }
  return { ok: true, manifest: { format: MANIFEST_V0, flavor: kind.data, recipes } };
}

const fields = ["version", "engine", "inputs", "checkpoints"] as const;
type Refusal = "unknown_recipe" | "missing_recipe" | "input_not_offered";

/** Compare the facts the Worker consumes. Input compatibility is always against the compiled registry. */
export function releaseDiff(
  current: ReleaseManifest | readonly ComputeRecipe[],
  candidate: ReleaseManifest,
  registry: readonly ComputeRecipe[] = COMPUTE_RECIPES,
) {
  const changes: { recipe: string; fields: (typeof fields)[number][] }[] = [];
  const refusals = new Set<Refusal>();
  const before =
    "recipes" in current
      ? current.recipes
      : Object.fromEntries(current.map((recipe) => [recipe.name, recipe]));
  for (const [recipe, entry] of Object.entries(candidate.recipes)) {
    const compiled =
      registry === COMPUTE_RECIPES ? findRecipe(recipe) : registry.find((r) => r.name === recipe);
    if (!compiled) refusals.add("unknown_recipe");
    else if (entry.inputs.some((kind) => !compiled.inputs.includes(kind))) {
      refusals.add("input_not_offered");
    }
    const prior = Object.hasOwn(before, recipe) ? before[recipe] : undefined;
    const changed = fields.filter(
      (field) => JSON.stringify(prior?.[field]) !== JSON.stringify(entry[field]),
    );
    if (changed.length) changes.push({ recipe, fields: changed });
  }
  for (const { name } of registry) {
    if (!Object.hasOwn(candidate.recipes, name)) refusals.add("missing_recipe");
  }
  return { changes, refusals: [...refusals] };
}

export const PipelineReleaseObjectSchema = z
  .object({
    format: z.literal(PIPELINE_RELEASE_FORMAT),
    provider: z.literal("nemar"),
    release: versionLabel,
    flavor,
    image: z
      .object({
        ref: z.string().regex(COMPUTE_IMAGE_REF_RE),
        digest: z.string().regex(COMPUTE_IMAGE_DIGEST_RE),
      })
      .strict(),
    manifest_format: z.literal(MANIFEST_V0),
    manifest_text: z.string(),
    manifest_sha256: z.string().regex(PIPELINE_RELEASE_HASH_RE),
    admitted: z
      .object({
        at: z.string().datetime(),
        by: z.literal("person"),
        user_id: z.number().int().positive(),
      })
      .strict(),
  })
  .strict();
export type PipelineReleaseObject = z.infer<typeof PipelineReleaseObjectSchema>;
