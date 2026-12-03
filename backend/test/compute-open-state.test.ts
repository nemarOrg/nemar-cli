/**
 * Whether compute is open (#2080, #2090): `GET /compute/me`'s `access.submissions_open` and
 * `access.requests_open`, and the public `GET /compute/open`, through the REAL compute router with its real
 * authentication, over real migrated SQLite, Miniflare's R2 and the Tapis stand-in of the submit suite.
 *
 * What is pinned, each by a test of its own:
 *  - for each value of the owner's compute switch (unset, `"0"`, `"true"`, `"1"`) in exactly `production`,
 *    the two reads answer the same `submissions_open`, and it is true exactly when `POST /compute/jobs`
 *    takes a job in the same environment (and false exactly when it refuses `compute_disabled`);
 *    `requests_open` is the same on both reads;
 *  - `GET /compute/open` answers without a credential, with `Cache-Control: public, max-age=60`, no cookie
 *    set, exactly the two booleans, and the same body whatever credential (good, bad or none) is sent, so
 *    it reads none and says nothing about anyone.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { COMPUTE_TERMS_PUBLISHED } from "../../shared/contract/compute-terms";
import {
  ComputeMeResponseSchema,
  ComputeOpenResponseSchema,
} from "../../shared/contract/compute-user";
import {
  type World,
  allowRegistry,
  call,
  cookieFor,
  imageRequest,
  newPerson,
  resetWorld,
  startWorld,
} from "./helpers/compute-submit-world";

let w: World;

beforeAll(async () => {
  w = await startWorld();
}, 120_000);

beforeEach(async () => {
  await resetWorld(w);
});

afterAll(async () => {
  await w?.fx.dispose();
}, 30_000);

describe("the two reads and the submission agree, for every value of the switch", () => {
  test("unset, 0 and true are closed, 1 is open, in production; requests_open is the same on both reads", async () => {
    await allowRegistry(w);
    const p = await newPerson(w);
    const seen: unknown[] = [];
    for (const COMPUTE_ENABLED of [undefined, "0", "true", "1"]) {
      const env = w.env({ ENVIRONMENT: "production", COMPUTE_ENABLED });
      const open = await call(w, "GET", "/compute/open", { env });
      const me = await call(w, "GET", "/compute/me", { key: p.key, env });
      const submit = await call(w, "POST", "/compute/jobs", {
        key: p.key,
        json: imageRequest(),
        env,
      });
      expect([open.status, me.status]).toEqual([200, 200]);
      expect(ComputeOpenResponseSchema.safeParse(open.body).success).toBe(true);
      expect(ComputeMeResponseSchema.safeParse(me.body).success).toBe(true);
      const accepted = submit.status === 201;
      // A submission is either taken or refused for the switch, nothing else, so "accepted" is exactly
      // what the switch decides.
      if (!accepted) expect([submit.status, submit.body.code]).toEqual([503, "compute_disabled"]);
      expect(open.body.requests_open).toBe(me.body.access.requests_open);
      seen.push([
        COMPUTE_ENABLED,
        open.body.submissions_open,
        me.body.access.submissions_open,
        accepted,
      ]);
    }
    expect(seen).toEqual([
      [undefined, false, false, false],
      ["0", false, false, false],
      ["true", false, false, false],
      ["1", true, true, true],
    ]);
  });

  test("requests_open is the access request's own rule: false in production while the terms are unpublished, true in development", async () => {
    expect(COMPUTE_TERMS_PUBLISHED).toBe(false);
    const p = await newPerson(w);
    for (const [ENVIRONMENT, expected] of [
      ["production", false],
      ["development", true],
    ] as const) {
      const env = w.env({ ENVIRONMENT });
      const open = await call(w, "GET", "/compute/open", { env });
      const me = await call(w, "GET", "/compute/me", { key: p.key, env });
      expect([ENVIRONMENT, open.body.requests_open, me.body.access.requests_open]).toEqual([
        ENVIRONMENT,
        expected,
        expected,
      ]);
    }
  });
});

describe("GET /compute/open is public, cacheable and says nothing about anyone", () => {
  test("no credential: 200, the cache header, no cookie, exactly the two booleans", async () => {
    const env = w.env({ ENVIRONMENT: "production", COMPUTE_ENABLED: "1" });
    const r = await call(w, "GET", "/compute/open", { env });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=60");
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(Object.keys(r.body).sort()).toEqual(["requests_open", "submissions_open"]);
    expect(Object.values(r.body).every((v) => typeof v === "boolean")).toBe(true);
  });

  test("the same body for every caller: a real key, a session cookie, an unknown key and a bad cookie", async () => {
    const env = w.env({ ENVIRONMENT: "production", COMPUTE_ENABLED: "1" });
    const p = await newPerson(w);
    const cookie = await cookieFor(w, p);
    const anonymous = await call(w, "GET", "/compute/open", { env });
    const answers = [
      await call(w, "GET", "/compute/open", { key: p.key, env }),
      await call(w, "GET", "/compute/open", { cookie, env }),
      await call(w, "GET", "/compute/open", { key: `nm_${"Z".repeat(43)}`, env }),
      await call(w, "GET", "/compute/open", { cookie: "nemar_session=not-a-session", env }),
    ];
    for (const r of answers) {
      expect([r.status, r.text, r.headers.get("cache-control")]).toEqual([
        200,
        anonymous.text,
        "public, max-age=60",
      ]);
    }
  });
});
