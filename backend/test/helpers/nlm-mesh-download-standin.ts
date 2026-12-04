/**
 * A stand-in for NLM's MeSH download directory (`.../MESH_FILES/xmlmesh/desc<year>.gz`), so the
 * mirror's sync is driven end to end without reaching NLM. One real `Bun.serve` on loopback.
 *
 * It answers as NLM was measured to answer on 2026-12-03: a published year is `200` to `HEAD` and
 * `GET`, with `Last-Modified` and `ETag`, and its body is the gzip-compressed XML sent with
 * `Content-Encoding: x-gzip`; a year NLM has not published is `302 Found`. A test may serve a
 * file as plain XML without `Content-Encoding`, answer one year's `HEAD` with another status, or
 * change what the next `GET`s answer (validators, a body cut short, a status). Nothing of the
 * sync's own logic is in here: it serves bytes and headers and records what was asked.
 */

const LOOPBACK = "127.0.0.1";

export interface NlmFile {
  /** The descriptor XML, uncompressed. */
  xml: Uint8Array;
  lastModified: string;
  etag: string;
  /** Serve the body gzip-compressed with `Content-Encoding: x-gzip` (NLM's way); default true. */
  gzip?: boolean;
}

/** What every `GET` answers instead of the file's own, while it is set. */
export interface GetOverride {
  status?: number;
  etag?: string;
  lastModified?: string;
  /** Serve only the first this many bytes of the XML (compressed whole when the file is gzip). */
  cutXmlAt?: number;
}

export interface StandinRequest {
  method: string;
  path: string;
  userAgent: string | null;
}

export interface NlmMeshDownloadStandin {
  /** The download directory, for `MESH_DOWNLOAD_BASE_URL`. */
  url: string;
  /** The published files by year; a year not here answers `302`. */
  files: Map<number, NlmFile>;
  /** A status every `HEAD` of that year answers instead. */
  headStatus: Map<number, number>;
  getOverride: GetOverride | null;
  log: StandinRequest[];
  stop(): void;
}

const PATH_RE = /^\/desc(\d{4})\.gz$/;

export function startNlmMeshDownloadStandin(): NlmMeshDownloadStandin {
  const standin: NlmMeshDownloadStandin = {
    url: "",
    files: new Map(),
    headStatus: new Map(),
    getOverride: null,
    log: [],
    stop: () => {},
  };
  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      standin.log.push({ method: req.method, path, userAgent: req.headers.get("user-agent") });
      const m = PATH_RE.exec(path);
      const year = m ? Number(m[1]) : Number.NaN;
      const file = standin.files.get(year);
      if (req.method === "HEAD") {
        const status = standin.headStatus.get(year);
        if (status !== undefined) return new Response(null, { status });
      }
      if (!file) {
        // NLM redirects an unpublished year to its directory listing.
        return new Response(null, {
          status: 302,
          headers: { Location: "https://www.nlm.nih.gov/" },
        });
      }
      const override = req.method === "GET" ? standin.getOverride : null;
      if (override?.status !== undefined && override.status !== 200) {
        return new Response("unavailable", { status: override.status });
      }
      const gzip = file.gzip !== false;
      const xml =
        override?.cutXmlAt === undefined ? file.xml : file.xml.slice(0, override.cutXmlAt);
      const body = gzip ? Bun.gzipSync(xml) : xml;
      const headers: Record<string, string> = {
        "Last-Modified": override?.lastModified ?? file.lastModified,
        ETag: override?.etag ?? file.etag,
        "Content-Type": "application/x-gzip",
      };
      if (gzip) headers["Content-Encoding"] = "x-gzip";
      if (req.method === "HEAD") {
        headers["Content-Length"] = String(body.byteLength);
        return new Response(null, { status: 200, headers });
      }
      return new Response(body, { status: 200, headers });
    },
  });
  standin.url = `http://${LOOPBACK}:${server.port}`;
  standin.stop = () => server.stop(true);
  return standin;
}
