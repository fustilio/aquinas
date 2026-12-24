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
const other = (r: Repo, f = "else.txt", text = "something else\n") => { r.git("checkout", "-q", "-B", "other", "main"); r.write(f, text); commit(r, "other"); };
const start = (r: Repo) => assert.equal(r.aq("prudence", "start", "--spec", "spec.md").code, 0);
/** SHIP, with nothing committed yet and no aquinas command afterwards. */
function judged(t: Parameters<typeof repo>[0], branch = "work") {
  const r = repo(t); publish(r); r.label(); r.git("checkout", "-q", branch);
  start(r); good(r); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
  return r;
}
const HOWS = ["merge", "squash", "rebase", "ff"];
function merge(r: Repo, how: string, branch = "work") {
  r.git("checkout", "-q", "main"); if (how !== "ff") r.git("reset", "-q", "--hard", theirs(r, "theirs.txt"));
  // As GitHub does it: the messages of the branch go into the squashed commit.
  if (how === "squash") { const log = r.git("log", "--format=* %B", `main..${branch}`); r.git("merge", "-q", "--squash", branch); r.git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", `Squashed (#1)\n\n${log}\nCo-authored-by: a <a@a>`); }
  else if (how === "rebase") r.git("-c", "core.hooksPath=/dev/null", "cherry-pick", `main..${branch}`);
  else r.git("merge", "-q", "--no-edit", how === "ff" ? "--ff-only" : "--no-ff", branch);
  publish(r); r.git("branch", "-qD", branch);
}
/** A commit that arrived from elsewhere, so no hook here ever saw it. */
function theirs(r: Repo, f: string, text = "theirs\n") {
  const was = r.git("branch", "--show-current").trim();
  r.git("checkout", "-q", "main"); r.write(f, text); r.git("add", "-A");
  const c = r.git("commit-tree", r.git("write-tree").trim(), "-p", "main", "-m", "theirs").trim();
  r.git("reset", "-q", "--hard", "main"); r.git("checkout", "-q", was); return c;
}

test("commits made during a run are labelled, and no others", (t) => {
  const r = repo(t); r.label();
  const message = () => r.git("log", "-1", "--format=%B").trim();
  r.write("a.txt", "1\n"); commit(r, "before"); assert.equal(message(), "before");
  start(r); const id = JSON.parse(fs.readFileSync(path.join(r.dir, ".aquinas/run/state.json"), "utf8")).id;
  r.write("a.txt", "2\n"); commit(r, "during"); assert.equal(message(), `during\n\nAquinas-Run: ${id}`);
  commit(r, "body\n\n---\nmore\n\nSigned-off-by: t <t@t>", "--amend", "--allow-empty"); assert.match(message(), new RegExp(`more\n\nSigned-off-by: t <t@t>\nAquinas-Run: ${id}$`));
  r.git("commit", "-q", "--amend", "--no-edit"); assert.equal(message().split("Aquinas-Run").length, 2);
  r.git("merge", "-q", "--no-ff", "--no-edit", theirs(r, "b.txt")); assert.doesNotMatch(message(), /Aquinas-Run/);
  r.write(".aquinas/run/state.json", "damaged"); r.write("a.txt", "3\n"); commit(r, "still commits"); assert.equal(message(), "still commits");
  fs.rmSync(path.join(r.dir, ".aquinas/run"), { recursive: true }); r.write("a.txt", "4\n"); commit(r, "after"); assert.equal(message(), "after");
  start(r); r.write("a.txt", "5\n"); r.git("add", "-A");
  for (const extra of [[], ["-v"]]) {
    const x = spawnSync("git", ["commit", ...extra], { cwd: r.dir, encoding: "utf8", env: { ...process.env, GIT_EDITOR: "sed -i '/^[^#]/d;1{/^$/d}'" } });
    assert.notEqual(x.status, 0, "an emptied message still aborts"); assert.equal(message(), "after");
  }
  const own = repo(t); own.write(".git/hooks/commit-msg", "#!/bin/sh\nexit 0\n");
  const x = own.aq("gate", "--install"); assert.equal(x.code, 3); assert.match(x.out, /commit-msg hook already exists[^]*label "\$1" \|\| true/);
  assert.ok(fs.existsSync(path.join(own.dir, ".git/hooks/pre-push")));
  const push = path.join(own.dir, ".git/hooks/pre-push"), moved = fs.readFileSync(push, "utf8").replaceAll("/scripts/aquinas.ts", "/old/aquinas.ts");
  fs.writeFileSync(push, `${moved}npm run ours\n`); assert.match(own.aq("gate", "--install").out, /pre-push hook already exists/); assert.match(fs.readFileSync(push, "utf8"), /npm run ours/);
  fs.writeFileSync(push, moved); assert.doesNotMatch(own.aq("gate", "--install").out, /pre-push hook already exists/); assert.doesNotMatch(fs.readFileSync(push, "utf8"), /old/);
});

for (const how of HOWS) {
  test(`exactly the judged work counts as one reviewed merge (${how})`, (t) => {
    const r = judged(t); commit(r, "judged"); merge(r, how);
    r.aq("prudence", "counts"); r.aq("prudence", "end");
    other(r); r.git("checkout", "-q", "main"); r.git("merge", "-q", "--no-ff", "--no-edit", "other"); publish(r);
    start(r); r.write("src/more.js", "1\n"); r.aq("prudence", "review");
    assert.deepEqual(merges(r), [1, 0]);
    const late = judged(t); commit(late, "judged"); late.aq("prudence", "end"); start(late); late.aq("prudence", "status"); merge(late, how);
    assert.deepEqual(merges(late), [1, 0], "ended, and another run begun, before the merge");
  });
  test(`anything beyond the judged work makes the merge unreviewed (${how})`, (t) => {
    const all = judged(t); all.write("src/a.js", "rewritten\n"); commit(all, "all in one"); merge(all, how);
    assert.match(all.aq("prudence", "end").out, /merged with something/); assert.deepEqual(merges(all), [1, 1], "one commit");
    const after = judged(t); commit(after, "judged"); after.write("src/late.js", "1\n"); commit(after, "late"); merge(after, how);
    assert.deepEqual(merges(after), [1, 1], "separate commit");
    const moved = judged(t, "main"); moved.git("checkout", "-q", "-b", "new"); moved.write("src/a.js", "rewritten\n"); commit(moved, "x"); moved.git("branch", "-m", "newer"); merge(moved, how, "newer");
    assert.deepEqual(merges(moved), [1, 1], "branch made and renamed after the verdict");
  });
}

test("content, file names and branch names say nothing about whose work it is", (t) => {
  const r = judged(t); commit(r, "judged"); r.aq("prudence", "end");
  other(r, "src/a.js", "export const greet = (name) => `Hello, ${name}`;\nlater();\n"); r.git("checkout", "-q", "main"); r.git("merge", "-q", "--no-ff", "--no-edit", "other");
  r.git("merge", "-q", "--no-ff", "--no-edit", theirs(r, "src/b.js")); publish(r);
  assert.deepEqual(merges(r), [0, 0]); assert.equal(tally(r).runsWithNoMergeSeen, 1);
});

test("work already on the branch when it was judged needs no label", (t) => {
  for (const how of ["merge", "ff"]) {
    const r = repo(t); publish(r); good(r); commit(r, "made before the run");
    start(r); judgeAll(r); assert.match(r.aq("prudence", "decide").out, /^SHIP/); merge(r, how);
    assert.deepEqual(merges(r), [1, 0], how);
  }
  const r = repo(t); publish(r); r.label(); good(r); commit(r, "before"); start(r); r.write("src/more.js", "1\n"); judgeAll(r); r.aq("prudence", "decide"); commit(r, "during"); merge(r, "rebase");
  assert.deepEqual(merges(r), [1, 0], "half labelled, then rebased");
});

test("an unlabelled commit added to the pull request elsewhere makes the merge unreviewed", (t) => {
  const r = judged(t); commit(r, "judged"); r.write("src/web.js", "1\n"); r.git("add", "-A"); r.git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "edited on the web"); merge(r, "merge");
  assert.deepEqual(merges(r), [1, 1]);
});

test("the gate follows labels, whatever is checked out", (t) => {
  const r = judged(t);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "aq-remote-")); t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  r.git("init", "-q", "--bare", remote); r.git("remote", "add", "origin", remote); assert.equal(r.aq("gate", "--install").code, 0);
  const push = (b: string) => { const x = spawnSync("git", ["push", "-q", "-f", "origin", b], { cwd: r.dir, encoding: "utf8" }); return x.status === 0 ? "" : x.stdout + x.stderr; };
  commit(r, "judged"); r.git("checkout", "-q", "main"); assert.equal(push("work"), "");
  r.git("checkout", "-q", "work"); r.write("src/a.js", "rewritten\n"); commit(r, "judged", "--amend"); r.git("branch", "-m", "renamed");
  r.git("branch", "other", theirs(r, "src/a.js", "return null;\n"));
  // A copy of the base that only this clone has does not make the work published.
  r.git("push", "-q", "--no-verify", "origin", "main"); r.git("fetch", "-q"); r.git("branch", "keep", "main");
  r.git("checkout", "-q", "main"); r.git("merge", "-q", "--ff-only", "renamed"); assert.match(push("main"), /unjudged-commits/); r.git("reset", "-q", "--hard", "keep");
  for (const at of ["renamed", "main", "other"]) { r.git("checkout", "-q", at); assert.match(push("renamed"), /unjudged-commits/, at); assert.equal(push("other"), "", at); }
});

test("cherry-picks, reverts and subjects starting with # are labelled too", (t) => {
  const r = repo(t); r.label(); other(r, "p.txt"); start(r);
  const labels = () => r.git("log", "-1", "--format=%B").split("Aquinas-Run: ").length - 1;
  r.git("checkout", "-q", "work"); r.git("cherry-pick", "other"); assert.equal(labels(), 1, "cherry-pick");
  r.git("revert", "--no-edit", "HEAD"); assert.equal(labels(), 1, "revert");
  r.write("a.txt", "1\n"); commit(r, "#12 fix it"); assert.equal(labels(), 1, "subject");
  spawnSync("git", ["revert", "--edit", "HEAD~1"], { cwd: r.dir, env: { ...process.env, GIT_EDITOR: "sed -i 1s/^/edited/" } }); assert.match(r.git("log", "-1", "--format=%s"), /^edited/); assert.equal(labels(), 1, "edited revert");
  const mail = r.git("format-patch", "-1", "--stdout", theirs(r, "m.txt")); spawnSync("git", ["am", "-q"], { cwd: r.dir, input: mail }); assert.equal(r.git("log", "-1", "--format=%s").trim(), "theirs"); assert.equal(labels(), 1, "am");
  const last = r.git("rev-parse", "HEAD").trim(); r.aq("prudence", "end"); r.git("checkout", "-q", "other"); start(r); r.git("cherry-pick", last); assert.equal(labels(), 2, "work of an earlier run, picked again");
});

test("only an exact replay of the judged change counts as reviewed", (t) => {
  const f = (top: boolean) => `export function remove(user) {\n${top ? "  if (!user.admin) return;\n" : ""}  erase(user);\n}\nexport function read(user) {\n${top ? "" : "  if (!user.admin) return;\n"}  show(user);\n}\n`;
  const late = (first: string | Buffer, then: string | Buffer) => {
    const r = repo(t); publish(r); r.label(); r.git("checkout", "-q", "work"); start(r); good(r);
    const put = (x: string | Buffer) => fs.writeFileSync(path.join(r.dir, "src/g.js"), x);
    put(first); judgeAll(r); r.aq("prudence", "decide"); commit(r, "judged"); put(then); commit(r, "late"); merge(r, "squash");
    return merges(r);
  };
  assert.deepEqual(late(f(true), f(false)), [1, 1], "moved line");
  assert.deepEqual(late(Buffer.from([0x61, 0xe9, 10]), Buffer.from([0x61, 0xe8, 10])), [1, 1], "not UTF-8");
});

test("each run counts once, on its own verdicts", (t) => {
  for (const between of [true, false]) {
    const r = judged(t); commit(r, "one"); r.aq("prudence", "end");
    r.git("checkout", "-q", "-b", "two", "main"); start(r); r.write("src/two.js", "export const two = 2;\n");
    judgeAll(r, { requirements: ["R1", "R2"].map((id) => ({ id, status: "met", evidence: [{ file: "src/two.js", quote: "export const two = 2;" }] })) });
    assert.match(r.aq("prudence", "decide").out, /^SHIP/); commit(r, "two"); r.aq("prudence", "end");
    merge(r, "squash"); if (between) assert.deepEqual(merges(r), [1, 0]);
    merge(r, "squash", "two"); assert.deepEqual(merges(r), [2, 0]);
  }
  const again = judged(t); commit(again, "one"); again.git("checkout", "-q", "main"); again.git("merge", "-q", "--no-ff", "--no-edit", "work"); publish(again);
  again.git("checkout", "-q", "work"); again.write("src/more.js", "1\n"); judgeAll(again); again.aq("prudence", "decide"); assert.deepEqual(merges(again), [1, 0], "a follow-up was judged");
});

test("late work is found through an octopus merge, an updated branch and an integration branch", (t) => {
  const late = (r: Repo) => { r.write("src/late.js", "1\n"); commit(r, "late"); };
  const o = judged(t); commit(o, "judged"); late(o); o.git("branch", "side", theirs(o, "s.txt"));
  o.git("checkout", "-q", "main"); o.git("reset", "-q", "--hard", theirs(o, "m.txt")); o.git("merge", "-q", "--no-edit", "side", "work"); publish(o); assert.deepEqual(merges(o), [1, 1], "octopus");
  const u = judged(t); commit(u, "judged"); u.git("merge", "-q", "--no-edit", theirs(u, "m.txt")); late(u); merge(u, "ff"); assert.deepEqual(merges(u), [1, 1], "updated, then fast-forwarded");
  const d = judged(t); commit(d, "judged"); d.git("checkout", "-q", "-b", "hot", "main"); late(d); d.git("checkout", "-q", "-b", "develop", "main");
  for (const b of ["hot", "work"]) d.git("merge", "-q", "--no-ff", "--no-edit", b); merge(d, "merge", "develop"); assert.deepEqual(merges(d), [1, 1], "integration branch");
});

test("a reviewed merge stays reviewed after accept-spec, gc and with signatures shown", (t) => {
  const r = judged(t); commit(r, "judged"); merge(r, "squash");
  r.git("config", "log.showSignature", "true"); r.git("reflog", "expire", "--expire=now", "--all"); r.git("gc", "-q", "--prune=now");
  assert.deepEqual(merges(r), [1, 0]);
  r.write("spec.md", "- R1: other yes\n"); assert.equal(r.aq("prudence", "accept-spec", "--reason", "agreed").code, 0); assert.deepEqual(merges(r), [1, 0]);
});

test("a run on a parent branch is still seen once that branch is merged and deleted", (t) => {
  const r = repo(t); publish(r); r.label(); r.git("checkout", "-q", "-b", "parent", "main"); r.write("p.txt", "1\n"); commit(r, "parent");
  r.git("checkout", "-q", "-b", "child"); assert.equal(r.aq("prudence", "start", "--spec", "spec.md", "--base", "parent").code, 0); good(r); judgeAll(r); assert.match(r.aq("prudence", "decide").out, /^SHIP/); commit(r, "judged");
  merge(r, "squash", "parent"); merge(r, "merge", "child"); assert.deepEqual(merges(r), [1, 0]);
});

test("a branch merged into the run's work after the verdict makes it unreviewed, and an update from the base does not", (t) => {
  for (const how of ["merge", "ff"]) for (const update of [false, true]) {
    const r = judged(t); commit(r, "judged"); const c = theirs(r, "feature.txt");
    if (update) publish(r, c);
    r.git("merge", "-q", "--no-ff", "--no-edit", c);
    if (update) r.git("branch", "-qf", "main", c);
    r.git("checkout", "-q", "main"); r.git("merge", "-q", "--no-edit", how === "ff" ? "--ff-only" : "--no-ff", "work"); publish(r);
    assert.deepEqual(merges(r), [1, update ? 0 : 1], `${how}, ${update ? "update" : "feature"}`);
  }
});

test("a run stays as it was when others revert, continue or restart after it", (t) => {
  const undone = judged(t); commit(undone, "judged"); undone.write("src/late.js", "1\n"); commit(undone, "late"); merge(undone, "merge");
  undone.git("rm", "-q", "src/late.js"); undone.git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "undo"); publish(undone);
  assert.deepEqual(merges(undone), [1, 1], "late work landed, then someone took it out");
  const on = judged(t); commit(on, "judged"); on.git("branch", "copy"); merge(on, "squash", "copy"); assert.deepEqual(merges(on), [1, 0]);
  on.aq("prudence", "end"); on.git("checkout", "-q", "work"); start(on); on.write("src/late.js", "1\n"); commit(on, "never judged");
  const log = on.git("log", "--format=%B", "main..work"); on.git("checkout", "-q", "main"); on.git("merge", "-q", "--squash", "work"); on.git("-c", "core.hooksPath=/dev/null", "commit", "-qm", `S\n\n${log}`); publish(on);
  assert.deepEqual(merges(on), [2, 1], "the next run on the branch landed unjudged work");
  const again = judged(t); commit(again, "judged"); again.git("checkout", "-q", "-b", "two", "main"); start(again); again.write("src/two.js", "1\n"); commit(again, "never judged");
  merge(again, "merge"); assert.deepEqual(merges(again), [1, 0], "not ended"); merge(again, "merge", "two"); assert.deepEqual(merges(again), [2, 1]);
});

test("commits that were on the branch when it was judged count as judged", (t) => {
  const r = repo(t); publish(r); r.label(); r.git("checkout", "-q", "work"); start(r); good(r); commit(r, "first");
  r.write("src/b.js", "1\n"); r.git("add", "-A"); r.git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "suggestion"); r.write("src/c.js", "1\n"); commit(r, "third");
  judgeAll(r); assert.match(r.aq("prudence", "decide").out, /^SHIP/); merge(r, "rebase"); assert.deepEqual(merges(r), [1, 0]);
});
