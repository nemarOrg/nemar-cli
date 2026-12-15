# B3c: the re-pull planner carries a mirror's unchecked-FIF attestation into N.0.0 (#3152)

Worktree `/Users/yahya/Documents/git/nemar/nemar-cli-worktrees/rel76-b3c`, branch `fix/issue-3152-repull-carries-attestation`.
Start only when B3b is merged into `feature/epic-0.10.76`; it writes the count B3b's rule reads.

## Goal
For an OpenNeuro mirror whose first import attested FIF recordings unchecked, every re-pull plan explains the attestation note in the root README and the `import_unchecked` key of the provenance file as a standard edit, carries both, byte for byte, into N.0.0's README and provenance file, and states `fif_attestation_carried: 1` in the record it creates; a plan that cannot carry them states 0 and is not clean.

## Context
Owner, 2026-12-14 (OQ1 of 0.10.76): the Worker's automatic re-pull merge may proceed when the screen's only gap is the exact attested set of unread FIF recordings, provided the attestation text survives into every version that gets a DOI.
B3b records the server's acknowledgment of such a screen, and its machine-clean rule passes the fact `attested` only when the re-pull's record states `counts.fif_attestation_carried === 1` (B3b enforces; this card supplies the count).
ADRs: "A mirror's FIF recording the scrub cannot read is imported unchecked, with an attestation" (ADR 0183), "An upstream re-pull is a reviewed delta on a release branch" (ADR 0111: decision 1's table, decisions 6 and 7), and B3's ADR "The server acknowledges a mirror's unchecked FIF recordings only by their attested annex keys" (its "Re-pulls" paragraph, written by B3b).

Verified on the epic head (`f5272796b`, before B3 and B3b):
- The attestation as the import writes it: `src/lib/import-scrub.ts:1824-1885`. The note is `uncheckedFifNote(words)` (`shared/privacy-correction-text.ts:27-33`: fixed words, a count and reason words, never a path). It is appended to the README publication recognizes (`PUBLISH_README_ORDER`, else `decideReadme`) as `\n<note>\n`, preceded by one more `\n` when the file does not end in a newline (1849-1858); with no README it writes `README.md` as `readmeProvenanceStub(...)` plus `\n<note>\n` (1865-1868; the stub ends in a newline, so this is the same append rule). When `sourcedata/sourcedata_provenance.json` is tracked, it sets the top-level string `import_unchecked` (`PROVENANCE_UNCHECKED_KEY`, `shared/privacy-correction-text.ts:24`) to the same note with `setTopLevelString` (`src/lib/import-scrub.ts:1056`, at 1871-1884), keeping a byte-order mark.
- The planner: `src/lib/repull/overlay.ts` compares the root README family as a unit: `importFamily` (209), `explainFamily` (260-300: `identical`, `readme-import`, `readme-badge`), `targetFamily` (303-351: theirs, renamed and badged, through `planReadmeBadgeCommit`, computed bytes recorded with `computedTarget`). `src/lib/repull/edits.ts`: `explainEdit` (439) recognizes the provenance file only with the `privacy_correction` key (545-553); `targetOf` (612-697) has no provenance case.
  So today an attested mirror's README is unexplained (a `correction` when upstream left it alone, a `conflict` when upstream changed it) and its provenance file likewise: N.0.0 takes upstream's README without the note, and the plan's `corrections` or `conflicts` count is not 0.
- The counts: `src/lib/repull/plan.ts:678-713` builds the plan's `counts`; `src/lib/repull/execute/run.ts:917-930` sends `delta_paths`, `unexplained`, `conflicts`, `corrections`, `pipeline_owned` and `copy_bytes` to `createRepull`; `planCounts` is `src/lib/repull/execute/body.ts:237`. The Worker refuses an automatic create whose plan is not clean or not of `CURRENT_PLANNER_VERSION` (`shared/repull-state.ts:902`, `automaticPlanRefusal` 917-935); the machine-clean rule's item 3 holds `has-corrections` for the same counts (`shared/repull-machine-clean.ts`, `ZERO_COUNTS`).
- The planner version: `PLANNER_VERSION = 4` (`src/lib/repull/digest.ts:41`, docblock 30-40 lists what each version added) and `CURRENT_PLANNER_VERSION = 4` must be equal. The bump to 4 (#2533, `91f6df96f`) edited both constants and the tests that write `planner: 4` literally: `test/repull-compare-plans.unit.test.ts:15`, `test/repull-shapes.unit.test.ts:324`, `test/repull-synthesize.unit.test.ts:38`, `backend/test/upstream-repull-advance.test.ts:206`, `upstream-repull-dispatch.test.ts:153`, `upstream-repull-merge-claim.test.ts:953`, `upstream-repull-facts.test.ts:117`, `upstream-repull-merge-sent-d1.test.ts:69`, `upstream-repull-worker-merge.test.ts:181`, `upstream-repulls-migration.test.ts:388`, `upstream-repulls-route.test.ts:197, 406, 2501`.
- Tests: `test/repull-plan.test.ts` drives `planRepull` over a real mirror built by the real import and publish edits (`test/helpers/repull-fixture.ts`) and pins each standard edit (for example `explained_by_base` `provenance-readme-note` at 972, `readme-badge` at 1081 and 1100); `test/import-scrub-fif.test.ts` builds an import that attests unchecked FIF recordings (530-590, 690).

## Decided design
1. **One rule for the bytes.** In `shared/privacy-correction-text.ts`, add `appendUncheckedFifNote(content: Uint8Array, note: string): Uint8Array` (the import's append rule above, exactly) and `splitUncheckedFifNote(text: string): { rest: string; note: string } | null`, which recognizes one trailing note of `uncheckedFifNote`'s exact shape (a regular expression built from its fixed words: a count, `recording is`/`recordings are`, `it`/`them`, and a parenthesized list of backticked reason words with counts) and returns the text before it as the append rule left it.
   `src/lib/import-scrub.ts` calls `appendUncheckedFifNote` for its README append and its stub (no behavior change; `test/import-scrub-fif.test.ts` passes unchanged).
2. **The README family.** In `overlay.ts`:
   - `explainFamily`: when ours' `README.md` ends with a note (`splitUncheckedFifNote`), run its three checks again with that note removed from ours' `README.md` (the text before it, compared as the import left it: equal to the source, or equal to the source plus one newline when the source does not end in one); when one explains, return `readme-attestation-note`.
   - `targetFamily` gains `attestationNote: string | null`: when given, the content source's bytes become `appendUncheckedFifNote(content, note)` before `planReadmeBadgeCommit`, and when theirs has no README, the stub gets the note the same way.
   - `overlay()` reads the note once from ours' `README.md` (null when ours has none) and passes it to `targetFamily`, so N.0.0's README is theirs, renamed as the import does, with the note at its end and the badge at its top.
3. **The provenance file.** In `edits.ts`:
   - `explainEdit` for `PROVENANCE_PATH`: ours explains from `x` when ours without `privacy_correction` and without `import_unchecked` equals `x` (or `x` blanked) as parsed values, and at least one of the two keys is present; the edit name is `provenance-note` when only `privacy_correction` is removed (today's case, unchanged) and `provenance-unchecked-note` otherwise.
   - `targetOf` gains `uncheckedNote?: string`: for `PROVENANCE_PATH` with `x` a readable git blob that parses as a JSON object, the target is `computed(x.mode, setTopLevelString(text, PROVENANCE_UNCHECKED_KEY, note), "provenance-unchecked-note")`, keeping a byte-order mark as the import does; `x` unreadable or not an object is `{ kind: "unknown", reason: "provenance-unread" }`; `x` absent stays absent (upstream removed the file; the README still carries the note).
   - `overlay()` takes the note from ours' provenance `import_unchecked` only when it equals the README note, and passes it for that path only.
   - `EditName` gains `readme-attestation-note` and `provenance-unchecked-note`.
4. **The count.** `plan.ts`'s `counts` gains `fif_attestation_carried`: 1 when ours' `README.md` carries a note and N.0.0 keeps it (the family kept as ours, or `README.md`'s target computed with it) and, when N.0.0 has a provenance file, that file's target carries `import_unchecked` equal to the note (kept as ours, or computed with it); 0 otherwise (no note on ours, or one the plan could not carry, which then leaves that path unexplained, so the plan is not clean). `run.ts` sends `fif_attestation_carried: counts.fif_attestation_carried ?? 0` with the other counts at the create.
5. **Planner 5.** `PLANNER_VERSION` and `CURRENT_PLANNER_VERSION` become 5, with a docblock entry "5: ADR 0183's attestation (the README note and the provenance `import_unchecked` key) is a standard edit carried into N.0.0 (#3152)". The literal `planner: 4` in the tests above becomes 5; nothing else in them changes. A plan made by planner 4 is refused at execute and at the automatic create, as for every bump.
6. **ADR.** Append a dated sentence to the "Re-pulls" paragraph of B3's ADR: the planner (version 5) carries the attestation note and the provenance key into N.0.0 and states `fif_attestation_carried`, which the server's acknowledgment and the machine-clean rule require (B3b), so the attestation text is in every version that gets a DOI. No new ADR.
7. **Release order (REL note, in the PR body).** The Worker's `CURRENT_PLANNER_VERSION` and the CLI's `PLANNER_VERSION` change in the same release, as at the bump to 4. A Worker rolled back past 0.10.76 refuses an automatic create from the 0.10.76 CLI (`auto-planner-version`) until the CLI matches again; nothing is written by a refused create.

## Scope
`shared/privacy-correction-text.ts` (the two helpers), `src/lib/import-scrub.ts` (the two calls only), `src/lib/repull/overlay.ts`, `src/lib/repull/edits.ts`, `src/lib/repull/plan.ts` (the count), `src/lib/repull/execute/run.ts` (the one count at the create), `src/lib/repull/digest.ts` and `shared/repull-state.ts` (the two constants and their docblocks), B3's ADR (one sentence), `test/repull-plan.test.ts`, `test/attestation-note.unit.test.ts` (new) with one row in `test/unit-pure-timings.json` (append only), and the planner literal in the test files named in Context.
Not: the machine-clean rule, the screen, the server acknowledgment, `import_jobs`, any switch or cap, the import's judgment.

## Acceptance
Each case fails with its change reverted.
- `test/attestation-note.unit.test.ts` (`CI TIER: unit-pure`): `appendUncheckedFifNote` over a text ending in a newline, one not ending in one, and the README stub gives exactly the bytes `src/lib/import-scrub.ts` wrote before this change (pinned as literals); `splitUncheckedFifNote` returns the note and the text before it for each, and null for a note with one changed word, for a note not at the end, and for two notes.
- `test/repull-plan.test.ts`, over a fixture mirror whose import attested one unreadable FIF (built as `test/import-scrub-fif.test.ts` builds one, through the real import; if the fixture cannot run that import, append the note with `appendUncheckedFifNote` and set the key with `setTopLevelString` in a commit on NEMAR's side, and say so):
  - upstream leaves the README alone: the README rows are `keep-ours` with `explained_by_base` `readme-attestation-note`; `counts.unexplained`, `conflicts` and `corrections` are 0 and `counts.fif_attestation_carried` is 1;
  - upstream changes the README: `take-theirs`, and N.0.0's `README.md` bytes (from the plan's computed bytes) are the badge, theirs' text, and the note at the end, exactly; `fif_attestation_carried` 1;
  - with `sourcedata/sourcedata_provenance.json` on both sides and upstream changing it: its target is computed and carries `import_unchecked` equal to the note, with upstream's other keys; `fif_attestation_carried` 1;
  - NEMAR's note edited by one word: the README is unexplained (`correction`), `fif_attestation_carried` 0;
  - a mirror with no attestation: `fif_attestation_carried` 0 and every other count and decision as before this change.
- The create body: in the test that drives `run.ts`'s record step with a stand-in API (find it with `grep -rln "createRepull" test`), the request carries `counts.fif_attestation_carried` equal to the plan's; it fails with the `run.ts` line removed.
- `bun test test/import-scrub-fif.test.ts` passes unchanged.
- `bun test test/adr-index.unit.test.ts` passes.

## Gates
- `bun run typecheck`
- `bun run lint`
- `bun test test/attestation-note.unit.test.ts test/repull-plan.test.ts test/repull-digest.unit.test.ts test/repull-automatic.unit.test.ts test/repull-compare-plans.unit.test.ts test/repull-shapes.unit.test.ts test/repull-synthesize.unit.test.ts test/repull-machine-clean.unit.test.ts test/adr-index.unit.test.ts test/ci-tier-routing.unit.test.ts`
- `bun test test/import-scrub-fif.test.ts test/repull-plan-cli.test.ts test/repull-execute-prepare.test.ts` (real git and git-annex, several minutes)
- `(cd backend && bun test test/upstream-repulls-route.test.ts test/upstream-repull-advance.test.ts test/upstream-repull-dispatch.test.ts test/upstream-repull-facts.test.ts test/upstream-repull-worker-merge.test.ts test/upstream-repull-merge-claim.test.ts test/upstream-repull-merge-sent-d1.test.ts test/upstream-repulls-migration.test.ts)`

## Stop conditions
- B3b is not on the epic, or `fif_attestation_carried` is not in `REPULL_COUNT_KEYS` there: stop.
- Execution rebuilds a README or provenance file itself instead of taking the planner's computed bytes: report the file and line, and stop.
- The note on a real fixture sits anywhere but at the end of the README (for example a later publish step appended after it): report the shape and stop; do not widen `splitUncheckedFifNote`.
- The Worker's create refuses `fif_attestation_carried` for a reason other than the key list: report it and stop.
- Anything public (a log line, the plan's text output) would carry a path or a key: stop.

## Timebox
M, 1 d. Tier: hard.

## Report
Per the preamble. PR body: "Refs #3152", "Refs #3153", the REL note of design 7, and "Changelog notes": "An OpenNeuro mirror's re-pull keeps the import's note that some FIF recordings were published unchecked, in the README and the provenance file of every new version (planner 5)."
