# Handoff: ledger entries and magnanimity

27 December 2026. Branch `claude/jolly-hypatia-jm65tg`, built on 0.4.0 (`654252d`). Not merged, no pull request.

**This work is unjudged.** The last verdict was `HOLD`, and no judge has seen the fixes made since. The user allowed one push past Aquinas's pre-push gate, for this branch only; the gate is still on. It needs fresh judges before any merge. It also conflicts with 0.5.0 in four files (see below).

A copy of this note is on the polyglot.tools branch `claude/aquinas-study`. Delete it before merging either branch.

## Done

- **Plan the attack (magnanimity).** The adversary lists what a change can affect, riskiest first, carries on after a break, and marks what it did not try. A report that tried nothing is incomplete, so prudence holds.
- **Ledger entries.** Each attack is recorded. `prudence answer <rule> --worth-asking yes|no --reason <why>` records what the user said about a question. `prudence counts` shows both.
- Spec: `specs/attack-plan.md`. Tests: `test/plan.test.ts`.

## Unfinished

1. **The five ledger breaks are fixed, but no judge has seen the fixes.** Round 1 was `HOLD`: 2 of 8 requirements unmet (R4, R5) and 5 breaks. They were: an unchanged change reviewed twice, a question with no file, minutes that included the checks, a break found twice counted as missed, and renamed files. Each has a test. The next step is `prudence review` with fresh judges.
2. **The rosary test is part done.** New instructions: 1 reviewer finished and found all 3 bugs. Old instructions: 2 finished, 1 bug each. Two more with the new instructions were cut off by the usage limit. It passes if at least 2 of 3 find all three, so one more is needed. The results and how to rebuild it are in polyglot.tools (private), branch `claude/aquinas-study`, `docs/analysis/aquinas-rosary-test/`.
3. **Overlap with 0.5.0.** Merging `main` (`df2f1f6`) conflicts in `README.md`, `scripts/aquinas.ts`, `scripts/prudence.ts` and `skills/prudence/SKILL.md`. Not resolved. Both sides add ledger events, so check that `counts` still handles both.

The run's ledger and verdict live in `.aquinas/run/`, which Git ignores, so a new clone starts a new run.

## Decided by the user

- Build the ledger entries and magnanimity first, on a branch, and show the results before anything goes to `main`.
- Virtue names are only hints: a tool must be useful. No API keys, GitHub Actions or paid runs.

## Proposed, not approved

- Perseverance (each proven break becomes a permanent check), and a new-tests-must-need-the-change check for patience. No tool for magnificence.
- Run a judge only on files it applies to. Warn when a commit lacks its `Aquinas-Run` label.
- A paid test of the false-alarm rate, about $5.50.

## Open questions

- Should this go to `main` once the judges pass it and the rosary test is finished?
- Which of the proposals above should be built next?

## Checks

`npm ci`, then `npm run typecheck`, `npm test` and `claude plugin validate . --strict`. On this commit all three pass (94 tests). To judge: `node scripts/aquinas.ts prudence start --spec specs/attack-plan.md --base origin/main`, then follow `skills/prudence/SKILL.md`.
