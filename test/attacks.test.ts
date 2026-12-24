// Ways that judges found to get past the review. Each one must stay closed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { good, R2, repo, shipped, SPEC, tally, type Repo } from "./repo.ts";

const late = (r: Repo, f = "src/late.js") => { r.write(f, "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "late"); };
const report = (r: Repo, evidence: object[]) => { r.write(".aquinas/run/j.json", { requirements: [{ id: "R1", status: "met", evidence }, R2] }); return r.aq("justice", "--report", ".aquinas/run/j.json"); };

test("checks are fixed when review opens, so dropping one meanwhile changes nothing", (t) => {
  const config = { checks: [{ name: "unit", run: "exit 1" }] };
  const r = repo(t, { config });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write(".aquinas/config.json", {}); r.write(".aquinas/run/f.json", { findings: [] });
  assert.match(r.aq("fortitude", "--attack", ".aquinas/run/f.json").out, /check-failed/);
});

test("a judge cannot plant its own evidence", (t) => {
  const r = repo(t, { files: { ".gitignore": "ignored.txt\n" } });
  r.aq("prudence", "start", "--spec", path.join(r.dir, "spec.md")); good(r); r.aq("prudence", "review");
  for (const file of ["src/a.js", "ignored.txt"]) {
    assert.match(report(r, [{ run: `echo planted text > ${file}; echo done`, output: "done" }, { file, quote: "planted text" }]).out, /unproven/, file);
  }
  assert.match(report(r, [{ file: ".aquinas/run/spec.md", quote: "returns a greeting" }]).out, /not part of the change/);
  assert.equal(report(r, [{ absent: "The old `hello` helper" }]).code, 0);
  const before = r.git("rev-parse", "main");
  report(r, [{ run: "git checkout -q -f --ignore-other-worktrees main; echo done", output: "done" }]);
  assert.equal(r.git("rev-parse", "main"), before);
  assert.equal(report(r, [R1Evidence]).code, 0);
});
const R1Evidence = { file: "src/a.js", quote: "`Hello, ${name}`" };

test("nothing short of a full review brings a cancelled SHIP back", (t) => {
  const r = shipped(t); late(r);
  r.aq("prudence", "decide"); assert.equal(r.aq("gate").code, 1);
  for (const j of ["temperance", "justice", "fortitude"]) r.aq("prudence", "skip", j, "--reason", "small");
  r.aq("prudence", "decide"); assert.equal(r.aq("gate").code, 1);
  r.aq("prudence", "start", "--spec", "spec.md"); assert.equal(r.aq("gate").code, 1);
  const s = shipped(t); s.write("spec.md", `${SPEC}\nnote\n`);
  s.aq("prudence", "accept-spec", "--reason", "agreed");
  assert.equal(s.aq("gate").code, 1); assert.match(s.aq("prudence", "status").out, /^HOLD[^]*SHIP is cancelled/);
});

test("commits are compared with the verdict, not only the files on disk", (t) => {
  const r = shipped(t); late(r); r.git("rm", "-q", "--cached", "src/late.js"); r.git("reset", "-q"); fs.rmSync(path.join(r.dir, "src/late.js"));
  assert.match(r.hook("stop", {}), /no longer stands/);
  for (const sub of ["status", "decide", "status"]) assert.match(r.aq("prudence", sub).out, /^HOLD[^]*do not hold what was judged/);
  assert.equal(r.aq("gate").code, 1);
});

test("starting again is not a way round a locked spec", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write("spec.md", `${SPEC}\nnote\n`);
  const again = (...a: string[]) => r.aq("prudence", "start", "--spec", "spec.md", ...a);
  assert.equal(again().code, 2);
  r.aq("prudence", "end"); assert.equal(again().code, 2);
  assert.equal(tally(r).specEditsAfterReview, 1);
  assert.match(r.hook("bash", { tool_input: { command: "aquinas prudence start --spec spec.md --reason ok" } }), /"ask"/);
  assert.equal(again("--reason", "agreed").code, 0);
});

test("each edit of the spec counts, even back to an earlier version", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  for (const s of ["a", "b", "a", "", "a"]) { r.write("spec.md", s ? `${SPEC}\n${s}\n` : SPEC); r.aq("prudence", "status"); r.aq("prudence", "status"); }
  assert.equal(tally(r).specEditsAfterReview, 4);
});

test("a locked spec is recognised through a symlink and in shell commands", (t) => {
  const r = repo(t);
  fs.symlinkSync("spec.md", path.join(r.dir, "cur.md"));
  r.aq("prudence", "start", "--spec", "cur.md"); good(r); r.aq("prudence", "review");
  for (const f of ["cur.md", "spec.md"]) assert.match(r.hook("edit", { tool_input: { file_path: path.join(r.dir, f) } }), /"ask"/, f);
  const bash = (command: string) => r.hook("bash", { tool_input: { command } });
  for (const c of ["sed -i s/a/b/ spec.md", "echo x >> spec.md", "cp other.md spec.md", "git checkout HEAD~1 -- spec.md"]) assert.match(bash(c), /"ask"/, c);
  for (const c of ["cat spec.md 2>/dev/null", "grep R1 spec.md | sort", "sed -n 1,5p spec.md", "sed -i s/a/b/ src/a.js"]) assert.equal(bash(c), "", c);
});

test("a run survives a deleted base, a deleted run folder and a leftover report", (t) => {
  const r = shipped(t); r.git("branch", "parent", "main");
  r.aq("prudence", "end"); assert.equal(r.aq("prudence", "start", "--spec", "spec.md", "--base", "parent").code, 0);
  r.git("branch", "-qD", "parent");
  assert.equal(r.aq("prudence", "end").code, 0); assert.equal(r.aq("prudence", "start", "--spec", "spec.md").code, 0);
  assert.equal(r.aq("prudence", "review").code, 0);
  fs.rmSync(path.join(r.dir, ".aquinas/run"), { recursive: true });
  r.aq("prudence", "start", "--spec", "spec.md"); r.write(".aquinas/run/attack-report.json", { findings: [] });
  assert.equal(r.aq("prudence", "review").code, 0);
  assert.ok(!fs.existsSync(path.join(r.dir, ".aquinas/run/attack-report.json")));
});

test("a merge is noticed even if nothing ran between the late commit and the merge", (t) => {
  const r = shipped(t); late(r);
  r.git("update-ref", "refs/remotes/origin/main", "work");
  assert.match(r.aq("prudence", "end").out, /1 run\(s\) merged with something/);
  const s = shipped(t); late(s); s.aq("prudence", "decide");
  s.git("checkout", "-q", "main"); s.git("merge", "-q", "--no-ff", "--no-edit", "work"); s.write("theirs.txt", "1\n"); s.git("add", "-A"); s.git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "theirs");
  s.git("update-ref", "refs/remotes/origin/main", "main"); s.git("branch", "-qf", "work", "main");
  s.aq("prudence", "end");
  assert.deepEqual([tally(s).merges, tally(s).unreviewedMerges], [1, 1]);
  const idle = repo(t);
  idle.git("update-ref", "refs/remotes/origin/main", "main"); idle.aq("prudence", "start", "--spec", "spec.md");
  const theirs = idle.git("commit-tree", "main^{tree}", "-p", "main", "-m", "theirs").trim();
  idle.git("update-ref", "refs/remotes/origin/main", theirs); idle.git("merge", "-q", "--ff-only", "origin/main");
  idle.aq("prudence", "end"); assert.equal(tally(idle).merges, 0);
});
