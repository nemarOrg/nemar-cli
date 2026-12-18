/**
 * Feed the promoted recipe's Zarr queue under the runner pool's live cap. See
 * “A job names its executor and its accounting class, and a workstation runner pulls its work”.
 *
 * COST: one bounded stamp sync on a live run, at most ceil(50/11) + 1 candidate calls
 * of up to 20 statements each, and at most 50 serving-index reads.
 * Each candidate uses the named run's source check (the index,
 * the tag and, for a differing commit, a bounded metadata delta). Live dispatch sizes
 * that same index before claiming. A dry run makes no writes.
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
  type DryRunResult,
  INDEX_UNSIZED_WORD,
  PIPELINE_RUN_EXTRA_TRIES,
  type PipelineActor,
  type PipelineRefusal,
  type RunnerRoom,
  dispatchPipelineJob,
  pipelineDryRunConfig,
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

const RUNNER_QUEUE_SCAN_BUDGET = 50;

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
  skipped: Partial<Record<PipelineRefusal, number>>;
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
    skipped: {},
    stoppedBy: null,
    room: null,
  };
  const stop = (word: PipelineRefusal): RunnerEligibleRun => {
    run.stoppedBy = word;
    return run;
  };
  const skip = (word: PipelineRefusal) => {
    run.skipped[word] = (run.skipped[word] ?? 0) + 1;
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
  if (!input.dryRun && !computeRunnersEnabled(env)) {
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
  const pool = poolOfRecipe(recipe);
  const served = (await largestLiveRunnerMemoryMb(db, pool)) !== null;
  try {
    if (served && !input.dryRun && input.sync !== false) await syncPipelineStamps(env);
    if (await tupleHeld(db, recipe, recipeInput, releaseDigest)) return stop("registry_drift");
    run.room = await runnerRoom(db, policy, pool);
    if (!served) return stop("no_runner");
    const attempts = Math.min(input.limit, COMPUTE_PIPELINE_RUN_PER_INVOCATION, run.room.live_left);
    if (run.room.live_left <= 0) return stop("live_cap");
    if (!input.dryRun) {
      if (dispatchImage(env, current).state !== "ok") return stop("runtime_unavailable");
      if ((await pipelinesAccountId(db)) === null) return stop("pipelines_account_missing");
    }

    const filled = () => run.dispatched + run.wouldDispatch.length;
    let after = "";
    let budget = RUNNER_QUEUE_SCAN_BUDGET;
    while (budget > 0 && filled() < attempts) {
      const take = Math.min(budget, attempts - filled() + PIPELINE_RUN_EXTRA_TRIES);
      const candidates = await runnerCandidates(
        env,
        recipe,
        take,
        after,
        recompute,
        policy.pipelines.revoked ?? [],
      );
      for (const { dataset_id: datasetId, tag } of candidates) {
        if (filled() >= attempts) break;
        after = datasetId;
        budget--;
        if (input.dryRun) {
          const resolved = await resolveRun(db, datasetId, tag, recipe, env, recipeInput);
          if (!resolved.ok) {
            skip(resolved.code);
            continue;
          }
          const sizing = signalSizing(recipe, recipeInput, resolved.storeSizes);
          if (sizing.kind === "unsized") {
            skip(INDEX_UNSIZED_WORD);
            continue;
          }
          const memory = await readRecipeMemory(db, recipe, recipeInput, resolved.storeSizes);
          if (memory.basis === "needs_runner") {
            skip("needs_runner_memory");
            continue;
          }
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
            version: tag,
            executor: "runner",
            input: recipeInput,
            actor: input.actor,
            runnerQueue: true,
          },
          current,
        );
        if (
          !result.ok &&
          (result.code === INDEX_UNSIZED_WORD || result.code === "needs_runner_memory")
        ) {
          skip(result.code);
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
      if (candidates.length < take) break;
    }
    if (filled() >= run.room.live_left) return stop("live_cap");
    if (budget === 0 && filled() < attempts) return stop("scan_budget");
  } catch (err) {
    console.error(
      `[compute-pipeline-runner-queue] run_failed recipe=${recipe.name} dispatched=${run.dispatched} error=${err instanceof Error ? err.name : "unknown"}`,
    );
    return stop("run_failed");
  }
  return run;
}

/** Preview the runner queue from the same release and candidate path as live dispatch. */
export async function previewRunnerEligible(
  env: Bindings,
  recipe: string,
  limit: number,
): Promise<DryRunResult> {
  const { release } = await dispatchReleaseWithPolicy(env);
  const preview =
    release.kind === "refused"
      ? null
      : await dispatchRunnerEligible(env, { recipe, limit, dryRun: true }, release);
  if (preview?.stoppedBy === "invalid_spec" || preview?.stoppedBy === "recipe_unknown")
    return { ok: false, code: preview.stoppedBy };
  const blocked =
    release.kind === "refused"
      ? release.word
      : preview?.stoppedBy === "live_cap"
        ? null
        : preview?.stoppedBy;
  return {
    ok: true,
    recipe,
    executor: "runner",
    input: defaultInput("runner"),
    estimate_milli_per_job: 0,
    estimate_milli_total: 0,
    config: await pipelineDryRunConfig(env, release.kind, "runner"),
    ...(release.kind === "refused"
      ? {}
      : { recompute: release.kind === "fallback" ? "all" : release.recompute }),
    would_dispatch: preview?.wouldDispatch ?? [],
    unsized: preview?.skipped.index_unsized ?? 0,
    skipped: preview?.skipped ?? {},
    ...(preview?.room ? { room: preview.room } : {}),
    ...(blocked ? { blocked: { code: blocked, blocked_by: [] } } : {}),
  };
}
