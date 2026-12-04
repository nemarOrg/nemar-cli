/**
 * The MeSH mirror's daily cron: evaluates the admin alert on the state earlier runs left, loops
 * the sync's steps within one invocation's budget, then evaluates the alert again. The first
 * evaluation is there because the platform may end a run inside the loop (a load is the costly
 * part), and a run that never reaches its end must still alert; the weekly claim keeps the second
 * evaluation from mailing a condition the first one already mailed. Production-only: `scheduled()` starts it only in production, and it
 * refuses on its own anywhere else, because its alert mails the admins and the dev Worker shares
 * production's `users` table.
 *
 * The steps gate themselves: a check runs when the last successful one is 30 days old (or the
 * mirror is not current), a load or purge in progress continues, and a failed check is retried at
 * the next run. So most runs take one `idle` step.
 */

import type { Bindings } from "../../types/bindings.js";
import { isNonProductionEnv } from "../environment.js";
import { type MeshAlertCondition, evaluateMeshAlert } from "./alert";
import type { MeshActivationFloors } from "./constants";
import { type MeshFreshness, meshMirrorFreshness, readMeshMirrorState } from "./store";
import { type MeshSyncStep, runMeshSyncStep } from "./sync";

/** The cron string of the mirror's own daily invocation, in production's `[triggers]` only. */
export const MESH_SYNC_CRON = "20 5 * * *";

/** Steps one run takes, at most. */
export const MESH_CRON_MAX_STEPS = 60;
/** Wall time one run spends on steps, at most; a step started before it is finished. */
export const MESH_CRON_MAX_MILLIS = 10 * 60 * 1000;
/**
 * Chunk steps one run takes, at most. Each chunk re-reads and re-inflates the file from its
 * start, so this bounds the run's CPU; at 4,000 descriptors a chunk, a full load of about 31,000
 * finishes over two runs.
 */
export const MESH_CRON_MAX_CHUNK_STEPS = 4;

/** Steps after which the run stops: nothing more to do now, or nothing a retry today would fix. */
const TERMINAL: ReadonlySet<MeshSyncStep> = new Set([
  "idle",
  "checked_unchanged",
  "skipped_refused",
  "activation_refused",
  "abandoned",
  "failed",
]);
/** Steps that read a chunk of the file. */
const CHUNK: ReadonlySet<MeshSyncStep> = new Set(["loaded_chunk", "activated"]);

export interface MeshCronOptions {
  now?: Date;
  maxSteps?: number;
  maxMillis?: number;
  maxChunkSteps?: number;
  /** For tests that call the run directly; the cron never passes these. */
  floors?: MeshActivationFloors;
  chunkDescriptors?: number;
}

export interface MeshCronResult {
  steps: number;
  /** The last step taken (`failed` when a step threw), or null when no step ran. */
  last: MeshSyncStep | null;
  freshness: MeshFreshness;
  /** The conditions mailed by this run, before or after its steps. */
  alerted: MeshAlertCondition[];
}

/** Run the alert, the sync's steps and the alert again; null when refused outside production. */
export async function runMeshSyncCron(
  env: Bindings,
  opts: MeshCronOptions = {},
): Promise<MeshCronResult | null> {
  if (isNonProductionEnv(env)) {
    console.log("[mesh-sync] skipped: the MeSH sync cron runs in production only");
    return null;
  }
  // First, so a run the platform ends early still shows that it started.
  console.log("[mesh-sync] start");
  const now = opts.now ?? new Date();
  const maxSteps = opts.maxSteps ?? MESH_CRON_MAX_STEPS;
  const maxMillis = opts.maxMillis ?? MESH_CRON_MAX_MILLIS;
  const maxChunkSteps = opts.maxChunkSteps ?? MESH_CRON_MAX_CHUNK_STEPS;
  const before = await evaluateMeshAlert(env, now);
  const started = Date.now();
  let steps = 0;
  let chunkSteps = 0;
  let last: MeshSyncStep | null = null;
  try {
    while (steps < maxSteps && Date.now() - started < maxMillis) {
      const result = await runMeshSyncStep(env, {
        now,
        floors: opts.floors,
        chunkDescriptors: opts.chunkDescriptors,
      });
      steps += 1;
      last = result.step;
      if (TERMINAL.has(result.step)) break;
      if (CHUNK.has(result.step)) {
        chunkSteps += 1;
        if (chunkSteps >= maxChunkSteps) break;
      }
    }
  } catch (err) {
    // A database error inside a step; the alert below still runs on what the database says.
    console.error(
      "[mesh-sync] step threw:",
      err instanceof Error ? (err.stack ?? err.message) : err,
    );
    last = "failed";
  }
  const freshness = meshMirrorFreshness(await readMeshMirrorState(env.DB), now);
  const after = await evaluateMeshAlert(env, now);
  const alerted = [...new Set([...before.mailed, ...after.mailed])];
  return { steps, last, freshness, alerted };
}

/** The run's one log line, and whether it is an error line. */
export function meshCronLogLine(r: MeshCronResult): { line: string; error: boolean } {
  const line = `[mesh-sync] steps=${r.steps} last=${r.last ?? "none"} freshness=${r.freshness.status} reasons=${r.freshness.reasons.join(",") || "none"} alerted=${r.alerted.join(",") || "none"}`;
  const error =
    r.last === "failed" ||
    r.last === "abandoned" ||
    r.last === "activation_refused" ||
    r.freshness.status !== "current";
  return { line, error };
}
