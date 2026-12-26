/**
 * Loopback stand-ins for what the backend resolver (`src/lib/backends.ts`) asks: the NEMAR API and
 * a descriptor of an authenticated data host. Real HTTP servers and the real CLI: nothing of the
 * CLI is replaced.
 *
 * {@link NemarApiStandin} serves the descriptor that the Worker serves, from the Worker's own
 * route, and answers `GET /datasets/<id>`, and its catalog list and search, with the body a test
 * gives it or with the API's 404. The data host itself is `DataHostStandin`
 * (`data-host-standin.ts`); {@link hostDescriptor} is what it says of itself by default, under the
 * neutral name `host-b`.
 */

import type { Server } from "bun";
import { backendDescriptorRoutes } from "../../backend/src/routes/backend-descriptor";
import {
  BACKEND_CONTRACT_NAME,
  BACKEND_CONTRACT_VERSION,
  BACKEND_DESCRIPTOR_PATH,
} from "../../shared/contract/backend";
import type { SeenRequest } from "./data-host-standin";

export function seenRequest(req: Request): SeenRequest {
  return {
    method: req.method,
    path: new URL(req.url).pathname,
    authorization: req.headers.get("authorization"),
    cookie: req.headers.get("cookie"),
  };
}

/**
 * A descriptor of the authenticated data host's shape: everything behind sign-in, on its own
 * origin, for ids of two or three letters that are not the API's. `parts` replaces top-level keys.
 */
export function hostDescriptor(parts: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contract: BACKEND_CONTRACT_NAME,
    contract_version: BACKEND_CONTRACT_VERSION,
    name: "host-b",
    api_version: "2.4.0",
    openapi: { path: "/api/openapi.json", auth: "required" },
    auth: { methods: ["api_key", "session"] },
    datasets: {
      ids: { prefix_lengths: [2, 3], excluded_prefixes: ["nm", "xx", "on", "ds"], digits: 6 },
      list: {
        items: "/datasets",
        id: "/id",
        name: "/name",
        paging: {
          style: "cursor",
          param: "cursor",
          next: "/nextCursor",
          limit: { param: "limit", max: 200 },
        },
      },
    },
    capabilities: ["catalog", "git", "objects", "manifest"],
    routes: {
      catalog_list: "/api/datasets",
      catalog_item: "/api/datasets/{id}",
      manifest: "/api/datasets/{id}/manifest?ref={ref}",
      git: "/git/{id}.git",
      objects: "/o/{id}/{key}",
      files: "/f/{id}/{ref}/{path}",
    },
    agreements: [],
    ...parts,
  };
}

/** What a stand-in answers at the descriptor's path: a document, an answer of its own, or a 404. */
export type DescriptorAnswer = Record<string, unknown> | (() => Response) | null;

export function answerDescriptor(answer: DescriptorAnswer): Response {
  if (answer === null) return Response.json({ error: "Not Found" }, { status: 404 });
  if (typeof answer === "function") return answer();
  return Response.json(answer, { headers: { "Cache-Control": "public, max-age=300" } });
}

export class NemarApiStandin {
  readonly seen: SeenRequest[] = [];
  readonly origin: string;
  /** What `GET /datasets/<id>` answers for an id; the API's 404 for any other. */
  readonly items = new Map<string, () => Response | Promise<Response>>();
  /** What `GET /datasets` and `GET /datasets/search` answer; the API's 404 until it is set. */
  catalog: ((url: URL) => Response | Promise<Response>) | undefined;
  /** In place of the Worker's own descriptor, until it is undefined again. */
  descriptor: DescriptorAnswer | undefined;
  private readonly server: Server<undefined>;

  constructor() {
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => this.handle(req),
    });
    this.origin = `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }

  /** The paths asked for so far, without the notices every command reads. */
  get paths(): string[] {
    return this.seen.map(({ path }) => path).filter((path) => path !== "/notices");
  }

  private async handle(req: Request): Promise<Response> {
    this.seen.push(seenRequest(req));
    const { pathname } = new URL(req.url);
    if (pathname === BACKEND_DESCRIPTOR_PATH) {
      return this.descriptor === undefined
        ? await backendDescriptorRoutes.fetch(req)
        : answerDescriptor(this.descriptor);
    }
    if (pathname === "/notices") return Response.json({ notices: [] });
    if (this.catalog && (pathname === "/datasets" || pathname === "/datasets/search")) {
      return await this.catalog(new URL(req.url));
    }
    const id = /^\/datasets\/([^/]+)$/.exec(pathname)?.[1];
    const item = id === undefined ? undefined : this.items.get(id);
    if (item !== undefined) return await item();
    return Response.json({ error: "Dataset not found" }, { status: 404 });
  }
}
