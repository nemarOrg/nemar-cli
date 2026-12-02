# Checkpoints

| ID | When | Lead reads | Lead produces |
| --- | --- | --- | --- |
| CP1 | every lane A step except A6 done, or 2026-12-04, whichever is first | the board, A1 to A3 evidence, merged PRs so far, Q3's answer | cards for C9 and C10 (split the leftover checklists) and D10; collision additions; one-page note |
| CP2 | 15 steps merged, or 2026-12-07 | the board, `.context/compute-program/README.md`, `implementation-notes.md` | cards for F1 to F7; triage of the 91 issues opened since 2026-11-15 into quick-win or not, as a proposal for a second run |
| CP3 | every todo step in lanes B to E done or dropped | the board | flip B11 to todo (runs alone), then B12; seam review of everything merged (`project:pr-review-toolkit`, lens `seam`) before the owner's next release |

At each checkpoint the manager runs the anticipation pass and asks the batched owner questions, including the held steps (H1 to H11) the owner wants released.
The board is pushed with `[skip ci]` at each checkpoint.
