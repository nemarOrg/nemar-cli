/**
 * CI TIER: process. Uses a loopback GitHub stand-in.
 */
import { expect, test } from "bun:test";
import { getWorkflowTemplates } from "../backend/src/services/github/workflows";
import { runShimSweep } from "../scripts/strip-per-repo-workflow";

const repo = "nm000501";
const repoPath = `/repos/nemarDatasets/${repo}`;
const templates = getWorkflowTemplates();
const prefix = ".github/workflows/";
const paths = templates.map(({ path }) => path);
const versionPath = `${prefix}version-check.yml`;
const depositorWorkflow = `name: Depositor checks
jobs:
  local:
    name: Dispatch central version check
    steps:
      - run: echo 'gh api repos/nemarDatasets/.github/dispatches -f event_type=run-version-check'
  another:
    name: A depositor's job
    steps:
      - run: gh api repos/nemarDatasets/.github/dispatches -f event_type=run-version-check
`;

function githubStandIn(
  options: { mixed?: boolean; moveAt?: "scan" | "commit" | "update"; failDisable?: boolean } = {},
) {
  const files = new Map(templates.map(({ path, content }) => [path, content]));
  if (options.mixed) files.set(versionPath, depositorWorkflow);
  const writes: Array<{ method: string; route: string; body: unknown }> = [];
  const reads: string[] = [];
  const headReads: number[] = [];
  let head = "original-head";
  let removals: string[] = [];
  let actionsEnabled = true;
  let failDisable = options.failDisable;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const route = url.pathname.slice(repoPath.length);
      const { method } = request;
      if (method === "GET") {
        reads.push(url.pathname + url.search);
        if (url.pathname.endsWith("/git/ref/heads/main")) headReads.push(performance.now());
        if (url.pathname === "/orgs/nemarDatasets/repos") {
          const rows =
            url.searchParams.get("page") === "1"
              ? Array.from({ length: 100 }, (_, i) => ({ name: `tooling-${i}` }))
              : [{ name: repo }, { name: "nm000502" }];
          return Response.json(rows);
        }
        if (!url.pathname.startsWith(`${repoPath}/`)) return new Response(null, { status: 404 });
        if (route === "/git/ref/heads/main") return Response.json({ object: { sha: head } });
        if (route === `/git/commits/${head}`) return Response.json({ tree: { sha: "root-tree" } });
        if (route === "/git/trees/root-tree")
          return Response.json({ tree: [{ path: ".github", type: "tree", sha: "github-tree" }] });
        if (route === "/git/trees/github-tree")
          return Response.json({
            tree: [{ path: "workflows", type: "tree", sha: "workflow-tree" }],
          });
        if (route === "/git/trees/workflow-tree") {
          return Response.json({
            tree: [...files.keys()].map((path) => ({
              path: path.slice(prefix.length),
              sha: path.slice(prefix.length),
              type: "blob",
              mode: "100644",
            })),
          });
        }
        if (route.startsWith("/git/blobs/")) {
          if (options.moveAt === "scan") head = "concurrent-head";
          const content = files.get(prefix + route.slice("/git/blobs/".length));
          if (content !== undefined) {
            return Response.json({
              encoding: "base64",
              content: Buffer.from(content).toString("base64"),
            });
          }
        }
      } else {
        const body = await request.json();
        writes.push({ method, route, body });
        if (method === "POST" && route === "/git/trees") {
          const tree = body as { base_tree: string; tree: Array<{ path: string; sha: null }> };
          expect(tree.base_tree).toBe("root-tree");
          expect(tree.tree.every(({ path, sha }) => files.has(path) && sha === null)).toBe(true);
          removals = tree.tree.map(({ path }) => path);
          return Response.json({ sha: "new-tree" }, { status: 201 });
        }
        if (method === "POST" && route === "/git/commits") {
          expect(body).toMatchObject({ tree: "new-tree", parents: ["original-head"] });
          if (options.moveAt === "commit") head = "concurrent-head";
          return Response.json({ sha: "new-commit" }, { status: 201 });
        }
        if (method === "PATCH" && route === "/git/refs/heads/main") {
          if (options.moveAt === "update") head = "concurrent-head";
          if (head !== "original-head" && !(body as { force?: boolean }).force) {
            return Response.json({ message: "Update is not a fast forward" }, { status: 422 });
          }
          head = "new-commit";
          for (const path of removals) files.delete(path);
          return Response.json({ object: { sha: head } });
        }
        if (method === "PUT" && route === "/actions/permissions") {
          expect(body).toEqual({ enabled: false });
          if (failDisable) {
            failDisable = false;
            return new Response(null, { status: 403 });
          }
          actionsEnabled = false;
          return new Response(null, { status: 204 });
        }
      }
      return new Response(`Unexpected ${method} ${url.pathname}`, { status: 404 });
    },
  });
  const lines: string[] = [];
  return {
    files,
    lines,
    reads,
    headReads,
    writes,
    head: () => head,
    actionsEnabled: () => actionsEnabled,
    run: (...args: string[]) =>
      runShimSweep(["--shims", ...args], {
        githubBase: server.url.origin,
        token: "test-token",
        log: (line) => lines.push(line),
      }),
    stop: () => server.stop(true),
  };
}

test("all three shims are removed in one commit before disabling Actions", async () => {
  const github = githubStandIn();
  try {
    expect(await github.run("--apply", repo)).toBe(0);
    expect(github.writes.map(({ method, route }) => `${method} ${route}`)).toEqual([
      "POST /git/trees",
      "POST /git/commits",
      "PATCH /git/refs/heads/main",
      "PUT /actions/permissions",
    ]);
    expect([...github.files.keys()]).toEqual([]);
    expect(github.head()).toBe("new-commit");
    expect(github.actionsEnabled()).toBe(false);
    expect(github.lines).toContain(`${repo}: removed 3`);
  } finally {
    github.stop();
  }
});

test("a depositor's same-name workflow survives the one cleanup commit", async () => {
  const github = githubStandIn({ mixed: true });
  try {
    expect(await github.run("--apply", repo)).toBe(0);
    expect(github.writes.filter(({ route }) => route === "/git/commits")).toHaveLength(1);
    expect([...github.files]).toEqual([[versionPath, depositorWorkflow]]);
    expect(github.lines).toContain(`${repo}: left ${versionPath} (not a shim)`);
    expect(github.lines).toContain(`${repo}: removed 2`);
    expect(github.actionsEnabled()).toBe(false);
  } finally {
    github.stop();
  }
});

test("dev-owned, xx and shared fixture repositories are skipped", async () => {
  const github = githubStandIn();
  try {
    expect(await github.run("--apply", "nm099998", "xx000001", "nm099999")).toBe(0);
    expect(github.reads).toEqual([]);
    expect(github.writes).toEqual([]);
    expect(github.lines).toEqual([
      "nm099998: skipped (dev-owned)",
      "xx000001: skipped (xx)",
      "nm099999: skipped (shared fixture)",
    ]);
  } finally {
    github.stop();
  }
});

test.each(["scan", "commit", "update"] as const)(
  "a head moved at %s leaves workflows and Actions intact",
  async (moveAt) => {
    const github = githubStandIn({ moveAt });
    try {
      expect(await github.run("--apply", repo)).toBe(1);
      expect(github.lines).toContain(`${repo}: refused (head moved)`);
      expect(github.head()).toBe("concurrent-head");
      expect([...github.files.keys()]).toEqual(paths);
      expect(github.actionsEnabled()).toBe(true);
      expect(github.writes.some(({ method }) => method === "PUT")).toBe(false);
      if (moveAt === "scan") expect(github.writes).toEqual([]);
      if (moveAt === "commit")
        expect(github.writes.some(({ method }) => method === "PATCH")).toBe(false);
    } finally {
      github.stop();
    }
  },
);

test("the default previews shims and permissions without any write or skipped listing page", async () => {
  const github = githubStandIn({ mixed: true });
  try {
    expect(await github.run("--limit", "1")).toBe(0);
    expect(github.writes).toEqual([]);
    expect(github.lines).toEqual([
      `${repo}: left ${versionPath} (not a shim)`,
      `${repo}: would remove ${prefix}bids-validation.yml`,
      `${repo}: would remove ${prefix}pr-merge.yml`,
      `${repo}: would disable Actions`,
    ]);
  } finally {
    github.stop();
  }
});

test("a failed permissions write can be retried without a second commit", async () => {
  const github = githubStandIn({ failDisable: true });
  try {
    expect(await github.run("--apply", repo)).toBe(1);
    expect(github.actionsEnabled()).toBe(true);
    expect(await github.run("--apply", repo)).toBe(0);
    expect(github.writes.filter(({ route }) => route === "/git/commits")).toHaveLength(1);
    expect(github.actionsEnabled()).toBe(false);
    expect(github.lines).toContain(`${repo}: removed 0`);
  } finally {
    github.stop();
  }
});

test("apply pacing also spaces out repositories whose first read fails", async () => {
  const github = githubStandIn();
  try {
    expect(await github.run("--apply", "--per-hour", "18000", "nm000502", "nm000503")).toBe(1);
    expect(github.headReads).toHaveLength(2);
    // A 200 ms interval with tolerance for the first loopback request's latency.
    expect(github.headReads[1] - github.headReads[0]).toBeGreaterThanOrEqual(150);
  } finally {
    github.stop();
  }
});
