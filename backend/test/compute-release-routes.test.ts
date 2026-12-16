/** CI TIER: process. Real admin routes over migrated SQLite and Miniflare R2. */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { ComputePolicySchema, DEFAULT_COMPUTE_POLICY } from "../../shared/contract/compute";
import {
  FIRST_PARTY_IMAGE_REPOSITORY,
  PIPELINE_RELEASE_PREFIX,
  releaseObjectKey,
} from "../../shared/contract/pipeline-release";
import { getPolicy } from "../src/services/compute-policy";
import {
  COMPUTE_KEYS,
  type ComputeWho,
  makeComputeApp,
  seedComputeUsers,
} from "./helpers/compute-app";
import {
  COMPUTE_RESET_BUDGET_MS,
  type ComputeHarness,
  startComputeHarness,
} from "./helpers/compute-harness";

const handle = makeComputeApp();
const a = `sha256:${"a".repeat(64)}`;
const b = `sha256:${"b".repeat(64)}`;
const cpuDigest = `sha256:${"c".repeat(64)}`;
const print = (name: string) =>
  Bun.file(
    new URL(`../../test/fixtures/pipeline-release/${name}.print.txt`, import.meta.url),
  ).text();
let h: ComputeHarness;
let ids: Awaited<ReturnType<typeof seedComputeUsers>>;

beforeAll(async () => {
  h = await startComputeHarness();
}, 120_000);
afterAll(async () => {
  await h?.dispose();
}, 30_000);
beforeEach(async () => {
  await h.reset();
  ids = await seedComputeUsers(h.db);
}, COMPUTE_RESET_BUDGET_MS);

async function call(path = "", body?: object, who: ComputeWho = "owner", method?: string) {
  const response = await handle(
    new Request(
      `http://api.test/admin/compute/${path.startsWith("policy") ? path : `releases${path}`}`,
      {
        method: method ?? (body ? "POST" : "GET"),
        headers: {
          Authorization: `Bearer ${COMPUTE_KEYS[who]}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    ),
    h.env({ ENVIRONMENT: "test" }),
  );
  return { status: response.status, body: await response.json() };
}

function refuse(result: Awaited<ReturnType<typeof call>>, status: number, code: string) {
  expect([result.status, result.body.code]).toEqual([status, code]);
}

function versions() {
  return h.db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM compute_policy").get()
    ?.count;
}

function current() {
  return getPolicy(h.env().DB);
}

async function bytes(digest: string) {
  return (await h.records.get(releaseObjectKey(digest)))?.text();
}

async function admit(digest = a, name = "v0.1.12-cuda", release = "0.1.12") {
  const result = await call("", {
    image: `${FIRST_PARTY_IMAGE_REPOSITORY}@${digest}`,
    manifest: await print(name),
    release,
    apply: true,
  });
  expect(result.status).toBe(200);
  return result.body.object;
}

async function promote(cuda = a) {
  const result = await call("/promote", { cuda, apply: true });
  expect(result.status).toBe(200);
  return result.body.pointer;
}

test("admit is dry by default, retries identical bytes and refuses a different print", async () => {
  const manifest = await print("v0.1.12-cuda");
  const input = { image: `${FIRST_PARTY_IMAGE_REPOSITORY}@${a}`, manifest, release: "0.1.12" };
  const dry = await call("", input);
  expect(dry.status).toBe(200);
  expect(dry.body).toMatchObject({ dry_run: true, object: { image: { digest: a } } });
  expect((await h.records.list({ prefix: PIPELINE_RELEASE_PREFIX })).objects).toHaveLength(0);

  const applied = await call("", { ...input, apply: true });
  expect(applied.status).toBe(200);
  expect(applied.body).toMatchObject({ dry_run: false, created: true });
  const key = `pipeline-releases/${"a".repeat(64)}.json`;
  const stored = await h.records.get(key);
  const original = `${JSON.stringify(applied.body.object, null, 2)}\n`;
  expect(await stored?.text()).toBe(original);
  expect(stored?.httpMetadata?.contentType).toBe("application/json");

  const retry = await call("", { ...input, apply: true });
  expect(retry.status).toBe(200);
  expect(retry.body).toEqual({ ...applied.body, created: false });
  expect(await bytes(a)).toBe(original);

  const other = await call("", { ...input, manifest: await print("engine-unseen"), apply: true });
  refuse(other, 409, "release_exists");
  expect(await bytes(a)).toBe(original);
  refuse(await call("", { ...input, apply: true }, "owner2"), 409, "release_exists");
  expect(await bytes(a)).toBe(original);
});

test("R2 honors the conditional put and includes custom metadata in release listings", async () => {
  const object = await admit();
  const key = releaseObjectKey(a);
  const original = await bytes(a);
  expect(
    await h.records.put(key, "different bytes", { onlyIf: { etagDoesNotMatch: "*" } }),
  ).toBeNull();
  expect(await bytes(a)).toBe(original);
  const result = await call("", undefined, "admin");
  expect(result.status).toBe(200);
  expect(result.body.releases).toEqual([
    { digest: a, release: "0.1.12", flavor: "cuda", admitted_at: object.admitted.at },
  ]);
});

test("admit refuses tagged and non-first-party images and requires an owner for v0", async () => {
  const body = { manifest: await print("v0.1.12-cuda"), release: "0.1.12", apply: true };
  refuse(
    await call("", { ...body, image: `${FIRST_PARTY_IMAGE_REPOSITORY}:0.1.12-cuda@${a}` }),
    400,
    "invalid_image",
  );
  refuse(
    await call("", { ...body, image: `ghcr.io/other/image@${a}` }),
    400,
    "image_not_first_party",
  );
  const input = { ...body, image: `${FIRST_PARTY_IMAGE_REPOSITORY}@${a}` };
  expect((await call("", input, "member")).status).toBe(403);
  refuse(await call("", input, "admin"), 403, "owner_only");
  expect((await h.records.list({ prefix: PIPELINE_RELEASE_PREFIX })).objects).toHaveLength(0);
  await admit();
});

test("promote refuses an admin at the route and the insert cannot add a policy version", async () => {
  await admit();
  const before = versions();
  const live = await call("/promote", { cuda: a, apply: true }, "admin");
  expect([live.status, live.body.code, versions()]).toEqual([403, "owner_only", before]);
  const dry = await call("/promote", { cuda: a }, "admin");
  expect([dry.status, dry.body.code, live.body.error, versions()]).toEqual([
    403,
    "owner_only",
    "Only an owner can do that.",
    before,
  ]);
});

test("promote refuses missing images, a wrong flavor and mismatched release labels", async () => {
  refuse(await call("/promote", { cuda: a, apply: true }), 404, "release_unknown");
  await admit(cpuDigest, "v0.1.12-cpu", "other-release");
  refuse(await call("/promote", { cuda: cpuDigest, apply: true }), 409, "release_flavor");
  await admit();
  refuse(await call("/promote", { cuda: a, cpu: cpuDigest, apply: true }), 409, "release_mismatch");
  expect(versions()).toBe(0);
});

test("promote refuses a tampered manifest without writing a policy version", async () => {
  const object = await admit();
  const shown = await call(`/${a}`, undefined, "admin");
  expect(shown.status).toBe(200);
  expect(shown.body).toMatchObject({ object, verification: "verified" });
  await h.records.put(
    releaseObjectKey(a),
    JSON.stringify({ ...object, manifest_text: await print("engine-unseen") }),
  );
  refuse(await call("/promote", { cuda: a, apply: true }), 409, "release_tampered");
  expect(versions()).toBe(0);
});

test("promote previews the diff and writes only the pointer with one audit event", async () => {
  const original = {
    ...DEFAULT_COMPUTE_POLICY,
    pipelines: { ...DEFAULT_COMPUTE_POLICY.pipelines, dailyJobCap: 17 },
  };
  expect((await call("policy", { policy: original }, "owner", "PUT")).status).toBe(200);
  const object = await admit();
  const expected = {
    provider: "nemar",
    release: "0.1.12",
    images: { cuda: { digest: a, manifest_sha256: object.manifest_sha256 } },
  };
  const dry = await call("/promote", { cuda: a });
  expect(dry.status).toBe(200);
  expect(dry.body).toMatchObject({ dry_run: true, pointer: expected, diff: { refusals: [] } });
  expect(dry.body.diff.changes).toContainEqual({
    recipe: "nemar-floor",
    fields: expect.arrayContaining(["version"]),
  });
  expect(versions()).toBe(1);
  expect(await promote()).toEqual(expected);
  expect((await current()).policy).toEqual({
    ...original,
    pipelines: { ...original.pipelines, release: expected },
  });
  expect(
    h.db
      .query(
        "SELECT user_id, resource_id FROM audit_log WHERE action = 'compute.policy.set' AND resource_id = '2'",
      )
      .all(),
  ).toEqual([{ user_id: ids.owner, resource_id: "2" }]);
  refuse(await call("/promote", { cuda: a, apply: true }), 409, "release_current");
  expect(versions()).toBe(2);
});

test("an unseen engine promotes and rollback restores the newest different pointer", async () => {
  await admit();
  const first = await promote();
  await admit(b, "engine-unseen", "9.9.9-test");
  const second = await promote(b);
  expect(second).toMatchObject({ release: "9.9.9-test", images: { cuda: { digest: b } } });
  expect((await current()).policy.pipelines.release).toEqual(second);

  // A policy-only write repeats B. Rollback must skip both copies.
  expect((await call("policy", { policy: (await current()).policy }, "owner", "PUT")).status).toBe(
    200,
  );
  const dry = await call("/rollback", {});
  expect(dry.body).toMatchObject({ pointer: first, dry_run: true });
  expect(versions()).toBe(3);
  const back = await call("/rollback", { apply: true });
  expect(back.body).toMatchObject({ pointer: first, version: 4 });
  expect((await current()).policy.pipelines.release).toEqual(first);
  const forward = await call("/rollback", { apply: true });
  expect(forward.body).toMatchObject({ pointer: second, version: 5 });
  expect((await current()).policy.pipelines.release).toEqual(second);
});

test.each([false, true])(
  "rollback restores a pointerless policy (prior version stored: %s)",
  async (stored) => {
    refuse(await call("/rollback", { apply: true }), 409, "no_previous_release");
    if (stored) {
      expect(
        (await call("policy", { policy: DEFAULT_COMPUTE_POLICY }, "owner", "PUT")).status,
      ).toBe(200);
    }
    await admit();
    await promote();
    const result = await call("/rollback", { apply: true });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ pointer: null, version: stored ? 3 : 2 });
    expect((await current()).policy).toEqual(DEFAULT_COMPUTE_POLICY);
  },
);

test("clear previews a policy an older Worker can read and removes the pointer on apply", async () => {
  await admit();
  await promote();
  const dry = await call("/clear", {});
  expect(dry.status).toBe(200);
  const oldSchema = ComputePolicySchema.extend({
    pipelines: ComputePolicySchema.shape.pipelines.omit({ release: true }),
  });
  expect(oldSchema.parse(dry.body.policy)).toEqual(DEFAULT_COMPUTE_POLICY);
  expect(versions()).toBe(1);
  const result = await call("/clear", { apply: true });
  expect(result.body).toMatchObject({ pointer: null, version: 2 });
  expect((await current()).policy).toEqual(DEFAULT_COMPUTE_POLICY);
  refuse(await call("/clear", { apply: true }), 409, "no_release");
});

test("policy set refuses to remove a release pointer and accepts the unchanged pointer", async () => {
  await admit();
  const pointer = await promote();
  refuse(
    await call("policy", { policy: DEFAULT_COMPUTE_POLICY }, "owner", "PUT"),
    409,
    "release_pointer_changed",
  );
  expect(versions()).toBe(1);
  const unchanged = await call("policy", { policy: (await current()).policy }, "owner", "PUT");
  expect(unchanged.status).toBe(200);
  expect(unchanged.body.policy.pipelines.release).toEqual(pointer);
  expect(versions()).toBe(2);
});

test("list shows both flavors, the current pointer and newest-first history", async () => {
  await admit();
  await admit(cpuDigest, "v0.1.12-cpu");
  const promoted = await call("/promote", { cuda: a, cpu: cpuDigest, apply: true });
  expect(promoted.status).toBe(200);
  expect(promoted.body.pointer.images.cpu.digest).toBe(cpuDigest);
  expect((await call("policy", { policy: (await current()).policy }, "owner", "PUT")).status).toBe(
    200,
  );
  const listing = await call("", undefined, "admin");
  expect(listing.status).toBe(200);
  expect(listing.body).toMatchObject({
    current: promoted.body.pointer,
    truncated: false,
    history: [
      { version: 2, pointer: promoted.body.pointer },
      { version: 1, pointer: promoted.body.pointer },
    ],
  });
  expect(listing.body.releases).toEqual([
    expect.objectContaining({ digest: a, release: "0.1.12", flavor: "cuda" }),
    expect.objectContaining({ digest: cpuDigest, release: "0.1.12", flavor: "cpu" }),
  ]);
});
