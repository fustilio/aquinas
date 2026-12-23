import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { matches, parseConfig, parsePatch, type Level } from "../scripts/lib.ts";
import { bench, weigh, type Result } from "../scripts/prudence.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "../scripts/aquinas.ts");
const SPEC = "# Greeting\n\n- R1: `greet` returns a greeting with the name.\n- R2: The old `hello` helper is gone.\n";

type Repo = ReturnType<typeof repo>;
function repo(t: TestContext, { config, files = {} }: { config?: object; files?: Record<string, string> } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aq test ")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const sh = (cmd: string, args: string[], input?: string) => spawnSync(cmd, args, { cwd: dir, encoding: "utf8", env, input });
  const r = {
    dir,
    git: (...a: string[]) => { const x = sh("git", a); assert.equal(x.status, 0, x.stderr); return x.stdout; },
    write: (f: string, s: string | object) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof s === "string" ? s : JSON.stringify(s)); },
    aq: (...a: string[]) => { const x = sh(process.execPath, [CLI, ...a]); return { code: x.status, out: x.stdout + x.stderr }; },
    hook: (kind: string, input: object) => sh(process.execPath, [CLI, "hook", kind], JSON.stringify({ cwd: dir, ...input })).stdout,
  };
  r.git("init", "-q", "-b", "main");
  r.write("src/a.js", "export const hello = () => 'hi';\n");
  r.write("test/a.test.js", "test('one', () => { expect(1).toBe(1); });\ntest('two', () => { expect(2).toBe(2); });\n");
  r.write("spec.md", SPEC);
  if (config) r.write(".aquinas/config.json", config);
  for (const [f, s] of Object.entries(files)) r.write(f, s);
  r.git("add", "-A"); r.git("commit", "-qm", "base"); r.git("checkout", "-qb", "work");
  return r;
}
const good = (r: Repo) => r.write("src/a.js", "export const greet = (name) => `Hello, ${name}`;\n");
const R1 = { id: "R1", status: "met", evidence: [{ file: "src/a.js", line: 1, quote: "`Hello, ${name}`" }] };
const R2 = { id: "R2", status: "met", evidence: [{ absent: "const hello" }] };
const REPORT = { requirements: [R1, R2] };
function judgeAll(r: Repo, report: object = REPORT, attack: object = { findings: [] }) {
  r.write(".aquinas/run/j.json", report); r.write(".aquinas/run/f.json", attack);
  return [r.aq("temperance"), r.aq("justice", "--report", ".aquinas/run/j.json"), r.aq("fortitude", "--attack", ".aquinas/run/f.json")];
}

test("a clean change ships, and any later edit makes the verdict stale", (t) => {
  const r = repo(t);
  assert.equal(r.aq("prudence", "start", "--spec", "spec.md").code, 0);
  good(r);
  assert.equal(r.aq("prudence", "decide").code, 1);
  assert.deepEqual(judgeAll(r).map((x) => x.code), [0, 0, 0]);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
  r.git("add", "-A"); r.git("commit", "-qm", "same content, now committed");
  assert.match(r.aq("prudence", "status").out, /^SHIP/);
  r.write("src/b.js", "export {};\n");
  const later = r.aq("prudence", "status");
  assert.equal(later.code, 1);
  assert.match(later.out, /older version/);
});

test("justice rejects false evidence and incomplete reports", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r);
  const judge = (reqs: object[]) => { r.write(".aquinas/run/j.json", { requirements: reqs }); return r.aq("justice", "--report", ".aquinas/run/j.json"); };
  assert.equal(judge([R1]).code, 3);
  assert.equal(judge([R1, R2, { id: "R9", status: "met" }]).code, 3);
  for (const evidence of [undefined, [], [{ file: "src/a.js", quote: "return lies" }], [{ file: "src/a.js", quote: "}" }], [{ file: "../../etc/passwd", quote: "root:x:0" }],
    [{ file: "spec.md", quote: "returns a greeting" }], [{ absent: "Hello, " }], [{ run: "exit 0", output: "3 passed" }], [{ run: "echo 3 passed; exit 1", output: "3 passed" }]]) {
    const x = judge([{ id: "R1", status: "met", evidence }, R2]);
    assert.equal(x.code, 1, JSON.stringify(evidence)); assert.match(x.out, /justice\/unproven/);
  }
  assert.equal(judge([{ id: "R1", status: "met", evidence: [{ run: "echo 3 passed", output: "3 passed" }] }, R2]).code, 0);
  assert.equal(judge([{ id: "R1", status: "unmet" }, R2]).code, 1);
  assert.equal(judge([{ id: "R1", status: "unclear" }, R2]).code, 2);
});

test("a symlink cannot smuggle in evidence from outside the repository", (t) => {
  const r = repo(t);
  good(r); fs.symlinkSync("/etc", path.join(r.dir, "link"));
  r.write(".aquinas/run/j.json", { requirements: [{ id: "R1", status: "met", evidence: [{ file: "link/passwd", quote: "root:x:0:0" }] }, R2] });
  assert.match(r.aq("justice", "--spec", "spec.md", "--report", ".aquinas/run/j.json").out, /outside the repository/);
});

test("fortitude flags each way of weakening a gate", (t) => {
  const r = repo(t, { files: {
    ".github/workflows/ci.yml": "steps:\n  - run: npm test\n", "vitest.config.js": "export default { lines: 90 };\n",
    "test/__snapshots__/a.snap": "old\n", "test/gone.test.js": "test('x', () => {});\n",
  } });
  r.write("test/a.test.js", "test.skip('one', () => { expect(1).toBe(1); });\n");
  r.write(".github/workflows/ci.yml", "steps:\n  - run: npm test || true\n");
  r.write("vitest.config.js", "export default { lines: 50 };\n");
  r.write("src/a.js", "// eslint-disable-next-line\nexport const hello = () => { throw new Error('not implemented'); };\n");
  fs.rmSync(path.join(r.dir, "test/gone.test.js"));
  const x = r.aq("fortitude");
  for (const rule of ["test-disabled", "test-removed", "ci-weakened", "threshold-lowered", "check-suppressed", "placeholder"]) assert.match(x.out, new RegExp(`fortitude/${rule}`));
  assert.match(x.out, /gone\.test\.js/);
  assert.equal(x.code, 2);
});

test("fortitude flags a snapshot accepted alone and a lost assertion", (t) => {
  const r = repo(t, { files: { "test/__snapshots__/a.snap": "old\n" } });
  r.write("test/__snapshots__/a.snap", "new\n");
  assert.match(r.aq("fortitude").out, /snapshot-accepted/);
  r.write("test/a.test.js", "test('one', () => {});\ntest('two', () => { expect(2).toBe(2); });\n");
  const x = r.aq("fortitude").out;
  assert.match(x, /assertion-removed/); assert.doesNotMatch(x, /snapshot-accepted/);
});

test("ordinary work raises no gate questions", (t) => {
  const r = repo(t);
  good(r);
  r.git("mv", "test/a.test.js", "test/moved.test.js");
  r.write("test/moved.test.js", "test('one', () => { expect(1).toBe(1); });\ntest('two', () => { expect(2).toBe(2); });\ntest('three', () => { expect(3).toBe(3); });\n");
  r.write("README.md", "Never use eslint-disable or test.skip here.\n");
  assert.match(r.aq("fortitude", "--attack", (r.write(".aquinas/run/f.json", { findings: [] }), ".aquinas/run/f.json")).out, /0 finding/);
});

test("only a reproduced break counts", (t) => {
  const r = repo(t);
  good(r);
  r.write(".aquinas/run/f.json", { findings: [
    { title: "real", run: "echo got undefined; exit 1", output: "got undefined" }, { title: "passes", run: "echo boom", output: "boom" },
    { title: "missing tool", run: "no-such-command-xyz", output: "not found" }, { title: "other failure", run: "echo unrelated; exit 1", output: "got undefined" },
  ] });
  const x = r.aq("fortitude", "--attack", ".aquinas/run/f.json");
  assert.equal(x.code, 1); assert.match(x.out, /1 finding\(s\), 3 unproven/);
});

test("without an attack, fortitude is incomplete and prudence holds", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r); r.aq("fortitude");
  assert.match(r.aq("prudence", "decide").out, /^HOLD[^]*incomplete/);
});

test("configured checks fail the change, and may not alter it", (t) => {
  const r = repo(t, { config: { checks: [{ name: "unit", run: "echo broken; exit 1" }] } });
  good(r);
  assert.match(r.aq("fortitude").out, /check-failed[^]*broken/);
  const w = repo(t, { config: { checks: [{ name: "writes", run: "date > out.txt" }] } });
  good(w);
  assert.equal(w.aq("fortitude").code, 3);
});

test("scanner results are merged for changed files only", (t) => {
  const r = repo(t);
  good(r);
  const at = (uri: string) => [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 1 } } }];
  r.write(".aquinas/run/s.sarif", { version: "2.1.0", runs: [{ tool: { driver: { name: "x", rules: [{ id: "sqli", defaultConfiguration: { level: "error" } }] } }, results: [
    { ruleId: "sqli", message: { text: "changed" }, locations: at("src/a.js") }, { ruleId: "sqli", message: { text: "elsewhere" }, locations: at("src/old.js") },
    { ruleId: "sqli", message: { text: "waved through" }, suppressions: [{ kind: "inSource" }], locations: at("src/a.js") },
  ] }] });
  const x = r.aq("fortitude", "--sarif", ".aquinas/run/s.sarif");
  assert.equal(x.code, 1); assert.match(x.out, /changed/); assert.doesNotMatch(x.out, /elsewhere|waved/);
  const gone = r.aq("fortitude", "--sarif", "missing.sarif");
  assert.equal(gone.code, 3); assert.match(gone.out, /file not found/);
});

test("temperance counts size and guards protected paths", (t) => {
  const r = repo(t, { config: { limits: { files: 1, lines: 3 }, protect: ["infra/**"] } });
  r.write("src/b.js", "1\n2\n3\n4\n"); r.write("infra/x.tf", "a\n"); r.write("package-lock.json", "x\n".repeat(900));
  const x = r.aq("temperance");
  assert.equal(x.code, 2);
  assert.match(x.out, /2 file\(s\), 5 line/); assert.match(x.out, /too-many-files[^]*too-many-lines[^]*infra\/x\.tf is protected/);
});

test("a skip or a changed spec goes to a human", (t) => {
  const r = repo(t);
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r);
  r.write("spec.md", SPEC.replace("with the name", "of some kind")); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^ASK[^]*spec changed/);
  const s = repo(t);
  s.aq("prudence", "start", "--spec", "spec.md"); good(s);
  s.write(".aquinas/run/j.json", REPORT); s.aq("temperance"); s.aq("justice", "--report", ".aquinas/run/j.json");
  assert.equal(s.aq("prudence", "skip", "fortitude").code, 3);
  s.aq("prudence", "skip", "fortitude", "--reason", "copy change only");
  assert.match(s.aq("prudence", "decide").out, /^ASK[^]*copy change only/);
});

test("failed rounds run out, and a repeated finding becomes a habit", (t) => {
  const r = repo(t, { config: { limits: { rounds: 2 } } });
  const fail = { requirements: [{ id: "R1", status: "unmet" }, R2] };
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r, fail);
  assert.match(r.aq("prudence", "decide").out, /^HOLD/); assert.match(r.aq("prudence", "decide").out, /^HOLD[^]*round 1/);
  r.write("src/b.js", "1;\n"); judgeAll(r, fail);
  assert.match(r.aq("prudence", "decide").out, /^ASK[^]*stop fixing/);
  assert.match(r.aq("prudence", "habits").out, /No finding/);
  r.aq("prudence", "start", "--spec", "spec.md"); judgeAll(r, fail); r.aq("prudence", "decide");
  assert.match(r.aq("prudence", "habits").out, /2 runs {2}justice\/unmet/);
});

test("the gate judges a branch by the rules it started from", (t) => {
  const r = repo(t, { config: { limits: { lines: 2 }, checks: [{ name: "unit", run: "exit 1" }] } });
  r.write(".aquinas/config.json", { limits: { lines: 9999 }, checks: [] }); r.write("src/b.js", "1\n2\n3\n");
  r.git("add", "-A"); r.git("commit", "-qm", "loosen");
  const x = r.aq("gate", "--base", "main", "--out", ".aquinas/run/gate.sarif");
  assert.equal(x.code, 1);
  assert.match(x.out, /too-many-lines/); assert.match(x.out, /config\.json is protected/); assert.match(x.out, /check-failed/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, ".aquinas/run/gate.sarif"), "utf8")).version, "2.1.0");
});

test("the installed gate stops a bad push and lets a good one through", (t) => {
  const r = repo(t, { config: { checks: [{ name: "unit", run: "test ! -f broken" }] } });
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "aq-remote-"));
  t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  r.git("init", "-q", "--bare", remote); r.git("remote", "add", "origin", remote);
  assert.equal(r.aq("gate", "--install").code, 0); assert.match(r.aq("gate", "--install").out, /already installed/);
  const push = () => spawnSync("git", ["push", "-q", "origin", "work"], { cwd: r.dir, encoding: "utf8" });
  r.write("broken", "x"); r.git("add", "-A"); r.git("commit", "-qm", "bad");
  const bad = push();
  assert.notEqual(bad.status, 0); assert.match(bad.stdout + bad.stderr, /check-failed/);
  r.git("rm", "-q", "broken"); r.git("commit", "-qm", "good");
  assert.equal(push().status, 0);
  const own = repo(t);
  own.write(".git/hooks/pre-push", "#!/bin/sh\nexit 0\n");
  const kept = own.aq("gate", "--install");
  assert.equal(kept.code, 3); assert.match(kept.out, /already exists[^]*Add this line/);
});

test("the edit hook asks about protected paths only where aquinas is set up", (t) => {
  const r = repo(t, { config: { protect: ["infra/**"] } });
  const edit = (f: string, x = r) => x.hook("edit", { tool_input: { file_path: path.join(x.dir, f) } });
  assert.match(edit("infra/new/x.tf"), /"permissionDecision":"ask"/);
  assert.match(edit(".aquinas/config.json"), /"ask"/);
  assert.equal(edit("src/a.js"), "");
  assert.equal(edit(".github/workflows/x.yml", repo(t)), "");
});

test("the stop hook blocks an unjudged change once, and only during a run", (t) => {
  const r = repo(t);
  good(r);
  assert.equal(r.hook("stop", {}), "");
  r.aq("prudence", "start", "--spec", "spec.md");
  assert.match(r.hook("stop", {}), /"decision":"block"[^]*not judged/);
  assert.equal(r.hook("stop", { stop_hook_active: true }), "");
  judgeAll(r); r.aq("prudence", "decide");
  assert.equal(r.hook("stop", {}), "");
});

test("odd file names, a dirty index and a repository without a run survive", (t) => {
  const r = repo(t);
  r.write("src/héllo \"wörld\".js", "x\n"); r.write("sub dir/-- a.txt", "-- b\n"); r.git("add", "src");
  const before = r.git("status", "--porcelain");
  assert.match(r.aq("temperance").out, /2 file\(s\), 2 line/);
  assert.equal(r.git("status", "--porcelain").replace(/.*\.aquinas.*\n/, ""), before);
  assert.equal(r.aq("prudence", "decide").code, 3);
  assert.equal(r.aq("nonsense").code, 3); assert.equal(r.aq("temperance", "--nope").code, 3);
});

test("a gitignored run folder does not stop later runs, and never counts as part of the change", (t) => {
  for (const files of [{ ".gitignore": ".aquinas/run/\n" }, { ".aquinas/run/old.json": "{}\n" }] as Record<string, string>[]) {
    const r = repo(t, { files });
    good(r); r.write(".aquinas/run/old.json", "{\"edited\":true}\n");
    for (const _ of [1, 2]) { const x = r.aq("temperance"); assert.equal(x.code, 0, x.out); assert.match(x.out, /1 file\(s\), 2 line/); }
  }
});

test("a named base means the remote branch when the local copy is stale, and other refs mean themselves", (t) => {
  const r = repo(t);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "aq-remote-"));
  t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  r.git("init", "-q", "--bare", remote); r.git("remote", "add", "origin", remote);
  r.write("src/upstream.js", "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "upstream");
  r.git("push", "-q", "origin", "work:main"); r.git("fetch", "-q", "origin"); r.git("remote", "set-head", "origin", "main");
  r.write("src/mine.js", "1\n"); r.git("add", "-A"); r.git("commit", "-qm", "mine");
  assert.match(r.aq("temperance", "--base", "main").out, /1 file\(s\)/);
  assert.match(r.aq("temperance", "--base", r.git("rev-parse", "main").trim()).out, /2 file\(s\)/);
  assert.match(r.aq("temperance", "--base", "HEAD").out, /nothing to judge/);
});

test("status and decide name the base the change is judged against", (t) => {
  const r = repo(t);
  r.git("update-ref", "refs/remotes/origin/main", "main");
  r.aq("prudence", "start", "--spec", "spec.md", "--base", "main"); good(r);
  for (const sub of ["status", "decide"]) {
    assert.match(r.aq("prudence", sub).out, /^HOLD .* against origin\/main\n/);
    assert.equal(JSON.parse(r.aq("prudence", sub, "--json").out).base, "origin/main");
  }
});

test("a judge the team adds can hold a change, and cannot be forgotten", (t) => {
  const r = repo(t, { config: { judges: [{ name: "house-style", use: "the acme:style skill" }] } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^HOLD[^]*house-style has not run/);
  const result = (results: object[]) => { r.write(".aquinas/run/h.sarif", { version: "2.1.0", runs: [{ results }] }); return r.aq("judge", "house-style", "--sarif", ".aquinas/run/h.sarif").code; };
  assert.equal(result([{ ruleId: "style/x", level: "error", message: { text: "no" } }]), 1);
  assert.match(r.aq("prudence", "decide").out, /^HOLD[^]*house-style: 1 failure/);
  assert.equal(result([]), 0);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
  r.write("src/b.js", "1;\n"); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^HOLD[^]*house-style judged an older/);
  assert.equal(r.aq("judge", "nobody", "--sarif", ".aquinas/run/h.sarif").code, 3);
  assert.equal(r.aq("judge", "house-style").code, 3);
});

test("removing a judge from the config goes to a human", (t) => {
  const r = repo(t, { config: { judges: [{ name: "house-style", use: "x" }] } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); r.write(".aquinas/config.json", {}); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^ASK/);
});

test("stations report what is plugged in and leave the rest open", (t) => {
  const r = repo(t, { config: { stations: { intake: "the linear skill, label ready" } } });
  const x = r.aq("stations");
  assert.match(x.out, /intake: the linear skill, label ready/); assert.match(x.out, /ship: \(not set/);
});

test("a crash exits 3, so it can never read as a verdict", (t) => {
  const r = repo(t);
  good(r); r.write(".aquinas/run/state.json", "{}"); r.write(".aquinas/run/ledger.jsonl", "not json\n");
  const x = r.aq("prudence", "habits");
  assert.equal(x.code, 3); assert.match(x.out, /crashed/);
});

test("patch parsing is not fooled by lines that look like headers", () => {
  const [f, g] = parsePatch("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n--- a/evil\n+++ b/evil\n+diff --git a/q b/q\ndiff --git a/y b/y\nnew file mode 100644\n");
  assert.ok(f && g);
  assert.equal(f.path, "x"); assert.equal(f.removed[0]?.text, "-- a/evil"); assert.equal(f.added.length, 2); assert.equal(g.status, "added");
});

test("a mistyped config is refused, not ignored", () => {
  for (const bad of ["{", "[]", '{"limit":{}}', '{"limits":{"lines":"400"}}', '{"limits":{"line":4}}', '{"protect":"x"}', '{"checks":[{"name":"x"}]}', '{"stations":{"deploy":"x"}}', '{"stations":{"ship":""}}', '{"judges":[{"name":"justice","use":"x"}]}', '{"judges":[{"name":"../x","use":"x"}]}', '{"judges":[{"name":"a","use":"x"},{"name":"a","use":"y"}]}']) assert.throws(() => parseConfig(bad));
  assert.equal(parseConfig('{"limits":{"lines":10}}').limits.files, 20);
  assert.ok(matches("a/b/x.lock", ["**/*.lock"]) && matches("x.lock", ["**/*.lock"]) && !matches("a/b.js", ["*.js"]));
});

test("no combination of findings turns a failure into a pass", () => {
  const f = (level?: Level): Result => ({ fingerprint: "x", findings: level ? [{ level, rule: "r" }] : [] });
  const levels: (Level | undefined)[] = [undefined, "warning", "error"];
  for (const a of levels) for (const b of levels) for (const rounds of [0, 3]) {
    const { verdict } = weigh({ judges: bench([]), results: { temperance: f(a), justice: f(b), fortitude: f() }, skips: { temperance: "x", justice: "x" }, fingerprint: "x", specChanged: false, rounds, maxRounds: 3 });
    assert.equal(verdict === "ship", !a && !b);
  }
});
