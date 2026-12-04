/**
 * A stand-in for NLM's MeSH download directory (`.../MESH_FILES/xmlmesh/desc<year>.gz`), so the
 * mirror's sync is driven end to end without reaching NLM. One real `Bun.serve` on loopback.
 *
 * By default it answers as NLM was measured to answer on 2026-12-03: a published year is `200` to
 * `HEAD` and `GET`, with `Last-Modified` and `ETag`, and its body is the gzip-compressed XML sent
 * with `Content-Encoding: x-gzip`; a year NLM has not published is `302 Found`.
 *
 * Bun's `fetch` decodes `Content-Encoding: x-gzip` itself, so with that header the sync's parser
 * receives plain XML and its own gzip sniffing does not run. A Worker may hand over the compressed
 * bytes instead, so a file can also be served as gzip bytes WITHOUT `Content-Encoding`
 * (`contentEncoding: false`), which only the parser's sniffing can decompress, or as plain XML
 * (`gzip: false`).
 *
 * A test may also answer one year's `HEAD` with another status or not at all, and change what the
 * next `GET`s answer: validators, a status, the XML cut short before compression, the compressed
 * bytes cut short, or a response that stalls (no answer, or half a body and then nothing). Nothing
 * of the sync's own logic is in here: it serves bytes and headers and records what was asked.
 */

const LOOPBACK = "127.0.0.1";

export interface NlmFile {
  /** The descriptor XML, uncompressed. */
  xml: Uint8Array;
  lastModified: string;
  etag: string;
  /** Serve the body gzip-compressed; default true. */
  gzip?: boolean;
  /** With `gzip`, send `Content-Encoding: x-gzip` (NLM's way); default true. */
  contentEncoding?: boolean;
}

/** What every `GET` answers instead of the file's own, while it is set. */
export interface GetOverride {
  status?: number;
  etag?: string;
  lastModified?: string;
  /** Serve only the first this many bytes of the XML (compressed whole when the file is gzip). */
  cutXmlAt?: number;
  /** Serve only the first this many bytes of the body as sent (the compressed bytes for gzip). */
  cutBodyAt?: number;
  /** Never answer (`headers`), or send the headers and half the body and then nothing (`body`). */
  stall?: "headers" | "body";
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
  /** A status every `HEAD` of that year answers instead, or `"stall"` to never answer. */
  headStatus: Map<number, number | "stall">;
  getOverride: GetOverride | null;
  log: StandinRequest[];
  /** End every stalled response, so nothing is left open between tests. */
  releaseStalled(): void;
  stop(): void;
}

const PATH_RE = /^\/desc(\d{4})\.gz$/;

export function startNlmMeshDownloadStandin(): NlmMeshDownloadStandin {
  const stalled: (() => void)[] = [];
  const stallForever = (): Promise<Response> =>
    new Promise((resolve) => {
      stalled.push(() => resolve(new Response(null, { status: 503 })));
    });
  const standin: NlmMeshDownloadStandin = {
    url: "",
    files: new Map(),
    headStatus: new Map(),
    getOverride: null,
    log: [],
    releaseStalled: () => {
      for (const end of stalled.splice(0)) end();
    },
    stop: () => {},
  };
  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,
    // A stalled response must outlive the sync's timeout, not Bun's idle timeout.
    idleTimeout: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      standin.log.push({ method: req.method, path, userAgent: req.headers.get("user-agent") });
      const m = PATH_RE.exec(path);
      const year = m ? Number(m[1]) : Number.NaN;
      const file = standin.files.get(year);
      if (req.method === "HEAD") {
        const status = standin.headStatus.get(year);
        if (status === "stall") return stallForever();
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
      if (override?.stall === "headers") return stallForever();
      if (override?.status !== undefined && override.status !== 200) {
        return new Response("unavailable", { status: override.status });
      }
      const gzip = file.gzip !== false;
      const xml =
        override?.cutXmlAt === undefined ? file.xml : file.xml.slice(0, override.cutXmlAt);
      const encoded = gzip ? Bun.gzipSync(xml) : xml;
      const body =
        override?.cutBodyAt === undefined ? encoded : encoded.slice(0, override.cutBodyAt);
      const headers: Record<string, string> = {
        "Last-Modified": override?.lastModified ?? file.lastModified,
        ETag: override?.etag ?? file.etag,
        "Content-Type": "application/x-gzip",
      };
      if (gzip && file.contentEncoding !== false) headers["Content-Encoding"] = "x-gzip";
      if (req.method === "HEAD") {
        headers["Content-Length"] = String(body.byteLength);
        return new Response(null, { status: 200, headers });
      }
      if (override?.stall === "body") {
        const half = body.slice(0, Math.floor(body.byteLength / 2));
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(half);
            stalled.push(() => {
              try {
                controller.close();
              } catch {
                // The reader already cancelled it.
              }
            });
          },
        });
        return new Response(stream, { status: 200, headers });
      }
      return new Response(body, { status: 200, headers });
    },
  });
  standin.url = `http://${LOOPBACK}:${server.port}`;
  standin.stop = () => {
    standin.releaseStalled();
    server.stop(true);
  };
  return standin;
}
