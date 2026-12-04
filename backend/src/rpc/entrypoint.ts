/**
 * `NemarApiRpc`: the service-binding entrypoint the private site's Worker
 * calls (ADR 0078). Exported from `src/worker.ts`, the Worker's `main`.
 *
 * A THIN SHIM, ON PURPOSE. Each method hands `this.env` (and `this.ctx` where
 * a background write needs `waitUntil`) to an env-level function beside this
 * file, and the tests drive those functions. This module is the only one that
 * imports `cloudflare:workers`, which bun cannot resolve; keeping every rule
 * out of it is what keeps every rule testable under bun, and keeping it out of
 * `index.ts` is what keeps the test files that import `index.ts` loading.
 * `backend/test/private-site-rpc-entry.test.ts` exercises its export and each
 * method in workerd. That the class hands `this.ctx` to the session read
 * (`resolvePrincipal`, `exchangePrivateGrant` and `describeAccounts`, which
 * resolves the caller's credential the same way) is proven only one level down,
 * by the bun test of the function it calls: local workerd finishes the floating
 * write with or without it.
 *
 * What a caller must know is in ADR 0078 and `shared/contract/private-site.ts`:
 * refusals are values and faults throw; the HTTP middleware (CORS, rate limit,
 * maintenance mode) does not run, so each method mirrors maintenance mode
 * itself; and any Worker in the Cloudflare account can bind this, so
 * the account is the trust boundary and no method takes a bare user id as
 * authority.
 *
 * Each method runs inside `guardD1Rpc`, with the env it hands on carrying the
 * guarded D1 ("A transient backend condition answers 503 with Retry-After",
 * `lib/d1-guard.ts`): a read refused by a transient D1 condition is retried
 * within the request schedule. Nothing is converted: a fault still throws.
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import type {
  DescribeAccountsRequest,
  DescribeAccountsResult,
  ExchangePrivateGrantRequest,
  ExchangePrivateGrantResult,
  NemarApiRpcContract,
  PrincipalCredential,
  ResolvePrincipalResult,
  RevokePrivateSessionRequest,
  RevokePrivateSessionResult,
} from "../../../shared/contract/private-site.js";
import { guardD1Rpc } from "../lib/d1-guard";
import type { Bindings } from "../types/bindings";
import { describeAccounts } from "./accounts";
import { resolvePrincipal } from "./principal";
import { exchangePrivateGrant, revokePrivateSession } from "./private-session";

export class NemarApiRpc extends WorkerEntrypoint<Bindings> implements NemarApiRpcContract {
  resolvePrincipal(credential: PrincipalCredential): Promise<ResolvePrincipalResult> {
    return guardD1Rpc(this.env, (env) => resolvePrincipal(env, credential, this.ctx));
  }

  exchangePrivateGrant(request: ExchangePrivateGrantRequest): Promise<ExchangePrivateGrantResult> {
    return guardD1Rpc(this.env, (env) => exchangePrivateGrant(env, request, this.ctx));
  }

  revokePrivateSession(request: RevokePrivateSessionRequest): Promise<RevokePrivateSessionResult> {
    return guardD1Rpc(this.env, (env) => revokePrivateSession(env, request));
  }

  describeAccounts(request: DescribeAccountsRequest): Promise<DescribeAccountsResult> {
    return guardD1Rpc(this.env, (env) => describeAccounts(env, request, this.ctx));
  }
}
