---
name: fortitude
description: "Try to break a change and catch weakened gates: skipped tests, lowered thresholds, silenced checkers, softened CI. Use for /fortitude, \"try to break this\", \"are the tests still honest\", or as a step of the prudence skill."
---

# Fortitude

*Does it hold under pressure?*

For Aquinas, the chief act of fortitude is endurance, not attack: standing firm when giving way would be easier. Here that means the gates hold as well as the code.

`aquinas` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/aquinas.ts"`. If that path was not filled in, use `../../scripts/aquinas.ts` relative to this file.

1. Spawn a fresh `fortitude-adversary` subagent (`aquinas:fortitude-adversary` in Claude Code). During a run, `prudence review` has printed its folder, spec and base: give it exactly those. Otherwise give it the repository, the base branch and the spec path if there is one. Add the full path to write its report, in `.aquinas/run/` of the repository. Do not tell it which parts you are unsure of or sure of.
2. Run any scanners the project already uses and save their output as SARIF, for example `semgrep scan --sarif --output .aquinas/run/semgrep.sarif`. Do not install new ones.
3. Run `aquinas fortitude --attack .aquinas/run/attack-report.json`, adding `--sarif <file>` for each scanner.

The script does four things:

- **Reruns each reported break.** One that does not fail here, with the promised output, is dropped.
- **Runs the project's own checks** from `.aquinas/config.json`. A failure holds the change. A check that exits as a success but tested nothing is a `circumspection/` question, not a pass: make it run and rerun this command, or tell the user what went untested. Circumspection is a part of prudence, whose skill says more.
- **Reruns the proofs** of bugs that were fixed before, and of breaks from earlier rounds. See [Perseverance](#perseverance).
- **Looks for gates made easier to pass.** These are questions for a human, because some relaxations are right.

When a gate finding appears, read the hunk and ask whether the relaxation hides the failure it was added for. If it does, restore the gate and fix the code. If not, leave it for the human with a one-line reason. Never reword code to slip past the pattern.

### Perseverance

A fixed bug should stay fixed. When a break is reproduced, the script that proved it is saved. Once the bug is fixed, the proof moves to `.aquinas/kept/` and every later `fortitude` and `gate` reruns it.

1. After a fix, run `aquinas fortitude keep`. It reruns each saved proof and keeps those that now pass. One that is still broken is not fixed, so do not pay for judges yet. `prudence review` does the same before it pins the change.
2. Commit `.aquinas/kept/` with the fix. Tell the user which proofs were added: an agent wrote these scripts, and they will run on every later change and push.
3. If a proof cannot be kept, the script says why. Write an ordinary test from it.

| Finding | Do this |
|---|---|
| `perseverance/not-fixed`, `perseverance/bug-returned` | Fix the code, never the proof. |
| `perseverance/stale-proof` | The proof failed in a way it did not promise. Find out whether the bug is back in another form. If only the proof is out of date, propose to update or delete it, and let the user decide. |
| `perseverance/proof-changed` | Tell the user what changed and what still catches the bug. |

If the user says that a break is not a bug, that an old bug is not for this change, or that its proof no longer fits, run `aquinas fortitude set-aside <proof> --reason "<what they said>"`. It stays a question, so the verdict cannot be `SHIP`.

**Reply:** checks run and their results, any that tested nothing or passed on their exit code alone, reproduced breaks with their commands, proofs kept, set aside or failing, gate questions, and how many claims were dropped.
