/**
 * Feed the promoted recipe's Zarr queue under the runner pool's live cap. See
 * “A job names its executor and its accounting class, and a workstation runner pulls its work”.
 *
 * COST: one bounded stamp sync on a live run, up to 20 candidate pages, then at most
 * COMPUTE_PIPELINE_RUN_PER_INVOCATION + PIPELINE_RUN_EXTRA_TRIES dataset attempts.
 * Each attempt uses the named run's Zarr source check (one serving index, the tag and,
 * for a differing commit, the bounded metadata delta). Dispatch checks and sizes the
 * same index before claiming. A dry run only reads and sizes the candidates it tries.
 */

import {
  defaultInput,
  findRecipe,
  placeholderRefusal,
  recipeRunsInput,
  recipeRunsOn,
  recipeTraits,
} from "../../../shared/compute-recipes.js";
import { COMPUTE_PIPELINE_RUN_PER_INVOCATION } from "../../../shared/contract/compute-admin.js";
import type { PipelineRecompute } from "../../../shared/contract/compute.js";
import type { Bindings } from "../types/bindings.js";
import {
  type DispatchResult,
  INDEX_UNSIZED_WORD,
  PIPELINE_RUN_EXTRA_TRIES,
  type PipelineActor,
  type PipelineRefusal,
  type RunnerRoom,
  dispatchPipelineJob,
  pipelinesAccountId,
  poolOfRecipe,
  readRecipeMemory,
  resolveRun,
  runnerCandidates,
  runnerRoom,
  signalSizing,
  stopsTheRun,
  syncPipelineStamps,
  tupleHeld,
} from "./compute-pipeline.js";
import { getPolicy } from "./compute-policy.js";
import { largestLiveRunnerMemoryMb } from "./compute-runners.js";
import { computeEnabled, computeRunnersEnabled } from "./compute-switches.js";
import {
  type CurrentRelease,
  dispatchImage,
  dispatchReleaseWithPolicy,
  effectiveRecipe,
} from "./pipeline-release-resolve.js";

type RunnerQueueInput = {
  recipe: string;
  limit: number;
  sync?: boolean;
} & ({ dryRun: true; actor?: PipelineActor } | { dryRun?: false; actor: PipelineActor });

interface RunnerEligibleRun {
  results: DispatchResult[];
  dispatched: number;
  wouldDispatch: Array<{
    dataset_id: string;
    version: string;
    memory_mb?: number;
    memory_basis?: "sized" | "registry";
  }>;
  unsized: number;
  stoppedBy: PipelineRefusal | null;
  room: RunnerRoom | null;
}

/** The preview and live run use the same candidates and room. The job INSERT guards admission. */
export async function dispatchRunnerEligible(
  env: Bindings,
  input: RunnerQueueInput,
  release?: CurrentRelease,
): Promise<RunnerEligibleRun> {
  const run: RunnerEligibleRun = {
    results: [],
    dispatched: 0,
    wouldDispatch: [],
    unsized: 0,
    stoppedBy: null,
    room: null,
  };
  const stop = (word: PipelineRefusal): RunnerEligibleRun => {
    run.stoppedBy = word;
    return run;
  };
  const traits = recipeTraits(input.recipe);
  if (traits === null) return stop("recipe_unknown");
  const recipeInput = defaultInput("runner");
  if (!recipeRunsOn(traits, "runner") || !recipeRunsInput(traits, recipeInput, "runner"))
    return stop("invalid_spec");
  const offer =
    findRecipe(input.recipe) === null
      ? await dispatchReleaseWithPolicy(env, undefined, release)
      : undefined;
  if (offer?.release.kind === "fallback") return stop("recipe_unknown");
  const placeholder = placeholderRefusal(traits);
  if (placeholder !== null) return stop(placeholder);
  if (!computeRunnersEnabled(env)) {
    const policy = offer?.policy ?? (await getPolicy(env.DB)).policy;
    if (policy.pipelines.release?.recompute === "none") return stop("recompute_none");
    return stop(computeEnabled(env) ? "runners_disabled" : "compute_disabled");
  }

  const { release: current, policy } =
    offer ?? (await dispatchReleaseWithPolicy(env, undefined, release));
  if (current.kind === "refused") return stop(current.word);
  const recompute: PipelineRecompute = current.kind === "release" ? current.recompute : "all";
  if (recompute === "none") return stop("recompute_none");
  const recipe = effectiveRecipe(input.recipe, current);
  if (recipe === null)
    return stop(current.kind === "fallback" ? "recipe_unknown" : "recipe_not_in_release");
  if (!recipeRunsInput(recipe, recipeInput, "runner")) return stop("invalid_spec");

  const db = env.DB;
  const releaseDigest = current.kind === "release" ? current.object.image.digest : null;
  if (await tupleHeld(db, recipe, recipeInput, releaseDigest)) return stop("registry_drift");
  const pool = poolOfRecipe(recipe);
  run.room = await runnerRoom(db, policy, pool);
  if ((await largestLiveRunnerMemoryMb(db, pool)) === null) return stop("no_runner");
  const attempts = Math.min(input.limit, COMPUTE_PIPELINE_RUN_PER_INVOCATION, run.room.live_left);
  if (run.room.live_left <= 0) return stop("live_cap");
  if (attempts <= 0) return run;
  if (dispatchImage(env, current).state !== "ok") return stop("runtime_unavailable");
  if ((await pipelinesAccountId(db)) === null) return stop("pipelines_account_missing");

  try {
    if (!input.dryRun && input.sync !== false) await syncPipelineStamps(env);
    const candidates = await runnerCandidates(
      env,
      recipe,
      attempts + PIPELINE_RUN_EXTRA_TRIES,
      "",
      recompute,
      policy.pipelines.revoked ?? [],
    );
    for (const candidate of candidates) {
      if (run.dispatched + run.wouldDispatch.length >= attempts) break;
      const datasetId = candidate.dataset_id;
      if (input.dryRun) {
        const resolved = await resolveRun(db, datasetId, candidate.tag, recipe, env, recipeInput);
        if (!resolved.ok) continue;
        if (signalSizing(recipe, recipeInput, resolved.storeSizes).kind === "unsized") {
          run.unsized++;
          continue;
        }
        const memory = await readRecipeMemory(db, recipe, recipeInput, resolved.storeSizes);
        if (memory.basis === "needs_runner") continue;
        run.wouldDispatch.push({
          dataset_id: datasetId,
          version: resolved.tag,
          ...(memory.memoryMb === undefined
            ? {}
            : { memory_mb: memory.memoryMb, memory_basis: memory.basis }),
        });
        continue;
      }
      const result = await dispatchPipelineJob(
        env,
        {
          recipe: recipe.name,
          datasetId,
          version: candidate.tag,
          executor: "runner",
          input: recipeInput,
          actor: input.actor,
          skipUnsized: true,
        },
        current,
      );
      if (!result.ok && result.code === INDEX_UNSIZED_WORD) {
        run.unsized++;
        continue;
      }
      run.results.push(result);
      if (result.ok) run.dispatched++;
      else if (
        result.code === "registry_drift" ||
        result.code === "runners_disabled" ||
        stopsTheRun(result)
      )
        return stop(result.code);
    }
    if (run.dispatched + run.wouldDispatch.length >= run.room.live_left) return stop("live_cap");
  } catch (err) {
    console.error(
      `[compute-pipeline-runner-queue] run_failed recipe=${recipe.name} dispatched=${run.dispatched} error=${err instanceof Error ? err.name : "unknown"}`,
    );
    return stop("run_failed");
  }
  return run;
}
