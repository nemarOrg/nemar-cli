import { z } from "zod";
import {
  type ComputeRecipe,
  RECIPE_TRAITS,
  type RecipeCheckpoint,
  fallbackRecipe,
  findRecipe,
  recipeCheckpointMap,
} from "../../../shared/compute-recipes.js";
import {
  COMPUTE_IMAGE_DIGEST_RE,
  type ComputePolicy,
  PIPELINE_RELEASE_HASH_RE,
  type PipelineReleasePointer,
} from "../../../shared/contract/compute.js";
import {
  MANIFEST_V0,
  type PipelineReleaseObject,
  type ReleaseManifest,
} from "../../../shared/contract/pipeline-release.js";
import type { Bindings } from "../types/bindings.js";
import { getPolicy } from "./compute-policy.js";
import { type RuntimeImage, imageFacts, readRuntimeImage } from "./compute-runtime-image.js";
import { pointerOf, readReleaseObject } from "./pipeline-release.js";

type ReleaseEnv = Pick<Bindings, "DB" | "COMPUTE_RECORDS">;
type VerifiedRelease = { object: PipelineReleaseObject; manifest: ReleaseManifest };
type ReadFailure = "release_absent" | "release_unreadable" | "release_tampered";
type ReleaseRead =
  | ({ kind: "verified" } & VerifiedRelease)
  | { kind: "refused"; word: ReadFailure };

export type CurrentRelease =
  | { kind: "fallback" }
  | ({ kind: "release"; pointer: PipelineReleasePointer } & VerifiedRelease)
  | { kind: "refused"; word: "release_unavailable" };

function refused(
  digest: string,
  word: ReadFailure,
  errorClass?: string,
): { kind: "refused"; word: ReadFailure } {
  console.error(
    `[pipeline-release] ${word} digest=${digest}${errorClass ? ` class=${errorClass}` : ""}`,
  );
  return { kind: "refused", word };
}

async function verifiedObject(
  env: ReleaseEnv,
  digest: string,
  acceptsHash: (hash: string) => boolean,
): Promise<ReleaseRead> {
  let read: Awaited<ReturnType<typeof readReleaseObject>>;
  try {
    read = await readReleaseObject(env, digest, true);
  } catch (err) {
    return refused(digest, "release_unreadable", err instanceof Error ? err.name : typeof err);
  }
  if (!read) return refused(digest, "release_absent");
  if (!read.ok && read.word === "release_unreadable") {
    return refused(digest, read.word, "InvalidReleaseObject");
  }
  if (!read.ok) return refused(digest, read.word);
  if (!acceptsHash(read.object.manifest_sha256)) return refused(digest, "release_tampered");
  return { kind: "verified", object: read.object, manifest: read.manifest };
}

export async function currentRelease(
  env: ReleaseEnv,
  policy?: ComputePolicy,
): Promise<CurrentRelease> {
  const pointer = pointerOf(policy ?? (await getPolicy(env.DB)).policy);
  if (!pointer) return { kind: "fallback" };
  const { digest, manifest_sha256 } = pointer.images.cuda;
  const read = await verifiedObject(env, digest, (hash) => hash === manifest_sha256);
  if (read.kind === "refused") return { kind: "refused", word: "release_unavailable" };
  return { ...read, kind: "release", pointer };
}

function frozenCheckpoints(map: readonly RecipeCheckpoint[]): readonly RecipeCheckpoint[] {
  return Object.freeze(
    map.map(({ checkpoint, steps }) =>
      Object.freeze({ checkpoint, steps: Object.freeze([...steps]) }),
    ),
  );
}

export function effectiveRecipe(
  name: string,
  current: Exclude<CurrentRelease, { kind: "refused" }>,
): ComputeRecipe | null {
  if (current.kind === "fallback") return fallbackRecipe(name);
  const traits = findRecipe(name);
  if (traits === null) return null;
  const entry = current.manifest.recipes[name];
  if (!entry) return null;
  return {
    ...traits,
    version: entry.version,
    engine: entry.engine,
    checkpoints: frozenCheckpoints(entry.checkpoints),
    inputs: traits.inputs.filter((input) => entry.inputs.includes(input)),
  };
}

/** The manifest-shaped comparison baseline before the first promotion. */
export function fallbackManifest(): ReleaseManifest {
  const recipes = Object.fromEntries(
    RECIPE_TRAITS.map(({ name }) => {
      const recipe = fallbackRecipe(name);
      if (!recipe) throw new Error(`No frozen release for ${name}`);
      const { version, engine, inputs, checkpoints } = recipe;
      return [name, { version, engine, inputs, checkpoints }];
    }),
  );
  return { format: MANIFEST_V0, flavor: "cpu", recipes };
}

export function dispatchImage(
  env: Pick<Bindings, "COMPUTE_RUNTIME_IMAGE">,
  current: Exclude<CurrentRelease, { kind: "refused" }>,
): RuntimeImage {
  if (current.kind === "fallback") return readRuntimeImage(env);
  const facts = imageFacts(current.object.image.ref);
  return facts ? { state: "ok", ...facts } : { state: "invalid" };
}

interface ReleaseBindings {
  version: number;
  pairs: Map<string, Set<string>>;
}

// Policy is append-only. Keep separate histories for separate D1 bindings in the same isolate.
const histories = new WeakMap<D1Database, { version: number; read: Promise<ReleaseBindings> }>();

// Historical policy can contain unrelated settings this Worker no longer understands.
const BindingImageSchema = z.object({
  digest: z.string().regex(COMPUTE_IMAGE_DIGEST_RE),
  manifest_sha256: z.string().regex(PIPELINE_RELEASE_HASH_RE),
});
const PolicyBindingsSchema = z.object({
  pipelines: z
    .object({
      release: z
        .object({
          images: z.object({ cuda: BindingImageSchema, cpu: BindingImageSchema.optional() }),
        })
        .optional(),
    })
    .optional(),
});

async function readBindings(db: D1Database): Promise<ReleaseBindings> {
  const { results } = await db
    .prepare("SELECT version, policy_json FROM compute_policy ORDER BY version")
    .all<{ version: number; policy_json: string }>();
  const pairs = new Map<string, Set<string>>();
  for (const row of results) {
    let raw: unknown;
    try {
      raw = JSON.parse(row.policy_json);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
    const parsed = PolicyBindingsSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(`[pipeline-release] policy_version_unreadable version=${row.version}`);
      continue;
    }
    const images = parsed.data.pipelines?.release?.images;
    if (!images) continue;
    for (const { digest, manifest_sha256 } of Object.values(images)) {
      const hashes = pairs.get(digest) ?? new Set<string>();
      hashes.add(manifest_sha256);
      pairs.set(digest, hashes);
    }
  }
  return { version: results.at(-1)?.version ?? 0, pairs };
}

async function bindingsOf(db: D1Database): Promise<ReleaseBindings> {
  const last = await db
    .prepare("SELECT version FROM compute_policy ORDER BY version DESC LIMIT 1")
    .first<{ version: number }>();
  const version = last?.version ?? 0;
  const cached = histories.get(db);
  if (cached && cached.version >= version) return cached.read;
  const entry = { version, read: readBindings(db) };
  histories.set(db, entry);
  try {
    const result = await entry.read;
    entry.version = Math.max(version, result.version);
    return result;
  } catch (err) {
    if (histories.get(db) === entry) histories.delete(db);
    throw err;
  }
}

export type BoundObject =
  | { kind: "unbound" }
  | ({ kind: "bound" } & VerifiedRelease)
  | { kind: "refused"; word: ReadFailure };

/** Admission is inert under “A pipeline release is a manifest stored under its image digest, and the owner policy names the current one”. */
export async function boundObject(env: ReleaseEnv, digest: string): Promise<BoundObject> {
  const hashes = (await bindingsOf(env.DB)).pairs.get(digest);
  if (!hashes) return { kind: "unbound" };
  const read = await verifiedObject(env, digest, (hash) => hashes.has(hash));
  return read.kind === "verified" ? { ...read, kind: "bound" } : read;
}

interface RunRelease {
  recipe: string;
  version: string;
  imageDigest: string | null;
}

type RunCheckpointMap =
  | { kind: "map"; map: readonly RecipeCheckpoint[] }
  | { kind: "none" }
  | { kind: "release_recipe_mismatch" }
  | { kind: "refused"; word: ReadFailure };

/** A release read failure is retryable even when an unknown historical recipe version is final. */
export async function resolveRunCheckpointMap(
  env: ReleaseEnv,
  run: RunRelease,
): Promise<RunCheckpointMap> {
  if (run.imageDigest) {
    const release = await boundObject(env, run.imageDigest);
    if (release.kind === "refused") return release;
    if (release.kind === "bound") {
      const entry = release.manifest.recipes[run.recipe];
      if (entry?.version === run.version) {
        return { kind: "map", map: frozenCheckpoints(entry.checkpoints) };
      }
      return { kind: "release_recipe_mismatch" };
    }
  }
  const map = recipeCheckpointMap(run.recipe, run.version);
  return map === null ? { kind: "none" } : { kind: "map", map };
}
