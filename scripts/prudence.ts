import fs from "node:fs";
import path from "node:path";
import { fromSarif, readJson, RUN_DIR, sha, writeJson, type CustomJudge, type Finding, type Judge, type SarifLog } from "./lib.ts";

export type Verdict = "ship" | "hold" | "ask";
export interface Result { fingerprint?: string; incomplete?: string; findings: Pick<Finding, "level" | "rule">[] }
export type Results = Partial<Record<string, Result>>;
export type Skips = Partial<Record<string, string>>;
export interface State { id: string; active: boolean; spec: string; specHash: string; base: string; skips: Skips; holds: string[] }
export interface Decision { run: string; at: string; verdict: Verdict; fingerprint: string; reasons: string[]; rules: string[] }
interface Scales { judges: readonly string[]; results: Results; skips: Skips; fingerprint: string; specChanged: boolean; rounds: number; maxRounds: number }

export const JUDGES: readonly Judge[] = ["temperance", "justice", "fortitude"];

/** The three built-in judges, then the team's own. Custom judges add to the bench; they never replace it. */
export const bench = (custom: readonly CustomJudge[]): string[] => [...JUDGES, ...custom.map((j) => j.name)];
export const resultFile = (judge: string): string => ((JUDGES as readonly string[]).includes(judge) ? `${judge}.sarif` : `judge-${judge}.sarif`);

/**
 * Prudence weighs; it never acquits. There is deliberately no argument that turns
 * a failure into a pass: errors hold, and anything unsettled goes to a human.
 */
export function weigh({ judges, results, skips, fingerprint, specChanged, rounds, maxRounds }: Scales): { verdict: Verdict; reasons: string[] } {
  const reasons: string[] = [];
  let hold = false, ask = false;
  for (const tool of judges) {
    const r = results[tool];
    if (r?.fingerprint !== fingerprint && skips[tool]) { ask = true; reasons.push(`${tool} was skipped: ${skips[tool]}`); continue; }
    if (r?.fingerprint !== fingerprint) { hold = true; reasons.push(r ? `${tool} judged an older version of this change; run it again` : `${tool} has not run`); continue; }
    if (r.incomplete) { hold = true; reasons.push(`${tool} is incomplete: ${r.incomplete}`); }
    const errors = r.findings.filter((f) => f.level === "error").length;
    const warnings = r.findings.filter((f) => f.level === "warning").length;
    if (errors) { hold = true; reasons.push(`${tool}: ${errors} failure(s)`); }
    if (warnings) { ask = true; reasons.push(`${tool}: ${warnings} question(s) for a human`); }
  }
  if (specChanged) { ask = true; reasons.push("the spec changed after the run began, so a human should confirm the new one"); }
  if (hold && rounds >= maxRounds) { ask = true; hold = false; reasons.push(`${rounds} rounds have failed; stop fixing and ask a human`); }
  return { verdict: hold ? "hold" : ask ? "ask" : "ship", reasons };
}

export function loadResults(root: string, judges: readonly string[]): Results {
  const out: Results = {};
  for (const tool of judges) {
    const doc = readJson<SarifLog>(root, resultFile(tool));
    if (!doc) continue;
    const props = doc.runs?.[0]?.properties ?? {};
    const text = (v: unknown) => (typeof v === "string" ? v : undefined);
    out[tool] = { fingerprint: text(props.fingerprint), incomplete: text(props.incomplete), findings: fromSarif(JSON.stringify(doc), resultFile(tool)) };
  }
  return out;
}

export function specChanged(root: string, state: State): boolean {
  const p = path.resolve(root, state.spec);
  return !fs.existsSync(p) || sha(fs.readFileSync(p, "utf8")) !== state.specHash;
}

const LEDGER = "ledger.jsonl";
export function record(root: string, entry: Decision): void {
  writeJson(root, "decision.json", entry);
  fs.appendFileSync(path.join(root, RUN_DIR, LEDGER), `${JSON.stringify(entry)}\n`);
}

/** A mistake seen in two separate runs is a habit worth breaking with a check. */
export function habits(root: string): { rule: string; runs: number }[] {
  const p = path.join(root, RUN_DIR, LEDGER);
  if (!fs.existsSync(p)) return [];
  const runs = new Map<string, Set<string>>();
  for (const line of fs.readFileSync(p, "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(line) as Decision;
    for (const rule of new Set(e.rules)) runs.set(rule, (runs.get(rule) ?? new Set<string>()).add(e.run));
  }
  return [...runs].map(([rule, set]) => ({ rule, runs: set.size })).filter((h) => h.runs > 1).sort((a, b) => b.runs - a.runs || a.rule.localeCompare(b.rule));
}
