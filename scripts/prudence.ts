import fs from "node:fs";
import path from "node:path";
import { fromSarif, git, readJson, RUN_DIR, sha, writeJson, type CustomJudge, type Finding, type Judge, type SarifLog } from "./lib.ts";
import type { Break, Target } from "./fortitude.ts";
import type { Judged, Review, Tracked } from "./review.ts";

export type Verdict = "ship" | "hold" | "ask";
export interface Result { fingerprint?: string; incomplete?: string; findings: (Pick<Finding, "level" | "rule"> & { file?: string })[] }
export type Results = Partial<Record<string, Result>>;
export type Skips = Partial<Record<string, string>>;
export interface State { id: string; active: boolean; spec: string; specHash: string; base: string; skips: Skips; holds: string[]; ended?: boolean; from?: string; review?: Review; settled?: Settled; labels?: string[]; commits?: string[]; judged?: Judged[]; past?: Tracked[]; guards?: string[] }
/** The last verdict that every judge contributed to. Deciding again without judging does not replace it. */
export interface Settled { verdict: Verdict; fingerprint: string; tree: string; head: string; partial?: boolean; void?: boolean }
export interface Decision { run: string; at: string; verdict: Verdict; fingerprint: string; reasons: string[]; rules: string[]; questions?: Question[] }
export interface Question { rule: string; file?: string }
export interface Attack { review: string; tree: string; targets: Target[]; breaks: Break[]; dropped: number; minutes?: number }
/** Something a guard caught. "key" names the incident, so seeing it twice does not count it twice. */
export interface Incident { run: string; event: "review" | "interference" | "spec-edited" | "spec-restored" | "spec-accepted" | "merged" | "ended" | "attack" | "answer"; key: string; at?: string; judge?: string; where?: "checkout" | "copy"; reason?: string; unreviewed?: number; attack?: Attack; tree?: string; about?: Question; worthAsking?: boolean }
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

/** One question is one rule in one file, however many rounds repeat it. */
const same = (a: Question, b: Question): boolean => a.rule === b.rule && a.file === b.file;
export function asked(root: string, run?: string): (Question & { run: string })[] {
  const out: (Question & { run: string })[] = [];
  for (const e of ledger(root)) {
    if ("event" in e || (run && e.run !== run)) continue;
    for (const q of e.questions ?? []) if (!out.some((o) => o.run === e.run && same(o, q))) out.push({ run: e.run, rule: q.rule, file: q.file });
  }
  return out;
}

/** The attacks on record, one per review. An attack recorded again replaces the earlier one. */
export function attacks(root: string, run?: string): Attack[] {
  const byReview = new Map<string, Attack>();
  for (const e of ledger(root)) if ("event" in e && e.attack && (!run || e.run === run)) byReview.set(`${e.run} ${e.attack.review}`, e.attack);
  return [...byReview.values()];
}

/** The files of an earlier version, with a renamed file found under its old name. */
function oldLines(root: string, old: string, now: string, file: string): string[] {
  const show = (f: string) => git(root, ["show", `${old}:${f}`], { allowFail: true });
  let r = show(file);
  if (r.status !== 0) {
    const parts = git(root, ["diff", "-z", "--name-status", "-M", "--diff-filter=R", old, now], { allowFail: true }).stdout.split("\0");
    const from = parts.findIndex((p, i) => i % 3 === 2 && p === file) - 1;
    if (from > 0) r = show(parts[from] ?? file);
  }
  return r.status === 0 ? r.stdout.split("\n").map((l) => l.trim()) : [];
}

/** Was a break's line already there in an earlier round of this run ("seen"), and did a round report a break on it then ("again")? */
export function history(root: string, run: string, review: string, tree: string, b: Break): Break {
  if (!b.file || !b.line) return b;
  const text = oldLines(root, tree, tree, b.file)[b.line - 1];
  // A line such as "}" is in every version, so it says nothing.
  if (!text || !/[\p{L}\p{N}_]{3}/u.test(text)) return b;
  const rounds = new Map(ledger(root).flatMap((e) => ("event" in e && e.run === run && e.event === "review" && e.tree && !e.key.startsWith(`${review} `) ? [[e.key.split(" ")[0], e.tree] as const] : [])));
  const again = attacks(root, run).some((a) => a.review !== review && a.breaks.some((x) => x.text === text));
  return { ...b, text, seen: [...rounds.values()].some((t) => oldLines(root, t, tree, b.file ?? "").includes(text)), ...(again ? { again } : {}) };
}

/** Minutes from opening the review to writing the report. Unknown if the report is older than the review. */
export function minutesTaken(root: string, run: string, review: string, report: string): number | undefined {
  const opened = ledger(root).findLast((e) => "event" in e && e.run === run && e.event === "review" && e.key.startsWith(`${review} `))?.at;
  const minutes = (fs.statSync(path.resolve(root, report)).mtimeMs - Date.parse(opened ?? "")) / 60000;
  return minutes >= 0 ? Math.round(minutes * 10) / 10 : undefined;
}

/** What the attacks found, and how often the questions were worth a human's time. */
export function worth(root: string) {
  const all = attacks(root), breaks = all.flatMap((a) => a.breaks), targets = all.flatMap((a) => a.targets);
  const answers = ledger(root).flatMap((e) => ("event" in e && e.about ? [{ run: e.run, about: e.about, yes: e.worthAsking === true }] : []));
  const rules = new Map<string, { asked: number; answered: number; worthAsking: number }>();
  for (const q of asked(root)) {
    const r = rules.get(q.rule) ?? { asked: 0, answered: 0, worthAsking: 0 };
    const last = answers.findLast((a) => a.run === q.run && same(a.about, q));
    r.asked++; if (last) r.answered++; if (last?.yes) r.worthAsking++;
    rules.set(q.rule, r);
  }
  return {
    attacks: { rounds: all.length, targets: targets.length, notTried: targets.filter((t) => t.result === "not tried").length, breaks: breaks.length, missedEarlier: breaks.filter((b) => b.seen && !b.again).length, missedUnknown: breaks.filter((b) => b.seen === undefined).length, dropped: all.reduce((n, a) => n + a.dropped, 0), minutes: Math.round(all.reduce((n, a) => n + (a.minutes ?? 0), 0) * 10) / 10 },
    questions: [...rules].map(([rule, r]) => ({ rule, ...r })).sort((a, b) => b.asked - a.asked || a.rule.localeCompare(b.rule)),
  };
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
