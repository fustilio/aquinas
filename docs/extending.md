# Extending Aquinas

Aquinas fixes one thing: a change is judged by someone other than its author, and a failure cannot be talked into a pass. Everything around that is yours to choose.

Your choices live in `.aquinas/config.json`. An agent that edits this file triggers a question for a human, so your setup cannot be quietly rewritten.

## Stations

A station is a sentence telling the agent what to use at that point. It can name a skill, a command, a connected app or a team rule.

| Station | When it is used | It receives | It should produce | If empty |
|---|---|---|---|---|
| `intake` | You ask for the next item | Nothing | One request, with a link to its source | You are asked what to work on |
| `build` | The spec is agreed | The spec path | A change in the working tree | The agent builds it |
| `ship` | The verdict is `SHIP` | The spec path and the verdict | Whatever shipping means to you | The agent reports and stops |
| `learn` | After every verdict | The verdict and findings | A record, in any form you like | Findings stay in `.aquinas/run/` |

Stations are instructions, so an agent could still misread one. Judges are enforced.

## Judges

Add a judge for anything your team cares about that the built-in tools do not cover, such as accessibility, licensing, house style or cost.

1. List it under `judges` with a `name` and a `use`.
2. Have it write [SARIF](https://sarifweb.azurewebsites.net/). An `error` holds the change, a `warning` asks a human, and a `note` is only recorded.
3. `prudence` records the result with `aquinas judge <name> --sarif <file>`.

The smallest useful file looks like this. An empty `results` list is a pass. A file with no `runs`, or whose `invocations` say `"executionSuccessful": false`, is not: it becomes a question.

```json
{
  "version": "2.1.0",
  "runs": [
    {
      "results": [
        { "ruleId": "acme/missing-alt-text", "level": "error", "message": { "text": "The logo has no alt text" } }
      ]
    }
  ]
}
```

Once listed, a judge must run on every change. If it has not, or if the change was edited afterwards, `prudence` holds. Your judges join the built-in three and cannot replace them.

**Judge or check?** If a command can decide, put it under `checks`, where the pre-push gate runs it too. Use a judge when the decision needs a model or a tool that writes SARIF.

Each judge you add gets its own folder from `prudence review`, like the built-in ones.

**Show that a check ran.** A check can succeed because it found nothing to test. Aquinas spots the usual wordings, such as `0 tests`. For your own scripts, name the `proof` their output must show. A number it captures must be above zero:

```json
{ "name": "accessibility", "run": "npm run a11y", "proof": "of (\\d+) stories" }
```

## Setup

Judges work in copies of the change under `.aquinas/run/trees/`, and your `checks` run in one more that no judge can touch. The checks are the ones configured when the review opened. Node finds packages installed in the repository root from there, and packages of an npm-style workspace are linked to the copy's own source. Other tools that link back to the checkout, such as an editable Python install, need `setup`, or they will test the author's files. If your project needs more, such as a virtual environment, packages installed per workspace or an ignored `.env` file, say how to prepare a copy:

```json
{ "setup": "pnpm install --offline && cp \"$AQUINAS_ROOT/.env.test\" ." }
```

It runs once in each copy. `AQUINAS_ROOT` is the repository it was made from. It must not change any file that Git tracks.

## Credentials

Aquinas never asks for an API key and has nowhere to put one. Your skills use whatever sign-in your agent or command line already has. Do not write secrets in the config, because it is committed.

## Sharing a setup

Put your skills in your own plugin and commit the config. Teammates who install both plugins get the same line.
