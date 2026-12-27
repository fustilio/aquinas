import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { good, judgeAll, repo, tally, type Repo } from "./repo.ts";
import { contextOf, price, rateFor, replies } from "../scripts/budget.ts";
import { parseConfig } from "../scripts/lib.ts";

interface Reply { id: string; model?: string; input?: number; output?: number; read?: number; write?: number; at?: string; side?: boolean }
const line = (r: Reply) => JSON.stringify({
  type: "assistant", timestamp: r.at ?? new Date().toISOString(), isSidechain: r.side ?? false, uuid: `u-${r.id}`,
  message: { id: r.id, model: r.model ?? "claude-opus-5-5", usage: { input_tokens: r.input ?? 0, output_tokens: r.output ?? 0, cache_read_input_tokens: r.read ?? 0, cache_creation_input_tokens: r.write ?? 0 } },
});
const transcript = (r: Repo, name: string, rows: (Reply | string)[]) => {
  const file = path.join(r.dir, "..", `${path.basename(r.dir)}-${name}.jsonl`);
  fs.writeFileSync(file, rows.map((x) => (typeof x === "string" ? x : line(x))).join("\n"));
  return file;
};
const asks = (out: string, what: "ask" | "deny") => assert.match(out, new RegExp(`"permissionDecision":"${what}"`));

test("the meter counts each reply once, from the run's start, at each model's price", (t) => {
  const r = repo(t);
  const old = new Date(Date.now() - 86_400_000).toISOString();
  const main = transcript(r, "main", [
    { id: "a", read: 1_000_000, output: 0 },
    { id: "a", read: 1_000_000, output: 100 }, // the same reply, split over two lines
    { id: "b", model: "claude-sonnet-5-6", input: 1_000_000, at: old },
    { id: "c", model: "claude-sonnet-5-6", output: 1_000_000, side: true },
    "not json",
  ]);
  const all = replies(main);
  assert.equal(all.length, 3);
  assert.equal(replies(main, new Date(Date.now() - 3_600_000).toISOString()).length, 2);
  const p = price(all);
  assert.equal(Math.round(p.usd * 1000) / 1000, Math.round((0.2 + 0.002 + 2 + 10) * 1000) / 1000);
  assert.equal(p.guessed, false);
  assert.equal(contextOf(main), 1_000_000, "a subagent's reply in the same file is not the session's context");
  assert.equal(rateFor("claude-sonnet-5-6").rates.input, 2);
  assert.equal(rateFor("claude-sonnet-4-6").rates.input, 3);
  assert.equal(rateFor("claude-opus-5-5", { "opus-5-5": { input: 9, output: 9, cacheRead: 9, cacheWrite: 9 } }).rates.input, 9);
  assert.equal(rateFor("some-new-model").guessed, true);
});

test("the budget has defaults and rejects values that cannot work", () => {
  const { budget } = parseConfig("{}");
  assert.deepEqual([budget.usd, budget.parallel, budget.handoff, budget.models.justice, budget.models.fortitude], [5, 2, 150_000, "sonnet", undefined], "the attacker keeps the session's model");
  assert.equal(parseConfig('{"budget":{"usd":12,"models":{"justice":"haiku"}}}').budget.models.justice, "haiku");
  for (const bad of ['{"budget":{"parallel":0}}', '{"budget":{"usd":"5"}}', '{"budget":{"cap":5}}', '{"budget":{"rates":{"opus":{"input":1}}}}', '{"budget":3}']) assert.throws(() => parseConfig(bad), /budget/, bad);
});

test("during a run, agents wait for a free slot, and one past the budget needs a human", (t) => {
  const r = repo(t);
  assert.equal(r.hook("agent", { tool_use_id: "t0", tool_input: { prompt: "x" } }), "", "outside a run the gate is silent");
  r.aq("prudence", "start", "--spec", "spec.md");
  // Replies from before the run began are not its cost.
  const main = transcript(r, "main", [{ id: "m0", output: 1_000_000, at: new Date(Date.now() - 3_600_000).toISOString() }, { id: "m1", read: 100_000 }]);
  const agent = (id: string, prompt: string) => r.hook("agent", { transcript_path: main, tool_use_id: id, tool_input: { prompt, subagent_type: "justice-judge" } });
  assert.equal(agent("t1", "judge it"), "");
  assert.equal(agent("t2", "break it"), "");
  asks(agent("t3", "and another"), "deny");
  // The second agent finishes; its transcript begins with the prompt it was given.
  const sub = transcript(r, "sub", [JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: "break it" } }), { id: "s1", model: "claude-opus-5-5", output: 10_000 }]);
  r.hook("agent-done", { transcript_path: main, agent_transcript_path: sub });
  assert.equal(agent("t4", "and another"), "");
  const spend = JSON.parse(fs.readFileSync(path.join(r.dir, ".aquinas/run/spend.json"), "utf8"));
  assert.equal(spend.agents.find((a: { id: string }) => a.id === "t2").done !== undefined, true, "the matching agent was marked, not the oldest");
  assert.ok(spend.usd > 0.2 && spend.usd < 0.3, String(spend.usd));
  // Past the cap the gate asks; it does not refuse, because the user may well say yes.
  fs.appendFileSync(main, `\n${line({ id: "m2", output: 300_000 })}`);
  r.hook("agent-done", { transcript_path: main, agent_transcript_path: sub });
  r.hook("agent-done", { transcript_path: main });
  const past = agent("t5", "one more");
  asks(past, "ask");
  assert.match(past, /do not drop or downgrade the fortitude attacker/);
  const c = tally(r);
  assert.equal(c.budgetWaits, 1);
  assert.equal(c.budgetAsks, 1);
});

test("a damaged meter never stops an agent", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md");
  r.write(".aquinas/run/spend.json", "{ not json");
  assert.equal(r.hook("agent", { tool_use_id: "t1", tool_input: { prompt: "x" } }), "");
  assert.equal(r.hook("stop", { transcript_path: "/nonexistent" }).includes("budget"), false);
});

test("starting a run in a long session suggests a handoff first", (t) => {
  const r = repo(t);
  r.write(".aquinas/run/.gitignore", "*\n");
  const start = "node aquinas.ts prudence start --spec spec.md";
  const big = transcript(r, "big", [{ id: "a", read: 10 }, { id: "b", read: 180_000, write: 5_000 }]);
  const small = transcript(r, "small", [{ id: "a", read: 180_000 }, { id: "b", read: 20_000 }]);
  asks(r.hook("bash", { transcript_path: big, tool_input: { command: start } }), "ask");
  assert.equal(r.hook("bash", { transcript_path: small, tool_input: { command: start } }), "");
  assert.equal(r.hook("bash", { transcript_path: big, tool_input: { command: "npm test" } }), "");
  assert.equal(tally(r).largeContextStarts, 1);
});

test("each verdict records what the run has spent, and counts show the cost of a break", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r);
  const main = transcript(r, "main", [{ id: "a", output: 100_000 }]);
  r.hook("stop", { transcript_path: main });
  judgeAll(r, undefined, { findings: [{ title: "Crashes on empty name", run: "node -e \"console.log('boom'); process.exit(1)\"", output: "boom" }] });
  const out = r.aq("prudence", "decide").out;
  assert.match(out, /spent about \$2\.00 of \$5\.00/);
  r.aq("prudence", "end");
  const c = tally(r);
  assert.equal(c.meteredRuns, 1);
  assert.equal(c.usd, 2);
  assert.equal(c.reproducedBreaks, 1);
  assert.equal(c.usdPerBreak, 2);
  assert.match(r.aq("prudence", "counts").out, /Spend, at API prices: \$2\.00 over 1 metered run/);
});

test("review names each judge's model, and warns when the attacker is made cheaper", (t) => {
  const r = repo(t, { config: { budget: { models: { fortitude: "sonnet" } } } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r);
  const out = r.aq("prudence", "review").out;
  assert.match(out, /justice: [^]*model: sonnet/);
  assert.match(out, /at most 2 judge\(s\) at once/);
  assert.match(out, /fortitude runs on sonnet, which costs less but may miss breaks/);
  const plain = repo(t);
  plain.aq("prudence", "start", "--spec", "spec.md"); good(plain);
  assert.doesNotMatch(plain.aq("prudence", "review").out, /may miss breaks/);
});

test("handoff writes a note a fresh session can start from", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r);
  assert.equal(r.aq("prudence", "handoff").code, 0);
  const note = fs.readFileSync(path.join(r.dir, ".aquinas/run/handoff.md"), "utf8");
  assert.match(note, /Branch: work, judged against main/);
  assert.match(note, /Spec: spec\.md/);
  assert.match(note, /Last verdict: none yet/);
});
