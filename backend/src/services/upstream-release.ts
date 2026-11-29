/**
 * The reads a public-upstream acknowledgment of recording findings makes (ADR 0086, amendment
 * 2026-11-28; the rule is `shared/upstream-held.ts`):
 *
 * - the upstream release's own file list, from the repository its source DOI names (Zenodo,
 *   figshare, Mendeley Data, OSF, or a Dataverse installation found through DataCite's landing
 *   page). Registry text only, never deposit content, and only from those origins;
 * - the size and checksum of each screened file the rule asks about: its git-annex key (the
 *   pointer or symlink text, read in batches through GitHub's GraphQL API) or its git blob's size.
 *
 * Every read fails closed: a failed or unreadable answer, files that are not public, or more than
 * the read caps allow is `null`, and the request stays not eligible. Nothing is retried here beyond
 * the GitHub transport's own policy; the next dry run reads again.
 */

import {
  DEFAULT_BASES,
  type RegistryBases,
  dataverseLandingOf,
} from "../../../shared/license-lineage.js";
import {
  type CommitFile,
  type ReleaseFile,
  type UpstreamRelease,
  annexPointerFacts,
  dataverseReleaseFiles,
  figshareReleaseFiles,
  listingPlanOf,
  mendeleyReleaseFiles,
  osfFolderPage,
  zenodoReleaseFiles,
} from "../../../shared/upstream-held.js";
import { GITHUB_API, ORG_NAME } from "./github/shared";
import { githubFetchWithRetry } from "./github/transport";

/** How long one registry read may take. */
const REGISTRY_TIMEOUT_MS = 15_000;

/** The most OSF listing pages one release reads (folders and next pages together). */
export const MAX_OSF_PAGES = 10;

/** The most blobs one GraphQL query reads, and the most queries one request makes. */
export const POINTER_BATCH = 100;
export const MAX_POINTER_BATCHES = 5;

/** A blob up to this size, or any symlink, may be a git-annex pointer and is read. */
const POINTER_MAX_BYTES = 1024;

const USER_AGENT = "NEMAR-API (public-upstream acknowledgment)";

async function getJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
      redirect: "follow",
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return await res.json();
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An OSF listing URL on the OSF API, rebased onto `bases.osf`; null for any other origin. */
function osfUrl(href: string, bases: RegistryBases): string | null {
  for (const base of [DEFAULT_BASES.osf, bases.osf]) {
    if (href.startsWith(`${base}/`)) return `${bases.osf}${href.slice(base.length)}`;
  }
  return null;
}

async function osfRelease(guid: string, bases: RegistryBases): Promise<ReleaseFile[] | null> {
  const files: ReleaseFile[] = [];
  const queue = [
    `${bases.osf}/v2/nodes/${encodeURIComponent(guid)}/files/osfstorage/?page[size]=100`,
  ];
  let pages = 0;
  while (queue.length > 0) {
    if (++pages > MAX_OSF_PAGES) return null;
    const page = osfFolderPage(await getJson(queue.shift() as string));
    if (page === null) return null;
    files.push(...page.files);
    for (const href of [...page.folders, ...(page.next ? [page.next] : [])]) {
      const u = osfUrl(href, bases);
      if (u === null) return null;
      queue.push(
        u.includes("page[size]") || u.includes("page=")
          ? u
          : `${u}${u.includes("?") ? "&" : "?"}page[size]=100`,
      );
    }
  }
  return files;
}

async function mendeleyRelease(
  id: string,
  version: string | null,
  bases: RegistryBases,
): Promise<{ files: ReleaseFile[]; version: string } | null> {
  let v = version;
  if (v === null) {
    const meta = await getJson(`${bases.mendeley}/public-api/datasets/${encodeURIComponent(id)}`);
    const n = isRecord(meta) ? meta.version : null;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return null;
    v = String(n);
  }
  // Only a version with no folders: a file in a folder could not be placed by its path.
  const folders = await getJson(
    `${bases.mendeley}/public-api/datasets/${encodeURIComponent(id)}/folders/${v}`,
  );
  if (!Array.isArray(folders) || folders.length > 0) return null;
  const files = mendeleyReleaseFiles(
    await getJson(
      `${bases.mendeley}/public-api/datasets/${encodeURIComponent(id)}/files?folder_id=root&version=${v}`,
    ),
  );
  return files === null ? null : { files, version: v };
}

/**
 * The upstream release's file list for the lineage's source id, or null: a repository NEMAR does
 * not read a file list from, files that are not public, or a read that failed.
 */
export async function readUpstreamRelease(
  sourceId: string,
  bases: RegistryBases = DEFAULT_BASES,
): Promise<UpstreamRelease | null> {
  const plan = listingPlanOf(sourceId);
  if (plan === null) return null;
  const source = sourceId.trim().toLowerCase();
  switch (plan.registry) {
    case "zenodo": {
      const files = zenodoReleaseFiles(await getJson(`${bases.zenodo}/records/${plan.record}`));
      return files && { source, url: `https://zenodo.org/records/${plan.record}`, files };
    }
    case "figshare": {
      const body = await getJson(
        `${bases.figshare}/v2/articles/${plan.article}${plan.version ? `/versions/${plan.version}` : ""}`,
      );
      const files = figshareReleaseFiles(body);
      const page =
        isRecord(body) && typeof body.url_public_html === "string"
          ? body.url_public_html
          : `https://doi.org/${source}`;
      return files && { source, url: page, files };
    }
    case "mendeley": {
      const got = await mendeleyRelease(plan.id, plan.version, bases);
      return (
        got && {
          source,
          url: `https://data.mendeley.com/datasets/${plan.id}/${got.version}`,
          files: got.files,
        }
      );
    }
    case "osf": {
      const files = await osfRelease(plan.guid, bases);
      return files && { source, url: `https://osf.io/${plan.guid}/files/osfstorage`, files };
    }
    case "dataverse": {
      const dc = await getJson(`${bases.datacite}/dois/${encodeURIComponent(plan.doi)}`);
      const attrs = isRecord(dc) && isRecord(dc.data) ? dc.data.attributes : null;
      const landing = isRecord(attrs) && typeof attrs.url === "string" ? attrs.url : null;
      const at = landing ? dataverseLandingOf(landing, plan.doi) : null;
      if (at === null || landing === null) return null;
      const files = dataverseReleaseFiles(
        await getJson(
          `${bases.dataverse}${at.host}/api/datasets/:persistentId/versions/:latest-published/files?persistentId=${encodeURIComponent(at.pid)}`,
        ),
      );
      return files && { source, url: landing, files };
    }
  }
}

/** One blob of the screened commit's tree, as the recursive listing gives it. */
export interface TreeBlob {
  path: string;
  mode: string;
  size: number | null;
}

/**
 * The size and checksum of each of `paths` in the screened commit: a git-annex pointer or symlink
 * gives its key's size and checksum; any other blob its own size. Null when a path is not in the
 * tree, there are more pointers to read than the caps allow, or a read fails.
 */
export async function readCommitFiles(
  datasetId: string,
  head: string,
  paths: readonly string[],
  tree: readonly TreeBlob[],
  token: string,
): Promise<CommitFile[] | null> {
  const byPath = new Map(tree.map((b) => [b.path, b]));
  const out: CommitFile[] = [];
  const toRead: TreeBlob[] = [];
  for (const p of paths) {
    const b = byPath.get(p);
    if (!b) return null;
    if (b.mode === "120000" || b.size === null || b.size <= POINTER_MAX_BYTES) toRead.push(b);
    else out.push({ path: p, size: b.size, md5: null, sha256: null });
  }
  if (toRead.length > POINTER_BATCH * MAX_POINTER_BATCHES) return null;
  for (let at = 0; at < toRead.length; at += POINTER_BATCH) {
    const batch = toRead.slice(at, at + POINTER_BATCH);
    const fields = batch
      .map(
        (b, i) =>
          `f${i}: object(expression: ${JSON.stringify(`${head}:${b.path}`)}) { ... on Blob { text byteSize isBinary } }`,
      )
      .join(" ");
    const query = `query { repository(owner: ${JSON.stringify(ORG_NAME)}, name: ${JSON.stringify(datasetId)}) { ${fields} } }`;
    let repo: Record<string, unknown>;
    try {
      const res = await githubFetchWithRetry(`${GITHUB_API()}/graphql`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": "NEMAR-API",
        },
        body: JSON.stringify({ query }),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const body = await res.json<{
        data?: { repository?: Record<string, unknown> };
        errors?: unknown;
      }>();
      if (body.errors !== undefined || !isRecord(body.data?.repository)) return null;
      repo = body.data.repository;
    } catch (err) {
      console.error(`[acknowledge-batch] pointer read failed for ${datasetId}:`, err);
      return null;
    }
    for (const [i, b] of batch.entries()) {
      const blob = repo[`f${i}`];
      if (!isRecord(blob) || typeof blob.byteSize !== "number") return null;
      const text = typeof blob.text === "string" && blob.isBinary !== true ? blob.text : null;
      const facts = text === null ? null : annexPointerFacts(text);
      if (facts) out.push({ path: b.path, ...facts });
      else if (b.mode === "120000") out.push({ path: b.path, size: null, md5: null, sha256: null });
      else out.push({ path: b.path, size: blob.byteSize, md5: null, sha256: null });
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
