/**
 * The two second lines of the backend resolver (`src/lib/backends.ts`) that no command can reach,
 * because an earlier check already stops it: `apiKeyFor` asked for an origin that is not on the
 * CLI's list, and the bounded reader's exact edge. What the commands do is test/backend-cli.test.ts
 * and test/data-host-cli.test.ts.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { type Backend, apiKeyFor, resolveBackends } from "../src/lib/backends";
import { BodyTooLongError, readBoundedText } from "../src/lib/bounded-body";
import { NemarApiStandin } from "./helpers/backend-standins";
import { DataHostStandin } from "./helpers/data-host-standin";
import { fakeApiKey, makeConfigDir } from "./helpers/nemar-account";

describe("apiKeyFor", () => {
  const API_KEY = fakeApiKey();
  let api: NemarApiStandin;
  let host: DataHostStandin;
  let config: string;
  let previous: string | undefined;

  beforeAll(() => {
    api = new NemarApiStandin();
    host = new DataHostStandin({ apiKey: API_KEY, datasetId: "hb000001" });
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

  test("gives the key to the listed backends, and to nothing that only looks like one", async () => {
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
