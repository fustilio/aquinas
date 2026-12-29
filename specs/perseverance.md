# A fixed bug stays fixed

When Aquinas held a real change, it deleted the scripts that had proved the bugs, because they lived in the judge's copy. Nothing then checked that the bugs were fixed, or that they stayed fixed.

- R1: The scripts of a reproduced break survive the verdict and every later review of the run.
- R2: Once the bug is fixed, its proof becomes a check in `.aquinas/kept/`, in the change itself. It is kept only if it failed on the bug and passes on the fix, run from that place.
- R3: `fortitude` and `gate` rerun every kept proof. A bug that returns is an error.
- R4: A break proven in an earlier round and not fixed holds later rounds, even if no judge finds it again.
- R5: A proof that fails in another way, cannot run, tests nothing or no longer says what it held is a question, never a pass.
- R6: Editing or removing a kept proof, or setting a break aside, is a question for a human.
- R7: A proof that could not run elsewhere is not kept, and the reason is shown.
- R8: The ledger records each proof kept and each bug that returned, and `prudence counts` prints them.
- R9: The skills name perseverance as a part of fortitude, and prudence says when to use it.

## Assumptions

- Proofs are committed, because a check that stays on one machine protects nobody else.
- A bug that was there before the change still holds it, as today. It can be set aside, and is never kept unfixed, since it would then fail every later change.
