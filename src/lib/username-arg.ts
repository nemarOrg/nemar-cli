/**
 * What `nemar admin mail` reads as a username among its other forms (me, none, a numeric id): a
 * letter or digit, then up to 63 letters, digits, `_`, `.` or `-`. It is that command's rule for
 * telling the forms apart, not the backend's username rule (which allows a leading `_` or `-`),
 * so nothing else refuses a username by it.
 */
export const USERNAME_ARG_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/**
 * Whether a name can be one step of a request path once it is percent-encoded. Not a username
 * rule: the backend issues usernames that start with `_` or `-`, and whether a name is a
 * collaborator is the route's to answer. This refuses only what encoding cannot make safe: the
 * empty string, which removes the step, and `.` and `..`, which a URL resolves as path steps.
 */
export function isPathStep(raw: string): boolean {
  return raw !== "" && raw !== "." && raw !== "..";
}

/**
 * A username as one step of a request path. Empty, `.` and `..` would name another route, not a
 * person, so they throw before any request; everything else is percent-encoded (a `/` stays inside
 * the step) and is the route's to judge. Every route in `lib/api` that takes a username in its path
 * builds the step here; the commands refuse the same names first (`refuseNonPathStep`), so this is
 * the backstop.
 */
export function usernamePathStep(username: string): string {
  if (!isPathStep(username)) {
    throw new Error(`Not a username: ${JSON.stringify(username)}`);
  }
  return encodeURIComponent(username);
}
