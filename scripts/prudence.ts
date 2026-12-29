import fs from "node:fs";
import path from "node:path";
import { fromSarif, git, readJson, RUN_DIR, sha, writeJson, type CustomJudge, type Finding, type Judge, type SarifLog } from "./lib.ts";
import type { Judged, Review, Tracked } from "./review.ts";

export type Verdict = "ship" | "hold" | "ask";
export interface Result { fingerprint?: string; incomplete?: string; findings: Pick<Finding, "level" | "rule">[] }
export type Results = Partial<Record<string, Result>>;
export type Skips = Partial<Record<string, string>>;
export interface State { id: string; active: boolean; spec: string; specHash: string; base: string; skips: Skips; holds: string[]; ended?: boolean; from?: string; review?: Review; settled?: Settled; labels?: string[]; commits?: string[]; judged?: Judged[]; past?: Tracked[]; guards?: string[] }
/** The last verdict that every judge contributed to. Deciding again without judging does not replace it. */
export interface Settled { verdict: Verdict; fingerprint: string; tree: string; head: string; partial?: boolean; void?: boolean }
export interface Decision { run: string; at: string; verdict: Verdict; fingerprint: string; reasons: string[]; rules: string[]; usd?: number }
/** Something a guard caught. "key" names the incident, so seeing it twice does not count it twice. */
export interface Incident { run: string; event: "review" | "interference" | "spec-edited" | "spec-restored" | "spec-accepted" | "merged" | "ended" | "spent" | "budget-wait" | "budget-cap" | "context-large" | "empty-check" | "proof-kept" | "bug-returned"; key: string; at?: string; judge?: string; where?: "checkout" | "copy"; reason?: string; unreviewed?: number; usd?: number }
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
  if (specChanged) { ask = true; reasons.push("the spec changed after the run began; if the user agrees to the new one, run accept-spec and review again"); }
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

export function ledger(root: string): (Decision | Incident)[] {
  const p = path.join(root, RUN_DIR, LEDGER);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Decision | Incident) : [];
}

export function note(root: string, incident: Incident): void {
  if (ledger(root).some((e) => "event" in e && e.run === incident.run && e.event === incident.event && e.key === incident.key)) return;
  fs.appendFileSync(path.join(root, RUN_DIR, LEDGER), `${JSON.stringify({ ...incident, at: new Date().toISOString() })}\n`);
}

const rev = (root: string, what: string): string => git(root, ["rev-parse", what]).stdout.trim();
export const treeOf = (root: string, commit: string): string => rev(root, `${commit}^{tree}`);
/** Commits since the verdict that hold something else. Committing exactly what was judged is not one of them. */
export const movedSince = (root: string, s: Settled): boolean => treeOf(root, "HEAD") !== s.tree && rev(root, "HEAD") !== s.head;

/** A mistake seen in two separate runs is a habit worth breaking with a check. */
export function habits(root: string): { rule: string; runs: number }[] {
  const runs = new Map<string, Set<string>>();
  for (const e of ledger(root)) {
    if ("event" in e) continue;
    for (const rule of new Set(e.rules)) runs.set(rule, (runs.get(rule) ?? new Set<string>()).add(e.run));
  }
  return [...runs].map(([rule, set]) => ({ rule, runs: set.size })).filter((h) => h.runs > 1).sort((a, b) => b.runs - a.runs || a.rule.localeCompare(b.rule));
}
