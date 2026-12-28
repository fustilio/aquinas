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

The script does three things:

- **Reruns each reported break.** One that does not fail here, with the promised output, is dropped.
- **Runs the project's own checks** from `.aquinas/config.json`. A failure holds the change. A check that exits as a success but tested nothing is a `circumspection/` question, not a pass: make it run and rerun this command, or tell the user what went untested. Circumspection is a part of prudence, whose skill says more.
- **Looks for gates made easier to pass.** These are questions for a human, because some relaxations are right.

When a gate finding appears, read the hunk and ask whether the relaxation hides the failure it was added for. If it does, restore the gate and fix the code. If not, leave it for the human with a one-line reason. Never reword code to slip past the pattern.

**Reply:** checks run and their results, any that tested nothing or passed on their exit code alone, reproduced breaks with their commands, gate questions, and how many claims were dropped.
