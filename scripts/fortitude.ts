import path from "node:path";
import { shown } from "./circumspection.ts";
import { KEPT } from "./perseverance.ts";
import { finding, isObject, runShell, tail, UsageError, type Change, type ChangedFile, type ChangedLine, type Check, type Finding } from "./lib.ts";

const PROSE = /\.(md|mdx|txt|rst|adoc)$/i;
const TEST = /(^|\/)(tests?|__tests__|spec|specs|e2e)\/|(^|\/)test_[^/]+\.py$|[._-](test|spec)\.[a-z]+$|_test\.(go|py|rb|exs?)$|(Test|Tests|IT)\.(java|kt|cs|scala)$/;
const SNAPSHOT = /\.snap$|(^|\/)__snapshots__\/|\.golden$/;
const CI = /^\.github\/workflows\/.+\.ya?ml$|^\.gitlab-ci\.yml$|^\.circleci\/|^azure-pipelines\.yml$|(^|\/)Jenkinsfile$/;

const CASE = /^\s*(?:(?:it|test)(?:\.(?:each|only|skip|concurrent|todo))*\s*[(`]|(?:async\s+)?def\s+test_|func\s+Test\w*\s*\(|@(?:Parameterized)?Test\b|#\[(?:\w+::)?test\]|\[(?:Fact|Theory|Test)\])/;
const ASSERT = /\b(?:expect|assert\w*|should)\s*[.(!]|^\s*assert\s|\bt\.(?:Error|Fatal)f?\(|\brequire\.\w+\(t\b/;
const DISABLED = /\b(?:it|test|describe|context|suite)\.(?:skip|only|todo)\b|\bx(?:it|describe|test)\s*\(|\bf(?:it|describe)\s*\(|@(?:pytest\.mark\.(?:skip|xfail)|unittest\.skip|Disabled|Ignore)\b|#\[ignore|\bt\.Skip(?:f|Now)?\(|\bpytest\.skip\(|\[Fact\(\s*Skip/;
const SUPPRESS = /eslint-disable|biome-ignore|oxlint-disable|@ts-(?:ignore|nocheck|expect-error)|#\s*noqa|#\s*type:\s*ignore|#\s*pylint:\s*disable|nosemgrep|\/\/\s*nolint|@SuppressWarnings|#\[allow\(|(?:istanbul|c8|v8) ignore|pragma:\s*no cover|\bNOSONAR\b/;
const PLACEHOLDER = /\b(?:todo|unimplemented)!\(|raise NotImplementedError|(?:Error|Exception)\(\s*["'`]not (?:yet )?implemented/i;
const CI_SOFT = /continue-on-error:\s*true|allow_failure:\s*true|\|\|\s*(?:true|exit 0|:)\s*(?:$|["'#])|^\s*(?:-\s+)?if:\s*(?:false|\$\{\{\s*false\s*\}\})\s*$/;
const THRESHOLD = /["']?\b(branches|functions|lines|statements|fail[-_]under|cov-fail-under|minimum|threshold|coverageThreshold)\b["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/i;

const count = (lines: ChangedLine[], re: RegExp): number => lines.filter((l) => re.test(l.text)).length;

/** Did the change make a gate easier to pass? These are questions for a human, never verdicts. */
export function weakenedGates(change: Change): Finding[] {
  const out: Finding[] = [];
  const ask = (rule: string, msg: string, f: ChangedFile, line?: number): void => { out.push(finding(`fortitude/${rule}`, "warning", msg, f.path, line)); };
  const testsTouched = change.files.some((f) => TEST.test(f.path) && !SNAPSHOT.test(f.path));
  for (const f of change.files) {
    if (f.path.startsWith(`${KEPT}/`)) continue;
    const isTest = TEST.test(f.path) || TEST.test(f.oldPath);
    if (SNAPSHOT.test(f.path)) {
      if (f.status !== "added" && !testsTouched) ask("snapshot-accepted", "Snapshot changed and no test did. Is the new output right, or only accepted?", f, f.added[0]?.line);
      continue;
    }
    if (CI.test(f.path)) {
      if (f.status === "deleted") ask("ci-weakened", "A CI pipeline file was deleted.", f);
      for (const l of f.added) if (CI_SOFT.test(l.text)) ask("ci-weakened", `This CI step can no longer fail the build: ${l.text.trim()}`, f, l.line);
    }
    if (PROSE.test(f.path)) continue;
    if (isTest) {
      if (f.status === "deleted") ask("test-removed", "A test file was deleted.", f);
      else {
        const lostCases = count(f.removed, CASE) - count(f.added, CASE);
        const lostAsserts = count(f.removed, ASSERT) - count(f.added, ASSERT);
        if (lostCases > 0) ask("test-removed", `${lostCases} fewer test case(s) than before.`, f, f.added[0]?.line ?? f.removed[0]?.line);
        else if (lostAsserts > 0) ask("assertion-removed", `${lostAsserts} fewer assertion(s) than before.`, f, f.added[0]?.line ?? f.removed[0]?.line);
      }
      for (const l of f.added) if (DISABLED.test(l.text)) ask("test-disabled", `Test skipped or focused: ${l.text.trim()}`, f, l.line);
    }
    for (const l of f.added) {
      if (SUPPRESS.test(l.text)) ask("check-suppressed", `A checker was silenced: ${l.text.trim()}`, f, l.line);
      if (!isTest && PLACEHOLDER.test(l.text)) ask("placeholder", `Unfinished code: ${l.text.trim()}`, f, l.line);
      const now = THRESHOLD.exec(l.text);
      if (now) {
        const was = f.removed.map((r) => THRESHOLD.exec(r.text)).find((m) => m?.[1]?.toLowerCase() === now[1]?.toLowerCase());
        if (was && Number(now[2]) < Number(was[2])) ask("threshold-lowered", `${now[1]} lowered from ${was[2]} to ${now[2]}.`, f, l.line);
      }
    }
  }
  return out;
}

/** "quiet" checks passed on their exit code alone. "caught" ones exited as a success without testing anything. */
export function runChecks(root: string, checks: Check[]): { findings: Finding[]; quiet: string[]; caught: string[] } {
  const findings: Finding[] = [], quiet: string[] = [], caught: string[] = [];
  for (const c of checks) {
    const r = runShell(root, c.run, c.timeout);
    if (r.status === 0) {
      const { how, why } = shown(c, r.output);
      if (why) { findings.push(why); caught.push(c.name); } else if (how === "quiet") quiet.push(c.name);
      continue;
    }
    const how = r.timedOut ? "timed out" : r.status === 126 || r.status === 127 ? `could not run (exited ${r.status})` : `exited ${r.status ?? "on a signal"}`;
    findings.push(finding("fortitude/check-failed", "error", `Check "${c.name}" ${how}: ${c.run}\n${tail(r.output)}`));
  }
  return { findings, quiet, caught };
}

/** A reported break counts only if its command fails here, with the output the reporter promised. */
export function reproduce(root: string, report: unknown, restore?: () => void): { kept: Finding[]; dropped: string[]; breaks: { title: string; run: string; output: string }[] } {
  if (!isObject(report) || !Array.isArray(report.findings)) throw new UsageError('the attack report needs a "findings" list (it may be empty)');
  const kept: Finding[] = [], dropped: string[] = [], breaks: { title: string; run: string; output: string }[] = [];
  for (const [i, raw] of report.findings.entries()) {
    const f: unknown = raw;
    const need = (k: "title" | "run" | "output"): string => {
      const v = isObject(f) ? f[k] : undefined;
      if (typeof v !== "string" || !v.trim()) throw new UsageError(`attack finding ${i + 1} needs "${k}"`);
      return v;
    };
    const title = need("title"), run = need("run"), output = need("output");
    const { file, line } = f as { file?: unknown; line?: unknown };
    const r = runShell(root, run, 300);
    restore?.();
    const couldNotRun = r.status === 126 || r.status === 127;
    const real = r.status !== 0 && !couldNotRun && !r.timedOut && r.output.includes(output.trim());
    if (real) breaks.push({ title, run, output });
    if (real) kept.push(finding("fortitude/reproduced", "error", `${title}\nReproduce: ${run}`, typeof file === "string" ? path.posix.normalize(file) : undefined, typeof line === "number" ? line : undefined));
    else dropped.push(`${title} (${r.status === 0 ? "the command passed" : r.timedOut ? "the command timed out" : couldNotRun ? "the command could not run" : "the promised output did not appear"})`);
  }
  return { kept, dropped, breaks };
}
