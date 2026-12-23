# Show the base a change is judged against

The judge subagents run their own `git diff` against the base they are given. Someone who hands them a stale local `main` gets a different change from the one the script judges. `prudence start` prints the base once; later output does not repeat it.

- R1: `prudence status` prints the resolved base the change is judged against, such as `origin/main`.
- R2: `prudence decide` prints the same base.
- R3: With `--json`, both commands include the resolved base under the key `base`.
- R4: The first line of the text output still begins with the verdict.

## Assumptions

- The base goes on the existing first line, not on a line of its own.
- The skill wording stays as it is.
