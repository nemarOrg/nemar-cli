#!/usr/bin/env bun
/**
 * One-time cleanup: delete a per-repo workflow file from every dataset
 * repo under `nemarDatasets`. Phase 1 (#602) used this to remove
 * `llm-enrichment.yml`; Phase 2 (#606) uses it to remove `version-doi.yml`;
 * later phases of epic #601 will use it for the remaining per-repo
 * workflows as each centralizes onto `nemarDatasets/.github`.
 *
 * Cutover order matters. This script is step 4: after the central
 * workflow lands, the Worker dispatcher ships, and the App webhook is
 * pointed at /webhooks/github.
 *
 * Idempotent — repos that already have the file removed are skipped.
 * Logged per-repo. Concurrency 5 to keep within GitHub's secondary-rate
 * thresholds for content writes.
 *
 * Usage:
 *   bun run scripts/strip-per-repo-workflow.ts                                  # default: llm-enrichment.yml, all datasets
 *   bun run scripts/strip-per-repo-workflow.ts --workflow version-doi.yml      # phase 2: sweep version-doi
 *   bun run scripts/strip-per-repo-workflow.ts --dry-run                        # report only, no writes
 *   bun run scripts/strip-per-repo-workflow.ts --workflow X.yml nm000132        # one repo
 *   bun run scripts/strip-per-repo-workflow.ts --shims --limit 30               # preview cutover
 *   bun run scripts/strip-per-repo-workflow.ts --shims --apply nm000132          # apply to one repo
 *
 * The shim cutover runs after central dispatch is live. It removes recognized
 * shims in one commit per main branch and disables repository Actions. It
 * defaults to dry run and includes private repositories visible to the token.
 *
 * Auth: uses `gh auth token`. The operator needs repository write access
 * (including workflows) and admin access to disable Actions in shim mode.
 */

import { parse } from "yaml";
import { z } from "zod";
import { isDevOwnedDatasetId, isValidDatasetId } from "../backend/src/services/datasetId";

const DEFAULT_WORKFLOW = "llm-enrichment.yml";
const ORG = "nemarDatasets";
const CONCURRENCY = 5;
const API_BASE = "https://api.nemar.org";
const GITHUB_API_BASE = "https://api.github.com";
const SHIM_FILES = ["bids-validation.yml", "version-check.yml", "pr-merge.yml"] as const;
const MAIN_REF = "heads/main";

/** Map a centralized-workflow basename to its sub-issue number, so the
 *  commit message anchors back to the PR that justified the removal.
 *  New phases append their entry here as they centralize. */
const WORKFLOW_ISSUE_MAP: Record<string, string> = {
  "llm-enrichment.yml": "602",
  "version-doi.yml": "606",
  "generate-archive.yml": "608",
};

interface Args {
  dryRun: boolean;
  apply: boolean;
  shims: boolean;
  perHour?: number;
  limit?: number;
  workflow: string;
  issue: string | null;
  datasets: string[];
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    dryRun: false,
    apply: false,
    shims: false,
    workflow: DEFAULT_WORKFLOW,
    issue: null,
    datasets: [],
  };
  let customWorkflow = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run" || a === "-n") args.dryRun = true;
    else if (a === "--apply") args.apply = true;
    else if (a === "--shims") args.shims = true;
    else if (a === "--per-hour" || a === "--limit") {
      const value = argv[++i] ?? "";
      const number = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
        throw new Error(`${a} requires a positive integer`);
      }
      if (a === "--per-hour") args.perHour = number;
      else args.limit = number;
    } else if (a === "--help" || a === "-h") {
      printHelp();
      process.exit(0);
    } else if (a === "--workflow") {
      const v = argv[++i];
      if (!v) {
        console.error("--workflow requires a value");
        process.exit(1);
      }
      // Accept either a basename ("version-doi.yml") or a full
      // .github/workflows/<name> path; normalize to basename.
      args.workflow = v.replace(/^\.github\/workflows\//, "");
      customWorkflow = true;
    } else if (a === "--issue") {
      const v = argv[++i];
      if (!v) {
        console.error("--issue requires a value");
        process.exit(1);
      }
      args.issue = v;
    } else if (a.startsWith("-")) {
      console.error(`Unknown flag: ${a}`);
      printHelp();
      process.exit(1);
    } else {
      args.datasets.push(a);
    }
  }
  if (args.shims) {
    if (customWorkflow || args.issue) throw new Error("--shims replaces --workflow and --issue");
    if (args.apply && args.dryRun) throw new Error("Choose either --apply or --dry-run");
    if (args.datasets.some((id) => !isValidDatasetId(id))) throw new Error("Invalid dataset ID");
    args.dryRun = !args.apply;
  } else if (args.apply || args.perHour !== undefined || args.limit !== undefined) {
    throw new Error("--apply, --per-hour and --limit require --shims");
  }
  if (!args.issue) {
    args.issue = WORKFLOW_ISSUE_MAP[args.workflow] ?? null;
  }
  return args;
}

function printHelp(): void {
  console.log(`Usage: strip-per-repo-workflow.ts [--workflow <basename>] [--dry-run] [--issue <N>] [dataset-id ...]
       strip-per-repo-workflow.ts --shims [--dry-run | --apply] [--per-hour <N>] [--limit <N>] [dataset-id ...]

Deletes .github/workflows/<workflow> from each dataset repo under
nemarDatasets/. Defaults to llm-enrichment.yml (Phase 1 of epic #601).

Flags:
  --workflow <name>   Workflow file basename to remove (default: llm-enrichment.yml).
                      You can also pass the full .github/workflows/<name> path.
  --dry-run, -n       Report what would be deleted, don't write anything.
  --issue <N>         Sub-issue number for the commit message anchor.
                      Defaults to the phase appropriate for the workflow.
  --shims             Remove recognized shims in one main-branch commit and disable Actions.
  --apply             Perform shim cutover (default for --shims is dry run).
  --per-hour <N>      Pace apply runs (default 30 repositories per hour).
  --limit <N>         Cap repositories considered in this shim run.

Without dataset IDs, shim mode lists dataset repositories visible to the GitHub
token. Legacy single-workflow mode uses the public NEMAR catalog.
Shim mode skips dev-owned, shared fixture and xx repositories.`);
}

async function ghToken(): Promise<string> {
  // Operator-driven script; we rely on the same token they use for `gh`.
  // Reading the token via the CLI keeps the script free of explicit env
  // var contracts and surfaces any auth misconfig immediately.
  //
  // Check the exit code (not just the trimmed stdout) so an env where
  // `gh` is missing from PATH, or where the user isn't logged in, fails
  // loud with a useful stderr-derived message instead of proceeding to
  // 401 every API call. Code-review #605 fix.
  const proc = Bun.spawn(["gh", "auth", "token"], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const token = out.trim();
  if (code !== 0 || !token) {
    const stderr = err.trim() || "(empty stderr)";
    throw new Error(
      `gh auth token failed (exit ${code}): ${stderr}. Run \`gh auth login\` and retry, or set the token in your shell.`,
    );
  }
  return token;
}

async function listAllDatasetIds(): Promise<string[]> {
  // Pull from the NEMAR list endpoint rather than enumerating GitHub
  // repos directly so we only touch repos D1 knows about — orphaned repos
  // on the org (test scratches, archives) are intentionally skipped.
  const res = await fetch(`${API_BASE}/datasets?limit=500`);
  if (!res.ok) {
    throw new Error(`GET ${API_BASE}/datasets returned HTTP ${res.status}`);
  }
  const body = (await res.json()) as { datasets?: Array<{ dataset_id: string }> };
  const ids = (body.datasets ?? [])
    .map((d) => d.dataset_id)
    .filter((id) => /^(nm|on|xx)\d{6}$/.test(id));
  return ids;
}

interface ContentsResponse {
  sha?: string;
  type?: string;
}

async function getFileSha(repo: string, targetPath: string, token: string): Promise<string | null> {
  const res = await fetch(`https://api.github.com/repos/${ORG}/${repo}/contents/${targetPath}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "nemar-strip-script",
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`GET contents for ${repo} returned HTTP ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as ContentsResponse;
  if (body.type !== "file" || !body.sha) {
    throw new Error(`GET contents for ${repo} did not return a file SHA`);
  }
  return body.sha;
}

async function deleteFile(
  repo: string,
  targetPath: string,
  sha: string,
  commitMessage: string,
  token: string,
): Promise<void> {
  const res = await fetch(`https://api.github.com/repos/${ORG}/${repo}/contents/${targetPath}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "nemar-strip-script",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: commitMessage,
      sha,
      // No `branch` field: GitHub deletes from the default branch, which
      // is `main` for every dataset repo by convention. If a repo's
      // default branch is something else (legacy `master`, etc.), the
      // delete still lands on whatever the default points at, which is
      // the correct behavior — that's the branch the legacy workflow
      // would have been firing from.
      author: { name: "nemar-bot", email: "nemar-bot@users.noreply.github.com" },
      committer: { name: "nemar-bot", email: "nemar-bot@users.noreply.github.com" },
    }),
  });
  if (!res.ok) {
    throw new Error(`DELETE for ${repo} returned HTTP ${res.status}: ${await res.text()}`);
  }
}

interface RepoResult {
  repo: string;
  status: "deleted" | "absent" | "skipped" | "error";
  message?: string;
}

async function processRepo(
  repo: string,
  targetPath: string,
  commitMessage: string,
  token: string,
  dryRun: boolean,
): Promise<RepoResult> {
  try {
    const sha = await getFileSha(repo, targetPath, token);
    if (sha === null) {
      return { repo, status: "absent" };
    }
    if (dryRun) {
      return { repo, status: "skipped", message: `would DELETE sha=${sha.slice(0, 7)}` };
    }
    await deleteFile(repo, targetPath, sha, commitMessage, token);
    return { repo, status: "deleted", message: `removed sha=${sha.slice(0, 7)}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { repo, status: "error", message: msg };
  }
}

async function runPool<T>(
  items: T[],
  worker: (it: T) => Promise<RepoResult>,
  concurrency: number,
): Promise<RepoResult[]> {
  const results: RepoResult[] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      const result = await worker(items[idx]);
      results.push(result);
      // Stream progress as work happens so an operator can ^C with a sense
      // of how much was already applied.
      const marker =
        result.status === "deleted"
          ? "[del]"
          : result.status === "absent"
            ? "[skp]"
            : result.status === "skipped"
              ? "[dry]"
              : "[ERR]";
      const detail = result.message ? `  ${result.message}` : "";
      console.log(`${marker} ${result.repo}${detail}`);
    }
  });
  await Promise.all(workers);
  return results;
}

const workflowShape = z.object({ jobs: z.record(z.unknown()) });
const jobShape = z.object({
  name: z.string().optional(),
  steps: z.array(z.object({ run: z.unknown().optional() })),
});

function isDispatchShim(file: (typeof SHIM_FILES)[number], content: string): boolean {
  let yaml: unknown;
  try {
    yaml = parse(content);
  } catch {
    return false;
  }
  const workflow = workflowShape.safeParse(yaml);
  if (!workflow.success) return false;
  return Object.entries(workflow.data.jobs).some(([id, rawJob]) => {
    const job = jobShape.safeParse(rawJob);
    if (!job.success) return false;
    const dispatchJob =
      job.data.name?.startsWith("Dispatch central ") ||
      (file === "pr-merge.yml" && id === "dispatch-release");
    return (
      dispatchJob &&
      job.data.steps.some(({ run }) => {
        if (typeof run !== "string") return false;
        const command = run.replace(/\\\r?\n[ \t]*/g, " ");
        // The deployed shims use gh api with an event_type form field (implicit POST).
        return /^[ \t]*gh api[ \t]+(?:"repos\/nemarDatasets\/\.github\/dispatches"|'repos\/nemarDatasets\/\.github\/dispatches'|repos\/nemarDatasets\/\.github\/dispatches)[ \t]+-f[ \t]+event_type=[\w-]+(?:[ \t]|$)/m.test(
          command,
        );
      })
    );
  });
}

function assertGitHubOk(response: Response): void {
  if (!response.ok) throw new Error(`GitHub ${response.url}: HTTP ${response.status}`);
}

async function githubJson<T>(response: Response): Promise<T> {
  assertGitHubOk(response);
  return (await response.json()) as T;
}

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
}

interface SweepOptions {
  token: string;
  githubBase?: string;
  log?: (line: string) => void;
}

async function sweepRepo(
  repo: string,
  request: (path: string, method?: string, body?: object) => Promise<Response>,
  dryRun: boolean,
  log: (line: string) => void,
): Promise<boolean> {
  const api = `/repos/${ORG}/${repo}`;
  const readHead = async () =>
    (await githubJson<{ object: { sha: string } }>(await request(`${api}/git/ref/${MAIN_REF}`)))
      .object.sha;
  const readTree = async (sha: string) => {
    const { tree, truncated } = await githubJson<{ tree: TreeEntry[]; truncated: boolean }>(
      await request(`${api}/git/trees/${sha}`),
    );
    if (truncated) throw new Error("incomplete Git tree");
    return tree;
  };
  const head = await readHead();
  const commit = await githubJson<{ tree: { sha: string } }>(
    await request(`${api}/git/commits/${head}`),
  );
  const root = await readTree(commit.tree.sha);
  const github = root.find((entry) => entry.path === ".github" && entry.type === "tree");
  const directory =
    github &&
    (await readTree(github.sha)).find(
      (entry) => entry.path === "workflows" && entry.type === "tree",
    );
  const workflows = directory ? await readTree(directory.sha) : [];
  const deletions: Array<{ path: string; mode: string; type: string; sha: null }> = [];
  for (const file of SHIM_FILES) {
    const entry = workflows.find(({ path }) => path === file);
    if (!entry) continue;
    const path = `.github/workflows/${file}`;
    // Read the blob from the inspected tree. In particular, never follow a symlink.
    if (entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755")) {
      const blob = await githubJson<{ content: string; encoding: string }>(
        await request(`${api}/git/blobs/${entry.sha}`),
      );
      if (blob.encoding !== "base64") throw new Error(`unexpected blob encoding for ${path}`);
      if (isDispatchShim(file, Buffer.from(blob.content, "base64").toString("utf8"))) {
        deletions.push({ path, mode: entry.mode, type: entry.type, sha: null });
        continue;
      }
    }
    log(`${repo}: left ${path} (not a shim)`);
  }

  if (dryRun) {
    for (const { path } of deletions) log(`${repo}: would remove ${path}`);
    log(`${repo}: would disable Actions`);
    return true;
  }

  const refuse = () => {
    log(`${repo}: refused (head moved)`);
    return false;
  };
  if ((await readHead()) !== head) return refuse();
  if (deletions.length > 0) {
    const tree = await githubJson<{ sha: string }>(
      await request(`${api}/git/trees`, "POST", { base_tree: commit.tree.sha, tree: deletions }),
    );
    const next = await githubJson<{ sha: string }>(
      await request(`${api}/git/commits`, "POST", {
        message: "chore: remove central dispatch shims",
        parents: [head],
        tree: tree.sha,
      }),
    );
    // Recheck before publishing the commit. A concurrent advance after this
    // check is rejected by GitHub's non-forced ref update.
    if ((await readHead()) !== head) return refuse();
    const update = await request(`${api}/git/refs/${MAIN_REF}`, "PATCH", {
      sha: next.sha,
      force: false,
    });
    if (!update.ok && (update.status === 409 || update.status === 422)) {
      if (/(?:not a fast forward|non-fast-forward)/i.test(await update.text())) return refuse();
      if ((await readHead()) !== head) return refuse();
    }
    assertGitHubOk(update);
  }
  log(`${repo}: removed ${deletions.length}`);
  // Also finish a previous pass whose commit landed but whose settings call failed.
  assertGitHubOk(await request(`${api}/actions/permissions`, "PUT", { enabled: false }));
  log(`${repo}: disabled Actions`);
  return true;
}

export async function runShimSweep(argv: string[], options: SweepOptions): Promise<number> {
  const args = parseArgs(argv);
  if (!args.shims) throw new Error("--shims is required");
  const { token, githubBase = GITHUB_API_BASE, log = console.log } = options;
  const request = (path: string, method = "GET", body?: object) =>
    fetch(`${githubBase}${path}`, {
      method,
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "nemar-strip-script",
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  const repos = new Set(args.datasets);
  if (repos.size === 0) {
    for (let page = 1; ; page++) {
      const rows = await githubJson<Array<{ name: string }>>(
        await request(`/orgs/${ORG}/repos?type=all&sort=full_name&per_page=100&page=${page}`),
      );
      for (const { name } of rows) if (isValidDatasetId(name)) repos.add(name);
      if (rows.length < 100 || (args.limit !== undefined && repos.size >= args.limit)) break;
    }
  }
  let nextStart = 0;
  let failed = false;
  for (const repo of [...repos].slice(0, args.limit)) {
    // Dataset repositories run no Actions jobs; the App webhook dispatches every check.
    if (isDevOwnedDatasetId(repo) || repo === "nm099999" || repo.startsWith("xx")) {
      const reason = isDevOwnedDatasetId(repo)
        ? "dev-owned"
        : repo.startsWith("xx")
          ? "xx"
          : "shared fixture";
      log(`${repo}: skipped (${reason})`);
      continue;
    }
    if (!args.dryRun) {
      const delay = nextStart - performance.now();
      if (delay > 0) await Bun.sleep(delay);
      nextStart = performance.now() + 3_600_000 / (args.perHour ?? 30);
    }
    try {
      if (!(await sweepRepo(repo, request, args.dryRun, log))) failed = true;
    } catch (err) {
      log(`${repo}: error: ${err instanceof Error ? err.message : String(err)}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  if (args.shims) {
    process.exitCode = await runShimSweep(argv, { token: await ghToken() });
    return;
  }
  const targetPath = `.github/workflows/${args.workflow}`;
  const issueAnchor = args.issue ? `, #${args.issue}` : "";
  const commitMessage = `chore(ci): remove ${args.workflow} (centralized on nemarDatasets/.github${issueAnchor})`;

  const token = await ghToken();
  const datasets = args.datasets.length > 0 ? args.datasets : await listAllDatasetIds();
  console.log(
    `Stripping ${targetPath} from ${datasets.length} dataset repo(s) under ${ORG} (concurrency ${CONCURRENCY}${args.dryRun ? ", DRY RUN" : ""}).`,
  );
  const results = await runPool(
    datasets,
    (id) => processRepo(id, targetPath, commitMessage, token, args.dryRun),
    CONCURRENCY,
  );

  const summary: Record<RepoResult["status"], number> = {
    deleted: 0,
    absent: 0,
    skipped: 0,
    error: 0,
  };
  for (const r of results) summary[r.status] += 1;

  console.log("");
  console.log(
    `Summary: deleted=${summary.deleted} already-absent=${summary.absent} dry-run=${summary.skipped} errors=${summary.error}`,
  );
  if (summary.error > 0) {
    console.log("Errors:");
    for (const r of results) {
      if (r.status === "error") console.log(`  ${r.repo}: ${r.message ?? "(no message)"}`);
    }
    process.exit(1);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
