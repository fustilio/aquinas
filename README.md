# Aquinas

Four tools for judging changes written by coding agents, each named for a cardinal virtue.

| Tool | Asks | Does |
|---|---|---|
| **`prudence`** | What should we do here, and is now the time? | Runs the work from spec to verdict: ship, hold or ask a human |
| **`justice`** | Did we build what was asked? | Checks every requirement, with proof |
| **`fortitude`** | Does it hold under pressure? | Tries to break the change, and spots weakened gates |
| **`temperance`** | Is this more than we need? | Limits size, protected paths and failed attempts |

For Thomas Aquinas the virtues are connected: strength without judgement is not a virtue. The tradition calls prudence *auriga virtutum*, the charioteer of the virtues, so here `prudence` is the only tool that calls the others.

It cannot overrule them. No command turns a failure into a pass.

## Install

You need Node 22.18 or later and Git. Node runs the TypeScript directly, so there is nothing to build or install.

**Claude Code**

```bash
claude plugin marketplace add fustilio/aquinas
claude plugin install aquinas@aquinas
```

**Cursor.** The repository includes a Cursor plugin manifest, but it has not been tested in Cursor yet. The two hooks run only in Claude Code.

**Other agents.** Clone the whole repository and point your agent at `skills/`. The skills share the script in `scripts/`, so copying one skill folder on its own will not work.

## Use

In the repository you want to change:

```
/aquinas:prudence add expiry to password reset links
```

`prudence` agrees the requirements with you, builds the change, sends two fresh subagents to judge it, and gives a verdict. You can also run one tool alone, such as `/aquinas:fortitude` on a branch you already have.

### What it catches

This is real output. The spec says a reset link expires after 30 minutes. The code multiplies by the wrong number, and the test that would have caught it is skipped.

```
justice: 2 of 2 requirement(s) met with proof, 0 finding(s)

fortitude: 1 check(s) run, 2 finding(s)
  ASK   test/reset.test.mjs:4  fortitude/test-disabled
        Test skipped or focused: test.skip("expires", () => assert.ok(isExpired(0, 31 * 60000)));
  FAIL  src/reset.mjs:2  fortitude/reproduced
        Links expire after 30 seconds, not 30 minutes
        Reproduce: node .aquinas/run/repros/early.mjs

HOLD  bf6177bc8f03  round 1 of 3
```

`justice` was satisfied by a true quote, `const TTL_MINUTES = 30`. `fortitude` was not. That is the case for having both.

## How the gates work

- **The author does not judge.** `justice` and `fortitude` run as fresh subagents that never hear the author's reasoning.
- **Claims are checked.** A script opens each quoted file and reruns each command. A requirement without proof fails, and a break that does not reproduce is dropped.
- **Verdicts expire.** Each one is tied to the exact diff. Change a line and it is stale.
- **Errors hold and doubts go to a human.** A removed test might be right, so it is a question, not a failure.
- **Fixing has a limit.** After three failed rounds, `prudence` stops and asks.
- **Mistakes are remembered.** `prudence habits` lists findings that recur across runs, so you can turn each into a type, lint rule or test.

In Claude Code, two hooks add force. One asks you before the agent edits a protected path. The other stops the agent, once, from finishing a run that has not been judged. Both stay silent in repositories that do not use Aquinas.

## Configure

`prudence` creates `.aquinas/config.json` the first time. Commit it.

```json
{
  "base": "main",
  "limits": { "files": 20, "lines": 400, "rounds": 3 },
  "protect": [".github/workflows/**", "infra/**"],
  "checks": [
    { "name": "types", "run": "npm run typecheck" },
    { "name": "test", "run": "npm test", "timeout": 900 }
  ]
}
```

`limits`, `protect` and `checks` are all optional. The config file itself is always protected. Lockfiles and snapshots do not count towards size; change that with `uncounted`.

Every tool writes [SARIF](https://sarifweb.azurewebsites.net/), and `fortitude` reads it, so results from Semgrep, CodeQL or Trivy can join the verdict. See [all findings](docs/findings.md).

## Enforce it in CI

An agent can ignore a skill. It cannot ignore a required check.

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  aquinas:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      # Install what your checks need here.
      - uses: fustilio/aquinas@main
```

This runs `temperance`, the gate checks in `fortitude`, and your configured `checks`. It uses the config from the base branch, so a pull request cannot loosen its own rules. Failing checks fail the job; questions appear as warnings unless you set `fail-on: warning`. `justice` needs a model to read the spec, so it does not run in CI.

Use `pull_request`, not `pull_request_target`, because the checks run code from the pull request.

## Limits

- **Local gates rely on cooperation.** An agent with a shell could forge a report or edit a file without the hook seeing. Only CI is a hard gate.
- **A quote shows that code exists, not that it works.** Prefer evidence that runs.
- **The gate rules are text patterns.** They will miss some cases and question some innocent ones.
- **It has no evidence of better outcomes yet.** The script is tested. How well agents follow the skills has not been measured.

## What comes next

The four cardinal virtues are a proof of concept. Aquinas also describes parts of each virtue, such as foresight and caution within prudence. Those may become smaller tools later, once these four have proved useful.

## Credits

The ideas owe much to [pstack](https://github.com/cursor/plugins/tree/main/pstack) (independent verdicts tied to a patch, findings that must reproduce), [gstack](https://github.com/garrytan/gstack) (naming the ways a gate gets weakened), [Compound Engineering](https://github.com/EveryInc/compound-engineering-plugin) (putting each lesson in its strongest form) and [Superpowers](https://github.com/obra/superpowers) (limits on fix loops). No code or text is copied from them.

On the virtues, see the *Summa Theologiae* on [prudence](https://www.newadvent.org/summa/3047.htm), [justice](https://www.newadvent.org/summa/3058.htm), [fortitude](https://www.newadvent.org/summa/3123.htm), [temperance](https://www.newadvent.org/summa/3141.htm) and [how they connect](https://www.newadvent.org/summa/2065.htm).

## License

MIT
