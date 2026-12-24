// More ways that judges found to get past the review, from the second round.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { good, R2, repo, shipped, SPEC, tally, type Repo } from "./repo.ts";

const late = (r: Repo, f = "src/late.js") => { r.write(f, "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "late"); };
const ask = /"permissionDecision":"ask"/;

test("a locked spec cannot be swapped for another file by starting again", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write("easy.md", "- R1: `greet` exists somewhere.\n");
  assert.equal(r.aq("prudence", "start", "--spec", "easy.md").code, 2);
  fs.rmSync(path.join(r.dir, "spec.md")); r.aq("prudence", "end");
  assert.equal(r.aq("prudence", "start", "--spec", "easy.md").code, 2);
  assert.equal(r.aq("prudence", "start", "--spec", "easy.md", "--reason", "agreed").code, 0);
});

test("a copy that lost or redirected its .git never leads Git into the author's checkout", (t) => {
  for (const wreck of ["rm .git", "echo 'gitdir: ../../../../.git' > .git"]) {
    const r = repo(t);
    r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review"); r.write("src/a.js", "unsaved work\n");
    r.write(".aquinas/run/j.json", { requirements: [{ id: "R1", status: "met", evidence: [{ run: `${wreck}; echo done`, output: "done" }] }, R2] });
    const x = r.aq("justice", "--report", ".aquinas/run/j.json");
    assert.equal(x.code, 3); assert.match(x.out, /no longer a Git worktree/);
    assert.equal(fs.readFileSync(path.join(r.dir, "src/a.js"), "utf8"), "unsaved work\n");
    assert.equal(r.git("branch", "--show-current").trim(), "work");
  }
});

test("checks run where nothing a judge left behind can reach them", (t) => {
  const r = repo(t, { config: { checks: [{ name: "unit", run: "test -f ok.tmp" }] }, files: { ".gitignore": "*.tmp\n" } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write(".aquinas/run/trees/fortitude/ok.tmp", "");
  r.write(".aquinas/run/f.json", { findings: [{ title: "x", run: "touch ok.tmp", output: "x" }] });
  assert.match(r.aq("fortitude", "--attack", ".aquinas/run/f.json").out, /check-failed/);
});

test("workspace packages resolve to the pinned copy, not the author's checkout", (t) => {
  const r = repo(t, { config: { checks: [{ name: "unit", run: "node test.cjs" }] }, files: { ".gitignore": "node_modules\n", "packages/lib/i.js": "module.exports = 1\n", "packages/lib/package.json": '{"main":"i.js"}', "test.cjs": "if (require('@acme/lib') !== 2) throw Error('author file')\n" } });
  fs.mkdirSync(path.join(r.dir, "node_modules/@acme"), { recursive: true }); fs.symlinkSync("../../packages/lib", path.join(r.dir, "node_modules/@acme/lib"));
  r.aq("prudence", "start", "--spec", "spec.md"); r.write("packages/lib/i.js", "module.exports = 2\n"); r.aq("prudence", "review");
  r.write("packages/lib/i.js", "module.exports = 3\n"); r.write(".aquinas/run/f.json", { findings: [] });
  assert.match(r.aq("fortitude", "--attack", ".aquinas/run/f.json").out, /1 check\(s\) run, 0 finding/);
});

test("the gate judges what is pushed, whatever is checked out or already merged", (t) => {
  const r = shipped(t);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "aq-remote-")); t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  r.git("init", "-q", "--bare", remote); r.git("remote", "add", "origin", remote); r.git("push", "-q", "origin", "main");
  assert.equal(r.aq("gate", "--install").code, 0);
  const push = (ref: string) => spawnSync("git", ["push", "-q", "origin", ref], { cwd: r.dir, encoding: "utf8" });
  assert.equal(push("work").status, 0);
  r.git("push", "-q", "--no-verify", "origin", "work:main"); r.git("fetch", "-q");
  late(r);
  assert.equal(r.aq("gate").code, 1);
  r.git("checkout", "-q", "-b", "other", "main"); r.write("else.txt", "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "unrelated");
  const x = push("work"); assert.notEqual(x.status, 0); assert.match(x.stdout + x.stderr, /unjudged-commits/);
  assert.equal(push(":work").status, 0);
});

test("the hooks find the repository from the file or command, not the session's folder", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  const spec = path.join(r.dir, "spec.md"), inCopy = path.join(r.dir, ".aquinas/run/trees/justice");
  for (const cwd of [path.dirname(r.dir), inCopy, r.dir]) {
    assert.match(r.hook("edit", { cwd, tool_input: { file_path: spec } }), ask, cwd);
    for (const command of [`cd '${r.dir}' && node aquinas.ts prudence accept-spec --reason ok`, `sed --in-place s/a/b/ '${spec}'`, `echo x >| "${spec}"`, `curl -o "${spec}" x`, `cd "${r.dir}" && install x spec.md`]) assert.match(r.hook("bash", { cwd, tool_input: { command } }), ask, command);
  }
  assert.equal(r.hook("edit", { cwd: inCopy, tool_input: { file_path: path.join(inCopy, "spec.md") } }), "");
});

test("one fast-forward merge is counted once, however far the base moves on", (t) => {
  const r = shipped(t);
  r.git("update-ref", "refs/remotes/origin/main", "work"); r.aq("prudence", "end");
  late(r, "theirs.txt"); r.git("update-ref", "refs/remotes/origin/main", "work");
  r.write("spec.md", SPEC); r.aq("prudence", "counts"); r.aq("prudence", "start", "--spec", "spec.md");
  assert.deepEqual([tally(r).merges, tally(r).unreviewedMerges], [1, 0]);
});

test("the gate still judges when another hook has read the list of pushed refs", (t) => {
  const r = shipped(t); late(r);
  const x = spawnSync("sh", ["-c", `cat >/dev/null; '${process.execPath}' '${path.resolve("scripts/aquinas.ts")}' gate --pushed`], { cwd: r.dir, encoding: "utf8", input: "refs/heads/work 1 refs/heads/work 0\n" });
  assert.equal(x.status, 1); assert.match(x.stdout, /unjudged-commits/);
});

test("a file added to the index of a copy is still not evidence", (t) => {
  const r = repo(t, { files: { ".gitignore": "*.tmp\n" } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write(".aquinas/run/trees/justice/proof.tmp", "planted text\n"); r.git("-C", ".aquinas/run/trees/justice", "add", "-f", "proof.tmp");
  r.write(".aquinas/run/j.json", { requirements: [{ id: "R1", status: "met", evidence: [{ file: "proof.tmp", quote: "planted text" }] }, R2] });
  assert.match(r.aq("justice", "--report", ".aquinas/run/j.json").out, /not part of the change/);
});

test("a squash merge is not counted again by the next run on the same branch", (t) => {
  const r = shipped(t); r.aq("prudence", "status");
  r.git("checkout", "-q", "main"); r.git("merge", "-q", "--squash", "work"); r.git("commit", "-qm", "squashed"); r.git("update-ref", "refs/remotes/origin/main", "main"); r.git("checkout", "-q", "work");
  r.aq("prudence", "end"); r.aq("prudence", "start", "--spec", "spec.md"); r.write("src/next.js", "1\n"); r.aq("prudence", "review");
  assert.deepEqual([tally(r).merges, tally(r).unreviewedMerges], [1, 0]);
});

test("a copy that lost its .git or was deleted counts as interference", (t) => {
  for (const f of [".git", ""]) {
    const r = repo(t);
    r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
    fs.rmSync(path.join(r.dir, ".aquinas/run/trees/justice", f), { recursive: true });
    r.write(".aquinas/run/j.json", { requirements: [] });
    assert.equal(r.aq("justice", "--report", ".aquinas/run/j.json").code, 3); assert.equal(tally(r).interferenceInCopy, 1);
  }
});

test("a locked spec outside the repository still asks", (t) => {
  const r = repo(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aq-spec-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const spec = path.join(dir, "spec.md"); fs.writeFileSync(spec, SPEC);
  r.aq("prudence", "start", "--spec", spec); good(r); r.aq("prudence", "review");
  assert.match(r.hook("edit", { tool_input: { file_path: spec } }), ask);
});

test("a rerun command that wrecks its copy counts as interference too", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.aq("prudence", "review");
  r.write(".aquinas/run/j.json", { requirements: [{ id: "R1", status: "met", evidence: [{ run: "rm .git; echo done", output: "done" }] }, R2] });
  assert.equal(r.aq("justice", "--report", ".aquinas/run/j.json").code, 3); assert.equal(tally(r).interferenceInCopy, 1);
});
