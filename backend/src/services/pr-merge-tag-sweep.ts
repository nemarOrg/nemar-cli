import { auditLogStatement } from "../db/audit-log.js";
import type { Bindings } from "../types/bindings.js";
import { isDevOwnedDatasetId, isValidDatasetId } from "./datasetId.js";
import { getDatasetsToken } from "./github-auth.js";
import { LOOKUP_ONCE } from "./github/contents.js";
import { buildPrMergeDispatch, sendCentralCheck } from "./github/dispatch.js";
import { GITHUB_API, ORG_NAME, ghHeaders } from "./github/shared.js";
import { githubFetchWithRetry } from "./github/transport.js";
import { isPublishedForSweep } from "./publication-evidence.js";
import { isExactProduction } from "./repull-switches.js";

const MIN_MERGE_AGE_MS = 30 * 60_000;
const MAX_MERGE_AGE_MS = 72 * 60 * 60_000;
const SEARCH_PAGE_SIZE = 100;
const MAX_UNTAGGED_CANDIDATES = 40;
const MAX_DISPATCHES_PER_RUN = 5;
const MAX_DISPATCHES_PER_MERGE = 2;
const REPO_PATH = `/repos/${ORG_NAME}/`;

export interface PrMergeTagSweepResult {
  ran: boolean;
  dispatchEnabled: boolean;
  merged: number;
  candidates: number;
  tagged: number;
  moved: number;
  untagged: number;
  dispatched: number;
  capped: number;
  deferred: number;
  notPublished: number;
  errors: number;
  truncated: boolean;
}

interface Candidate {
  datasetId: string;
  pr: number;
  closedAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
}

function githubRead(path: string, token: string, accept?: string): Promise<Response> {
  const headers = ghHeaders(token);
  if (accept) headers.Accept = accept;
  return githubFetchWithRetry(
    `${GITHUB_API()}${path}`,
    { headers, redirect: "error" },
    LOOKUP_ONCE,
  );
}

async function readObject(response: Response, what: string): Promise<Record<string, unknown>> {
  if (response.status !== 200) throw new Error(`${what}: HTTP ${response.status}`);
  const value: unknown = await response.json();
  if (!isRecord(value)) throw new Error(`${what}: expected a JSON object`);
  return value;
}

function repositoryPath(url: string): string | null {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

async function findCandidates(token: string, now: number, result: PrMergeTagSweepResult) {
  const oldest = now - MAX_MERGE_AGE_MS;
  const newest = now - MIN_MERGE_AGE_MS;
  const since = new Date(oldest).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const query = new URLSearchParams({
    q: `org:${ORG_NAME} is:pr is:merged base:main merged:>=${since}`,
    per_page: String(SEARCH_PAGE_SIZE),
  });
  const search = await readObject(
    await githubRead(`/search/issues?${query}`, token),
    "Merge search",
  );
  const { items, total_count: total } = search;
  if (
    !Array.isArray(items) ||
    typeof total !== "number" ||
    !Number.isSafeInteger(total) ||
    total < items.length
  ) {
    throw new Error("Merge search: invalid result page");
  }

  result.merged = total;
  result.truncated = total > SEARCH_PAGE_SIZE || search.incomplete_results === true;
  const latest = new Map<string, Candidate>();
  for (const item of items.slice(0, SEARCH_PAGE_SIZE)) {
    if (!isRecord(item) || typeof item.repository_url !== "string") continue;
    const repoPath = repositoryPath(item.repository_url);
    if (repoPath === null) continue;
    if (!repoPath.startsWith(REPO_PATH)) continue;
    const datasetId = repoPath.slice(REPO_PATH.length);
    if (!isValidDatasetId(datasetId) || datasetId === "nm099999" || isDevOwnedDatasetId(datasetId))
      continue;
    const { number: pr, closed_at: closed } = item;
    if (
      typeof pr !== "number" ||
      !Number.isSafeInteger(pr) ||
      pr <= 0 ||
      typeof closed !== "string"
    )
      continue;
    const closedAt = Date.parse(closed);
    if (!Number.isFinite(closedAt) || closedAt < oldest || closedAt > newest) continue;
    const prior = latest.get(datasetId);
    if (!prior || closedAt > prior.closedAt || (closedAt === prior.closedAt && pr > prior.pr))
      latest.set(datasetId, { datasetId, pr, closedAt });
  }

  const candidates = [...latest.values()].sort((a, b) => b.closedAt - a.closedAt);
  result.candidates = Math.min(candidates.length, MAX_UNTAGGED_CANDIDATES);
  result.truncated ||= candidates.length > MAX_UNTAGGED_CANDIDATES;
  return candidates.slice(0, MAX_UNTAGGED_CANDIDATES);
}

async function readVersion(repo: string, token: string): Promise<string> {
  const description = await readObject(
    await githubRead(
      `${repo}/contents/dataset_description.json?ref=main`,
      token,
      "application/vnd.github.raw+json",
    ),
    "Dataset description",
  );
  const { Version } = description;
  if (Version == null || Version === "") return "1.0.0";
  if (typeof Version !== "string") throw new Error("Dataset description: invalid Version");
  return Version;
}

async function readMergeSha(repo: string, pr: number, token: string): Promise<string> {
  const pull = await readObject(await githubRead(`${repo}/pulls/${pr}`, token), "Pull request");
  const sha = pull.merge_commit_sha;
  if (!isSha(sha) || pull.merged !== true || !isRecord(pull.base) || pull.base.ref !== "main")
    throw new Error("Pull request: expected a merge commit on main");
  return sha;
}

function writeAudit(
  db: D1Database,
  action: "pr_merge_untagged" | "pr_merge_redispatch",
  resourceId: string,
  details: Record<string, unknown>,
) {
  return auditLogStatement(db, {
    userId: null,
    action,
    resourceType: "dataset_pr",
    resourceId,
    details: JSON.stringify(details),
  }).run();
}

async function checkCandidate(
  db: D1Database,
  { datasetId, pr }: Candidate,
  token: string,
  result: PrMergeTagSweepResult,
) {
  if (!(await isPublishedForSweep(db, datasetId))) {
    result.notPublished++;
    return;
  }

  const repo = REPO_PATH + datasetId;
  const version = await readVersion(repo, token);
  const tag = await githubRead(`${repo}/git/ref/tags/v${encodeURIComponent(version)}`, token);
  if (tag.status === 200) {
    result.tagged++;
    return;
  }
  if (tag.status !== 404) throw new Error(`Tag lookup: HTTP ${tag.status}`);

  // The central workflow tags the head it checks out from main.
  const mergeSha = await readMergeSha(repo, pr, token);
  const { sha: mainSha } = await readObject(
    await githubRead(`${repo}/commits/main`, token),
    "Main commit",
  );
  if (!isSha(mainSha)) throw new Error("Main commit: invalid SHA");
  if (mainSha !== mergeSha) {
    result.moved++;
    return;
  }

  result.untagged++;
  const resourceId = `${datasetId}#${pr}`;
  await writeAudit(db, "pr_merge_untagged", resourceId, {
    pr,
    version,
    merge_commit_sha: mergeSha,
    dispatch_enabled: result.dispatchEnabled,
  });
  if (!result.dispatchEnabled) return;

  const prior = await db
    .prepare(
      `SELECT COUNT(*) AS count FROM audit_log
       WHERE action = 'pr_merge_redispatch' AND resource_type = 'dataset_pr' AND resource_id = ?`,
    )
    .bind(resourceId)
    .first<{ count: number }>();
  if (!prior || !Number.isSafeInteger(prior.count)) throw new Error("Missing dispatch count");
  if (prior.count >= MAX_DISPATCHES_PER_MERGE) {
    result.capped++;
    console.warn(`[pr-merge-tag-sweep] Redispatch capped for ${resourceId}`);
    return;
  }
  return { datasetId, pr, version, resourceId };
}

export async function sweepUntaggedMerges(
  env: Bindings,
  now = new Date(),
): Promise<PrMergeTagSweepResult> {
  const result: PrMergeTagSweepResult = {
    ran: false,
    dispatchEnabled: env.PR_MERGE_TAG_SWEEP_DISPATCH_ENABLED === "1",
    merged: 0,
    candidates: 0,
    tagged: 0,
    moved: 0,
    untagged: 0,
    dispatched: 0,
    capped: 0,
    deferred: 0,
    notPublished: 0,
    errors: 0,
    truncated: false,
  };
  // Exact production only: it reads and dispatches against the org that staging shares.
  if (!isExactProduction(env)) return result;
  result.ran = true;

  try {
    const token = await getDatasetsToken(env);
    const candidates = await findCandidates(token, now.getTime(), result);
    let attempted = 0;
    for (const candidate of candidates) {
      try {
        const ready = await checkCandidate(env.DB, candidate, token, result);
        if (!ready) continue;
        if (attempted >= MAX_DISPATCHES_PER_RUN) {
          result.deferred++;
          continue;
        }

        attempted++;
        const { datasetId, pr, version, resourceId } = ready;
        let status: number | null = null;
        try {
          status = await sendCentralCheck(buildPrMergeDispatch(datasetId, String(pr)), token);
        } finally {
          await writeAudit(env.DB, "pr_merge_redispatch", resourceId, { pr, version, status });
        }
        if (status < 200 || status >= 300) throw new Error(`Redispatch: HTTP ${status}`);
        result.dispatched++;
      } catch (error) {
        result.errors++;
        result.deferred++;
        console.error(
          `[pr-merge-tag-sweep] ${candidate.datasetId}#${candidate.pr} deferred:`,
          error,
        );
      }
    }
  } catch (error) {
    result.errors++;
    console.error("[pr-merge-tag-sweep] Could not search merged pull requests:", error);
  }

  const { merged, candidates, tagged, moved, untagged, dispatched, capped, deferred } = result;
  if (untagged || moved || capped || deferred || result.truncated)
    console.log(
      `[pr-merge-tag-sweep] merged=${merged} candidates=${candidates} tagged=${tagged} moved=${moved} untagged=${untagged} dispatched=${dispatched} capped=${capped} deferred=${deferred} not_published=${result.notPublished} truncated=${result.truncated} dispatch_enabled=${result.dispatchEnabled}`,
    );
  return result;
}
