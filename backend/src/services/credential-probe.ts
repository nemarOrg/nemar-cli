/** Daily credential observations for the ADR "Every scheduled job reports to one heartbeat ledger". */

import { UPSERT_CREDENTIAL_STATE_SQL } from "../routes/callbacks/heartbeat";
import type { Bindings } from "../types/bindings";
import { fetchInstallationToken, resolveInstallationId, signAppJwt } from "./github-auth";
import { GITHUB_API } from "./github/shared";
import { type CredentialState, type CredentialStateRow, ledgerTime } from "./heartbeat";
import { credentialLabelsFor } from "./heartbeat-registry";

const READ_TIMEOUT_MS = 15_000;
const DAY_MS = 86_400_000;
const PAT_LABEL = "GITHUB_ADMIN_PAT";
const APP_LABEL = "github-app";
const APP_REJECTED = Symbol("GitHub App mint rejected");

type Observation = Pick<CredentialStateRow, "state" | "expires_at">;
type CredentialReading =
  | { kind: "present"; observation: Observation }
  | { kind: "absent" }
  | { kind: "unavailable" };
export const CREDENTIAL_PROBLEM_STATES = ["expiring", "expired", "rejected", "unknown"] as const;
export type CredentialCounts = Record<CredentialState | "unknown", number>;

function observed(
  state: Observation["state"],
  expires_at: string | null = null,
): CredentialReading {
  return { kind: "present", observation: { state, expires_at } };
}

async function probePat(token: string | undefined, now: Date): Promise<CredentialReading> {
  if (!token) return { kind: "unavailable" };
  try {
    const response = await fetch(`${GITHUB_API()}/rate_limit`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "nemar-worker",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      // Never followed; a 3xx is "unavailable" below. workerd refuses `redirect: "error"`.
      redirect: "manual",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 401) return observed("rejected");
    if (response.status !== 200) return { kind: "unavailable" };
    const header = response.headers.get("github-authentication-token-expiration");
    if (header === null) return observed("no_expiry");
    // GitHub sends a space-separated UTC timestamp. Also accept its equivalent ISO form.
    const utc = header.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/, "$1T$2Z");
    const expiry = new Date(utc);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(utc) ||
      !Number.isFinite(expiry.getTime()) ||
      expiry.toISOString() !== utc.replace(/(\d{2}:\d{2}:\d{2})Z$/, "$1.000Z")
    ) {
      return { kind: "unavailable" };
    }
    const remaining = expiry.getTime() - now.getTime();
    const state = remaining < 0 ? "expired" : remaining <= 30 * DAY_MS ? "expiring" : "ok";
    return observed(state, ledgerTime(expiry));
  } catch {
    return { kind: "unavailable" };
  }
}

async function probeApp(env: Bindings, now: Date): Promise<CredentialReading> {
  if (!env.GITHUB_APP_ID) return { kind: "absent" };
  const installationId = resolveInstallationId(env, "nemarDatasets");
  if (installationId === undefined || !env.GITHUB_APP_PRIVATE_KEY) return { kind: "unavailable" };
  try {
    const jwt = await signAppJwt(
      env.GITHUB_APP_ID,
      env.GITHUB_APP_PRIVATE_KEY,
      Math.floor(now.getTime() / 1000),
    );
    // A cached installation token cannot establish that GitHub still accepts this private key.
    await fetchInstallationToken(jwt, installationId, {
      baseUrl: GITHUB_API(),
      fetchFn: (async (url, init) => {
        const response = await fetch(url, {
          ...init,
          redirect: "manual",
          signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        });
        if (response.ok) return response;
        await response.body?.cancel();
        if (response.status === 401) throw APP_REJECTED;
        throw new Error("GitHub App mint unavailable");
      }) as typeof fetch,
    });
    return observed("no_expiry");
  } catch (error) {
    return error === APP_REJECTED ? observed("rejected") : { kind: "unavailable" };
  }
}

/** Persist current Worker facts atomically and return only counts for public reporting. */
export async function probeWorkerCredentials(
  env: Bindings,
  { now }: { now: Date },
): Promise<CredentialCounts> {
  const { DB: db } = env;
  const checked = ledgerTime(now);
  const [pat, app] = await Promise.all([probePat(env.GITHUB_ADMIN_PAT, now), probeApp(env, now)]);
  const writes: D1PreparedStatement[] = [];
  const counts: CredentialCounts = {
    ok: 0,
    no_expiry: 0,
    expiring: 0,
    expired: 0,
    rejected: 0,
    unknown: 0,
  };
  for (const [label, reading] of [
    [PAT_LABEL, pat],
    [APP_LABEL, app],
  ] as const) {
    if (reading.kind === "absent") continue;
    if (reading.kind === "unavailable") {
      counts.unknown++;
      continue;
    }
    const { state, expires_at } = reading.observation;
    writes.push(
      db.prepare(UPSERT_CREDENTIAL_STATE_SQL).bind(label, "worker", state, expires_at, checked),
    );
    counts[state]++;
  }
  if (writes.length > 0) await db.batch(writes);

  const staleBefore = ledgerTime(new Date(now.getTime() - 3 * DAY_MS));
  const { results } = await db
    .prepare("SELECT label, state, checked_at FROM credential_states WHERE source = 'ci'")
    .all<Pick<CredentialStateRow, "label" | "state" | "checked_at">>();
  const missing = new Set(credentialLabelsFor("ci:nemar-cli"));
  for (const row of results) {
    missing.delete(row.label);
    counts[row.checked_at < staleBefore ? "unknown" : row.state]++;
  }
  counts.unknown += missing.size;
  return counts;
}
