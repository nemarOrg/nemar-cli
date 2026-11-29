/**
 * The metadata completeness check's dispatch and callbacks, driven through the real code (ADR 0146,
 * epic #2524 phase 1a.2).
 *
 * What a test needs and none of it replaces a rule: a real bun:sqlite database with every migration
 * (`freshDb` behind `realD1`), the real `/webhooks` router, real WebCrypto tokens, the real checker for
 * the documents (`checkMetadata` over a synthetic fixture tree of test/fixtures/metadata-quality/, bound
 * to the commit and version a dispatch stamped), and a loopback `Bun.serve()` stand-in for the one
 * external boundary, api.github.com (`NEMAR_GITHUB_API_URL`): it answers the commit of a version's tag
 * (`tagCommitOf`, or a case's answer) and records each dispatch. The GitHub App's installation token is
 * seeded (`GITHUB_TAGS_ENV`), so no request leaves the loopback.
 *
 * Every dataset id is in the reserved fixture band of a LOCAL test database (`nm0999xx`), never a live
 * dataset, never `nm099998` or `nm099900`.
 */

import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import {
  conformanceInputSha256,
  listLines,
  reduceValidatorOutput,
} from "../../../shared/conformance/reduce";
import { checkMetadata, inputSha256 } from "../../../shared/metadata-quality";
import { inputFromFixture } from "../../../test/helpers/metadata-quality-fixture";
import webhooks from "../../src/routes/webhooks";
import { signMetadataQualityCallbackToken } from "../../src/services/github/callback-tokens";
import type { Bindings } from "../../src/types/bindings";
import { realD1 } from "./d1";
import { GITHUB_TAGS_ENV, seedGithubTagsToken, tagCommitOf } from "./github-tags";

export const CALLBACK_SECRET = "metadata-quality-callback-secret";

/** Datasets of the reserved fixture band, in a local test database only. */
export const DS = "nm099981";
export const DS2 = "nm099982";

export interface Recorded {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

export interface GithubStandIn {
  url: string;
  calls: Recorded[];
  /** The dispatch bodies GitHub received, in order. */
  dispatches(): { event_type: string; client_payload: Record<string, unknown> }[];
  /** What a dispatch is answered with (204 by default). */
  dispatchStatus: number;
  /** A case's answer for one tag: a commit, a status (a fault), or absent (404). */
  answerTag(dataset: string, tag: string, answer: string | { http: number } | "absent"): void;
  reset(): void;
  stop(): void;
}

/** Start the GitHub stand-in and point the Worker's GitHub seam at it. */
export function startGithubStandIn(): GithubStandIn {
  const tags = new Map<string, string | { http: number } | "absent">();
  const s: GithubStandIn = {
    url: "",
    calls: [],
    dispatchStatus: 204,
    dispatches() {
      return s.calls
        .filter((c) => c.method === "POST" && c.path === "/repos/nemarDatasets/.github/dispatches")
        .map((c) => c.body as never);
    },
    answerTag(dataset, tag, answer) {
      tags.set(`${dataset}/${tag.replace(/^v/, "")}`, answer);
    },
    reset() {
      tags.clear();
      s.calls.length = 0;
      s.dispatchStatus = 204;
      seedGithubTagsToken();
    },
    stop() {
      (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = undefined;
      server.stop(true);
    },
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const body =
        req.method === "GET"
          ? null
          : ((await req.json().catch(() => null)) as Record<string, unknown> | null);
      s.calls.push({ method: req.method, path: url.pathname, body });
      if (req.method === "POST" && url.pathname === "/repos/nemarDatasets/.github/dispatches") {
        return new Response(s.dispatchStatus < 300 ? null : "{}", { status: s.dispatchStatus });
      }
      // The serving bucket's version artifacts (the manifest-ready callback's HEADs), once
      // `routeS3To` sends the bucket's host here: present.
      if (/^\/[a-z]{2}[0-9]{6}\/version\//.test(url.pathname)) return new Response("{}");
      const m = /^\/repos\/nemarDatasets\/([^/]+)\/commits\/refs\/tags\/([^/]+)$/.exec(
        url.pathname,
      );
      if (m) {
        const dataset = m[1] as string;
        const tag = decodeURIComponent(m[2] as string);
        const set = tags.get(`${dataset}/${tag.replace(/^v/, "")}`);
        if (set === "absent") return Response.json({ message: "Not Found" }, { status: 404 });
        if (set !== undefined && typeof set !== "string") {
          return new Response("{}", { status: set.http });
        }
        return Response.json({ sha: set ?? tagCommitOf(dataset, tag) });
      }
      return Response.json({ message: "Not Found" }, { status: 404 });
    },
  });
  s.url = `http://127.0.0.1:${server.port}`;
  (globalThis as { NEMAR_GITHUB_API_URL?: string }).NEMAR_GITHUB_API_URL = s.url;
  seedGithubTagsToken();
  return s;
}

/** A production-shaped Worker's bindings with the switch on, over `db`. */
export function envFor(db: Database, over: Partial<Bindings> = {}): Bindings {
  return {
    DB: realD1(db),
    ENVIRONMENT: "production",
    PRESCREEN_CALLBACK_SECRET: CALLBACK_SECRET,
    METADATA_QUALITY_DISPATCH: "1",
    API_BASE_URL: "https://api.test.nemar.org",
    ...GITHUB_TAGS_ENV,
    ...over,
  } as Bindings;
}

/** A dataset row, public and published unless a case says otherwise. */
export function seedDataset(
  db: Database,
  id: string,
  over: {
    status?: string;
    visibility?: string;
    anonymous?: number;
    firstPublishedAt?: string | null;
    withdrawnAt?: string | null;
    ezidStatus?: string | null;
    zarrSourceCommit?: string | null;
    sweepStamps?: string | null;
  } = {},
): void {
  const anonymous = over.anonymous ?? 0;
  db.run(
    `INSERT INTO datasets (dataset_id, name, owner_user_id, status, visibility, is_sandbox, anonymous,
                           modalities, withdrawn_at, first_published_at, ezid_status, zarr_source_commit,
                           sweep_stamps)
     VALUES (?, ?, -1, ?, ?, 0, ?, 'eeg', ?, ?, ?, ?, ?)`,
    [
      id,
      id,
      over.status ?? "active",
      over.visibility ?? "public",
      anonymous,
      over.withdrawnAt ?? null,
      over.firstPublishedAt !== undefined
        ? over.firstPublishedAt
        : anonymous === 1
          ? null
          : "2026-01-01 00:00:00",
      over.ezidStatus ?? null,
      over.zarrSourceCommit ?? null,
      over.sweepStamps ?? null,
    ],
  );
}

/** A version row of a dataset (older `createdAt` first when a test seeds several). */
export function seedVersion(
  db: Database,
  id: string,
  version: string,
  createdAt = "2026-02-01 00:00:00",
): void {
  db.run(
    `INSERT INTO dataset_versions (dataset_id, version, doi, provider, created_at)
     VALUES (?, ?, ?, 'ezid', ?)`,
    [id, version, `10.0000/${id}.v${version}`, createdAt],
  );
}

/** A dataset's stamps, parsed. */
export function stampsOf(db: Database, id: string): Record<string, unknown> {
  const row = db.query("SELECT sweep_stamps FROM datasets WHERE dataset_id = ?").get(id) as {
    sweep_stamps: string | null;
  } | null;
  return row?.sweep_stamps ? (JSON.parse(row.sweep_stamps) as Record<string, unknown>) : {};
}

/** The token of a dataset's live attempt, signed as the dispatch signed it (only a test reads the nonce). */
export async function tokenFor(db: Database, id: string, version?: string): Promise<string> {
  const s = stampsOf(db, id);
  const nonce = s.metadata_quality_nonce;
  if (typeof nonce !== "string") throw new Error(`${id} has no live attempt`);
  return signMetadataQualityCallbackToken(
    {
      datasetId: id,
      version: version ?? String(s.metadata_quality_attempt_version),
      commit: String(s.metadata_quality_attempt_commit),
      nonce,
    },
    CALLBACK_SECRET,
  );
}

/** Stamp an attempt as a dispatch would have (a fresh nonce, the version and commit, now). */
export function stampAttempt(
  db: Database,
  id: string,
  version: string,
  commit: string,
  o: {
    claimed?: boolean;
    /** How long ago the claim was taken (default now). */
    claimedMinutesAgo?: number;
    nonce?: string;
    minutesAgo?: number;
    failures?: number;
  } = {},
): void {
  const at = `datetime('now', '-${o.minutesAgo ?? 0} minutes')`;
  db.run(
    `UPDATE datasets SET sweep_stamps = json_set(COALESCE(sweep_stamps, '{}'),
       '$.metadata_quality_nonce', ?, '$.metadata_quality_attempt_version', ?,
       '$.metadata_quality_attempt_commit', ?, '$.metadata_quality_attempted_at', ${at},
       '$.metadata_quality_day', date('now'),
       '$.metadata_quality_failures', ?)
     WHERE dataset_id = ?`,
    [o.nonce ?? "n".repeat(64), version, commit, o.failures ?? 0, id],
  );
  if (o.claimed) {
    db.run(
      `UPDATE datasets SET sweep_stamps = json_set(sweep_stamps, '$.metadata_quality_claimed_at',
         datetime('now', '-${o.claimedMinutesAgo ?? 0} minutes'))
       WHERE dataset_id = ?`,
      [id],
    );
  }
}

/**
 * A report as the runner writes it: the real checker over a fixture tree, bound to the dataset, the
 * version and the commit of the attempt.
 */
export async function goodReport(
  id: string,
  version: string,
  commit: string,
  fixture = "eeg-complete",
  o: { readerOfCommit?: boolean } = {},
): Promise<Record<string, unknown>> {
  const base = await inputFromFixture(fixture);
  const input = {
    ...base,
    datasetId: id,
    datasetVersion: version,
    sourceCommit: commit,
    // The fixture's reader index is of the fixture's own commit; bound to this one, its facts are used.
    reader:
      o.readerOfCommit && base.reader !== null ? { ...base.reader, sourceCommit: commit } : null,
  };
  const result = checkMetadata(input, await inputSha256(input));
  return {
    dataset_id: id,
    version,
    outcome: "reported",
    source_commit: commit,
    tool_commit: "7".repeat(40),
    documents: { metadataQuality: result.document },
    facts: {
      metadataQuality: {
        recordings: result.recordings,
        reader: result.reader,
        profiles: result.profiles,
      },
    },
  };
}

/**
 * The report with a conformance document added as `scripts/ci/conformance.ts` adds it: the real reduction
 * over a case of test/fixtures/conformance/ (validator output and annex lists), bound to the report's
 * version and commit, at `validatorVersion`.
 */
export async function withConformance(
  report: Record<string, unknown>,
  fixture = "warnings-only",
  validatorVersion = "3.0.2",
): Promise<Record<string, unknown>> {
  const dir = join(import.meta.dir, "..", "..", "..", "test", "fixtures", "conformance", fixture);
  const base = {
    validationText: readFileSync(join(dir, "validation.json"), "utf8"),
    annexFiles: listLines(readFileSync(join(dir, "annex-files.txt"), "utf8")),
    annexUnresolved: listLines(readFileSync(join(dir, "annex-unresolved.txt"), "utf8")),
    validatorVersion,
  };
  const reduced = reduceValidatorOutput({
    ...base,
    datasetVersion: String(report.version),
    sourceCommit: String(report.source_commit),
    computedAt: "2026-11-29T12:00:00Z",
    inputSha256: await conformanceInputSha256(base),
  });
  if (!reduced.ok) throw new Error(`fixture ${fixture} does not reduce: ${reduced.reason}`);
  return {
    ...report,
    documents: { ...(report.documents as object), conformance: reduced.document },
    facts: { ...(report.facts as object), conformance: reduced.facts },
  };
}

/** A route's answer as an object: its JSON, or `{ raw }` for a body that is not JSON. */
export async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}

/** A fresh `/webhooks` app. */
export function webhookApp(): Hono<{ Bindings: Bindings }> {
  const app = new Hono<{ Bindings: Bindings }>();
  app.route("/webhooks", webhooks);
  return app;
}

/** POST a JSON body to a callback route with a token. */
export async function post(
  app: Hono<{ Bindings: Bindings }>,
  env: Bindings,
  path: string,
  body: unknown,
  token: string | null,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request(
    path,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token === null ? {} : { "X-Webhook-Token": token }),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    env,
  );
  return { status: res.status, body: await bodyOf(res) };
}

/**
 * Send requests for the S3 bucket's host (`*.amazonaws.com`, which the code builds itself) to the
 * stand-in, as test/source-snapshot-insert.test.ts does; everything else goes where it was going.
 * Returns the function that puts `fetch` back.
 */
export function routeS3To(standIn: GithubStandIn): () => void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname.endsWith(".amazonaws.com")) {
      return realFetch(`${standIn.url}${url.pathname}`, {
        method: input instanceof Request ? input.method : (init?.method ?? "GET"),
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = realFetch;
  };
}

/** An execution context whose `waitUntil` collects the work, and the way to let it finish. */
export function collector(): {
  ctx: ExecutionContext;
  settle: () => Promise<unknown[]>;
  count: () => number;
} {
  const work: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil: (p: Promise<unknown>) => void work.push(p),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext,
    settle: () => Promise.all(work),
    count: () => work.length,
  };
}
