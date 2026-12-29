# Working on Aquinas

- Run `npm run typecheck`, `npm test` and `claude plugin validate . --strict` before proposing a change.
- The script is TypeScript that Node runs directly. Keep it free of runtime dependencies and of syntax that needs compiling, so that installing the plugin is enough. TypeScript 7.1 is used only to check types.
- Put a rule in the script when a script can check it. Put it in a skill only when it needs judgement.

| Rule | Enforced by |
|---|---|
| No finding or option can turn a failure into a pass | `test/aquinas.test.ts` |
| Every rule the script raises is in `docs/findings.md` | `test/package.test.ts` |
| All manifests share one version and description | `test/package.test.ts` |
| A judge that a team adds must run, and cannot replace a built-in one | `test/aquinas.test.ts` |
| A check that tested nothing is never a pass | `test/circumspection.test.ts` |
| A kept proof has failed on its bug and passed on the fix. Any other failure of it is a question, never a pass | `test/perseverance.test.ts` |
| A part of a virtue has its own script and lives in that virtue's skill. Prudence says when to use it | `test/package.test.ts` |
| Aquinas names slots, never the tools that fill them, and never takes an API key | Review |
| Gate rules stay warnings, because some relaxations are right | Review |
| The budget asks before spending more; it never cuts or downgrades the attacker | `test/budget.test.ts`, review |
| A broken meter never stops an agent or a session | `test/budget.test.ts` |
| Changes to a skill's wording are tried with a real agent before release | Review |
