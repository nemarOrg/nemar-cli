# P2b: admit a floor parent from an equivalent eegprep engine (nemar-process #178)

Repository `nemarOrg/nemar-process`; work on PR #178's branch in the clone `/Users/yahya/Documents/git/nemar/nemar-process-worktrees/p2` (head d670225 or later); same PR, base dev.

## Owner decision (2026-12-13)
Asked how 0.10.75 handles the eegprep pin to sccn/eegprep#1139 (`4e98308309cce706970d890834a763eadae7dca1`, which adds `ll_history` to pamica) when `floor_engine_differs` would refuse every production floor made under the old pin (`172b4d48...`), the owner chose: engine tolerance now.

## Goal
An ICA run under the new pin admits a stored `nemar-floor` parent made under a declared-equivalent engine, and every recording is still proven by the existing per-recording replay (`replay_mismatch` stays the guard); a floor from any undeclared engine is refused as today.

## Context
`recipes/nemar_process/*/floor_source.py` (module docstring, the refusal table: `floor_engine_differs` "its engine is not this run's"; constants ~70-82; the replay `replayed` via `nemar_floor.replay` and `REPLAY_MISMATCH`). `docs/contracts.md`, `docs/recipes.md`, `docs/decisions/` (one ADR exists: 0001). Fixture `tests/fixtures/floor-b5-released` (made under `172b4d48`; its README says the released case is Linux x86-64 only), tests `tests/recipes/test_ica_from_floor.py` (released cases required in CI via `NEMAR_REQUIRE_RELEASED_REPLAY=1`).

## Decided design
1. **A declared equivalence, not a wildcard.** A constant, `FLOOR_ENGINE_EQUIVALENTS: Mapping[str, frozenset[str]]`, maps this run's engine string to the older engine strings proven to produce the same floor. Its only entry today: the new pin's engine string maps to `{the 172b4d48 engine string}`. `floor_engine_differs` is raised only when the parent's engine is neither this run's nor in `FLOOR_ENGINE_EQUIVALENTS[this run's engine]`.
2. **The replay stays the guard.** Nothing about the per-recording replay changes: every admitted recording is replayed under this run's engine from the floor's own decisions, and any difference still ends that recording `failed` with `replay_mismatch`. The equivalence only lifts the run-wide refusal.
3. **Lineage records both engines.** The run's runner facts (or product metadata, wherever the parent floor's identity is recorded today) carry the parent floor's engine string beside this run's, so a reader sees that the parent came from an equivalent, not identical, engine.
4. **The proof for the entry.** A test, required in CI on Linux x86-64 (the same `NEMAR_REQUIRE_RELEASED_REPLAY` mechanism), replays the released b5 floor fixture (made under 172b4d48) under the new pin and asserts every recording replays without `replay_mismatch`; the two currently failing released cases (`test_both_b5_parents_have_the_released_b5_plan_hash`, `test_a_b6_run_on_a_b5_floor_parent_keeps_every_runner_fact_in_its_runner_file`) pass with the equivalence and fail without it. Adding a future entry requires the same proof; say so in a comment above the constant.
5. **ADR.** `docs/decisions/0002-...md`: "A floor from a declared-equivalent eegprep engine is admitted; the per-recording replay stays the guard". It states the owner decision, the rule, the proof required for an entry, and what stays refused. Update the refusal table in floor_source.py's docstring and `docs/contracts.md`/`docs/recipes.md` where `floor_engine_differs` is described.

## Scope
`recipes/nemar_process/*/floor_source.py`, the runner-facts writer if the parent engine is not already recorded, `tests/recipes/test_ica_from_floor.py` (and a new unit test for the equivalence rule), `docs/decisions/0002-*.md`, `docs/contracts.md`, `docs/recipes.md`. No change to the floor recipe itself, its plan hash, or the replay.

## Acceptance
- Unit: an engine equal to this run's is admitted; an engine in the declared set is admitted; any other engine is refused `floor_engine_differs`; an empty or missing engine string is refused. Each fails with its rule reverted.
- Released (Linux x86-64, required in CI): the two named cases pass under the new pin; with the equivalence entry removed they fail with `floor_engine_differs`.
- The lineage test asserts both engine strings are recorded.

## Gates
`uv run ruff check .`, `uv run ruff format --check .`, `uv run ty check` (after a plain `uv sync`), `uv run --group runtime --extra cpu pytest tests/recipes/test_ica_from_floor.py tests/recipes/test_ica_ll_history.py tests/recipes/test_nemar_ica.py -q` (released cases skip on macOS; CI runs them on Linux). Push, then read the PR's CI: the `recipes` job must be green on Linux with `NEMAR_REQUIRE_RELEASED_REPLAY=1`.

## Stop conditions
- The released replay under the new pin shows a `replay_mismatch` on Linux CI: the floor is NOT equivalent; remove the entry, report, and stop (the owner decides between re-making floors and holding the pin).
- The parent's engine string is not recorded anywhere the run can read: report and stop.

## Timebox
1 d. Tier: hard.

## Report
Per the preamble (nemar-process section).
