# Label a run's commits, and count merges by label

PR #3 put the judged work and later fixes into one commit and merged it before any Aquinas command ran. `prudence counts` showed no merge at all. Guessing from Git history which commits belong to a run failed two reviews, so commits are labelled instead.

- R1: `aquinas gate --install` also installs a `commit-msg` hook. While a run is open in a checkout, the hook adds one line, `Aquinas-Run: <run id>`, to the message of each commit made there, amends included. Cherry-picks and reverts are labelled too, through a second hook. New merge commits and commits made outside a run are left alone; amending a merge commit does add the label, because the amendment may contain new work. The hook never blocks a commit, and installing never overwrites a hook that the team already has.
- R2: A commit belongs to a run only if it carries the run's label, or was already on the branch when the run was reviewed or decided. File names, content, branch names and timing play no part in that.
- R3: When exactly the judged change is merged, the run counts as merged, with nothing unreviewed, whatever later commands or runs do. This also holds if the run was ended and another begun before the merge.
- R4: When a run's work is merged with anything else in it, the run counts as merged with unreviewed work. Each run counts once, even if its work lands in several merges. This holds for merge commits, squash merges, rebases and fast-forwards, with no Aquinas command in between, with judged lines rewritten, and with the branch made, renamed or deleted after the verdict.
- R5: `prudence counts` also shows how many finished runs had no merge seen, so a missing label shows up as unknown and not as zero.
- R6: The pre-push gate refuses a pushed branch that holds this run's commits if its files are not the ones judged, whichever branch is checked out and even if the fix was amended. It lets branches with none of the run's commits through. After a `HOLD` it only warns, so that unfinished work can be pushed.

These fixes went into PR #3 without being judged, so they are requirements here too:

- R7: If another pre-push hook has already read the list of pushed refs, the gate judges `HEAD` instead of passing.
- R8: `justice` refuses evidence quoted from a file that is not in the pinned change, even if a judge added that file to its copy's index.
- R9: A judge's copy that has lost its `.git`, or was deleted, even by a command that was being rerun, is refused and counted as judge interference.
- R10: In Claude Code, editing a locked spec that is kept outside the repository asks the user for permission.

## Assumptions

- Everything committed in a checkout while a run is open is that run's work, by definition, and is labelled. For unrelated work, end the run or use another worktree.
- A squash merge that drops the commit messages, or a commit made with hooks turned off, loses the label. Such a merge shows as not seen.
- The judged change counts as reviewed if it lands unchanged on a base that has moved on. Conflict resolutions inside the merge commit itself are not checked.
- Without the `commit-msg` hook, the gate treats whatever is checked out as the run's work, as it did before.
- After a rebase or fast-forward, an unlabelled commit that landed with a run's work is not noticed, and neighbouring runs are judged separately.
- A merge is noticed from local Git refs, so it depends on the last `git fetch`.
