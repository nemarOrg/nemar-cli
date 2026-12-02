/**
 * The standing fixtures the non-production worker owns, as the CLI needs them (#1474).
 *
 * The declaration is `DEV_OWNED_FIXTURE_IDS` in `backend/src/services/datasetId.ts` (ADR 0068), which
 * has the reasoning for what belongs in it and what must stay out (`nm099999` is production's too).
 * This is a copy, because the CLI's type-check does not include the backend (`datasetId.ts` names
 * `D1Database`), and `test/admin-publish-approve-fixture-warning.test.ts` fails when the two sets differ in either
 * direction, so a fixture added over there cannot be missed here. Zero dependencies.
 */

export const DEV_OWNED_FIXTURE_IDS: ReadonlySet<string> = Object.freeze(
  new Set(["nm099998", "nm099997", "nm099996"]),
) as ReadonlySet<string>;

/** The standing anonymous deposit: the one fixture whose loss a named publication causes (ADR 0065). */
export const ANONYMOUS_DEPOSIT_FIXTURE_ID = "nm099998";
