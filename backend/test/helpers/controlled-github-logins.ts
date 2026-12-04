/**
 * GitHub logins NEMAR itself controls: the only real GitHub accounts a seeded
 * or fixture account may hold (#1057). Every other fixture login is NULL or one
 * GitHub can never issue (backend/test/seed-github-logins.test.ts).
 */
export const CONTROLLED_GITHUB_LOGINS: readonly string[] = ["nemarAdmin"];
