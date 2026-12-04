/**
 * The part of `node:async_hooks` the Worker uses. workerd provides the module under the
 * `nodejs_compat` flag (`wrangler-sccn.toml`), and Bun provides it natively, but the backend's
 * type configuration loads only `@cloudflare/workers-types`, which does not declare it. The test
 * configurations load `bun-types` (and Node's types with it) and never include this file.
 */
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
  }
}
