import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  COMPUTE_IMAGE_DIGEST_RE,
  PIPELINE_RELEASE_HASH_RE,
  PIPELINE_RELEASE_LABEL_RE,
} from "../shared/contract/compute.js";
import { FIRST_PARTY_IMAGE_REPOSITORY } from "../shared/contract/pipeline-release.js";

const digest = z.string().regex(COMPUTE_IMAGE_DIGEST_RE);
const hash = z.string().regex(PIPELINE_RELEASE_HASH_RE);
const verifiedImage = z
  .object({
    image: z.string(),
    digest,
    flavor: z.enum(["cuda", "cpu"]),
    release: z.string().regex(PIPELINE_RELEASE_LABEL_RE),
    manifest_text: z.string().min(1),
    manifest_sha256: hash,
    sif_digest: digest,
  })
  .refine((entry) => entry.image === `${FIRST_PARTY_IMAGE_REPOSITORY}@${entry.digest}`);
const apiResponse = z.object({
  code: z.string().optional(),
  created: z.boolean().optional(),
  object: z.object({ manifest_sha256: hash }).optional(),
});
const RELEASES = "/admin/compute/releases";

async function main(): Promise<string | undefined> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { promote: { type: "boolean" } },
  });
  const { NEMAR_API_BASE, NEMAR_API_KEY, NEMAR_PROMOTE_KEY, GITHUB_RUN_ID, GITHUB_OUTPUT } =
    process.env;
  const runId = Number(GITHUB_RUN_ID);
  if (
    !NEMAR_API_BASE ||
    !NEMAR_API_KEY ||
    !Number.isSafeInteger(runId) ||
    runId < 1 ||
    (values.promote && !NEMAR_PROMOTE_KEY)
  )
    return "admission_invalid";
  const base = new URL(NEMAR_API_BASE);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && base.hostname === "127.0.0.1"))
    return "admission_invalid";

  const images = await Promise.all(
    positionals.map(async (file) => verifiedImage.parse(await Bun.file(file).json())),
  );
  const cuda = images.find((image) => image.flavor === "cuda");
  const cpu = images.find((image) => image.flavor === "cpu");
  if (
    images.length !== 2 ||
    !cuda ||
    !cpu ||
    cuda.release !== cpu.release ||
    cuda.digest === cpu.digest
  )
    return "admission_invalid";

  async function request(path: string, key: string, body?: object) {
    const response = await fetch(new URL(path, base), {
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null);
    if (response === null) return { ok: false, status: 0 };
    const parsed = apiResponse.safeParse(await response.json().catch(() => null));
    return {
      ok: response.ok,
      status: response.status,
      data: parsed.success ? parsed.data : undefined,
    };
  }

  const conflicts: { digest: string; verified: string; stored: string }[] = [];
  let refused = false;
  for (const entry of [cuda, cpu]) {
    const result = await request(RELEASES, NEMAR_API_KEY, {
      image: entry.image,
      manifest: entry.manifest_text,
      release: entry.release,
      sif_digest: entry.sif_digest,
      apply: true,
      admitted_by: "workflow",
      run_id: runId,
    });
    if (result.ok && result.data?.created !== undefined) continue;
    if (result.status === 409 && result.data?.code === "release_exists") {
      const stored = await request(`${RELEASES}/${entry.digest}`, NEMAR_API_KEY);
      const storedHash = stored.data?.object?.manifest_sha256;
      if (stored.ok && storedHash) {
        if (storedHash !== entry.manifest_sha256)
          conflicts.push({
            digest: entry.digest,
            verified: entry.manifest_sha256,
            stored: storedHash,
          });
        continue;
      }
    }
    refused = true;
  }
  if (conflicts.length > 0) {
    const report = JSON.stringify(conflicts);
    if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, `conflicts=${report}\n`);
    return "release_conflict";
  }
  if (refused) return "admission_refused";
  if (values.promote && NEMAR_PROMOTE_KEY) {
    const result = await request(`${RELEASES}/promote`, NEMAR_PROMOTE_KEY, {
      cuda: cuda.digest,
      cpu: cpu.digest,
      note: `release ${cuda.release} admitted and promoted by the admission workflow in staging`,
      apply: true,
      accept: true,
    });
    if (!result.ok && !(result.status === 409 && result.data?.code === "release_current"))
      return "promotion_refused";
  }
}

const error = await main().catch(() => "admission_failed");
if (error) {
  console.error(error);
  process.exitCode = 1;
}
