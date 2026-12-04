/**
 * One section of the weekly import report's body: from its `## heading` up to the next `## `
 * heading, or to the end. Empty when the heading is absent, so a missing section fails the
 * assertion that reads it instead of matching text from elsewhere in the body.
 */
export function weeklySectionOf(body: string, heading: string): string {
  const start = body.indexOf(`## ${heading}`);
  if (start === -1) return "";
  const rest = body.slice(start + 3);
  const next = rest.search(/^## /m);
  return next === -1 ? body.slice(start) : body.slice(start, start + 3 + next);
}
