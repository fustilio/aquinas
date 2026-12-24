import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { good, judgeAll, repo, tally, type Repo } from "./repo.ts";

const commit = (r: Repo, m: string, ...a: string[]) => { r.git("add", "-A"); r.git("commit", "-qm", m, ...a); };
const publish = (r: Repo, ref = "main") => r.git("update-ref", "refs/remotes/origin/main", ref);
const merges = (r: Repo) => { const c = tally(r); return [c.merges, c.unreviewedMerges]; };
/** SHIP, with nothing committed yet and no aquinas command afterwards. */
function judged(t: Parameters<typeof repo>[0]) {
  const r = repo(t); publish(r);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
  return r;
}
function merge(r: Repo, how: string) {
  r.git("checkout", "-q", "main"); if (how !== "ff") { r.write("theirs.txt", "1\n"); commit(r, "someone else"); }
  if (how === "squash") { r.git("merge", "-q", "--squash", "work"); r.git("commit", "-qm", "squashed"); }
  else r.git("merge", "-q", "--no-edit", how === "ff" ? "--ff-only" : "--no-ff", "work");
  publish(r); r.git("branch", "-qD", "work");
}

for (const how of ["merge", "squash", "ff"]) {
  test(`judged work and a late fix in one commit count as an unreviewed merge (${how})`, (t) => {
    const r = judged(t); r.write("src/a.js", "export const greet = (name) => `Hi, ${name}`;\n"); commit(r, "all in one"); merge(r, how);
    assert.match(r.aq("prudence", "end").out, /merged with 1 commit/);
    assert.deepEqual(merges(r), [1, 1]);
  });
  test(`exactly the judged work counts as a reviewed merge, once (${how})`, (t) => {
    const r = judged(t); commit(r, "judged"); merge(r, how);
    r.aq("prudence", "counts"); r.aq("prudence", "end");
    r.write("src/a.js", "export const greet = () => 1;\n"); commit(r, "later work"); publish(r);
    r.aq("prudence", "counts"); r.aq("prudence", "start", "--spec", "spec.md"); r.write("src/more.js", "1\n"); r.aq("prudence", "review");
    assert.deepEqual(merges(r), [1, 0]);
  });
}

test("other people's commits and unrelated branches are not this run's merge", (t) => {
  const r = judged(t); commit(r, "judged");
  r.git("checkout", "-q", "-b", "other", "main"); r.write("else.txt", "1\n"); commit(r, "unrelated"); publish(r, "other");
  r.aq("prudence", "end");
  assert.deepEqual(merges(r), [0, 0]);
});

test("a fix amended into the judged commit is refused from any branch, and unrelated branches pass", (t) => {
  const r = judged(t);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "aq-remote-")); t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  r.git("init", "-q", "--bare", remote); r.git("remote", "add", "origin", remote); assert.equal(r.aq("gate", "--install").code, 0);
  commit(r, "judged"); r.write("src/a.js", "late\n"); commit(r, "judged", "--amend");
  r.git("checkout", "-q", "-b", "other", "main"); r.write("else.txt", "1\n"); commit(r, "unrelated"); r.git("checkout", "-q", "main");
  const push = (b: string) => spawnSync("git", ["push", "-q", "origin", b], { cwd: r.dir, encoding: "utf8" });
  const x = push("work"); assert.notEqual(x.status, 0); assert.match(x.stdout + x.stderr, /unjudged-commits/);
  const y = push("other"); assert.equal(y.status, 0, y.stdout + y.stderr);
});

/** A commit that arrived from elsewhere, so Git's log of this checkout does not show it being made here. */
function theirs(r: Repo, f: string) {
  r.git("checkout", "-q", "main"); r.write(f, "theirs\n"); r.git("add", "-A");
  const c = r.git("commit-tree", r.git("write-tree").trim(), "-p", "main", "-m", "theirs").trim();
  r.git("reset", "-q", "--hard", "main"); return c;
}
function unrelated(r: Repo, f = "else.txt") {
  r.git("checkout", "-q", "-B", "other", "main"); r.write(f, "something quite different\n"); commit(r, "unrelated");
  r.git("checkout", "-q", "main"); r.git("merge", "-q", "--no-ff", "--no-edit", "other"); publish(r);
}

test("only work that carries the judged change is this run's merge, even in the same files", (t) => {
  const same = judged(t); commit(same, "judged"); unrelated(same, "src/a.js"); assert.deepEqual(merges(same), [0, 0], "same file");
  const later = judged(t); commit(later, "judged"); const c = theirs(later, "src/a.js"); later.git("reset", "-q", "--hard", c); publish(later);
  unrelated(later); assert.deepEqual(merges(later), [0, 0], "cut from someone else's change");
  const colleague = judged(t); commit(colleague, "judged"); const d = theirs(colleague, "src/a.js"); colleague.git("merge", "-q", "--no-ff", "--no-edit", d); publish(colleague);
  assert.deepEqual(merges(colleague), [0, 0], "colleague's branch merged here");
  const early = repo(t); publish(early); early.aq("prudence", "start", "--spec", "spec.md"); unrelated(early); assert.deepEqual(merges(early), [0, 0], "before any verdict");
});

for (const how of ["merge", "squash", "ff"]) {
  test(`unrelated work merged after the judged work is not a second merge (${how})`, (t) => {
    for (const counted of [false, true]) {
      const r = judged(t); commit(r, "judged"); merge(r, how); if (counted) assert.deepEqual(merges(r), [1, 0]);
      unrelated(r); r.aq("prudence", "status"); assert.deepEqual(merges(r), [1, 0], `counted first: ${counted}`);
    }
  });
}

test("a separate late commit still counts when its branch is gone", (t) => {
  for (const how of ["merge", "squash", "ff"]) {
    const r = judged(t); commit(r, "judged"); r.write("src/late.js", "1\n"); commit(r, "late"); merge(r, how);
    assert.deepEqual(merges(r), [1, 1], how);
  }
});
