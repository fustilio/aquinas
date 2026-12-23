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

Findings from your own scanners keep their rule names and levels. Pass their SARIF files with `aquinas fortitude --sarif <file>`. Only findings in changed files count.

The gate rules match text patterns in JavaScript, TypeScript, Python, Go, Rust, Java, Kotlin and C#. They will miss some cases and question some innocent ones, which is why they never hold a change by themselves.
