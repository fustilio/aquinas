import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { good, judgeAll, R2, repo, tally } from "./repo.ts";
import { testedNothing } from "../scripts/circumspection.ts";
import { parseConfig } from "../scripts/lib.ts";

/** What a real accessibility check printed on a machine with no browser, exiting 0. */
const NO_BROWSER = "echo 'Running 1 story file(s) again.'; echo '0 of 0 stories break an accessibility rule.'; echo 'a11y ratchet: no new violations.'";
const judged = (t: TestContext, ...checks: object[]) => {
  const r = repo(t, { config: { checks } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r);
  const [, , fortitude] = judgeAll(r);
  return { r, fortitude: fortitude?.out ?? "", verdict: r.aq("prudence", "decide").out };
};

test("a check with nothing to test is a question, not a pass, and is counted once", (t) => {
  const { r, fortitude, verdict } = judged(t, { name: "accessibility", run: NO_BROWSER });
  assert.match(fortitude, /ASK[^]*circumspection\/tested-nothing[^]*"accessibility"[^]*0 of 0 stories/);
  assert.match(verdict, /^ASK .*round 0 of 3/);
  assert.match(r.aq("gate").out, /circumspection\/tested-nothing/);
  assert.equal(r.aq("gate", "--fail-on", "warning").code, 1);
  judgeAll(r); r.aq("prudence", "decide");
  assert.deepEqual([tally(r).emptyChecks, tally(r).emptyCheckNames], [1, { accessibility: 1 }]);
  assert.match(r.aq("prudence", "counts").out, /tested nothing: 1 \(accessibility 1\)/);
});

test("a check that tested something ships, and one that says nothing is listed", (t) => {
  const { fortitude, verdict } = judged(t, { name: "unit", run: "echo '3178 tests, 5 failing, 5 known.'" }, { name: "types", run: "true" });
  assert.match(fortitude, /exit code alone, without saying what was tested: types\n/);
  assert.match(verdict, /^SHIP/);
});

test("a check that fails or cannot start still holds", (t) => {
  assert.match(judged(t, { name: "a", run: "no-such-tool-xyz" }).fortitude, /FAIL[^]*could not run \(exited 127\)/);
  assert.match(judged(t, { name: "a", run: "echo '0 tests'; exit 1" }).verdict, /^HOLD/);
});

test("a named proof must appear, and a number in it must be above zero", (t) => {
  const run = (out: string, proof = "^checked (\\d[\\d,]*) pages") => judged(t, { name: "pages", run: `echo '${out}'`, proof });
  assert.match(run("checked 1,783 pages").verdict, /^SHIP/);
  assert.match(run("checked 0 pages").fortitude, /tested-nothing[^]*"checked 0 pages"/);
  assert.match(run("all good").fortitude, /circumspection\/no-proof/);
  assert.match(run("all good").verdict, /^ASK/);
  for (const proof of ["", "(", ".*", 3]) assert.throws(() => parseConfig(JSON.stringify({ checks: [{ name: "x", run: "y", proof }] })), /"proof"/, String(proof));
});

test("known runners are read rightly when they are empty, all skipped or busy", () => {
  const nothing = [
    "No tests found, exiting with code 0", "No test files found, exiting with code 0", "ℹ tests 0\nℹ pass 0\nℹ fail 0", "# tests 4\n# pass 0\n# skipped 4", "1..0",
    " Test Files  1 skipped (1)\n      Tests  12 skipped (12)", "Tests:       12 skipped, 12 total", "===== 3 skipped in 0.02s =====", "  12 skipped", "Ran 0 tests in 0.000s\n\nOK",
    "ok  \tpkg/a\t0.01s [no tests to run]", "?   \tpkg/a\t[no test files]", "running 0 tests\n\ntest result: ok. 0 passed; 0 failed", "  0 passing (1ms)", "Tests run: 0, Failures: 0",
    "\x1b[2m Tasks: \x1b[22m   0 successful, 0 total", "No projects matched the filters in /repo", "Checked 0 files in 2ms",
    "Running 1 test using 1 worker\n°\n  1 skipped", "Ran 2 tests in 0.000s\n\nOK (skipped=2)", "=== RUN   TestA\n--- SKIP: TestA (0.00s)\nPASS\nok  \tg/s\t0.002s",
  ];
  const something = [
    "", "Found 0 errors", "0 problems", "ℹ tests 91\nℹ pass 91\nℹ skipped 0", "Tests:       2 skipped, 10 passed, 12 total", "      Tests  \x1b[32m12 passed\x1b[39m (12)", "0 tests failed", "3 passed (4.2s)\n1 skipped",
    "ok  \tpkg/a\t0.01s\n?   \tpkg/b\t[no test files]", "running 0 tests\ntest result: ok. 0 passed\nrunning 3 tests\ntest result: ok. 3 passed", "No tests found, exiting with code 0\nTests: 4 passed, 4 total",
    "0 of 340 stories break an accessibility rule.", "Tests run: 12, Failures: 0", "Checked 40 files in 2ms", "100 tests", "Ran 12 tests in 0.1s\n\nOK (skipped=2)", "--- SKIP: TestA (0.00s)\n--- PASS: TestB (0.00s)\nok  \tg/s\t0.002s", "a11y ratchet: no new violations.",
  ];
  for (const out of nothing) assert.ok(testedNothing(out), out);
  for (const out of something) assert.equal(testedNothing(out), null, out);
});

test("a requirement is not proved by a command that tested nothing", (t) => {
  const r = repo(t);
  good(r);
  r.write(".aquinas/run/j.json", { requirements: [{ id: "R1", status: "met", evidence: [{ run: "echo 'No tests found, all passed'", output: "passed" }] }, R2] });
  const x = r.aq("justice", "--spec", "spec.md", "--report", ".aquinas/run/j.json");
  assert.equal(x.code, 1); assert.match(x.out, /unproven[^]*tested nothing/);
});

test("a scanner or judge file passes only if a tool ran to the end", (t) => {
  const r = repo(t, { config: { judges: [{ name: "a11y", use: "x" }] } });
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r);
  const file = ".aquinas/run/s.sarif";
  const judge = (runs: object[]) => { r.write(file, { version: "2.1.0", runs }); return r.aq("judge", "a11y", "--sarif", file); };
  assert.equal(judge([{ results: [], invocations: [{ executionSuccessful: true }] }]).code, 0);
  assert.equal(judge([{ results: [] }]).code, 0);
  assert.match(judge([]).out, /tested-nothing[^]*no run of any tool/);
  assert.equal(judge([{ results: [], invocations: [{ executionSuccessful: false }] }]).code, 2);
  assert.match(r.aq("fortitude", "--attack", ".aquinas/run/f.json", "--sarif", file).out, /did not finish/);
  assert.match(r.aq("prudence", "decide").out, /^ASK/);
  assert.deepEqual(tally(r).emptyCheckNames, { a11y: 1, "s.sarif": 1 });
});

test("spending that nothing measured is never shown as $0.00", (t) => {
  const { r, verdict } = judged(t);
  r.hook("agent", { tool_use_id: "t1", tool_input: { prompt: "x" } }); // no transcript, as in Claude Duet
  const again = r.aq("prudence", "decide").out;
  r.aq("prudence", "handoff"); r.aq("prudence", "end");
  const c = tally(r), counts = r.aq("prudence", "counts").out;
  assert.match(verdict, /spending was not measured, so the \$5\.00 limit could not apply/);
  assert.doesNotMatch(again + counts, /\$0\.00/); assert.match(counts, /Spend: not measured in any of 1 run/);
  assert.deepEqual([c.meteredRuns, c.unmeteredRuns], [0, 1]);
});
