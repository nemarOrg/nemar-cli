# M4b: the mirror acknowledgment accepts FIF recordings the import attested unchecked (#3071)

Worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/rel75-m4b`, branch `fix/issue-3071-ack-unchecked-fif`.

## Owner decision (2026-12-12)
"We publish with the attestation that it is not checked or scrubbed; we need to be able to check almost every file."
Card M4 makes the import copy a FIF recording it could not read, attested per recording in `import_jobs.scrub_unchecked` and `scrub_unchecked_total`.
The identifier screen then cannot read the same file either and reports it as a partial or failed `fif` read (often `person-field-unread`), which the mirror acknowledgment refuses today (ADR 0157: `person_field_unread`, never credited).
This card lets the mirror acknowledgment, and only it, accept exactly those files.

## Goal
A mirror whose screen falls short only on FIF recordings that its import attested unchecked, no more of them than were attested, is acknowledged by the server with a reason that says so; anything else is held exactly as today.

## Context
ADRs: "The server acknowledges a mirror's unread formats and names every held cause" (ADR 0157; its "Dates only, never names" consequence), the batch acknowledgment ADR it builds on (ADR 0086), and M4's new ADR "A mirror's FIF recording the scrub cannot read is imported unchecked, with an attestation" (on the epic once M4 merges).

Verified on the epic head (`a66e0fc81`):
- `shared/upstream-ack.ts`: `screenEligibility` (the incomplete block at ~549-580): `person-field-unread` returns `person_field_unread` (555-557); the credited reasons (`ACK_CREDITED_INCOMPLETE`), the per-format tally check (`read_by_format`, every file accounted for), and the date-reader rule (`ACK_DATE_READERS`). `buildAckReason` writes the recorded reason. The function is shared by the server's mirror acknowledgment and an administrator's batch acknowledgment.
- `backend/src/services/import-auto-ack.ts`: the mirror path; `person_field_unread` handling at ~274.
- `shared/identifier-readers.ts:63-79`: the incomplete reasons.

## Decided design
1. **An optional input, passed only by the mirror path.** `screenEligibility` gains an optional `uncheckedFif?: { total: number }`. Only `import-auto-ack.ts` passes it, and only for an `on` request whose current import job is `complete` and whose `scrub_unchecked_total` is a positive integer, read in the same evaluation as the rest; the batch acknowledgment never passes it, so its behavior is unchanged (prove it with a test).
2. **What it covers.** With `uncheckedFif`, a short screen is eligible when all of these hold, and the existing rules decide everything else:
   - every reason listed is credited, or one the unchecked class covers (every reader incomplete reason except `time`);
   - the `fif` tally's `partial + failed` is at least 1 and at most `total`;
   - every other reader's tally has `partial + failed == 0` (the reasons list does not say which reader met which reason, so another short reader would hide its own reason behind the FIF one);
   - the tallies account for every file, as today.
   Otherwise the result is what it is today (`person_field_unread` or `screen_incomplete`).
3. **The recorded reason.** `buildAckReason` adds, when the input was used: "N FIF recording(s) were imported unchecked; NEMAR could not read them (attested at import)", with the count from the screen's tally. The audit row carries `fif_unchecked: <n>`.
4. **ADR.** A dated amendment to M4's ADR records this half: the acknowledgment covers attested FIF files by count, only on mirrors, only when no other reader fell short; ADR 0157's "Dates only, never names" gets a `**Superseded in part by:**` line naming it for this case only.

## Scope
`shared/upstream-ack.ts` (`screenEligibility`, `buildAckReason`), `backend/src/services/import-auto-ack.ts`, the M4 ADR file and ADR 0157's header line, tests (`test/upstream-ack*.test.ts`, `backend/test/import-auto-ack.test.ts`).

## Acceptance
- Unit tests on `screenEligibility`: a `fif` tally short by 3 with `person-field-unread` and `total: 3` is eligible; short by 4 with `total: 3` is not; short by 1 with an `edf` tally also short is not; the same report without `uncheckedFif` is `person_field_unread`; a report listing `time` is not covered. Each fails with its condition removed.
- `backend/test/import-auto-ack.test.ts`: a mirror with a completed job carrying `scrub_unchecked_total = 2` and a screen short on 2 FIF files is acknowledged, with the reason sentence and the audit field; the same with no total stays held as `person_field_unread`; an `nm` request is never covered.
- The batch acknowledgment route's existing tests pass unchanged.
- `bun test test/adr-index.unit.test.ts` passes.

## Gates
`bun run typecheck`, `bun run lint`, the upstream-ack unit tests, `cd backend && bun test test/import-auto-ack.test.ts` and the batch acknowledgment tests, `bun test test/adr-index.unit.test.ts`.

## Stop conditions
- The screen's FIF reader and the scrub's reader disagree on which files they read (a file the scrub read that the screen cannot, or the reverse), so the counts cannot be compared: report the case and stop.
- An upstream re-pull (ADR 0111) writes its own job without the total, so a re-pulled mirror would lose its attestation: report it and stop that part.

## Timebox
1 d. Tier: hard. Depends on M4.

## Report
Per the preamble.

## Amendments (advisor review, 2026-12-12; these override the text above)
1. **Design 2, what it covers**, replacing the bullets: every reason listed is credited, `person-field-unread`, or `corrupt`; the `fif` tally has `failed == 0` and `1 <= partial <= total`; every other reader's `partial + failed == 0`, even when a re-readable reason is listed (the re-reading branch, `upstream-ack.ts` ~577-580, would otherwise let any reader fall short); `encrypted` and every other reason stay uncovered. `total` counts paths (M4's unit).
2. **Acceptance adds:** a `corrupt` case (the on004330 class; today `screen_incomplete`) that is acknowledged; a `fif` tally with `failed: 1`, which stays held.
3. **Held cause.** An accepted mirror is released, so `screenCause` (`import-auto-ack.ts` ~336-354) is not changed; a mirror the rule does not accept keeps `person_field_unread` or `screen_incomplete` as today. Say so in the ADR amendment.
