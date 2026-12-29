# Aquinas

A harness for agent-led development: four tools, named for the cardinal virtues, that take work from spec to verdict.

It runs inside your coding agent and does not replace it. The agent writes the code. Aquinas agrees the spec with you, limits size and spending, and has fresh judges check the result. The spending limit does not work in Claude Duet's cloud sessions yet, because they keep no Claude Code transcript to measure. In Claude Code, it also stops the agent once if it tries to finish a run with a change nobody has judged. The judges can check a change whoever wrote it, you included. It works on code changes in a Git repository.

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

**Cursor.** The repository includes a Cursor plugin manifest, but it has not been tested in Cursor yet. The hooks run only in Claude Code.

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

HOLD  bf6177bc8f03  round 1 of 3  against origin/main
```

`justice` was satisfied by a true quote, `const TTL_MINUTES = 30`. `fortitude` was not. That is the case for having both.

## How the gates work

- **The author does not judge.** `justice` and `fortitude` run as fresh subagents that never hear the author's reasoning.
- **Claims are checked.** A script opens each quoted file and reruns each command. A requirement without proof fails, and a break that does not reproduce is dropped.
- **A pass must show it ran.** A check that succeeds because it found no browser or no tests becomes a question, never a pass. This is circumspection, a part of prudence.
- **A fixed bug stays fixed.** The script that proved a break is saved, even after a `HOLD`. Once the bug is fixed, it moves to `.aquinas/kept/`, is committed with the fix and runs on every later change. This is perseverance, a part of fortitude.
- **Each judge has its own copy.** `prudence review` gives every judge a separate Git worktree of the pinned change, so nothing moves while it works.
- **The spec is locked.** Once review starts, changing the spec needs your yes, resets the rounds and discards earlier results.
- **Verdicts expire.** Each one is tied to the exact files. Any later commit cancels `SHIP`, and the pre-push gate stops it.
- **Errors hold and doubts go to a human.** A removed test might be right, so it is a question, not a failure.
- **Fixing has a limit.** After three failed rounds, `prudence` stops and asks.
- **Spending has a limit.** During a run, a hook meters what the session and its agents use, lets at most two agents run at once, and asks you before an agent starts once the run is past its budget. It never cuts or downgrades the attacker to save money, because that is where the bugs are found. `prudence counts` shows the cost per run and per reproduced break.
- **Mistakes are remembered.** `prudence habits` lists findings that recur across runs, so you can turn each into a type, lint rule or test. `prudence counts` shows how often the guards above caught something.

In Claude Code, hooks add force. Two ask you before the agent edits a protected path or a locked spec, or accepts a changed spec. One stops the agent, once, from finishing with a change that has not been judged. Two more keep the budget: one meters each agent when it stops, and one checks the budget before an agent starts. Starting a run in a session that already holds more than 150,000 tokens of context asks whether to hand off to a fresh session first, since every turn re-reads that context. All stay silent in repositories that do not use Aquinas.

## Configure

`prudence` creates `.aquinas/config.json` the first time. Commit it.

```json
{
  "base": "main",
  "limits": { "files": 20, "lines": 400, "rounds": 3 },
  "protect": [".github/workflows/**", "infra/**"],
  "checks": [
    { "name": "types", "run": "npm run typecheck" },
    { "name": "test", "run": "npm test", "timeout": 900, "proof": "tests (\\d+)" }
  ]
}
```

Every key is optional, including `budget`:

```json
{
  "budget": { "usd": 5, "parallel": 2, "handoff": 150000, "models": { "justice": "sonnet" } }
}
```

`usd` is the spend per run, at API prices, before an agent needs your yes. On a subscription the figure is not a bill, but it tracks how fast the run uses your limit. `parallel` is how many agents may run at once, `handoff` the session size in tokens that suggests a fresh session, and `models` the model each judge starts on. `justice` checks quoted evidence, so it starts on Sonnet; `fortitude` keeps the session's model unless you set one. Prices for current models are built in; add `rates` to set your own, in dollars per million tokens.

A check's `proof` is a pattern its output must show, and a number it captures must be above zero.

`base` means that branch on `origin` when there is one, so a stale local copy does no harm. The config file itself is always protected. Lockfiles and snapshots do not count towards size; change that with `uncounted`.

Every tool writes [SARIF](https://sarifweb.azurewebsites.net/), and `fortitude` reads it, so results from Semgrep, CodeQL or Trivy can join the verdict. See [all findings](docs/findings.md).

## Make it your factory

Aquinas supplies the judgement. You supply the rest. It has no opinion on your tracker, your build tools or how you ship, so it leaves a slot for each:

```json
{
  "stations": {
    "intake": "the acme:linear skill, taking the oldest issue labelled ready",
    "build": "the superpowers:test-driven-development skill",
    "ship": "open a draft pull request with gh, with the verdict in the body",
    "learn": "append the findings to docs/lessons.md"
  },
  "judges": [
    { "name": "accessibility", "use": "the acme:a11y-review skill" }
  ]
}
```

Then ask for the next item, and repeat it with whatever loop or scheduler your agent offers:

```
/aquinas:prudence next
```

It runs in your own agent session, so Aquinas never asks for an API key. An empty slot stays empty: `prudence` asks you and does not guess. See [Extending Aquinas](docs/extending.md).

## Enforce it without an agent

An agent can ignore a skill. To check every push, whoever makes it, install the gate in your clone. Ask your agent to "install the Aquinas gate", or run it yourself from a copy of this repository:

```bash
node /path/to/aquinas/scripts/aquinas.ts gate --install
```

It adds a Git pre-push hook that runs `temperance`, the gate checks in `fortitude`, the kept proofs and your configured `checks`. It also stops commits made after the last verdict. It uses the config the branch started from, so a branch cannot loosen its own rules. Failing checks stop the push; questions are only shown. If you already have a hook, it leaves yours alone and prints the line to add.

The same command adds `commit-msg`, `prepare-commit-msg` and `applypatch-msg` hooks. During a run, they add a line such as `Aquinas-Run: 20260101T000000Z-1a2b` to each commit message. The gate and `prudence counts` use that label to recognise a run's commits after an amend, a rebase or a squash merge. **Everything you commit in a checkout while a run is open counts as that run's work**, so end the run first, or use another worktree, for anything unrelated.

Everything runs on your machine, with no hosted CI, credits or model calls. If you do have CI, run `aquinas gate --base <branch>` there too.

## Limits

- **Local gates rely on cooperation.** An agent with a shell could forge a report, edit a file without the hook seeing or merge on GitHub without pushing. Outside Claude Code, nothing makes `accept-spec` wait for you. The pre-push gate is harder to miss, but `git push --no-verify` skips it. Only a check on a machine the agent does not control is certain.
- **Some late changes are still missed.** A merge is not seen if its commits lost their label, for example in a squash merge that dropped the commit messages; `prudence counts` shows how many finished runs have no merge seen. Git keeps no record of which commits a rebase or fast-forward landed together, so an unlabelled commit that lands that way is not noticed. A spec edited in one run is accepted again after an unrelated run in between.
- **A quote shows that code exists, not that it works.** Prefer evidence that runs.
- **Costs are estimates.** The meter reads Claude Code's transcripts, prices them at API rates and cannot see other tools. Two agents that stop at the same moment can record their costs out of order, and an agent that stops without the hook seeing it counts as running for 45 minutes.
- **A silent check is trusted.** A check that says nothing about what it tested passes on its exit code, and is listed as such.
- **Kept proofs are scripts that an agent wrote**, and they run on your machine at each review and push, as tests do. Read them before you merge them, and note that in a public repository they show how the bug was triggered.
- **The gate rules are text patterns.** They will miss some cases and question some innocent ones.
- **It has no evidence of better outcomes yet.** The script is tested. How well agents follow the skills has not been measured.

## What comes next

The four cardinal virtues are a proof of concept. Aquinas also describes parts of each virtue, such as foresight and caution within prudence. The first two are circumspection and perseverance. Each part lives in the skill of its virtue, and `prudence` decides when to use it. Others may follow where they prove useful.

## Credits

The ideas owe much to [pstack](https://github.com/cursor/plugins/tree/main/pstack) (independent verdicts tied to a patch, findings that must reproduce), [gstack](https://github.com/garrytan/gstack) (naming the ways a gate gets weakened), [Compound Engineering](https://github.com/EveryInc/compound-engineering-plugin) (putting each lesson in its strongest form) and [Superpowers](https://github.com/obra/superpowers) (limits on fix loops). No code or text is copied from them.

On the virtues, see the *Summa Theologiae* on [prudence](https://www.newadvent.org/summa/3047.htm), [justice](https://www.newadvent.org/summa/3058.htm), [fortitude](https://www.newadvent.org/summa/3123.htm), [temperance](https://www.newadvent.org/summa/3141.htm) and [how they connect](https://www.newadvent.org/summa/2065.htm).

## License

MIT
