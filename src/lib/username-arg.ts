/**
 * A username typed on the command line, as the CLI accepts one before it names a person in a
 * request path: a letter or digit, then up to 63 letters, digits, `_`, `.` or `-`. It is wider
 * than what the backend lets a new account choose (older accounts hold names the current rule
 * refuses), and it can never be `.` or `..`, which a URL would resolve as a path step.
 */
export const USERNAME_ARG_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function isUsernameArg(raw: string): boolean {
  return USERNAME_ARG_RE.test(raw);
}
