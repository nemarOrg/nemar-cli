/**
 * What no command shows of the backend resolver (`src/lib/backends.ts`), because an earlier check
 * already stops it or because the caller is another module: `apiKeyFor` asked for an origin that is
 * not on the CLI's list, what `readFromBackend` hands back, the bounded reader's exact edge, and what
 * is hidden of an address. What the commands do is test/backend-cli.test.ts and
 * test/data-host-cli.test.ts.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  type Backend,
  BackendError,
  BackendSilentError,
  apiKeyFor,
  readFromBackend,
  requireUsable,
  resolveBackends,
} from "../src/lib/backends";
import { BodyTooLongError, readBoundedText } from "../src/lib/bounded-body";
import { maskUserinfo } from "../src/lib/data-hosts";
import { NemarApiStandin } from "./helpers/backend-standins";
import { DataHostStandin } from "./helpers/data-host-standin";
import { fakeApiKey, makeConfigDir } from "./helpers/nemar-account";

describe("with a signed-in account", () => {
  const API_KEY = fakeApiKey();
  let api: NemarApiStandin;
  let host: DataHostStandin;
  let item: () => Response | Promise<Response>;
  let config: string;
  let previous: string | undefined;

  beforeAll(() => {
    api = new NemarApiStandin();
    host = new DataHostStandin({
      apiKey: API_KEY,
      datasetId: "hb000001",
      item: () => item(),
    });
    config = makeConfigDir(API_KEY, api.origin);
    previous = process.env.NEMAR_CONFIG_DIR;
    process.env.NEMAR_CONFIG_DIR = config;
  });

  afterAll(() => {
    if (previous === undefined) Reflect.deleteProperty(process.env, "NEMAR_CONFIG_DIR");
    else process.env.NEMAR_CONFIG_DIR = previous;
    api.stop();
    host.stop();
    rmSync(config, { recursive: true, force: true });
  });

  test("apiKeyFor gives the key to the listed backends, and to nothing that only looks like one", async () => {
    const listed = {
      apiUrl: api.origin,
      env: { NEMAR_DATA_HOSTS: host.origin, NEMAR_DATA_HOSTS_ONLY: "1" },
    };
    const backends = await resolveBackends(listed);
    expect(backends.map((backend) => apiKeyFor(backend, listed))).toEqual([API_KEY, API_KEY]);

    const [, dataHost] = backends as [Backend, Backend];
    // A caller that kept a backend whose origin is not, or no longer, on the list.
    const unlisted = { ...listed, env: { NEMAR_DATA_HOSTS_ONLY: "1" } };
    expect(apiKeyFor(dataHost, unlisted)).toBeNull();
    for (const origin of ["https://unlisted.example", `${host.origin}0`]) {
      expect([origin, apiKeyFor({ ...dataHost, origin }, listed)]).toEqual([origin, null]);
    }
    expect(apiKeyFor({ ...dataHost, firstParty: false }, listed)).toBeNull();
  });

  test("readFromBackend hands back the answer, a refusal and a redirect included, or a named error", async () => {
    const options = {
      apiUrl: api.origin,
      env: {
        NEMAR_DATA_HOSTS: host.origin,
        NEMAR_DATA_HOSTS_ONLY: "1",
        NEMAR_DATA_HOST_TIMEOUT_MS: "300",
      },
    };
    const [, dataHost] = await resolveBackends(options);
    const read = () =>
      readFromBackend(requireUsable(dataHost as Backend), "/api/datasets/hb000001", options);

    item = () => new Response("whole");
    expect(await read()).toEqual({
      status: 200,
      text: "whole",
      retryAfterSeconds: undefined,
      wait: undefined,
    });
    expect(host.dataSeen.at(-1)).toEqual({
      method: "GET",
      path: "/api/datasets/hb000001",
      authorization: `Bearer ${API_KEY}`,
      cookie: null,
    });
    item = () => new Response("busy", { status: 429, headers: { "Retry-After": "7" } });
    expect(await read()).toEqual({
      status: 429,
      text: "busy",
      retryAfterSeconds: 7,
      wait: { status: 429, seconds: 7 },
    });
    item = () => Response.redirect(`${api.origin}/datasets/hb000001`);
    expect((await read()).status).toBe(302);
    expect(api.paths.filter((path) => path.startsWith("/datasets/"))).toEqual([]);

    item = () => new Response("x".repeat(16 * 1024 * 1024 + 1));
    const long = await read().catch((error: unknown) => error);
    expect(long).toBeInstanceOf(BackendError);
    expect(long).not.toBeInstanceOf(BackendSilentError);
    expect((long as BackendError).message).toContain(`The backend host-b at ${host.origin} gave`);
    item = () => new Promise<Response>(() => {});
    expect(await read().catch((error: unknown) => error)).toBeInstanceOf(BackendSilentError);
  });
});

describe("maskUserinfo", () => {
  test("hides a user name and a password, whatever they hold, and nothing else", () => {
    for (const [typed, shown] of [
      ["https://me:s3cret@host.example/x", "https://***@host.example/x"],
      ["https://me:s3/cr@et@host.example", "https://***@host.example"],
      ["me:s3cret@host.example", "***@host.example"],
      ["https://host.example", "https://host.example"],
      ["host-b", "host-b"],
    ] as const) {
      expect(maskUserinfo(typed)).toBe(shown);
    }
  });
});

describe("readBoundedText", () => {
  const body = (...chunks: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
    );

  test("reads a body of exactly the bound whole, and refuses one byte more", async () => {
    expect(await readBoundedText(body("abc", "def"), 6)).toBe("abcdef");
    await expect(readBoundedText(body("abc", "defg"), 6)).rejects.toThrow(BodyTooLongError);
    expect(await readBoundedText(new Response(null), 0)).toBe("");
  });

  test("a character split across two chunks is one character", async () => {
    const bytes = new TextEncoder().encode("é");
    const split = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, 1));
          controller.enqueue(bytes.slice(1));
          controller.close();
        },
      }),
    );
    expect(await readBoundedText(split, 2)).toBe("é");
  });
});
