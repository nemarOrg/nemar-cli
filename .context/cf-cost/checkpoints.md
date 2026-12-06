# Checkpoints

| ID | When | Lead reads | Lead produces |
| --- | --- | --- | --- |
| CP0 | before the first tick | the pack, the pack reviews | done 2026-12-02: dispositions in `plan.md` section 7; Q1 and Q2 answered; the owner approves the plan and the proposed budget (section 5) |
| CP1 | Q3 answered and S2 merged, or 2026-12-05 if S2 is still open (then: a note on what blocks it) | the ADR S2 added, S2's review comment, the advisor's verdict, S4's repeat share | step L1: the epic branch and phase issues; S2C kept or dropped by the ADR's rule; S2C, S3, S5 and O4 cards fitted to the ADR; collision additions; a one-page note `notes/CP1.md` |
| CP2 | S4 done | `evidence/S4-findings.md`, the #2636 comment | step L2: O3's card with S4's exact owner steps, or O3 `dropped`; a card S9 if S4 found a code fix for the 503s that belongs in this plan, or one issue filed |
| CP3 | S5 merged into the epic branch, before S6 asks Q4 | the epic's diff against `dev`, the phase reviews | the seam review (`project:pr-review-toolkit`, lens `seam`) is run by the manager; the lead reads its findings and decides any contested one |
| CP4 | O2, O5 and O6 recorded (or every remaining step waits on the owner) | the board, the recorded numbers, `evidence/S8-workers-ai.md` | a closing note for #2633 for the owner (the December cycle so far, per product, against November); a proposed decision on #2638 (and a card if it needs code); a list of the account's other Workers still logging at rate 1, read from their repositories' `wrangler` files; the plan's pull request marked ready for the owner to merge |

At each checkpoint the manager runs the anticipation pass and asks the batched owner questions.
`plan/cf-cost` is pushed at each checkpoint, without `[skip ci]`.
