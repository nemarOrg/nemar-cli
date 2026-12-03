/**
 * Secret-path redaction for any Worker log line that prints a request path (epic #2005 phase A5, #2010;
 * ADR 0118, round 1 review).
 *
 * The per-request Hono logger lines (`<-- GET ...`, `--> GET ... 200 5ms`) were removed by #2634: the
 * platform invocation log already records the method, URL, status, wall and CPU time of every kept
 * request, so the two lines repeated it at a cost in log volume. `redactSecretPaths` remains for any line
 * that still prints a path (the maintenance middleware's refusal line and the rate limiter's lines).
 *
 * The Tapis webhook address is `/webhooks/tapis/<job id>/<token>` (Tapis does not sign its webhooks, so
 * the token has to be in the address), and a line that held it would put a bearer credential in the
 * Worker's logs. The token is bound to the job's nonce and dies a day after the job ends, and it can only
 * make the Worker READ the job from Tapis (it is a hint, never the source of a status), so a leaked one is
 * a nuisance and not a breach: but nothing here is the reason to log it. `redactSecretPaths` keeps the job
 * id (it is not a secret, and it is what a person debugging wants) and replaces everything after it with
 * `[redacted]`; a path whose first segment is not a job id loses that segment too.
 *
 * LETTER CASE AND ENCODED SLASHES (#2651). Both routes are matched without regard to letter case, and
 * each of their slashes may also be spelled `%2F` (either case): a line prints whatever path was
 * requested, so `/MAIL/unsubscribe/<token>` or `/webhooks%2Ftapis%2F...` would otherwise keep the token,
 * even though the router serves neither spelling. `%2F` is the one escape every path here still holds:
 * Hono's `c.req.path` (the maintenance and rate-limit lines) is decoded with `decodeURI`, which leaves it
 * encoded, and `url.pathname` (the failure records of `server-errors.ts`) decodes nothing. The matched text
 * is kept as it was written, so the line still shows the spelling that was requested.
 *
 * RESIDUALS, stated so nobody assumes more: this covers what THIS Worker prints. The platform's own
 * request logging (Workers Logs, a log push, a tail) records the request URL before any of this code runs
 * and is not changed by it; the redaction is only as complete as the routes that carry a token in a path.
 * Any new route that does so must be added here, and `backend/test/access-log.test.ts` pins that the entry
 * point mounts no per-request logger. A route name with another escaped letter (`/webhooks/%74apis/...`)
 * is not matched in a path that was never decoded: `url.pathname`, which `server-errors.ts` records, keeps
 * it, while the router decodes it and serves the route.
 */

import { COMPUTE_JOB_ID_RE } from "../../../shared/contract/compute.js";

/**
 * `/webhooks/tapis/`, in any letter case and with any slash spelled `%2F`, and everything up to the next
 * whitespace: a path as a log line holds it.
 */
const TAPIS_HOOK_RE = /((?:\/|%2f)webhooks(?:\/|%2f)tapis(?:\/|%2f))(\S*)/gi;

/**
 * `/mail/unsubscribe/<token>` and its `/info` twin (epic #2260 phase 2). The token names an account and
 * a message and carries a signature, so it is not logged; the `/info` suffix is kept because it says
 * which of the two routes ran. Matched anywhere in a line, so the `/nemar` mount's prefix is kept too, in
 * any letter case and with any slash of the prefix spelled `%2F`. A token followed by `%2Finfo` is
 * redacted together with that suffix: the token stops only at a real `/`, `?`, `#` or whitespace.
 */
const MAIL_UNSUBSCRIBE_RE = /((?:\/|%2f)mail(?:\/|%2f)unsubscribe(?:\/|%2f))[^\s/?#]*(\/info)?/gi;

/**
 * `line` with the Tapis webhook token (and any non-job-id first segment) and the unsubscribe token
 * replaced by `[redacted]`.
 */
export function redactSecretPaths(line: string): string {
  return line
    .replace(TAPIS_HOOK_RE, (_match, prefix: string, rest: string) => {
      const first = rest.split("/")[0] ?? "";
      const id = COMPUTE_JOB_ID_RE.test(first) ? first : "[redacted]";
      return `${prefix}${id}/[redacted]`;
    })
    .replace(MAIL_UNSUBSCRIBE_RE, (_match, prefix: string, info?: string) => {
      return `${prefix}[redacted]${info ?? ""}`;
    });
}
