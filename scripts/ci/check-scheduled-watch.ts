/**
 * Watch the daily check from outside the Worker ("The weekly report arrives
 * whether or not anything is wrong, and unknown is not zero").
 * Loopback tests inject an ISO clock via SCHEDULED_WATCH_TEST_NOW, which also skips retry sleeps.
 */

import { env } from "node:process";

const LABEL = "scheduled-watch";
const TITLE = "Scheduled jobs: the daily check has not run";
const MAX_AGE_MS = 26 * 60 * 60 * 1_000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1_000;
const TEST_NOW = env.SCHEDULED_WATCH_TEST_NOW;

type Reason = "healthy" | "stale" | "never" | "unreadable";
type Verdict = { reason: Reason; timestamp: string | null };
type Issue = { number: number; body: string | null; pull_request?: unknown };
type Comment = { body: string; user: { login: string } | null };
type Send = (path: string, method?: string, body?: object) => Promise<Response>;

class IssueApiError extends Error {
  constructor(
    readonly operation: "lookup" | "write",
    readonly status: number | "unavailable",
  ) {
    super("Issue API request failed");
  }
}

async function retryRead<T>(read: () => Promise<T>, delay: number): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === 3) throw error;
      if (TEST_NOW === undefined) await Bun.sleep(delay);
    }
  }
}

async function readHeartbeat(): Promise<Verdict> {
  const base = env.NEMAR_API_URL || "https://api.nemar.org";
  try {
    const timestamp = await retryRead(async () => {
      const response = await fetch(`${base.replace(/\/$/, "")}/webhooks/heartbeat`, {
        headers: { "User-Agent": "nemar-scheduled-watch" },
        signal: AbortSignal.timeout(20_000),
        redirect: "error",
      });
      if (response.status !== 200) throw new Error("Heartbeat unavailable");
      const body = (await response.json()) as { last_check_at?: unknown } | null;
      const value = body?.last_check_at;
      if (value === null) return null;
      if (typeof value !== "string") throw new Error("Missing heartbeat timestamp");
      return new Date(value).toISOString();
    }, 30_000);
    if (timestamp === null) return { reason: "never", timestamp };
    const now = TEST_NOW === undefined ? Date.now() : Date.parse(TEST_NOW);
    const age = now - Date.parse(timestamp);
    if (age < -MAX_FUTURE_SKEW_MS) return { reason: "unreadable", timestamp };
    return {
      reason: age <= MAX_AGE_MS ? "healthy" : "stale",
      timestamp,
    };
  } catch {
    return { reason: "unreadable", timestamp: null };
  }
}

function githubClient(): Send {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = env;
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) {
    throw new Error("Missing GitHub configuration");
  }
  const base = `${GITHUB_API_URL.replace(/\/$/, "")}/repos/${GITHUB_REPOSITORY}`;
  return (path: string, method = "GET", body?: object) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        "Content-Type": "application/json",
        "User-Agent": "nemar-scheduled-watch",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
}

async function* pages<T>(send: Send, path: string): AsyncGenerator<T[]> {
  const separator = path.includes("?") ? "&" : "?";
  for (let page = 1; ; page++) {
    const result = await retryRead(async () => {
      const response = await send(`${path}${separator}per_page=100&page=${page}`);
      if (!response.ok) throw new IssueApiError("lookup", response.status);
      const items: unknown = await response.json();
      if (!Array.isArray(items)) throw new Error("Invalid GitHub list");
      return { items: items as T[], more: response.headers.get("link")?.includes('rel="next"') };
    }, 5_000);
    yield result.items;
    if (!result.more) return;
  }
}

function readReason(body: string | null): Reason | undefined {
  const match = /^<!-- scheduled-watch:(healthy|stale|never|unreadable) -->$/.exec(
    body?.split("\n", 1)[0] ?? "",
  );
  return match?.[1] as Reason | undefined;
}

async function issueWrite(send: Send, path: string, method: string, body: object): Promise<void> {
  // Writes are attempted once. A later run reads the server state before writing again.
  const response = await send(path, method, body).catch(() => {
    throw new IssueApiError("write", "unavailable");
  });
  if (!response.ok) throw new IssueApiError("write", response.status);
}

async function ensureLabel(send: Send): Promise<void> {
  const label = await retryRead(async () => {
    const response = await send(`/labels/${LABEL}`);
    if (!response.ok && response.status !== 404) {
      throw new IssueApiError("lookup", response.status);
    }
    return response;
  }, 5_000);
  if (label.status === 404) {
    await issueWrite(send, "/labels", "POST", {
      name: LABEL,
      color: "FBCA04",
      description: "Daily heartbeat missing or unreadable",
    });
  }
}

async function updateIssue(verdict: Verdict): Promise<void> {
  const send = githubClient();
  let issue: Issue | undefined;
  for await (const items of pages<Issue>(send, `/issues?state=open&labels=${LABEL}`)) {
    issue = items.find((item) => item.pull_request === undefined);
    if (issue) break;
  }

  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = env;
  const run = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  const lastSeen = verdict.timestamp ?? (verdict.reason === "never" ? "null" : "unavailable");
  const detail = [
    `<!-- scheduled-watch:${verdict.reason} -->`,
    `Reason: \`${verdict.reason}\``,
    `Last daily check: \`${lastSeen}\``,
    `Workflow run: ${run}`,
  ].join("\n\n");

  if (!issue) {
    if (verdict.reason === "healthy") return;
    await ensureLabel(send);
    await issueWrite(send, "/issues", "POST", {
      title: TITLE,
      body: `${detail}\n\nCheck the Worker's cron triggers, the latest deploy, and \`GET /admin/heartbeats\`.`,
      labels: [LABEL],
    });
    return;
  }

  const path = `/issues/${issue.number}`;
  let previous = readReason(issue.body);
  for await (const comments of pages<Comment>(send, `${path}/comments`)) {
    for (const comment of comments) {
      if (comment.user?.login === "github-actions[bot]") {
        previous = readReason(comment.body) ?? previous;
      }
    }
  }
  if (previous !== verdict.reason) {
    const body =
      verdict.reason === "healthy" ? `${detail}\n\nThe daily check has recovered.` : detail;
    await issueWrite(send, `${path}/comments`, "POST", { body });
  }
  if (verdict.reason === "healthy") {
    await issueWrite(send, path, "PATCH", { state: "closed", state_reason: "completed" });
  }
}

const verdict = await readHeartbeat();
console.log(
  verdict.reason,
  verdict.timestamp ?? (verdict.reason === "never" ? "null" : "unavailable"),
);
try {
  await updateIssue(verdict);
  process.exitCode = verdict.reason === "healthy" ? 0 : 1;
} catch (error) {
  const failure =
    error instanceof IssueApiError ? error : new IssueApiError("lookup", "unavailable");
  console.log(`issue update failed: ${failure.operation} ${failure.status}`);
  process.exitCode = 1;
}
