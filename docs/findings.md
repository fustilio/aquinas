# Findings

Every tool writes SARIF to `.aquinas/run/<tool>.sarif`. An error holds the change. A warning is a question for a human.

| Rule | Level | Raised when |
|---|---|---|
| `temperance/too-many-files` | warning | More files changed than `limits.files`. |
| `temperance/too-many-lines` | warning | More lines added and removed than `limits.lines`. |
| `temperance/protected-path` | warning | A path in `protect`, or the config itself, was edited. |
| `justice/unmet` | error | The judge found a requirement undelivered. |
| `justice/unproven` | error | A requirement is claimed as met, but its evidence did not hold. |
| `justice/unclear` | warning | The spec has two fair readings. |
| `justice/unrequested` | warning | The change adds something no requirement asks for. |
| `fortitude/check-failed` | error | One of your configured commands failed or timed out. |
| `fortitude/reproduced` | error | A reported break happened again when rerun. |
| `fortitude/test-disabled` | warning | A test was skipped or focused. |
| `fortitude/test-removed` | warning | A test file was deleted, or has fewer cases. |
| `fortitude/assertion-removed` | warning | A test file has fewer assertions. |
| `fortitude/snapshot-accepted` | warning | A snapshot changed and no test did. |
| `fortitude/check-suppressed` | warning | A linter, type checker, scanner or coverage tool was silenced inline. |
| `fortitude/ci-weakened` | warning | A CI step can no longer fail, or a pipeline was deleted. |
| `fortitude/threshold-lowered` | warning | A coverage threshold went down. |
| `fortitude/placeholder` | warning | Code that throws "not implemented" was added. |
| `circumspection/tested-nothing` | warning | A check exited as a success, but its output says it tested nothing or skipped everything. Also a SARIF file that holds no run, or says its tool did not finish. |
| `circumspection/no-proof` | warning | A check exited as a success without showing the `proof` it must give. |
| `perseverance/bug-returned` | error | A kept proof fails again, with the words it promised. |
| `perseverance/not-fixed` | error | A break proven in an earlier round of this run is still there. |
| `perseverance/set-aside` | warning | A break of this run was given up, with a reason, and not fixed. |
| `perseverance/stale-proof` | warning | A proof failed in another way, could not run or cannot be read. The bug may be back in another form, or the proof may be out of date. |
| `perseverance/proof-changed` | warning | A kept proof was edited or removed. |
| `prudence/unjudged-commits` | error or warning | The gate found commits that the last verdict did not cover. A warning if that verdict was `HOLD`, because fixing is expected. |
| `prudence/held` | warning | The gate found that the last verdict on these commits was `HOLD`. |

Findings from your own scanners keep their rule names and levels. Pass their SARIF files with `aquinas fortitude --sarif <file>`. Only findings in changed files count.

The gate rules match text patterns in JavaScript, TypeScript, Python, Go, Rust, Java, Kotlin and C#. They will miss some cases and question some innocent ones, which is why they never hold a change by themselves.

Circumspection reads the wording of common test runners, linters and build tools. If one part of a check was empty and another was not, the check passes, so name a `proof` for a check that must cover everything. A check that says nothing about what it tested passes on its exit code, and `fortitude` and `gate` list it.

A kept proof is a folder in `.aquinas/kept/` with its scripts and a `proof.json`: what broke, the command and the output that shows the bug. It was seen to fail on the bug and pass on the fix. Kept proofs do not count towards the size of a change. If your linter reads dot folders, exclude this one. A bug that was already there before a change still holds it, as any reproduced break does; fix it, or set it aside when the user agrees.

## Counts

`aquinas prudence counts` reads the ledger, `.aquinas/run/ledger.jsonl`, to show whether the review guards catch anything. Each incident counts once.

| Count | Goes up when |
|---|---|
| Judge interference, in the checkout | The author's files had changed by the time a judge reported. The judge was working on its own copy, so it was not affected. |
| Judge interference, in a judge's copy | Files in the copy no longer matched the change. The result was refused. |
| Spec edits after review started | The spec was seen with new content after the first review of a run. |
| Runs merged with unreviewed work | A run's work reached the base together with something that no verdict covered. Each run counts once. |
| Finished runs with no merge seen | The work was not merged, or it was merged without its `Aquinas-Run` label. Aquinas cannot tell which. |
| Checks that exited as a success but tested nothing | Circumspection caught one. Each check counts once per run. |
| Proven breaks kept as checks | A bug was fixed and its proof moved to `.aquinas/kept/`. |
| Fixed bugs caught coming back | A kept proof failed again. Each proof counts once per run. |
| Runs not measured | A run was judged, but no transcript was there to price. The budget could not apply to it. |

A merge is noticed from local Git refs at `start`, `end` or `counts`, so run `git fetch` first. A run's commits are recognised by the label that `aquinas gate --install` adds. Work counts as reviewed when the files that landed are exactly the judged ones, or exactly what Git gets by replaying the judged change on a newer base (this needs Git 2.38). So a squash or rebase that needed conflicts resolved counts as unreviewed; conflicts resolved inside a merge commit are not checked. The ledger is not committed, so it is lost with a temporary machine; save `aquinas prudence counts --json` if you need it.
