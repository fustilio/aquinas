import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { good, judgeAll, repo, REPORT, tally, TRIED, type Repo } from "./repo.ts";

const start = (r: Repo) => { r.aq("prudence", "start", "--spec", "spec.md"); good(r); };
const events = (r: Repo, name: string) => fs.readFileSync(path.join(r.dir, ".aquinas/run/ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.event === name);
const boom = { title: "breaks", run: "echo boom; exit 1", output: "boom" };

test("an attack that names nothing it tried is incomplete, and its breaks still count", (t) => {
  const r = repo(t);
  start(r);
  for (const targets of [undefined, [], [{ what: "the caller", result: "not tried" }]]) {
    judgeAll(r, REPORT, { targets, findings: [] });
    assert.match(r.aq("prudence", "decide").out, /^HOLD[^]*names nothing it tried/);
  }
  assert.match(judgeAll(r, REPORT, { findings: [boom] })[2]?.out ?? "", /reproduced[^]*incomplete/);
});

test("a malformed target is refused, not ignored", (t) => {
  const r = repo(t);
  good(r);
  for (const targets of ["all", [{ result: "held" }], [{ what: "x", result: "maybe" }]]) {
    r.write(".aquinas/run/f.json", { targets, findings: [] });
    assert.equal(r.aq("fortitude", "--attack", ".aquinas/run/f.json").code, 3);
  }
});

test("targets left untried are shown and do not change the verdict", (t) => {
  const r = repo(t);
  start(r);
  const out = judgeAll(r, REPORT, { targets: [...TRIED, { what: "the old caller", result: "not tried" }], findings: [] })[2];
  assert.equal(out?.code, 0); assert.match(out?.out ?? "", /not tried {2}the old caller/);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
});

test("each attack is recorded, with breaks an earlier round could have found", (t) => {
  const r = repo(t);
  start(r);
  r.write("src/b.js", "export const first = 1;\nexport const second = 2;\n");
  judgeAll(r, REPORT, { targets: TRIED, findings: [{ ...boom, file: "src/b.js", line: 1 }, { ...boom, run: "true" }] });
  r.write("src/b.js", "export const first = 10;\nexport const second = 2;\nexport const third = 3;\n");
  judgeAll(r, REPORT, { targets: TRIED, findings: [{ ...boom, file: "src/b.js", line: 2 }, { ...boom, file: "src/b.js", line: 3 }, { ...boom, file: "src/b.js" }, boom] });
  const [one, two] = events(r, "attack").map((e) => e.attack);
  assert.deepEqual([one.targets, one.dropped, one.breaks[0].seen], [TRIED, 1, false]);
  assert.equal(one.minutes, undefined, "the report is older than the review");
  assert.deepEqual(two.breaks.map((b: { seen?: boolean }) => b.seen), [true, false, undefined, undefined]);
  r.aq("fortitude", "--attack", ".aquinas/run/f.json");
  const { attacks } = tally(r);
  assert.deepEqual({ ...attacks, minutes: 0 }, { rounds: 2, targets: 2, notTried: 0, breaks: 5, missedEarlier: 1, missedUnknown: 2, dropped: 1, minutes: 0 });
  assert.match(r.aq("prudence", "counts").out, /2 round\(s\), 5 proven[^]*found: 1 of 5 \(2 unknown\)/);
});

const breaksIn = (r: Repo) => events(r, "attack").map((e) => e.attack.breaks[0]);
const at = (line: number, file = "src/b.js") => ({ targets: TRIED, findings: [{ ...boom, file, line }] });

test("a break counts as missed only when an earlier round could have found it and did not", (t) => {
  const r = repo(t, { files: { "src/b.js": "export const first = 1;\nexport const second = 2;\n" } });
  start(r);
  judgeAll(r);
  judgeAll(r, REPORT, at(1)); // the same files, reviewed again
  judgeAll(r, REPORT, at(1)); // a failed fix: found again, so not missed
  r.git("mv", "src/b.js", "src/moved.js");
  judgeAll(r, REPORT, at(2, "src/moved.js"));
  assert.deepEqual(breaksIn(r).filter(Boolean).map((b) => [b.seen, b.again ?? false]), [[true, false], [true, true], [true, false]]);
  assert.equal(tally(r).attacks.missedEarlier, 2);
});

test("a round that ended before the attack still counts as an earlier round", (t) => {
  const r = repo(t);
  start(r);
  r.write("src/b.js", "export const first = 1;\n");
  r.aq("prudence", "review");
  r.write("src/c.js", "export const other = 1;\n");
  judgeAll(r, REPORT, at(1));
  assert.equal(breaksIn(r)[0].seen, true);
});

test("minutes run from the review to the report, whatever the checks take", (t) => {
  const r = repo(t, { config: { checks: [{ name: "alters", run: "date > out.txt" }] } });
  start(r); r.aq("prudence", "review");
  r.write(".aquinas/run/f.json", { targets: TRIED, findings: [] });
  const later = new Date(Date.now() + 6 * 60000);
  fs.utimesSync(path.join(r.dir, ".aquinas/run/f.json"), later, later);
  assert.equal(r.aq("fortitude", "--attack", ".aquinas/run/f.json").code, 3);
  const [one] = events(r, "attack");
  assert.ok(Math.abs(one.attack.minutes - 6) < 1, "recorded even though the checks gave no verdict");
});

test("answers are recorded once per question and never change the verdict", (t) => {
  const r = repo(t, { config: { limits: { lines: 1 } } });
  const answer = (...a: string[]) => r.aq("prudence", "answer", ...a);
  start(r);
  assert.match(answer("temperance/too-many-lines", "--worth-asking", "yes", "--reason", "x").out, /no questions/);
  judgeAll(r); r.aq("prudence", "decide");
  r.write("src/b.js", "export const b = 1;\n"); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^ASK/);
  assert.equal(answer("temperance/other", "--worth-asking", "yes", "--reason", "x").code, 3);
  assert.equal(answer("temperance/too-many-lines", "--worth-asking", "maybe", "--reason", "x").code, 3);
  assert.equal(answer("temperance/too-many-lines", "--worth-asking", "yes").code, 3);
  const asks = () => tally(r).questions;
  assert.deepEqual(asks(), [{ rule: "temperance/too-many-lines", asked: 1, answered: 0, worthAsking: 0 }]);
  answer("temperance/too-many-lines", "--worth-asking", "yes", "--reason", "split it");
  assert.deepEqual(asks(), [{ rule: "temperance/too-many-lines", asked: 1, answered: 1, worthAsking: 1 }]);
  answer("temperance/too-many-lines", "--worth-asking", "no", "--reason", "it was fine");
  assert.deepEqual(asks(), [{ rule: "temperance/too-many-lines", asked: 1, answered: 1, worthAsking: 0 }]);
  assert.match(r.aq("prudence", "status").out, /^ASK/);
});

test("a rule raised in several files needs --file", (t) => {
  const r = repo(t);
  start(r);
  r.write("src/b.js", "// eslint-disable-next-line\nexport const b = 1;\n"); r.write("src/c.js", "// eslint-disable-next-line\nexport const c = 1;\n");
  judgeAll(r); r.aq("prudence", "decide");
  const args = ["prudence", "answer", "fortitude/check-suppressed", "--worth-asking", "yes", "--reason", "x"];
  assert.match(r.aq(...args).out, /choose one[^]*src\/b\.js[^]*src\/c\.js/);
  assert.equal(r.aq(...args, "--file", "src/c.js").code, 0);
  assert.deepEqual(tally(r).questions, [{ rule: "fortitude/check-suppressed", asked: 2, answered: 1, worthAsking: 1 }]);
});

test("a question with no file can be answered beside one that has a file", (t) => {
  const r = repo(t, { config: { judges: [{ name: "extra", use: "x" }] } });
  start(r); judgeAll(r);
  const at = (uri?: string) => ({ ruleId: "r/x", level: "warning", message: { text: "?" }, ...(uri ? { locations: [{ physicalLocation: { artifactLocation: { uri } } }] } : {}) });
  r.write(".aquinas/run/x.sarif", { runs: [{ tool: { driver: { name: "x" } }, results: [at(), at("src/a.js")] }] });
  r.aq("judge", "extra", "--sarif", ".aquinas/run/x.sarif"); r.aq("prudence", "decide");
  const args = ["prudence", "answer", "r/x", "--worth-asking", "yes", "--reason", "x"];
  assert.match(r.aq(...args).out, /choose one: r\/x --file "", r\/x --file src\/a\.js/);
  assert.equal(r.aq(...args, "--file", "").code, 0);
  assert.equal(tally(r).questions[0].answered, 1);
});

test("ledgers from earlier versions still work", (t) => {
  const r = repo(t);
  r.write(".aquinas/run/ledger.jsonl", `${JSON.stringify({ run: "old", at: "2026-01-01T00:00:00Z", verdict: "ask", fingerprint: "f", reasons: [], rules: ["temperance/too-many-lines"] })}\n${JSON.stringify({ run: "old", event: "review", key: "abc 2026" })}\n`);
  const c = tally(r);
  assert.equal(c.reviews, 1); assert.equal(c.attacks.rounds, 0); assert.deepEqual(c.questions, []);
  start(r); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
});
