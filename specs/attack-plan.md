# Plan the attack, and record what it found

One session of the adversary often reports the first break it finds and stops, so related breaks take a round each. And the ledger cannot say whether an attack was thorough, or whether a question to a human was worth asking.

- R1: The adversary is told to list what the change can affect before attacking, including code the change does not edit, riskiest first. It writes that list in its report as `targets`, each marked `broke`, `held` or `not tried`, and carries on after a break.
- R2: `aquinas fortitude` treats an attack report that lists nothing it tried as incomplete, so prudence holds. Breaks in such a report still count.
- R3: `aquinas fortitude` shows each target that was not tried. That alone does not change the verdict.
- R4: During a run, each attack is recorded in the ledger: its targets and their results, the proven breaks, how many claims were dropped, how many minutes passed between opening the review and the report, and for each break whether its line was already there in an earlier round of the same run.
- R5: `aquinas prudence answer <rule> --worth-asking yes|no --reason <why>` records what a human said about a question that a verdict of this run asked. `--file` picks one when the rule was raised in several files. It is refused for anything the run did not ask.
- R6: An answer never changes a verdict.
- R7: `aquinas prudence counts` shows the attacks and the answers, in text and with `--json`. A question that comes back in a later round of the same run counts once, and so does an attack that is recorded twice for one review.
- R8: Ledgers written by earlier versions still work.

## Assumptions

- Magnanimity is the name for the planning step, used in the skill's prose. There is no new command, agent or rule for it.
- "Already there" is judged by the text of the line a break points at. A break without a file and line is recorded as unknown.
- Permanent checks for old breaks (perseverance) are a later change, and so is their ledger entry.
- The version stays 0.4.0 until release.
