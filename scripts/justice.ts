import fs from "node:fs";
import path from "node:path";
import { testedNothing } from "./circumspection.ts";
import { finding, git, insideRepo, isObject, runShell, RUN_DIR, UsageError, type Finding, type Loose } from "./lib.ts";

const REQ = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(?:\*\*)?\[?([A-Z][A-Z0-9]{0,7}-?\d+)\]?(?:\*\*)?\s*[:.)\-]?\s+(\S.*)$/;

export interface Requirement { id: string; text: string }
export function readSpec(root: string, specPath: string): { text: string; reqs: Requirement[] } {
  const p = path.resolve(root, specPath);
  if (!fs.existsSync(p)) throw new UsageError(`spec not found: ${specPath}`);
  const text = fs.readFileSync(p, "utf8");
  const reqs: Requirement[] = [];
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    const [, id, what] = (!fenced && REQ.exec(line)) || [];
    if (!id || !what) continue;
    if (reqs.some((r) => r.id === id)) throw new UsageError(`${specPath}: requirement ${id} appears twice`);
    reqs.push({ id, text: what.trim() });
  }
  if (!reqs.length) throw new UsageError(`${specPath} has no labelled requirements. Write each as a list item, such as "- R1: Users can reset their password".`);
  return { text, reqs };
}

interface Pinned { spec: string; pin: string; restore: () => void }
/** Returns null when the evidence holds, otherwise the reason it does not. */
function refute(root: string, e: unknown, specRel: string | null, pinned?: Pinned): string | null {
  if (!isObject(e)) return "evidence must be an object";
  if (typeof e.absent === "string") {
    if (e.absent.trim().length < 4) return "the absent text is too short to prove anything";
    const r = git(root, ["grep", "--untracked", "-lF", "-e", e.absent, "--", ".", ":(exclude).aquinas", ...(specRel ? [`:(exclude)${specRel}`] : [])], { allowFail: true });
    if (r.status !== 0 && r.status !== 1) return `could not search for "${e.absent}"`;
    return r.status === 1 ? null : `"${e.absent}" is still in ${r.stdout.trim().split("\n")[0]}`;
  }
  if (typeof e.run === "string") {
    if (typeof e.output !== "string" || !e.output.trim()) return `"${e.run}" does not say what output proves it`;
    const r = runShell(root, e.run, 300);
    pinned?.restore();
    if (r.status !== 0) return `"${e.run}" exited ${r.status ?? "on a signal"}`;
    const nothing = testedNothing(r.output);
    if (nothing) return `"${e.run}" tested nothing: it says "${nothing}"`;
    return r.output.includes(e.output.trim()) ? null : `"${e.run}" did not print "${e.output}"`;
  }
  if (typeof e.file !== "string" || typeof e.quote !== "string") return "evidence needs file and quote, run and output, or absent";
  const quote = e.quote.trim();
  if (quote.replace(/\s/g, "").length < 6) return `the quote "${quote}" is too short to prove anything`;
  const rel = insideRepo(root, e.file);
  if (!rel) return `${e.file} is outside the repository`;
  if (rel === specRel) return "the spec cannot be evidence for itself";
  if (rel.startsWith(`${RUN_DIR}/`)) return `${e.file} is not part of the change`;
  // In a pinned copy, only files under review count: a rerun command may have left an ignored one behind.
  if (pinned && git(root, ["cat-file", "-e", `${pinned.pin}:${rel}`], { allowFail: true }).status !== 0) return `${e.file} is not part of the change`;
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return `${e.file} does not exist`;
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  return squash(fs.readFileSync(abs, "utf8")).includes(squash(quote)) ? null : `${e.file} does not contain "${quote}"`;
}

/** Turn a judge's report into findings, checking each piece of evidence instead of trusting it. */
export function justice(root: string, specPath: string, report: unknown, pinned?: Pinned): { findings: Finding[]; total: number; met: number } {
  const { reqs } = readSpec(root, pinned?.spec ?? specPath);
  const specRel = insideRepo(root, specPath);
  if (!isObject(report) || !Array.isArray(report.requirements)) throw new UsageError('the report needs a "requirements" list');
  const seen = new Map<string, Loose>();
  for (const r of report.requirements as unknown[]) {
    if (!isObject(r) || typeof r.id !== "string") throw new UsageError('each judged requirement needs an "id"');
    if (!reqs.some((q) => q.id === r.id)) throw new UsageError(`the report judges "${r.id}", which is not in the spec`);
    if (seen.has(r.id)) throw new UsageError(`the report judges ${r.id} twice`);
    if (r.status !== "met" && r.status !== "unmet" && r.status !== "unclear") throw new UsageError(`${r.id}: status must be met, unmet or unclear`);
    seen.set(r.id, r);
  }
  const missing = reqs.filter((q) => !seen.has(q.id)).map((q) => q.id);
  if (missing.length) throw new UsageError(`the report does not judge ${missing.join(", ")}; every requirement needs a verdict`);
  const out: Finding[] = [];
  for (const q of reqs) {
    const r = seen.get(q.id) ?? {};
    const note = r.note ? ` ${r.note}` : "";
    if (r.status === "unmet") out.push(finding("justice/unmet", "error", `${q.id} is not met: ${q.text}.${note}`));
    else if (r.status === "unclear") out.push(finding("justice/unclear", "warning", `${q.id} needs a human reading: ${q.text}.${note}`));
    else {
      const why = Array.isArray(r.evidence) && r.evidence.length ? r.evidence.map((e) => refute(root, e, specRel, pinned)).find(Boolean) : "no evidence was given";
      if (why) out.push(finding("justice/unproven", "error", `${q.id} is claimed as met, but ${why}.`));
    }
  }
  if (report.unrequested !== undefined && !Array.isArray(report.unrequested)) throw new UsageError('"unrequested" must be a list');
  for (const u of (report.unrequested ?? []) as unknown[]) {
    if (!isObject(u) || typeof u.summary !== "string") throw new UsageError('each unrequested item needs a "summary"');
    out.push(finding("justice/unrequested", "warning", `Nobody asked for this: ${u.summary}`, typeof u.file === "string" ? u.file : undefined, typeof u.line === "number" ? u.line : undefined));
  }
  return { findings: out, total: reqs.length, met: reqs.length - out.filter((f) => /unmet|unclear|unproven/.test(f.rule)).length };
}
