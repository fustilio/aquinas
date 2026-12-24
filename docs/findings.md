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
| `prudence/unjudged-commits` | error or warning | The gate found commits that the last verdict did not cover. A warning if that verdict was `HOLD`, because fixing is expected. |
| `prudence/held` | warning | The gate found that the last verdict on these commits was `HOLD`. |

Findings from your own scanners keep their rule names and levels. Pass their SARIF files with `aquinas fortitude --sarif <file>`. Only findings in changed files count.

The gate rules match text patterns in JavaScript, TypeScript, Python, Go, Rust, Java, Kotlin and C#. They will miss some cases and question some innocent ones, which is why they never hold a change by themselves.

## Counts

`aquinas prudence counts` reads the ledger, `.aquinas/run/ledger.jsonl`, to show whether the review guards catch anything. Each incident counts once.

| Count | Goes up when |
|---|---|
| Judge interference, in the checkout | The author's files had changed by the time a judge reported. The judge was working on its own copy, so it was not affected. |
| Judge interference, in a judge's copy | Files in the copy no longer matched the change. The result was refused. |
| Spec edits after review started | The spec was seen with new content after the first review of a run. |
| Runs merged with unreviewed work | A run's work reached the base together with something that no verdict covered. Each run counts once. |
| Finished runs with no merge seen | The work was not merged, or it was merged without its `Aquinas-Run` label. Aquinas cannot tell which. |

A merge is noticed from local Git refs at `start`, `end` or `counts`, so run `git fetch` first. A run's commits are recognised by the label that `aquinas gate --install` adds. Work counts as reviewed when the files that landed are exactly the judged ones, or exactly what Git gets by replaying the judged change on a newer base (this needs Git 2.38). So a squash or rebase that needed conflicts resolved counts as unreviewed; conflicts resolved inside a merge commit are not checked. The ledger is not committed, so it is lost with a temporary machine; save `aquinas prudence counts --json` if you need it.
