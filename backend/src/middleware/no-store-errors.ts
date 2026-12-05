/**
 * A server error never leaves cacheable (#2698). This comment is the module's contract.
 *
 * THE RULE. Every response at or above 500, on every host (api, data, zarr and mcp), leaves the Worker
 * with `Cache-Control: no-store`, and without `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control`,
 * `Expires`, `ETag` or `Last-Modified`, whatever the route set. It is a class guard registered once on
 * the entry point's `app`, before the host fork, so no route has to remember it: a route that sets a
 * cache lifetime before it knows its outcome (the public catalog sets `s-maxage=300` and
 * `stale-while-revalidate=600` before it queries, so its own 500 carried them) cannot hand a transient
 * failure a lifetime.
 *
 * NO EXCEPTION. A deliberate refusal is made uncacheable too: the maintenance mode's 503, the data host's
 * catalog index 503 and the D1 guard's 503 ("A transient backend condition answers 503 with
 * Retry-After") keep `Retry-After`, their body and every other header, and get `no-store`. None of them
 * sets a cache lifetime today, so nothing it means is lost, and a future one that sets a lifetime before
 * it knows its outcome is covered as well.
 *
 * WHO CACHED IT. The Cloudflare edge stores a Worker-built response only through the Cache API, which
 * the routes that set these lifetimes do not use, so the exposure this closes is browsers and shared
 * proxies (corporate caches, the website's own fetch layer) that honor `max-age`, `s-maxage` and
 * `stale-while-revalidate` and would serve the failure again after the backend has recovered.
 *
 * MECHANICS. Responses below 500 are untouched. The body is passed through, never read, and only the
 * headers above change. A response with immutable headers (a fetched one, in workerd) is rebuilt; Hono's
 * `res` setter copies the previous response's headers onto the new one, so `c.res` is cleared first.
 * Thrown values need no case of their own: a thrown `Error` becomes a response through Hono's error
 * handlers before this middleware's code after `next()` runs; anything else escapes to the runtime,
 * whose 500 carries no lifetime.
 */

import type { Context, Next } from "hono";
import type { Bindings, Variables } from "../types/bindings";

/** Headers that give a response a cache lifetime or a validator, removed from a server error. */
export const CACHE_LIFETIME_HEADERS: readonly string[] = [
  "CDN-Cache-Control",
  "Cloudflare-CDN-Cache-Control",
  "Expires",
  "ETag",
  "Last-Modified",
];

function makeUncacheable(headers: Headers): void {
  headers.set("Cache-Control", "no-store");
  for (const name of CACHE_LIFETIME_HEADERS) headers.delete(name);
}

type NoStoreContext = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Registered on the entry point's `app` directly after `guardD1Requests`: after `next()`, a response at
 * or above 500 is made uncacheable, as the module comment says.
 */
export async function noStoreServerErrors(c: NoStoreContext, next: Next): Promise<void> {
  await next();
  const res = c.res;
  if (res.status < 500) return;
  try {
    makeUncacheable(res.headers);
    return;
  } catch {
    // A fetched `Response` has immutable headers in workerd: copy it below.
  }
  const rebuilt = new Response(res.body, res);
  makeUncacheable(rebuilt.headers);
  c.res = undefined;
  c.res = rebuilt;
}
