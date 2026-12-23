import fs from "node:fs";
import path from "node:path";
import { finding, git, insideRepo, runShell, UsageError } from "./lib.mjs";

const REQ = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(?:\*\*)?\[?([A-Z][A-Z0-9]{0,7}-?\d+)\]?(?:\*\*)?\s*[:.)\-]?\s+(\S.*)$/;

export function readSpec(root, specPath) {
  const p = path.resolve(root, specPath);
  if (!fs.existsSync(p)) throw new UsageError(`spec not found: ${specPath}`);
  const text = fs.readFileSync(p, "utf8");
  const reqs = [];
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    const m = !fenced && REQ.exec(line);
    if (!m) continue;
    if (reqs.some((r) => r.id === m[1])) throw new UsageError(`${specPath}: requirement ${m[1]} appears twice`);
    reqs.push({ id: m[1], text: m[2].trim() });
  }
  if (!reqs.length) throw new UsageError(`${specPath} has no labelled requirements. Write each as a list item, such as "- R1: Users can reset their password".`);
  return { text, reqs };
}

/** Returns null when the evidence holds, otherwise the reason it does not. */
function refute(root, e, specRel) {
  if (e && typeof e.absent === "string") {
    if (e.absent.trim().length < 4) return "the absent text is too short to prove anything";
    const r = git(root, ["grep", "--untracked", "-lF", "-e", e.absent, "--", ".", ":(exclude).aquinas", ...(specRel ? [`:(exclude)${specRel}`] : [])], { allowFail: true });
    if (r.status > 1) return `could not search for "${e.absent}"`;
    return r.status === 1 ? null : `"${e.absent}" is still in ${r.stdout.trim().split("\n")[0]}`;
  }
  if (e && typeof e.run === "string") {
    if (typeof e.output !== "string" || !e.output.trim()) return `"${e.run}" does not say what output proves it`;
    const r = runShell(root, e.run, 300);
    if (r.status !== 0) return `"${e.run}" exited ${r.status ?? "on a signal"}`;
    return r.output.includes(e.output.trim()) ? null : `"${e.run}" did not print "${e.output}"`;
  }
  if (!e || typeof e.file !== "string" || typeof e.quote !== "string") return "evidence needs file and quote, run and output, or absent";
  const quote = e.quote.trim();
  if (quote.replace(/\s/g, "").length < 6) return `the quote "${quote}" is too short to prove anything`;
  const rel = insideRepo(root, e.file);
  if (!rel) return `${e.file} is outside the repository`;
  if (rel === specRel) return "the spec cannot be evidence for itself";
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return `${e.file} does not exist`;
  const squash = (s) => s.replace(/\s+/g, " ").trim();
  return squash(fs.readFileSync(abs, "utf8")).includes(squash(quote)) ? null : `${e.file} does not contain "${quote}"`;
}

/** Turn a judge's report into findings, checking each piece of evidence instead of trusting it. */
export function justice(root, specPath, report) {
  const { reqs } = readSpec(root, specPath);
  const specRel = insideRepo(root, specPath);
  if (!Array.isArray(report?.requirements)) throw new UsageError('the report needs a "requirements" list');
  const seen = new Map();
  for (const r of report.requirements) {
    if (!reqs.some((q) => q.id === r?.id)) throw new UsageError(`the report judges "${r?.id}", which is not in the spec`);
    if (seen.has(r.id)) throw new UsageError(`the report judges ${r.id} twice`);
    if (!["met", "unmet", "unclear"].includes(r.status)) throw new UsageError(`${r.id}: status must be met, unmet or unclear`);
    seen.set(r.id, r);
  }
  const missing = reqs.filter((q) => !seen.has(q.id)).map((q) => q.id);
  if (missing.length) throw new UsageError(`the report does not judge ${missing.join(", ")}; every requirement needs a verdict`);
  const out = [];
  for (const q of reqs) {
    const r = seen.get(q.id);
    const note = r.note ? ` ${r.note}` : "";
    if (r.status === "unmet") out.push(finding("justice/unmet", "error", `${q.id} is not met: ${q.text}.${note}`));
    else if (r.status === "unclear") out.push(finding("justice/unclear", "warning", `${q.id} needs a human reading: ${q.text}.${note}`));
    else {
      const why = Array.isArray(r.evidence) && r.evidence.length ? r.evidence.map((e) => refute(root, e, specRel)).find(Boolean) : "no evidence was given";
      if (why) out.push(finding("justice/unproven", "error", `${q.id} is claimed as met, but ${why}.`));
    }
  }
  if (report.unrequested !== undefined && !Array.isArray(report.unrequested)) throw new UsageError('"unrequested" must be a list');
  for (const u of report.unrequested ?? []) {
    if (typeof u?.summary !== "string") throw new UsageError('each unrequested item needs a "summary"');
    out.push(finding("justice/unrequested", "warning", `Nobody asked for this: ${u.summary}`, u.file, u.line));
  }
  return { findings: out, total: reqs.length, met: reqs.length - out.filter((f) => /unmet|unclear|unproven/.test(f.rule)).length };
}
