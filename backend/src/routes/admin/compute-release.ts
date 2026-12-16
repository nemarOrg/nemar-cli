import { z } from "zod";
import {
  COMPUTE_IMAGE_DIGEST_RE,
  PIPELINE_RELEASE_LABEL_RE,
} from "../../../../shared/contract/compute.js";
import {
  MANIFEST_V1,
  PIPELINE_RELEASE_PREFIX,
  detectManifestFormat,
  releaseDiffView,
} from "../../../../shared/contract/pipeline-release.js";
import { POLICY_NOTE_MAX, getPolicy } from "../../services/compute-policy.js";
import {
  RELEASE_ERRORS,
  ReleaseRefusal,
  admitRelease,
  clearRelease,
  currentManifest,
  pointerHistory,
  pointerOf,
  promoteRelease,
  readReleaseObject,
  releaseBucket,
  rollbackRelease,
} from "../../services/pipeline-release.js";
import { type Ctx, fail, readJson, requireOwner } from "./compute.js";
import type { AdminRouter } from "./shared.js";

const digest = z.string().regex(COMPUTE_IMAGE_DIGEST_RE);
const apply = z.boolean().optional();
const admitBody = z
  .object({
    image: z.string(),
    manifest: z.string(),
    release: z.string().optional(),
    flavor: z.enum(["cpu", "cuda"]).optional(),
    sif_digest: z.string().optional(),
    admitted_by: z.literal("workflow").optional(),
    run_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    apply,
  })
  .strict()
  .refine(({ admitted_by, run_id }) => (admitted_by === undefined) === (run_id === undefined));
const requireOwnerForLegacy: typeof requireOwner = async (c, next) => {
  if (c.get("user").role !== "owner") {
    const raw = await readJson(c);
    const manifest = raw && typeof raw === "object" && "manifest" in raw ? raw.manifest : null;
    if (typeof manifest !== "string" || detectManifestFormat(manifest) !== MANIFEST_V1)
      return requireOwner(c, next);
  }
  await next();
};
const changeBody = z
  .object({ note: z.string().min(1).max(POLICY_NOTE_MAX).optional(), apply })
  .strict();
const promoteBody = changeBody.extend({
  cuda: digest,
  cpu: digest.optional(),
  accept: z.boolean().optional(),
});
const listMetadata = z.object({
  release: z.string().regex(PIPELINE_RELEASE_LABEL_RE),
  flavor: z.enum(["cuda", "cpu"]),
  admitted_at: z.string().datetime(),
});
// The installed R2ListOptions omits the binding's metadata selector.
const listOptions = {
  prefix: PIPELINE_RELEASE_PREFIX,
  include: ["customMetadata"],
  limit: 1000,
};

async function answer(c: Ctx, run: () => Promise<object>) {
  try {
    return c.json(await run());
  } catch (err) {
    if (err instanceof ReleaseRefusal) {
      return c.json(
        { code: err.code, error: err.message, ...err.details },
        RELEASE_ERRORS[err.code][0],
      );
    }
    return fail(c, err);
  }
}

function write<T>(schema: z.ZodType<T>, run: (c: Ctx, input: T) => Promise<object>) {
  return (c: Ctx) =>
    answer(c, async () => {
      const parsed = schema.safeParse(await readJson(c));
      if (!parsed.success) throw new ReleaseRefusal("invalid_body");
      return run(c, parsed.data);
    });
}

export function registerComputeReleaseRoutes(admin: AdminRouter): void {
  admin.post(
    "/compute/releases",
    requireOwnerForLegacy,
    write(admitBody, (c, input) =>
      admitRelease(c.env, {
        ref: input.image,
        manifestRaw: input.manifest,
        release: input.release,
        flavor: input.flavor,
        sifDigest: input.sif_digest,
        runId: input.run_id,
        apply: input.apply,
        userId: c.get("user").id,
      }),
    ),
  );
  admin.get("/compute/releases", (c) =>
    answer(c, async () => {
      const [current, history, page] = await Promise.all([
        getPolicy(c.env.DB),
        pointerHistory(c.env.DB),
        releaseBucket(c.env).list(listOptions),
      ]);
      const releases = page.objects.flatMap(({ key, customMetadata }) => {
        const id = digest.safeParse(`sha256:${key.slice(PIPELINE_RELEASE_PREFIX.length, -5)}`);
        const metadata = listMetadata.safeParse(customMetadata);
        return id.success && key.endsWith(".json") && metadata.success
          ? [{ digest: id.data, ...metadata.data }]
          : [];
      });
      return { current: pointerOf(current.policy), releases, history, truncated: page.truncated };
    }),
  );
  admin.get("/compute/releases/:digest", (c) =>
    answer(c, async () => {
      const id = digest.safeParse(c.req.param("digest"));
      if (!id.success) throw new ReleaseRefusal("invalid_digest");
      const reading = await readReleaseObject(c.env, id.data, true);
      if (reading === null) throw new ReleaseRefusal("release_unknown");
      if (!reading.ok)
        return {
          object: reading.object,
          verification: reading.word === "release_tampered" ? "tampered" : "unreadable",
        };
      const current = pointerOf((await getPolicy(c.env.DB)).policy);
      return {
        object: reading.object,
        verification: "verified",
        diff: releaseDiffView(await currentManifest(c.env, current), reading.manifest),
      };
    }),
  );
  admin.post(
    "/compute/releases/promote",
    requireOwner,
    write(promoteBody, (c, input) => promoteRelease(c.env, c.get("user").id, input)),
  );
  admin.post(
    "/compute/releases/rollback",
    requireOwner,
    write(changeBody, (c, input) => rollbackRelease(c.env, c.get("user").id, input)),
  );
  admin.post(
    "/compute/releases/clear",
    requireOwner,
    write(changeBody, (c, input) => clearRelease(c.env, c.get("user").id, input)),
  );
}
