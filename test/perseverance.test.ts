import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { good, repo, REPORT, tally, type Repo } from "./repo.ts";

const BAD = "export const greet = (name) => `Hello, ${name}`;\nexport const size = 3;\n";
const REPROS = ".aquinas/run/repros", KEPT = ".aquinas/kept";
const SCRIPT = 'import { size } from "../../../src/a.js";\nimport { want } from "./helper.mjs";\nif (size === 3) { console.log("size is 3"); process.exit(1); }\nconsole.log(`held: size is not ${want}`);\n';
const FILES = { "size.mjs": SCRIPT, "helper.mjs": "export const want = 3;\n", "other.mjs": "1\n" };
const BREAK = { title: "Size is wrong", run: `node ${REPROS}/size.mjs`, output: "size is 3" };
const at = (r: Repo, dir: string) => (fs.existsSync(path.join(r.dir, dir)) ? fs.readdirSync(path.join(r.dir, dir)).sort() : []);
const fixed = (r: Repo) => r.write("src/a.js", BAD.replace("= 3", "= 4"));

/** One round in which the adversary leaves these files and breaks in its own copy. */
function round(r: Repo, breaks: object[] = [], files: Record<string, string> = {}) {
  const review = r.aq("prudence", "review"); assert.equal(review.code, 0, review.out);
  for (const [f, s] of Object.entries(files)) r.write(`.aquinas/run/trees/fortitude/${REPROS}/${f}`, s.replace("DIR", r.dir));
  r.write(".aquinas/run/j.json", REPORT); r.write(".aquinas/run/f.json", { findings: breaks });
  r.aq("temperance"); r.aq("justice", "--report", ".aquinas/run/j.json");
  const { out } = r.aq("fortitude", "--attack", ".aquinas/run/f.json");
  return { review: review.out, out, verdict: r.aq("prudence", "decide").out };
}
function held(t: TestContext, breaks: object[] = [BREAK], files: Record<string, string> = FILES) {
  const r = repo(t, { files: { "package.json": '{"type":"module"}' } });
  r.aq("prudence", "start", "--spec", "spec.md"); r.write("src/a.js", BAD);
  return { r, first: round(r, breaks, files) };
}
/** A bug that was proven, fixed and merged, and a new branch on top. */
function merged(t: TestContext) {
  const { r } = held(t); fixed(r); round(r);
  r.git("add", "-A"); r.git("commit", "-qm", "fix"); r.git("checkout", "-q", "main"); r.git("merge", "-q", "work"); r.aq("prudence", "end"); r.git("checkout", "-qb", "later");
  const [name = ""] = at(r, KEPT);
  return { r, name, file: `${KEPT}/${name}/size.mjs` };
}

test("a hold keeps the script, and the fix turns it into a check that the judges see", (t) => {
  const { r, first } = held(t);
  assert.match(first.verdict, /^HOLD/); assert.match(first.out, /saved {2}Size is wrong/);
  const [name = ""] = at(r, ".aquinas/run/proofs");
  assert.deepEqual(at(r, `.aquinas/run/proofs/${name}`), ["helper.mjs", "proof.json", "size.mjs"]);
  assert.equal(r.aq("fortitude", "keep").code, 1); assert.deepEqual(at(r, KEPT), []);
  fixed(r);
  const second = round(r);
  assert.match(second.review, /Kept as a check: Size is wrong/); assert.match(second.verdict, /^SHIP/);
  assert.match(second.out, /0 finding\(s\), 1 kept proof\(s\) rerun/); assert.doesNotMatch(second.out, /exit code alone/);
  assert.deepEqual([at(r, KEPT), at(r, ".aquinas/run/proofs"), tally(r).proofsKept], [[name], [], 1]);
});

test("a proven break that is not fixed holds later rounds, whatever the next judge finds", (t) => {
  const { r } = held(t);
  r.write("src/b.js", "1\n");
  const next = round(r);
  assert.match(next.review, /Not kept: Size is wrong \(still broken\)/);
  assert.match(next.out, /FAIL[^]*perseverance\/not-fixed/); assert.match(next.verdict, /^HOLD/);
  assert.match(r.aq("prudence", "end").out, /never became a check: Size is wrong/);
});

test("a proof can be set aside only with a reason, and then a human decides", (t) => {
  const { r } = held(t);
  const [name = ""] = at(r, ".aquinas/run/proofs");
  assert.equal(r.aq("fortitude", "set-aside", name).code, 3); assert.equal(r.aq("fortitude", "set-aside", "x", "--reason", "y").code, 3);
  assert.equal(r.aq("fortitude", "set-aside", name, "--reason", "three is right").code, 0);
  r.write("src/b.js", "1\n");
  const next = round(r);
  assert.match(next.out, /ASK[^]*perseverance\/set-aside[^]*three is right/); assert.match(next.verdict, /^ASK/); assert.deepEqual(at(r, KEPT), []);
});

test("a fixed bug that returns holds the change and stops the push", (t) => {
  const { r } = merged(t);
  r.aq("prudence", "start", "--spec", "spec.md"); r.write("src/a.js", BAD); r.write("src/b.js", "1\n");
  const next = round(r);
  assert.match(next.out, /FAIL[^]*perseverance\/bug-returned/); assert.match(next.verdict, /^HOLD/); assert.equal(tally(r).bugsReturned, 1);
  const gate = r.aq("gate"); assert.equal(gate.code, 1); assert.match(gate.out, /bug-returned/);
});

test("a proof that is stale, silent, unreadable, edited or removed is a question", (t) => {
  const { r, name, file } = merged(t);
  const gate = (s: string, f = file) => { r.write(f, s); return r.aq("gate"); };
  for (const [script, rule] of [["process.exit(1)", "perseverance/stale-proof"], ["", "circumspection/no-proof"], ["console.log('0 tests')", "circumspection/no-proof"]] as const) {
    const x = gate(script); assert.equal(x.code, 0, x.out); assert.match(x.out, new RegExp(`ASK[^]*${rule}`)); assert.match(x.out, /ASK[^]*perseverance\/proof-changed/);
  }
  r.git("checkout", "-q", "."); assert.match(gate("{", `${KEPT}/${name}/proof.json`).out, /cannot be read/);
  fs.rmSync(path.join(r.dir, KEPT), { recursive: true });
  assert.equal((r.aq("gate").out.match(/proof-changed/g) ?? []).length, 1);
});

test("other ways of writing a proof are kept, and ones that could not run elsewhere are not", (t) => {
  const py = "import sys, common\nif common.bad(): print('size is 3'); sys.exit(1)\nprint('held: size')\n";
  const { r, first } = held(t, [
    { ...BREAK, title: "Python", run: `python3 ${REPROS}/size.py` }, { ...BREAK, title: "One line", run: "grep -q 'size = 3' src/a.js && echo 'size is 3' && exit 1 || echo 'held: ok'" },
    { ...BREAK, title: "Subfolder", run: `cd src && sh ../${REPROS}/deep/size.sh` }, { ...BREAK, title: "\u65e5\u672c\u8a9e", run: `node ./${REPROS}/size.mjs` },
    { ...BREAK, title: "Fixed path", run: `node ${REPROS}/abs.mjs` }, { ...BREAK, title: "Elsewhere", run: "node .aquinas/run/loose.mjs" },
  ], { ...FILES, "size.py": py, "common.py": "def bad(): return 'size = 3' in open('src/a.js').read()\n", "deep/size.sh": "grep -q 'size = 3' a.js && echo 'size is 3' && exit 1\necho 'held: ok'\n",
    "abs.mjs": "/* DIR */ console.log('size is 3'); process.exit(1);", "../loose.mjs": "console.log('size is 3'); process.exit(1);" });
  assert.match(first.out, /saved {2}Python[^]*saved {2}One line[^]*saved {2}Subfolder[^]*saved {2}\u65e5\u672c\u8a9e/);
  assert.match(first.out, /names a folder on this machine: Fixed path/); assert.match(first.out, /not in \.aquinas\/run\/repros: Elsewhere/);
  fixed(r);
  assert.equal((r.aq("fortitude", "keep").out.match(/Kept as a check/g) ?? []).length, 4);
  assert.doesNotMatch(r.aq("gate").out, /perseverance|circumspection|exit code alone/);
});

test("proofs work without a run, and add nothing to the size of the change", (t) => {
  const r = repo(t, { config: { limits: { files: 1 } }, files: { "package.json": '{"type":"module"}' } });
  r.write("src/a.js", BAD); for (const [f, s] of Object.entries(FILES)) r.write(`${REPROS}/${f}`, s);
  r.write(".aquinas/run/f.json", { findings: [BREAK] });
  assert.match(r.aq("fortitude", "--attack", ".aquinas/run/f.json").out, /saved/); assert.deepEqual(at(r, KEPT), []);
  fixed(r); assert.equal(r.aq("fortitude", "keep").code, 0); assert.equal(r.aq("temperance").code, 0);
  good(r); assert.match(r.aq("gate").out, /stale-proof/);
});
