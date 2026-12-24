---
name: justice
description: "Check whether a change delivers what was asked: each requirement met with proof, unmet, or never requested. Use for /justice, \"did we build what was asked\", \"check this against the spec\", or as a step of the prudence skill."
---

# Justice

*Did we build what was asked?*

Justice gives each person their due. The people who asked are owed every requirement, and the people who review are owed honest proof and no surprises.

`aquinas` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/aquinas.ts"`. If that path was not filled in, use `../../scripts/aquinas.ts` relative to this file.

1. Find the spec: the one from `prudence start`, or a file the user names. List its requirements with `aquinas justice list --spec <file>`. If the requirements are unlabelled, propose labels and get the user's agreement first.
2. Spawn a fresh `justice-judge` subagent (`aquinas:justice-judge` in Claude Code). During a run, `prudence review` has printed its folder, spec and base: give it exactly those. Otherwise give it the repository, the spec path and the base branch. Add the full path to write its report, in `.aquinas/run/` of the repository. Do not give it your reasoning or a summary of the change. The author never judges their own work.
3. Run `aquinas justice --spec <file> --report .aquinas/run/justice-report.json`. The script opens every quoted file, reruns every quoted command and rejects a claim whose evidence does not hold.
4. If the script exits 3, the report is malformed or leaves out a requirement. Send the message back to the same judge. Do not edit the report yourself.

| Finding | Meaning |
|---|---|
| `justice/unmet` | A requirement is not delivered. |
| `justice/unproven` | It is claimed as met, but the evidence failed. |
| `justice/unclear` | The spec can be read two ways. A human decides. |
| `justice/unrequested` | The change does something nobody asked for. A human decides. |

**Reply:** requirements met out of the total, then each finding with its requirement.
