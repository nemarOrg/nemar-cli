/**
 * Which secret a webhook callback checks the X-Webhook-Token against (#629).
 *
 * #622 untangled the callback secret: `NEMAR_WEBHOOK_TOKEN` is preferred and
 * `GITHUB_WEBHOOK_SECRET` is the historical fallback, resolved with `??`.
 * The subtle half is the empty string: `??` falls through only on
 * null/undefined, so an empty `NEMAR_WEBHOOK_TOKEN` sticks, the fallback is NOT
 * consulted, and the route answers 401 (with the "no webhook secret configured"
 * diagnostic) even though `GITHUB_WEBHOOK_SECRET` holds a good value. Rewriting
 * the resolution with `||` would quietly turn that into a pass.
 *
 * #629 asked for a pure `resolveWebhookSecret` helper and a truth table over it.
 * The resolution lives inline in each callback; the table is pinned here at the
 * route instead, which also covers what a helper test cannot: that each route
 * reads BOTH variables, in that order, and compares the header against the
 * result. Real Hono dispatch through the production webhook router, no stubs.
 *
 * The discriminator is the status past the auth step. Both routes read the
 * body immediately after authenticating, so an empty JSON object that gets past
 * the token answers 400 (missing required field), and a refused token answers
 * 401. Neither status touches D1, GitHub or S3, so the Bindings carry no DB.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Bindings } from "../src/types/bindings";
import { type AdminWebhookApp, makeAdminWebhookApp } from "./helpers/admin-webhook-app";

const NEMAR = "nemar-secret-0123456789abcdef";
const GITHUB = "github-secret-0123456789abcdef";

const ROUTES = ["/webhooks/publish-version-doi", "/webhooks/llm-enrich"] as const;

let app: AdminWebhookApp;
let errors: string[];
let originalError: typeof console.error;

beforeEach(() => {
  app = makeAdminWebhookApp();
  // The "no secret configured" diagnostic is part of the contract (an on-call
  // reads it to tell misconfiguration from a bad token), so capture it rather
  // than let it spill into the run. Restored in afterEach.
  errors = [];
  originalError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
});

afterEach(() => {
  console.error = originalError;
});

type Secrets = Pick<Bindings, "NEMAR_WEBHOOK_TOKEN" | "GITHUB_WEBHOOK_SECRET">;

async function post(route: string, secrets: Secrets, token: string | undefined) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== undefined) headers["X-Webhook-Token"] = token;
  const res = await app.request(route, { method: "POST", headers, body: JSON.stringify({}) }, {
    ...secrets,
  } as Bindings);
  return res.status;
}

const AUTHENTICATED = 400;
const REFUSED = 401;

describe.each(ROUTES)("%s secret resolution", (route) => {
  test("both set: the NEMAR token is the one that passes", async () => {
    const secrets = { NEMAR_WEBHOOK_TOKEN: NEMAR, GITHUB_WEBHOOK_SECRET: GITHUB };
    expect(await post(route, secrets, NEMAR)).toBe(AUTHENTICATED);
    expect(await post(route, secrets, GITHUB)).toBe(REFUSED);
  });

  test("only NEMAR set: its token passes and another is refused", async () => {
    const secrets = { NEMAR_WEBHOOK_TOKEN: NEMAR };
    expect(await post(route, secrets, NEMAR)).toBe(AUTHENTICATED);
    expect(await post(route, secrets, GITHUB)).toBe(REFUSED);
  });

  test("only GITHUB set: the fallback secret passes", async () => {
    const secrets = { GITHUB_WEBHOOK_SECRET: GITHUB };
    expect(await post(route, secrets, GITHUB)).toBe(AUTHENTICATED);
    expect(await post(route, secrets, NEMAR)).toBe(REFUSED);
  });

  test("neither set: every token is refused, and the diagnostic is logged", async () => {
    expect(await post(route, {}, NEMAR)).toBe(REFUSED);
    expect(await post(route, {}, GITHUB)).toBe(REFUSED);
    expect(await post(route, {}, undefined)).toBe(REFUSED);
    expect(errors.length).toBe(3);
    for (const line of errors) expect(line).toContain("no webhook secret configured");
  });

  test("an empty NEMAR secret sticks: the GITHUB fallback is NOT used", async () => {
    const secrets = { NEMAR_WEBHOOK_TOKEN: "", GITHUB_WEBHOOK_SECRET: GITHUB };
    // The `??`-versus-`||` case. Under `||` the GITHUB token would pass.
    expect(await post(route, secrets, GITHUB)).toBe(REFUSED);
    // Nor does an empty header match an empty secret.
    expect(await post(route, secrets, "")).toBe(REFUSED);
    expect(errors.length).toBe(2);
    for (const line of errors) expect(line).toContain("no webhook secret configured");
  });

  test("a missing header is refused when a secret is configured", async () => {
    const secrets = { NEMAR_WEBHOOK_TOKEN: NEMAR };
    expect(await post(route, secrets, undefined)).toBe(REFUSED);
    // A real mismatch is not the misconfiguration diagnostic.
    expect(errors.length).toBe(0);
  });
});
