# Count merges that go in as one commit

PR #3 put the judged work and later fixes into one commit and merged it before any Aquinas command ran. `prudence counts` showed no merge at all.

- R1: When the judged work and a later fix are committed together and merged before any Aquinas command runs, `prudence end` and `prudence counts` count one merge with unreviewed commits. This holds for merge commits, squash merges and fast-forwards.
- R2: When exactly the judged work is merged, it counts as one merge with no unreviewed commits, and it is never counted again by later commands or runs.
- R3: Commits made by other people, and unrelated work on another branch, are not counted as this run's merge.
- R4: The pre-push gate refuses a late fix that was amended into the judged commit, even when it is pushed while another branch is checked out. It still lets unrelated branches through.

These five fixes went into PR #3 without being judged, so they are requirements here too:

- R5: If another pre-push hook has already read the list of pushed refs, the gate judges `HEAD` instead of passing.
- R6: `justice` refuses evidence quoted from a file that is not in the pinned change, even if a judge added that file to its copy's index.
- R7: After a squash or rebase merge, a new run on the same branch does not count that merge again.
- R8: A judge's copy that has lost its `.git`, or was deleted, is refused and counted as judge interference.
- R9: In Claude Code, editing a locked spec that is kept outside the repository asks the user for permission.

## Assumptions

- Commits are recognised from Git's reflog, so work committed in another clone or worktree is found only through its branch.
- The other two gaps listed in the README stay open: working directly on a local base branch with no remote, and an unrelated run in between.
