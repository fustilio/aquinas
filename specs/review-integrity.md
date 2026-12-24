# Keep a review honest from start to merge

On Pharos, files and servers changed under a judge in the middle of a check, and the last fix went in after round 3 without being judged again.

- R1: `prudence review` gives each judge that needs an agent its own Git worktree, holding one pinned copy of the change on one pinned base commit. Editing the author's checkout afterwards does not change what a judge sees.
- R2: During a run, `justice`, `fortitude` and `judge` check evidence, breaks and configured checks in that judge's worktree, tie the result to the pinned change, and refuse a result if the judge's copy no longer matches it.
- R3: The spec is locked when review starts. After any change to it, no verdict can be `SHIP` and no new review can start until the change is accepted with `prudence accept-spec --reason`.
- R4: Accepting a changed spec resets the failed rounds to zero and discards every earlier result.
- R5: In Claude Code, editing the spec after review starts, and running `accept-spec`, each ask the user for permission.
- R6: Any commit after the last verdict that changes the judged files cancels `SHIP`: `prudence status` no longer says `SHIP`, the pre-push gate fails, and the stop hook speaks up. Committing exactly what was judged does not cancel it.
- R7: The ledger records judge interference, spec edits after review started, and merges with unreviewed commits, each event once. `prudence counts` prints the three counts next to how many reviews and merges were seen.
- R8: No new command or option can turn a failure into a pass.

## Assumptions

- A judge's copy lives in `.aquinas/run/trees/`, so installed dependencies in the repository root are still found. An optional `setup` command in the config prepares each copy when that is not enough.
- The script cannot stop a judge from using a server that is already running. The judges are told to start their own.
- A merge is noticed from local Git refs, at `start`, `end` or `counts`, so it depends on the last `git fetch`.
- A commit after a `HOLD` is ordinary fixing, so the gate only warns about it.
