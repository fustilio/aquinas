---
name: temperance
description: "Keep a change within limits: size, protected paths and failed rounds. Use for /temperance, \"is this change too big\", \"split this up\", or as a step of the prudence skill."
---

# Temperance

*Is this more than we need?*

Temperance moderates. An agent can always write more, so the limit has to come from somewhere else.

`aquinas` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/aquinas.mjs"`. If that path was not filled in, use `../../scripts/aquinas.mjs` relative to this file.

Run `aquinas temperance`, then act on what it finds:

| Finding | Do this |
|---|---|
| `temperance/too-many-files`, `temperance/too-many-lines` | Cut what the spec does not need. If all of it is needed, propose a split where each part can be reviewed and shipped alone, in order. |
| `temperance/protected-path` | Undo the edit unless the request needs it. If it does, ask the user and say why. |

Never raise a limit or shorten the protected list to clear a finding. Those are the user's settings, in `.aquinas/config.json`.

Cut in this order: unrequested features, speculative options, drive-by refactors, then duplicate tests. Never cut a test that covers a requirement, error handling the spec needs, or a security check.

**Reply:** size against the limits, what you cut, and the split you propose if one is needed.
