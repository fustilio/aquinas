import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { good, judgeAll, R2, repo, REPORT, shipped, SPEC, tally, type Repo } from "./repo.ts";

const copy = (r: Repo, judge: string, f = "") => path.join(".aquinas/run/trees", judge, f);
test("judges work on pinned copies, which later edits to the checkout cannot reach", (t) => {
  const r = repo(t, { config: { setup: "echo ready > .aquinas/run/ready", checks: [{ name: "pinned", run: "grep -q greet src/a.js && test -f .aquinas/run/ready" }] } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.write("src/new.js", "1\n");
  assert.match(r.aq("justice", "--report", "x").out, /no review is open/);
  const { base, judges } = JSON.parse(r.aq("prudence", "review", "--json").out);
  assert.equal(judges.justice.folder, path.join(r.dir, copy(r, "justice")));
  assert.match(r.git("-C", copy(r, "justice"), "diff", "--stat", base, "HEAD"), /src\/a\.js[^]*src\/new\.js/);
  r.write("src/a.js", "half an edit\n");
  r.write(".aquinas/run/j.json", REPORT); r.write(".aquinas/run/f.json", { findings: [{ title: "reads the pin", run: "grep greet src/a.js; exit 1", output: "greet" }] });
  assert.equal(r.aq("justice", "--report", ".aquinas/run/j.json").code, 0);
  assert.match(r.aq("fortitude", "--attack", ".aquinas/run/f.json").out, /1 check\(s\) run, 1 finding[^]*reproduced/);
  r.aq("temperance");
  assert.match(r.aq("prudence", "decide").out, /^HOLD[^]*justice judged an older/);
  const c = tally(r);
  assert.equal(c.interferenceInCheckout, 2); assert.equal(c.interferenceInCopy, 0); assert.equal(c.reviews, 1);
});

test("a result from a copy that was altered is refused and counted once", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write(".aquinas/run/j.json", REPORT);
  const judge = () => r.aq("justice", "--report", ".aquinas/run/j.json");
  r.write(copy(r, "justice", ".aquinas/run/scratch.txt"), "a judge's own notes\n");
  assert.equal(judge().code, 0);
  r.write(copy(r, "justice", "src/a.js"), "tampered\n");
  for (const _ of [1, 2]) { const x = judge(); assert.equal(x.code, 3); assert.match(x.out, /has changed \(src\/a\.js\)/); }
  good({ ...r, write: (f: string, s: string | object) => r.write(copy(r, "justice", f), s) });
  r.write(copy(r, "justice", ".aquinas/run/spec.md"), "- R1: anything\n");
  assert.match(judge().out, /locked spec/);
  assert.equal(tally(r).interference, 1);
});

test("commands that a judge asks to rerun leave its copy clean", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write(".aquinas/run/j.json", { requirements: [{ id: "R1", status: "met", evidence: [{ run: "echo x > left.txt; echo done", output: "done" }] }, R2] });
  for (const _ of [1, 2]) assert.equal(r.aq("justice", "--report", ".aquinas/run/j.json").code, 0);
  assert.equal(tally(r).interference, 0);
});

test("accepting a changed spec resets the rounds and discards every result", (t) => {
  const r = repo(t, { config: { limits: { rounds: 1 } } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r);
  judgeAll(r, { requirements: [{ id: "R1", status: "unmet" }, R2] });
  assert.match(r.aq("prudence", "decide").out, /^ASK[^]*round 1 of 1/);
  assert.equal(r.aq("prudence", "accept-spec", "--reason", "x").code, 3);
  r.write("spec.md", SPEC.replace("with the name", "of some kind"));
  r.aq("prudence", "status"); r.aq("prudence", "status");
  assert.equal(r.aq("prudence", "accept-spec").code, 3);
  assert.equal(r.aq("prudence", "accept-spec", "--reason", "the user said any greeting will do").code, 0);
  assert.match(r.aq("prudence", "status").out, /^HOLD .*round 0 of 1[^]*temperance has not run[^]*justice has not run/);
  judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
  assert.equal(tally(r).specEditsAfterReview, 1);
  assert.match(r.aq("justice", "--spec", "easy.md", "--report", ".aquinas/run/j.json").out, /judged against spec\.md/);
});

test("Claude Code asks the user before a locked spec is edited or accepted", (t) => {
  const r = repo(t);
  const edit = () => r.hook("edit", { tool_input: { file_path: path.join(r.dir, "spec.md") } });
  const bash = (command: string) => r.hook("bash", { tool_input: { command } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r);
  assert.equal(edit(), "");
  r.aq("prudence", "review");
  assert.match(edit(), /"permissionDecision":"ask"[^]*locked/);
  assert.match(bash("node aquinas.ts prudence accept-spec --reason ok"), /"permissionDecision":"ask"/);
  assert.equal(bash("ls"), "");
});

test("a commit after the verdict cancels SHIP, and committing what was judged does not", (t) => {
  const r = shipped(t);
  assert.match(r.aq("prudence", "status").out, /^SHIP/);
  assert.equal(r.aq("gate").code, 0); assert.equal(r.hook("stop", {}), "");
  r.write("src/late.js", "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "one last fix");
  assert.match(r.aq("prudence", "status").out, /^HOLD[^]*SHIP is cancelled/);
  const x = r.aq("gate");
  assert.equal(x.code, 1); assert.match(x.out, /prudence\/unjudged-commits/);
  assert.match(r.hook("stop", {}), /no longer stands/);
  judgeAll(r); assert.match(r.aq("prudence", "decide").out, /^SHIP/);
  assert.equal(r.aq("gate").code, 0);
  r.write("src/later.js", "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "other work"); r.aq("prudence", "end");
  assert.equal(r.aq("gate").code, 0);
});

test("a commit after a HOLD only warns, because fixing is expected", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r, { requirements: [{ id: "R1", status: "unmet" }, R2] });
  assert.match(r.aq("prudence", "decide").out, /^HOLD/);
  r.write("src/fix.js", "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "fix");
  const x = r.aq("gate");
  assert.equal(x.code, 0); assert.match(x.out, /ASK[^]*unjudged-commits/);
});

test("merges are counted with the commits no verdict covered, however they were merged", (t) => {
  const land = (how: "merge" | "squash" | "rebase", late: boolean) => {
    const r = shipped(t);
    if (late) { r.write("src/late.js", "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "late"); }
    r.aq("prudence", "status");
    r.git("checkout", "-q", "main"); r.write("other.txt", "1\n"); r.git("add", "-A"); r.git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "someone else");
    if (how === "merge") r.git("merge", "-q", "--no-edit", "work");
    else if (how === "squash") { r.git("merge", "-q", "--squash", "work"); r.git("commit", "-qm", "squashed"); }
    else r.git("cherry-pick", "main..work");
    assert.equal(tally(r).merges, 0, how);
    r.git("update-ref", "refs/remotes/origin/main", "main"); r.git("branch", "-qD", "work");
    const out = r.aq("prudence", "end").out;
    if (late) assert.match(out, /1 run\(s\) merged with something/); else assert.doesNotMatch(out, /Warning/);
    const c = tally(r);
    assert.deepEqual([c.merges, c.unreviewedMerges], [1, late ? 1 : 0], how);
  };
  land("merge", false); land("merge", true); land("squash", true); land("squash", false); land("rebase", true);
});
