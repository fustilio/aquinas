# A check must show that it ran

In a real review, an accessibility check found no browser, checked "0 of 0 stories" and exited as a success. Aquinas read only the exit code, so it counted a pass.

- R1: A configured check that exits successfully while its own output says it tested nothing, or skipped everything, is never counted as a pass. It becomes a question for a human, so the verdict cannot be `SHIP`.
- R2: A check may name its `proof`: a pattern its output must show. Without a match, or when every number it captures is zero, the check is not counted as a pass, whatever its exit code.
- R3: A check that fails, times out or cannot start still holds the change, as before.
- R4: `fortitude` and `gate` list the checks that passed on their exit code alone.
- R5: A scanner or judge file that holds no run, or says its tool did not finish, is not a pass.
- R6: A requirement cannot be proved by a command whose output says it tested nothing.
- R7: The ledger records each check caught this way once per run, and `prudence counts` prints how many and which.
- R8: When nothing was measured, spending is reported as not measured, never as $0.00.
- R9: The skills name circumspection as a part of prudence, and prudence says when to use it.

## Assumptions

- Silence is normal for a type checker, so a check that says nothing about what it tested still passes. It is listed (R4) rather than questioned.
- The attack report has the same gap: one that tried nothing counts as a pass. The unmerged attack plan (`specs/attack-plan.md` on its own branch) closes it, so it is left alone here.
