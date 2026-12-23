# Working on Aquinas

- Run `npm test` and `claude plugin validate . --strict` before proposing a change.
- The script has no dependencies. Keep it that way, so that installing the plugin is enough.
- Put a rule in the script when a script can check it. Put it in a skill only when it needs judgement.

| Rule | Enforced by |
|---|---|
| No finding or option can turn a failure into a pass | `test/aquinas.test.mjs` |
| Every rule the script raises is in `docs/findings.md` | `test/package.test.mjs` |
| All manifests share one version and description | `test/package.test.mjs` |
| Gate rules stay warnings, because some relaxations are right | Review |
| Changes to a skill's wording are tried with a real agent before release | Review |
