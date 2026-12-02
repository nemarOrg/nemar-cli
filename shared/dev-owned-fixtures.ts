/**
 * The standing fixtures the non-production worker owns (ADR 0068), declared once for the Worker and
 * the CLI (#1474). `backend/src/services/datasetId.ts` re-exports `DEV_OWNED_FIXTURE_IDS` and has
 * the reasoning for what belongs in it and what must stay out (`nm099999` is production's too, so it
 * is never a member). The CLI uses it to warn before a fixture is approved as a named release.
 * Zero dependencies.
 */

export const DEV_OWNED_FIXTURE_IDS: ReadonlySet<string> = Object.freeze(
  new Set(["nm099998", "nm099997", "nm099996"]),
) as ReadonlySet<string>;

/** The standing anonymous deposit: the one fixture whose loss a named publication causes (ADR 0065). */
export const ANONYMOUS_DEPOSIT_FIXTURE_ID = "nm099998";
