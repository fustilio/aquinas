#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  compare, CONFIG, DEFAULTS, errorText, finding, fromSarif, git, insideRepo, loadConfig, parseConfig, readChange, readJson, repoRoot, resolveBase, RUN_DIR, sha, snapshot, STATIONS, toSarif, UsageError, VERSION, writeJson,
  type Change, type Check, type Finding, type Loose, type SarifLog,
} from "./lib.ts";
import { isProtected, temperance } from "./temperance.ts";
import { unfinished } from "./circumspection.ts";
import { reproduce, runChecks, weakenedGates } from "./fortitude.ts";
import { capture, changedProofs, keepFixed, KEPT, persevere, wait, waiting, type Named } from "./perseverance.ts";
import { justice, readSpec } from "./justice.ts";
import { bench, habits, ledger, loadResults, movedSince, note, record, resultFile, specChanged, treeOf, weigh, type Decision, type Settled, type State } from "./prudence.ts";
import { agentTranscript, contextOf, dollars, loadSpend, measured, meter, promptOf, running, started, stopped } from "./budget.ts";
import { CHECKS, closeTrees, counts, holdsRun, isPublished, judgedNow, judgeTree, LABEL, lockedSpec, noteLandings, noteMerge, onBranch, openReview, restoreTree, track, treePath } from "./review.ts";

const HELP = `aquinas ${VERSION}: a harness for agent-led development

  aquinas init                                   write ${CONFIG}
  aquinas prudence start --spec <file>           begin a run
  aquinas prudence review                        pin the change and give each judge its own copy
  aquinas prudence accept-spec --reason <why>    take a changed spec, once the user has agreed
  aquinas prudence skip <tool> --reason <why>    leave a tool out, on the record
  aquinas prudence decide                        ship, hold or ask
  aquinas prudence status | habits | counts | handoff | end
  aquinas temperance                             size limits and protected paths
  aquinas justice list                           the requirements to judge
  aquinas justice --report <file>                check a judge's report and its evidence
  aquinas fortitude [--attack <file>] [--sarif <file>...]
                                                 weakened gates, your checks, reproduced breaks
  aquinas fortitude keep                         turn the proof of each fixed bug into a check
  aquinas fortitude set-aside <proof> --reason <why>   give one up, once the user has agreed
  aquinas judge <name> --sarif <file>            record the result of a judge you added
  aquinas stations                               the tools this repository plugs in
  aquinas gate [--base <ref>] [--out <file>] [--fail-on error|warning]
  aquinas gate --install                         run the gate before every git push, and label a run's commits

Options: --base <ref>, --json
Exit codes: 0 pass or ship, 1 hold, 2 ask a human, 3 could not run`;

interface Options {
  base?: string; spec?: string; report?: string; attack?: string; reason?: string; out?: string; "fail-on"?: string; sarif?: string[]; json?: boolean; install?: boolean; pushed?: boolean; help?: boolean;
}
type Command = (args: string[], opts: Options) => number;

const say = (s = ""): void => { process.stdout.write(`${s}\n`); };
const EXIT = { ship: 0, hold: 1, ask: 2 };
const worst = (found: Finding[]): number => (found.some((f) => f.level === "error") ? 1 : found.some((f) => f.level === "warning") ? 2 : 0);

function show(findings: Finding[]): void {
  for (const f of findings) say(`  ${f.level === "error" ? "FAIL" : f.level === "warning" ? "ASK " : "note"}  ${f.file ? `${f.file}:${f.line}  ` : ""}${f.rule}\n        ${f.message.replace(/\n/g, "\n        ")}`);
}

function readText(root: string, file: string): string {
  if (!fs.existsSync(path.resolve(root, file))) throw new UsageError(`file not found: ${file}`);
  return fs.readFileSync(path.resolve(root, file), "utf8");
}

function readInput(root: string, file: string): unknown {
  try { return JSON.parse(readText(root, file)); } catch (e) { throw e instanceof UsageError ? e : new UsageError(`${file} is not valid JSON: ${errorText(e)}`); }
}

/** What another tool found, and whether it ran at all. */
function readSarif(root: string, file: string): { findings: Finding[]; empty: Finding[] } {
  const text = readText(root, file);
  return { findings: fromSarif(text, file), empty: unfinished(JSON.parse(text) as SarifLog, file) };
}

/** Counted once for each check in a run, however many rounds repeat it. */
function noteEmpty(root: string, state: State | null, names: string[]): void {
  if (state) for (const name of names) note(root, { run: state.id, event: "empty-check", key: name });
}
const noteProofs = (root: string, state: State | null, event: "proof-kept" | "bug-returned", names: string[]): void => { if (state) for (const key of names) note(root, { run: state.id, event, key }); };

/** This run's proofs that still wait for a fix. Without a run, those that no run claims. */
const openProofs = (root: string, state: State | null): Named[] => waiting(root).filter((p) => (state && p.by ? (state.labels ?? [state.id]).includes(p.by) : !state && !p.by));

/** Keeping comes before the review is pinned, so that the judges see the proofs and they are committed with the fix. */
function keepProofs(root: string, state: State | null, quiet = false): number {
  const { kept, left } = keepFixed(root, openProofs(root, state));
  noteProofs(root, state, "proof-kept", kept.map((p) => p.name));
  if (!quiet) for (const l of [...kept.map((p) => `Kept as a check: ${p.title}\n  ${KEPT}/${p.name}. Commit it with the fix.`), ...left.map((l) => `Not kept: ${l}`)]) say(l);
  return left.length;
}

function sayQuiet(quiet: string[]): void {
  if (quiet.length) say(`  note  passed on the exit code alone, without saying what was tested: ${quiet.join(", ")}`);
}

function context(opts: Options) {
  const root = repoRoot();
  const config = loadConfig(root);
  const state = readJson<State>(root, "state.json");
  const change = readChange(root, opts.base ?? state?.base ?? config.base);
  if (change.empty) throw new UsageError(`nothing to judge: no changes against ${change.base}`);
  return { root, config, state, change };
}

/** Where a judge's claims are checked: its own pinned copy during a run, the checkout otherwise. */
function bar(judge: string, opts: Options) {
  const root = repoRoot();
  const config = loadConfig(root);
  const state = openRun(root);
  if (!state) { const c = context(opts); return { ...c, state: null, at: root, restore: undefined }; }
  noticeSpecEdit(root, state);
  const at = judgeTree(root, state, judge, readChange(root, state.base).fingerprint);
  if (!state.review) throw new UsageError('no review is open: run "prudence review" first');
  const { base, from, tree, checks } = state.review;
  // The checks were fixed when the review opened, so editing the config meanwhile cannot drop one.
  return { root, config: { ...config, checks }, state, change: compare(root, base, from, tree), at, restore: () => restoreTree(root, state, judge) };
}

const isOver = (s: State): boolean => s.ended ?? !s.active;
function openRun(root: string): State | null {
  const state = readJson<State>(root, "state.json");
  return state && !isOver(state) ? state : null;
}

/** One spelling for a spec, symlinks resolved, so that every later comparison agrees. */
const specPath = (root: string, spec: string): string => insideRepo(root, spec) ?? path.resolve(root, spec);

/** Counts each edit of the spec once, from the moment the first review began. */
function noticeSpecEdit(root: string, state: State): boolean {
  const changed = specChanged(root, state);
  if (!state.review) return changed;
  const p = path.resolve(root, state.spec);
  const now = fs.existsSync(p) ? sha(fs.readFileSync(p, "utf8")) : "deleted";
  const seen = ledger(root).flatMap((e) => ("event" in e && e.run === state.id && e.event.startsWith("spec-") ? [e] : []));
  const last = seen.at(-1);
  if (changed && !(last?.event === "spec-edited" && last.key.startsWith(now))) note(root, { run: state.id, event: "spec-edited", key: `${now} ${seen.length}` });
  if (!changed && last?.event === "spec-edited") note(root, { run: state.id, event: "spec-restored", key: `${now} ${seen.length}` });
  return changed;
}

function publish(root: string, tool: string, findings: Finding[], change: Change, opts: Options, extra: Loose = {}): void {
  const doc = toSarif(tool, findings, { fingerprint: change.fingerprint, ...extra });
  writeJson(root, resultFile(tool), doc);
  if (opts.json) say(JSON.stringify(doc, null, 2));
}

/** The label lets the gate and the counts recognise a run's commits. Failing to add it must never cost anyone a commit. */
const LABEL_HOOK = { name: "commit-msg", args: 'label "$1"', done: "Commits made during a run now carry its label", ifMoved: "exit 0", after: "|| true" };
/** "git cherry-pick", "git revert" and "git am" skip commit-msg, so they are caught by these. */
const PICK_HOOK = { ...LABEL_HOOK, name: "prepare-commit-msg", args: 'label "$1" "${2:-none}"' };
const MAIL_HOOK = { ...LABEL_HOOK, name: "applypatch-msg", args: 'label "$1" mail' };
const GATE_HOOK = { name: "pre-push", args: "gate --pushed", done: "The gate now runs before every push from this clone", ifMoved: "exit 1", after: "|| exit 1" };
type Hook = typeof LABEL_HOOK;
const hookFile = (root: string, name: string): string => path.resolve(root, git(root, ["rev-parse", "--git-path", `hooks/${name}`]).stdout.trim());
const labelled = (root: string): boolean => { const f = hookFile(root, LABEL_HOOK.name); return fs.existsSync(f) && /aquinas\.ts'? label /.test(fs.readFileSync(f, "utf8")); };

/** Never overwrites a hook: teams often have one already, so they get the line to add instead. */
function installHook(root: string, hook: Hook): string | null {
  const file = hookFile(root, hook.name);
  const script = fileURLToPath(import.meta.url).replace(/'/g, "'\\''");
  const line = `node '${script}' ${hook.args}`;
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, "utf8");
    if (text.includes(line)) { say(`The ${hook.name} hook is already installed.`); return null; }
    // A hook this tool wrote earlier is ours to update, unless someone has added to it.
    if (!/^#!\/bin\/sh\n# Installed by aquinas\..*\nif \[ ! -f '.*' \]; then\n  echo "aquinas has moved\..*\n  exit [01]\nfi\nnode '.*' (?:gate|label) .*\n$/.test(text)) return `a ${hook.name} hook already exists at ${file}. Add this line to it:\n  ${line} ${hook.after}`;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh
# Installed by aquinas. Delete this file to remove it.
if [ ! -f '${script}' ]; then
  echo "aquinas has moved. Run 'aquinas gate --install' again after deleting this hook: $0" >&2
  ${hook.ifMoved}
fi
${line} ${hook.after}
`, { mode: 0o755 });
  say(`${hook.done}: ${file}`);
  return null;
}

function installGate(root: string): number {
  const problems = [LABEL_HOOK, PICK_HOOK, MAIL_HOOK, GATE_HOOK].flatMap((h) => installHook(root, h) ?? []);
  if (problems.length) throw new UsageError(problems.join("\n"));
  return 0;
}

function sayLandings(found: { unreviewed: number }): void {
  if (found.unreviewed) say(`Warning: ${found.unreviewed} run(s) merged with something that no verdict covered.`);
}

/** Git hands a pre-push hook one line for each ref: local name, local commit, remote name, remote commit. */
function pushedCommits(root: string): string[] {
  const lines = fs.readFileSync(0, "utf8").split("\n").filter(Boolean);
  // Another hook, such as the one from git-lfs, may have read the list first. Then judge what is checked out.
  if (!lines.length) return [git(root, ["rev-parse", "HEAD"]).stdout.trim()];
  return lines.flatMap((l) => l.split(" ")[1] ?? []).filter((c) => /[1-9a-f]/.test(c)).map((c) => git(root, ["rev-parse", `${c}^{commit}`]).stdout.trim());
}

/** A settled verdict covers only what was judged, so later commits need a new one before they leave this machine. */
function unjudged(root: string, commits: string[]): Finding[] {
  const state = openRun(root);
  const settled = state?.settled;
  if (!state || !settled) return [];
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  // Without labels, the checked-out commit is the only clue to the run's work.
  const ours = (c: string) => c === "HEAD" || (c === head && !labelled(root)) || holdsRun(root, state, c);
  const pending = commits.filter((c) => ours(c) && !isPublished(root, c, state.base));
  if (!pending.length) return [];
  if (!settled.void && pending.every((c) => treeOf(root, c) === settled.tree)) return settled.verdict === "hold" ? [finding("prudence/held", "warning", "The last verdict on these commits was HOLD.")] : [];
  return [finding("prudence/unjudged-commits", settled.verdict === "hold" ? "warning" : "error", `The commits here are not what the last verdict (${settled.verdict.toUpperCase()}) covered, so it does not stand for them. Run prudence review and judge again, or prudence end if this is other work.`)];
}

const commands: Record<string, Command> = {
  init() {
    const root = repoRoot();
    const p = path.join(root, CONFIG);
    if (fs.existsSync(p)) throw new UsageError(`${CONFIG} already exists`);
    const checks: Check[] = [];
    const pkg = path.join(root, "package.json");
    if (fs.existsSync(pkg)) {
      const scripts = (JSON.parse(fs.readFileSync(pkg, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
      const pm = ["bun.lock", "bun.lockb"].some((f) => fs.existsSync(path.join(root, f))) ? "bun" : fs.existsSync(path.join(root, "pnpm-lock.yaml")) ? "pnpm" : fs.existsSync(path.join(root, "yarn.lock")) ? "yarn" : "npm";
      for (const s of ["typecheck", "lint", "test"]) if (scripts[s] && !/no test specified/.test(scripts[s])) checks.push({ name: s, run: `${pm} run ${s}` });
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `${JSON.stringify({ limits: DEFAULTS.limits, protect: DEFAULTS.protect, checks }, null, 2)}\n`);
    say(`Wrote ${CONFIG} with ${checks.length ? `checks: ${checks.map((c) => c.name).join(", ")}` : "no checks. Add your test and lint commands under \"checks\""}.`);
    return 0;
  },

  temperance(_, opts) {
    const { root, config, change } = context(opts);
    const { findings, stats } = temperance(change, config);
    publish(root, "temperance", findings, change, opts, { stats });
    if (!opts.json) { say(`temperance: ${stats.files} file(s), ${stats.lines} line(s), ${findings.length} finding(s)`); show(findings); }
    return worst(findings);
  },

  justice([sub], opts) {
    const root = repoRoot();
    const spec = opts.spec ?? readJson<State>(root, "state.json")?.spec;
    if (!spec) throw new UsageError("no spec: pass --spec <file> or begin with prudence start");
    const run = openRun(root);
    if (run && specPath(root, spec) !== run.spec) throw new UsageError(`this run is judged against ${run.spec}, not ${spec}`);
    if (sub === "list") {
      const { reqs } = readSpec(root, spec);
      if (opts.json) say(JSON.stringify(reqs, null, 2)); else for (const r of reqs) say(`${r.id}: ${r.text}`);
      return 0;
    }
    if (sub) throw new UsageError(`unknown justice command: ${sub}`);
    if (!opts.report) throw new UsageError("justice needs --report <file>");
    const { change, at, restore } = bar("justice", opts);
    const { findings, total, met } = justice(at, run?.spec ?? spec, readInput(root, opts.report), restore && run?.review && { spec: lockedSpec(at), pin: run.review.pin, restore });
    publish(root, "justice", findings, change, opts, { spec, specHash: run?.specHash ?? sha(readText(root, spec)), met, total });
    if (!opts.json) { say(`justice: ${met} of ${total} requirement(s) met with proof, ${findings.length} finding(s)`); show(findings); }
    return worst(findings);
  },

  fortitude([sub, name], opts) {
    if (sub === "keep") { const root = repoRoot(); return keepProofs(root, openRun(root)) ? 1 : 0; }
    if (sub === "set-aside") {
      const root = repoRoot(), open = openProofs(root, openRun(root)), p = open.find((o) => o.name === name);
      if (!p) throw new UsageError(open.length ? `name one of: ${open.map((o) => o.name).join(", ")}` : "no proof is waiting for a fix");
      if (!opts.reason?.trim()) throw new UsageError("set-aside needs --reason, saying what the user agreed to");
      wait(root, { ...p, aside: opts.reason.trim() });
      say(`${p.title}: set aside. It stays a question for a human, so the verdict cannot be "ship" in this run.`);
      return 0;
    }
    if (sub) throw new UsageError(`unknown fortitude command: ${sub}`);
    const { root, config, change, state, at, restore } = bar("fortitude", opts);
    const findings = [...weakenedGates(change), ...changedProofs(change)];
    // bar() has already noted whether the checkout moved, so do not count that again here.
    const room = state ? judgeTree(root, state, CHECKS, change.fingerprint) : at;
    const reset = state ? () => restoreTree(root, state, CHECKS) : undefined;
    let dropped: string[] = [], saved: Named[] = [];
    if (opts.attack) {
      const r = reproduce(at, readInput(root, opts.attack), restore);
      findings.push(...r.kept); dropped = r.dropped;
      saved = capture(root, at, room, r.breaks, state?.id, reset);
    }
    const changed = new Set(change.files.map((f) => f.path));
    for (const file of opts.sarif ?? []) {
      const { findings: found, empty } = readSarif(root, file);
      findings.push(...empty);
      if (empty.length) noteEmpty(root, state, [path.basename(file)]);
      for (const f of found) {
        if (f.file && path.isAbsolute(f.file)) f.file = insideRepo(at, f.file) ?? insideRepo(root, f.file) ?? f.file;
        if (!f.file || changed.has(f.file)) findings.push(f);
      }
    }
    const proofs = persevere(root, room, (state ? openProofs(root, state) : []).filter((p) => !saved.some((s) => s.name === p.name)), reset);
    findings.push(...proofs.findings);
    noteProofs(root, state, "bug-returned", proofs.back);
    const { findings: failed, quiet, caught } = runChecks(room, config.checks);
    findings.push(...failed);
    noteEmpty(root, state, caught);
    const altered = snapshot(room) !== change.tree;
    reset?.();
    if (altered) {
      throw new UsageError("running the checks changed files in the repository, so no verdict would hold. Ignore their output in .gitignore, or stop them writing it");
    }
    const incomplete = opts.attack ? undefined : "nobody has tried to break the change; pass --attack <file>";
    publish(root, "fortitude", findings, change, opts, { checks: config.checks.map((c) => c.name), quiet, dropped, ...(incomplete ? { incomplete } : {}) });
    if (!opts.json) {
      say(`fortitude: ${config.checks.length} check(s) run, ${findings.length} finding(s)${proofs.ran ? `, ${proofs.ran} kept proof(s) rerun` : ""}${dropped.length ? `, ${dropped.length} unproven claim(s) dropped` : ""}`);
      show(findings);
      for (const d of dropped) say(`  dropped  ${d}`);
      for (const p of saved) say(p.stuck ? `  note  the proof cannot become a check, because ${p.stuck}: ${p.title}` : `  saved  ${p.title}\n        Once it is fixed, "aquinas fortitude keep" makes the proof a lasting check.`);
      sayQuiet([...quiet, ...proofs.quiet]);
      if (state && !config.setup && findings.some((f) => f.rule === "fortitude/check-failed")) say(`  note  checks ran in ${path.relative(root, room)}. If they only lack installed files, set "setup" in ${CONFIG}`);
      if (!config.checks.length) say(`  note  no checks are configured in ${CONFIG}`);
      if (incomplete) say(`  note  incomplete: ${incomplete}`);
    }
    return worst(findings) || (incomplete ? 1 : 0);
  },

  judge([name], opts) {
    const known = loadConfig(repoRoot()).judges.map((j) => j.name);
    if (!name || !known.includes(name)) throw new UsageError(known.length ? `name one of your judges: ${known.join(", ")}` : `no judges are configured; add them under "judges" in ${CONFIG}`);
    if (!opts.sarif?.length) throw new UsageError(`judge ${name} needs --sarif <file>; an empty result is a valid pass`);
    const { root, change, state } = bar(name, opts);
    const read = opts.sarif.map((file) => readSarif(root, file));
    const findings = read.flatMap((r) => [...r.findings, ...r.empty]);
    if (read.some((r) => r.empty.length)) noteEmpty(root, state, [name]);
    publish(root, name, findings, change, opts);
    if (!opts.json) { say(`${name}: ${findings.length} finding(s)`); show(findings); }
    return worst(findings);
  },

  stations(_, opts) {
    const { stations, judges } = loadConfig(repoRoot());
    if (opts.json) { say(JSON.stringify({ stations, judges }, null, 2)); return 0; }
    for (const s of STATIONS) say(`${s}: ${stations[s] ?? "(not set: ask the user)"}`);
    for (const j of judges) say(`judge ${j.name}: ${j.use}`);
    return 0;
  },

  prudence([sub, arg], opts) {
    if (sub === "start") {
      const root = repoRoot();
      const config = loadConfig(root);
      if (!opts.spec) throw new UsageError("prudence start needs --spec <file>");
      const { text, reqs } = readSpec(root, opts.spec);
      const base = resolveBase(root, opts.base ?? config.base);
      const from = readChange(root, base).from;
      const before = readJson<State>(root, "state.json");
      const spec = specPath(root, opts.spec);
      const found = before ? noteLandings(root, before) : { merged: false, unreviewed: 0 };
      const landed = found.merged;
      sayLandings(found);
      // A new run is not a way round the lock: the same work with an edited spec still needs the user's yes.
      const edited = before ? noticeSpecEdit(root, before) : false;
      const swapped = !!before && (isOver(before) ? edited && (before.spec === spec || !fs.existsSync(path.resolve(root, before.spec))) : sha(text) !== before.specHash);
      if (before?.review && !landed && swapped) {
        if (!opts.reason?.trim()) { say(`ASK  ${spec} is not the spec that was locked when review started. Show the user what changed. If they agree, start again with --reason "<what they said>".`); return 2; }
        note(root, { run: before.id, event: "spec-accepted", key: `${sha(text)} ${new Date().toISOString()}`, reason: opts.reason.trim() });
      }
      // Starting again on unfinished work takes over its verdict and its commits. Otherwise the earlier run is kept, to spot its merge later.
      const carry = before && !isOver(before) && !landed ? before : undefined;
      const settled = carry?.settled;
      // Work that already had its SHIP is a run of its own, even if nobody ended it. The gate still watches its commits.
      const done = carry?.settled?.verdict === "ship" && !carry.settled.void;
      const past = [...(before?.past ?? []), ...(before && (!carry || done) ? track(before) : [])];
      const guards = carry && [...(carry.guards ?? []), ...(done ? [carry.id] : [])];
      if (before && !isOver(before) && (!carry || done)) note(root, { run: before.id, event: "ended", key: before.id });
      closeTrees(root);
      for (const f of [...bench(config.judges).map(resultFile), "decision.json"]) fs.rmSync(path.join(root, RUN_DIR, f), { force: true });
      const id = `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}-${sha(`${process.pid}${process.hrtime.bigint()}`).slice(0, 4)}`;
      writeJson(root, "state.json", { id, active: true, spec, specHash: sha(text), base, from, skips: {}, holds: [], ended: false, settled, labels: [...((!done && carry?.labels) || []), id], commits: done ? [] : carry?.commits, judged: done ? [] : carry?.judged, past, guards });
      if (!labelled(root)) say("Commits will not be labelled, so merges of this run may not be recognised. Install the hooks with: aquinas gate --install");
      say(`Run ${id} started: ${reqs.length} requirement(s), judged against ${base}.`);
      say(`Limits: ${config.limits.files} files, ${config.limits.lines} lines, ${config.limits.rounds} failed rounds.`);
      return 0;
    }
    if (sub === "habits") {
      const list = habits(repoRoot());
      if (opts.json) say(JSON.stringify(list, null, 2));
      else if (!list.length) say("No finding has recurred across runs yet.");
      else { say("Seen in more than one run. Turn each into a type, lint rule or test:"); for (const h of list) say(`  ${h.runs} runs  ${h.rule}`); }
      return 0;
    }
    const root = repoRoot();
    const saved = readJson<State>(root, "state.json");
    if (sub === "counts") {
      if (saved) noteLandings(root, saved);
      const c = counts(root);
      if (opts.json) { say(JSON.stringify(c, null, 2)); return 0; }
      say(`Judge interference: ${c.interference} in ${c.reviews} review(s) (${c.interferenceInCheckout} in the checkout, ${c.interferenceInCopy} in a judge's copy)`);
      say(`Spec edits after review started: ${c.specEditsAfterReview}`);
      say(`Runs merged with unreviewed work: ${c.unreviewedMerges} of ${c.merges} seen merged`);
      say(`Finished runs with no merge seen: ${c.runsWithNoMergeSeen}`);
      say(`Checks that exited as a success but tested nothing: ${c.emptyChecks}${c.emptyChecks ? ` (${Object.entries(c.emptyCheckNames).map(([name, n]) => `${name} ${n}`).join(", ")})` : ""}`);
      say(`Proven breaks kept as checks: ${c.proofsKept}; fixed bugs caught coming back: ${c.bugsReturned}`);
      say(c.meteredRuns ? `Spend, at API prices: ${dollars(c.usd)} over ${c.meteredRuns} metered run(s), ${dollars(c.usdPerRun ?? 0)} a run; ${c.reproducedBreaks} reproduced break(s)${c.usdPerBreak === null ? "" : `, ${dollars(c.usdPerBreak)} a break`}${c.unmeteredRuns ? `; ${c.unmeteredRuns} run(s) not measured` : ""}` : `Spend: not measured${c.unmeteredRuns ? ` in any of ${c.unmeteredRuns} run(s)` : " yet"}`);
      say(`Budget limits hit: ${c.budgetWaits} agent(s) told to wait, ${c.budgetAsks} ask(s) past the cap, ${c.largeContextStarts} run(s) started in a large session`);
      return 0;
    }
    if (!saved) throw new UsageError("no run: begin with prudence start --spec <file>");
    const state = saved;
    if (sub === "end") {
      noticeSpecEdit(root, state);
      const found = noteLandings(root, state);
      sayLandings(found);
      note(root, { run: state.id, event: "ended", key: state.id });
      const spent = measured(root, state.id);
      if (spent) note(root, { run: state.id, event: "spent", key: state.id, usd: Math.round(spent.usd * 100) / 100 });
      const lost = openProofs(root, state).filter((p) => !p.aside);
      if (lost.length) say(`Warning: ${lost.length} proven break(s) of this run never became a check: ${lost.map((p) => p.title).join("; ")}`);
      if (!found.merged && state.settled && movedSince(root, state.settled)) say("Warning: this run ends with commits that no verdict covered.");
      closeTrees(root);
      writeJson(root, "state.json", { ...state, active: false, ended: true });
      say(`Run ${state.id} ended.`);
      return 0;
    }
    if (sub === "handoff") {
      const spent = measured(root, state.id);
      const last = readJson<Decision>(root, "decision.json");
      const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
      const lines = [
        `# Handoff for Aquinas run ${state.id}`, "",
        "A fresh session can carry on from this note instead of re-reading the old conversation.", "",
        `- Branch: ${branch}, judged against ${state.base}`,
        `- Spec: ${state.spec}${state.review ? " (locked: review has started)" : ""}`,
        `- Failed rounds: ${state.holds.length} of ${loadConfig(root).limits.rounds}`,
        `- Last verdict: ${last?.run === state.id ? `${last.verdict.toUpperCase()}${last.reasons.length ? `, because ${last.reasons.join("; ")}` : ""}` : "none yet"}`,
        `- Spent so far: ${spent ? `about ${dollars(spent.usd)} at API prices` : "not measured"}`,
        ...Object.entries(state.skips).map(([t, why]) => `- Skipped ${t}: ${why}`),
        "", "## Next", "",
        state.ended ? "The run has ended." : last?.run === state.id && last.verdict === "hold" ? "Fix what the last verdict names, then run `aquinas prudence review` and judge again." : "Run `aquinas prudence review`, judge, then `aquinas prudence decide`.",
        "", "## Notes from the session", "", "(Add here only what the files above do not show: decisions the user made, and what was tried and failed.)", "",
      ];
      const file = path.join(root, RUN_DIR, "handoff.md");
      fs.writeFileSync(file, lines.join("\n"));
      say(`Wrote ${path.relative(root, file)}. Add what only this session knows, then start a fresh session and point it at that file.`);
      return 0;
    }
    if (sub === "review") {
      if (isOver(state)) throw new UsageError("this run is over: begin another with prudence start");
      if (noticeSpecEdit(root, state)) { say(`ASK  ${state.spec} changed after the run began. Show the user what changed. If they agree, run accept-spec, then review again.`); return 2; }
      const config = loadConfig(root);
      keepProofs(root, state, opts.json);
      const change = readChange(root, state.base);
      if (change.empty) throw new UsageError(`nothing to judge: no changes against ${change.base}`);
      const agents = bench(config.judges).filter((j) => j !== "temperance");
      // A report left over from an earlier review must not pass for this one.
      for (const f of ["justice-report.json", "attack-report.json"]) fs.rmSync(path.join(root, RUN_DIR, f), { force: true });
      const review = openReview(root, change, agents, fs.readFileSync(path.resolve(root, state.spec), "utf8"), config);
      writeJson(root, "state.json", { ...state, active: true, review, commits: onBranch(root, state) });
      note(root, { run: state.id, event: "review", key: `${review.id} ${new Date().toISOString()}` });
      const model = (j: string): string | undefined => config.budget.models[j];
      const at = config.budget.parallel;
      if (opts.json) { say(JSON.stringify({ base: review.from, fingerprint: review.fingerprint, parallel: at, judges: Object.fromEntries(agents.map((j) => [j, { folder: treePath(root, j), spec: lockedSpec(treePath(root, j)), model: model(j) }])) }, null, 2)); return 0; }
      say(`Review of ${review.fingerprint.slice(0, 12)} is open and ${state.spec} is locked. Give each judge its own folder and this base:`);
      say(`  base: ${review.from}`);
      for (const j of agents) say(`  ${j}: ${treePath(root, j)}\n    spec: ${lockedSpec(treePath(root, j))}${model(j) ? `\n    model: ${model(j)}` : ""}`);
      say(`Run at most ${at} judge(s) at once, and wait for all of them before replying.`);
      // Saving money on the attacker is the false economy: it is where the bugs are found.
      if (model("fortitude") && !/opus|fable|mythos/i.test(model("fortitude") ?? "")) say(`  note  fortitude runs on ${model("fortitude")}, which costs less but may miss breaks. Keep it only if a replay shows it finds as many.`);
      return 0;
    }
    if (sub === "accept-spec") {
      if (isOver(state)) throw new UsageError("this run is over: begin another with prudence start");
      if (!opts.reason?.trim()) throw new UsageError("accept-spec needs --reason, saying what the user agreed to");
      if (!noticeSpecEdit(root, state)) throw new UsageError(`${state.spec} has not changed`);
      const { text, reqs } = readSpec(root, state.spec);
      closeTrees(root);
      for (const f of [...bench(loadConfig(root).judges).map(resultFile), "decision.json"]) fs.rmSync(path.join(root, RUN_DIR, f), { force: true });
      note(root, { run: state.id, event: "spec-accepted", key: `${sha(text)} ${new Date().toISOString()}`, reason: opts.reason.trim() });
      writeJson(root, "state.json", { ...state, active: true, specHash: sha(text), holds: [], skips: {}, settled: state.settled && { ...state.settled, void: true }, review: state.review && { ...state.review, open: false } });
      say(`New spec accepted: ${reqs.length} requirement(s). Failed rounds are back to 0 and every judge must run again.`);
      return 0;
    }
    if (sub === "skip") {
      const judges = bench(loadConfig(root).judges);
      if (!arg || !judges.includes(arg)) throw new UsageError(`skip one of: ${judges.join(", ")}`);
      if (!opts.reason?.trim()) throw new UsageError("a skip needs --reason");
      const reason = opts.reason.trim();
      writeJson(root, "state.json", { ...state, skips: { ...state.skips, [arg]: reason } });
      say(`${arg} skipped: ${reason}. The verdict can no longer be "ship" without it.`);
      return 0;
    }
    if (sub !== "decide" && sub !== "status") throw new UsageError(`unknown prudence command: ${sub ?? "(none)"}`);
    const { config, change } = context(opts);
    const judges = bench(config.judges);
    const results = loadResults(root, judges);
    const { settled } = state;
    const holds = [...state.holds];
    const args = { judges, results, skips: state.skips, fingerprint: change.fingerprint, specChanged: noticeSpecEdit(root, state), maxRounds: config.limits.rounds };
    const fresh = judges.flatMap((t) => { const r = results[t]; return r?.fingerprint === change.fingerprint ? [r] : []; });
    // Only a judged failure uses up a round. Forgetting to run a tool does not.
    const judgedFailure = fresh.some((r) => r.findings.some((f) => f.level === "error"));
    if (judgedFailure && !holds.includes(change.fingerprint)) holds.push(change.fingerprint);
    const weighed = weigh({ ...args, rounds: holds.length });
    const { reasons } = weighed;
    let { verdict } = weighed;
    if (settled?.verdict === "ship" && (settled.void || settled.fingerprint !== change.fingerprint)) reasons.unshift("SHIP is cancelled: the change or its spec moved after the last verdict");
    // The files on disk can match the verdict while the commits do not, for example after a commit that missed a file.
    const strayed = !!settled && !settled.void && settled.fingerprint === change.fingerprint && movedSince(root, settled);
    if (strayed) { reasons.unshift("the commits since the last verdict do not hold what was judged; commit exactly that, or review again"); if (verdict === "ship") verdict = "hold"; }
    if (sub === "decide") {
      const rules = fresh.flatMap((r) => r.findings.map((f) => f.rule));
      const spent = measured(root, state.id);
      const usd = spent ? Math.round(spent.usd * 100) / 100 : undefined;
      record(root, { run: state.id, at: new Date().toISOString(), verdict, fingerprint: change.fingerprint, reasons, rules, ...(usd === undefined ? {} : { usd }) });
      // Copies are kept only while a judge still has to report on this version.
      const judged = (t: string) => results[t]?.fingerprint === change.fingerprint && !results[t].incomplete;
      const done = judges.every((t) => judged(t) || state.skips[t]);
      const partial = !judges.every(judged);
      // Skipping judges cannot renew a verdict that all of them gave.
      const renew = done && !strayed && !(partial && settled && !settled.partial);
      const next: Settled | undefined = renew ? { verdict, fingerprint: change.fingerprint, tree: change.tree, head: git(root, ["rev-parse", "HEAD"]).stdout.trim(), partial } : settled;
      if (done) closeTrees(root);
      writeJson(root, "state.json", { ...state, holds, settled: next, commits: onBranch(root, state), judged: renew ? judgedNow(root, state, change.from, change.tree) : state.judged, active: verdict === "hold", review: state.review && { ...state.review, open: state.review.open && !done } });
    }
    if (opts.json) say(JSON.stringify({ verdict, reasons, base: change.base, fingerprint: change.fingerprint, rounds: holds.length }, null, 2));
    else {
      say(`${verdict.toUpperCase()}  ${change.fingerprint.slice(0, 12)}  round ${holds.length} of ${config.limits.rounds}  against ${change.base}`);
      for (const r of reasons) say(`  - ${r}`);
      const spent = measured(root, state.id);
      say(spent ? `  spent about ${dollars(spent.usd)} of ${dollars(config.budget.usd)}, at API prices${spent.guessed ? " (some models were priced by guess)" : ""}` : `  spending was not measured, so the ${dollars(config.budget.usd)} limit could not apply`);
    }
    return EXIT[verdict];
  },

  /** Called by the message hooks. Merge commits bring work in rather than make it, so they stay unlabelled. */
  label([file, source]) {
    const root = repoRoot();
    const edited = process.env.GIT_EDITOR !== ":";
    const state = openRun(root);
    if (!file || !state) return 0;
    const heads = path.resolve(root, git(root, ["rev-parse", "--git-path", "MERGE_HEAD"]).stdout.trim());
    if (fs.existsSync(heads)) { noteMerge(root, state, fs.readFileSync(heads, "utf8").split("\n").filter(Boolean)); return 0; }
    // While the message is still to be written, a label would keep an abandoned commit alive. These sources already have one;
    // Git says "merge" for a revert or cherry-pick that opens an editor.
    if (source && edited && !["message", "merge", "mail"].includes(source)) return 0;
    const line = `${LABEL}: ${state.id}`;
    // Emptying the message is how people abort a commit, so an empty one must stay empty.
    const written = fs.readFileSync(file, "utf8").replace(/^.*-{8,} >8 -{8,}\n[^]*$/m, "");
    // Git removes lines starting with "#" only when an editor was used, so "#12 fix it" may be a real message.
    if (!git(root, ["stripspace", ...(edited ? ["--strip-comments"] : [])], { input: written }).stdout.trim()) return 0;
    if (!fs.readFileSync(file, "utf8").split("\n").some((l) => l.trim() === line)) git(root, ["interpret-trailers", "--in-place", "--no-divider", "--if-exists", "add", "--trailer", line, path.resolve(file)]);
    return 0;
  },

  gate(_, opts) {
    if (opts.install) return installGate(repoRoot());
    const failOn = opts["fail-on"] ?? "error";
    if (!["error", "warning"].includes(failOn)) throw new UsageError("--fail-on must be error or warning");
    const root = repoRoot();
    const change = readChange(root, opts.base ?? loadConfig(root).base);
    // Judge a branch by the rules it started from, so it cannot loosen its own gate.
    const old = git(root, ["show", `${change.from}:${CONFIG}`], { allowFail: true });
    const config = old.status === 0 ? parseConfig(old.stdout, `${CONFIG} on the base branch`) : loadConfig(root);
    const checked = runChecks(root, config.checks);
    noteEmpty(root, openRun(root), checked.caught);
    const proofs = persevere(root, root, []);
    noteProofs(root, openRun(root), "bug-returned", proofs.back);
    const findings = [...temperance(change, config).findings, ...weakenedGates(change), ...changedProofs(change), ...proofs.findings, ...checked.findings, ...unjudged(root, opts.pushed ? pushedCommits(root) : ["HEAD"])];
    if (opts.out) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(path.resolve(opts.out), `${JSON.stringify(toSarif("gate", findings, { fingerprint: change.fingerprint }), null, 2)}\n`);
    }
    say(`aquinas gate: ${findings.length} finding(s) against ${change.base}`);
    show(findings);
    sayQuiet([...checked.quiet, ...proofs.quiet]);
    return findings.some((f) => f.level === "error" || (failOn === "warning" && f.level === "warning")) ? 1 : 0;
  },
};

function lockedRun(root: string): State | null {
  try { const s = openRun(root); return s?.review ? s : null; } catch { return null; /* a damaged run must not block work */ }
}

/** The repository around a folder that may not exist yet. A judge's copy counts as part of the one it came from. */
function repoAt(dir: string, outer = true): string | null {
  let at = dir;
  while (!fs.existsSync(at)) { const up = path.dirname(at); if (up === at) return null; at = up; }
  try { const root = repoRoot(at); return outer ? root.split(`/${RUN_DIR}/trees/`)[0] ?? root : root; } catch { return null; }
}

/** Repositories a command may act on: the session's own, and any it names by path. */
function reposIn(command: string, cwd: string): string[] {
  const named = (command.match(/"[^"]+"|'[^']+'|[^\s;|&<>"']+/g) ?? []).map((w) => path.resolve(cwd, w.replace(/^["']|["']$/g, ""))).filter((p) => fs.existsSync(p)).slice(0, 12);
  const dirs = new Set([cwd, ...named.map((p) => (fs.statSync(p).isDirectory() ? p : path.dirname(p)))]);
  return [...new Set([...dirs].flatMap((d) => repoAt(d) ?? []))];
}

const WRITES = />|\b(?:sed|perl|ruby)\b[^|;&]*\s-(?:\w*i|-in-place)|\b(?:tee|mv|cp|rm|ln|dd|truncate|patch|ed|ex|install|rsync|curl|wget|unlink)\s|\bgit\b[^|;&]*\s(?:checkout|restore|apply|mv|rm)\b|\bwrite/i;
/** Shell commands can hide a write in countless ways. This catches the plain ones; the lock itself catches the rest. */
function touchesSpec(command: string, spec: string | undefined): boolean {
  if (!spec || !command.includes(path.basename(spec))) return false;
  const name = path.basename(spec).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Every redirect that does not name the spec is harmless, so drop those before looking for other ways to write.
  return new RegExp(`>[|>]?\\s*(?:"[^"]*${name}|'[^']*${name}|[^\\s;|&"']*${name})`).test(command) || WRITES.test(command.replace(/>/g, " "));
}

/** Claude Code hooks. They stay silent unless the repository has opted in with a config or a run. */
interface HookInput {
  cwd?: string; stop_hook_active?: boolean; transcript_path?: string; agent_transcript_path?: string; session_id?: string; agent_id?: string; tool_use_id?: string;
  tool_input?: { file_path?: string; notebook_path?: string; command?: string; prompt?: string; subagent_type?: string };
}

/** A run started in a long session pays to re-read all of it on every turn. */
function largeSession(input: HookInput, cwd: string): string | null {
  const home = repoAt(cwd);
  if (!home || !input.transcript_path) return null;
  const { budget } = loadConfig(home);
  const size = contextOf(input.transcript_path);
  if (size < budget.handoff) return null;
  // Noted only where Aquinas already keeps its run files, so that a warning never leaves new files behind.
  if (fs.existsSync(path.join(home, RUN_DIR))) note(home, { run: `session ${input.session_id ?? path.basename(input.transcript_path)}`, event: "context-large", key: `${Math.round(size / 1000)}k` });
  return `temperance: this session holds about ${Math.round(size / 1000)}k tokens of context, and every turn reads it again, so a run here costs more than in a fresh session. Consider running \`aquinas prudence handoff\` and starting a new session from its note. Allow this only to carry on here.`;
}

/** Before an agent starts during a run: wait if too many are running, and ask a human once the run is past its budget. */
function agentGate(input: HookInput, cwd: string, deny: (r: string) => void, askUser: (r: string) => void): void {
  const home = repoAt(cwd);
  const run = home && openRun(home);
  if (!home || !run) return;
  const { budget } = loadConfig(home);
  const spend = meter(home, loadSpend(home, run.id), input.transcript_path ? { [input.transcript_path]: "session" } : {}, budget.rates);
  const key = input.tool_use_id ?? `${new Date().toISOString()} ${sha(input.tool_input?.prompt ?? "")}`;
  const live = running(spend);
  if (live.length >= budget.parallel) {
    note(home, { run: run.id, event: "budget-wait", key });
    deny(`temperance: ${live.length} agent(s) are already running in this run, and its budget allows ${budget.parallel} at once. Wait for them to finish, then start this one. Wait once for all of them and reply once, not after each.`);
    return;
  }
  if (spend.usd >= budget.usd) {
    note(home, { run: run.id, event: "budget-cap", key });
    askUser(`temperance: this run has used about ${dollars(spend.usd)} of its ${dollars(budget.usd)} budget, at API prices. Another agent needs the user's yes. If they would rather save, stop and ask them; do not drop or downgrade the fortitude attacker, because a skipped judge rules out SHIP and a weaker one misses breaks.`);
    return;
  }
  started(home, spend, { id: key, at: new Date().toISOString(), prompt: sha(input.tool_input?.prompt ?? ""), type: input.tool_input?.subagent_type });
}
function hook(kind: string | undefined): number {
  let input: HookInput;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")) as HookInput; } catch { return 0; }
  const cwd = input.cwd ?? process.cwd();
  const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  const command = input.tool_input?.command ?? "";
  const askUser = (reason: string): void => say(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } }));
  const deny = (reason: string): void => say(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
  if (kind === "bash") {
    if (/\baccept-spec\b|\bprudence\s+start\b[^]*--reason/.test(command)) askUser("prudence: this accepts a changed spec and resets the failed rounds. Allow it only if you agree with the new spec.");
    else if (WRITES.test(command) && reposIn(command, cwd).some((r) => touchesSpec(command, lockedRun(r)?.spec))) askUser("prudence: this command may change the spec, which is locked because review has started. Changing it resets the review.");
    else if (/\bprudence\s+start\b/.test(command)) { try { const big = largeSession(input, cwd); if (big) askUser(big); } catch { /* the meter must never block work */ } }
    return 0;
  }
  // A broken meter must never stop an agent from starting, so every failure here lets it through.
  if (kind === "agent") { try { agentGate(input, cwd, deny, askUser); } catch { /* let it start */ } return 0; }
  if (kind === "agent-done") {
    try {
      const home = repoAt(cwd), run = home && openRun(home);
      if (!home || !run) return 0;
      const file = agentTranscript(input);
      const spend = meter(home, loadSpend(home, run.id), { ...(input.transcript_path ? { [input.transcript_path]: "session" as const } : {}), ...(file ? { [file]: "agent" as const } : {}) }, loadConfig(home).budget.rates);
      stopped(home, spend, promptOf(file));
    } catch { /* nothing to record */ }
    return 0;
  }
  if (kind === "edit" && file) {
    // The spec may be kept outside the repository, where only the session's folder leads back to the run.
    const home = repoAt(cwd), run = home && lockedRun(home);
    const real = fs.existsSync(path.resolve(cwd, file)) ? fs.realpathSync(path.resolve(cwd, file)) : path.resolve(cwd, file);
    if (run && path.isAbsolute(run.spec) && (fs.existsSync(run.spec) ? fs.realpathSync(run.spec) : run.spec) === real) { askUser(`prudence: ${run.spec} is locked because review has started. Changing it resets the review.`); return 0; }
  }
  // An edit belongs to the repository that holds the file, wherever the session happens to be.
  const root = repoAt(kind === "edit" && file ? path.dirname(path.resolve(cwd, file)) : cwd);
  if (!root) return 0;
  if (kind === "edit") {
    const locked = lockedRun(root);
    if (!locked && !fs.existsSync(path.join(root, CONFIG))) return 0;
    if (!file) return 0;
    const target = path.resolve(cwd, file);
    const rel = insideRepo(root, target);
    let reason: string | null = null;
    if (locked && locked.spec === (rel ?? target)) reason = `prudence: ${locked.spec} is locked because review has started. Changing it resets the review.`;
    else try { if (rel && isProtected(rel, loadConfig(root))) reason = `temperance: ${rel} is protected, so a human should approve this edit.`; }
    catch (e) { reason = `temperance: ${errorText(e)}. Fix the config before editing further.`; }
    if (reason) askUser(reason);
    return 0;
  }
  if (kind === "stop") {
    try { const run = openRun(root); if (run && input.transcript_path) meter(root, loadSpend(root, run.id), { [input.transcript_path]: "session" }, loadConfig(root).budget.rates); } catch { /* the meter must never trap the session */ }
    if (input.stop_hook_active) return 0;
    try {
      const saved = openRun(root);
      if (!saved) return 0;
      const state = saved;
      const change = readChange(root, state.base);
      if (change.empty) return 0;
      const last = readJson<Decision>(root, "decision.json");
      const { settled } = state;
      const moved = !!settled && (settled.fingerprint !== change.fingerprint || movedSince(root, settled));
      if (!state.active && !moved) return 0;
      const reason = settled && !state.active
        ? `the change moved after prudence said ${settled.verdict.toUpperCase()}, so that verdict no longer stands. Run \`prudence review\` and judge again, or \`prudence end\` if this is other work.`
        : last?.fingerprint === change.fingerprint
        ? `prudence says hold: ${last.reasons.join("; ")}. Fix it and decide again, or tell the user plainly that the change is on hold.`
        : "prudence has not judged this version of the change. Run the tools and `prudence decide`, or tell the user plainly that it is unjudged.";
      say(JSON.stringify({ decision: "block", reason }));
    } catch { /* a broken hook must not trap the session */ }
    return 0;
  }
  return 0;
}

function main(): number {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "hook") return hook(rest[0]);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { say(HELP); return 0; }
  if (cmd === "--version") { say(VERSION); return 0; }
  const command = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!command) throw new UsageError(`unknown command: ${cmd}`);
  const parse = () => parseArgs({
      args: rest, allowPositionals: true,
      options: {
        base: { type: "string" }, spec: { type: "string" }, report: { type: "string" }, attack: { type: "string" }, reason: { type: "string" },
        out: { type: "string" }, "fail-on": { type: "string" }, sarif: { type: "string", multiple: true }, json: { type: "boolean" }, install: { type: "boolean" }, pushed: { type: "boolean" }, help: { type: "boolean", short: "h" },
      },
  });
  let parsed: ReturnType<typeof parse>;
  try { parsed = parse(); } catch (e) { throw new UsageError(errorText(e)); }
  if (parsed.values.help) { say(HELP); return 0; }
  return command(parsed.positionals, parsed.values);
}

try { process.exitCode = main(); }
catch (e) {
  // A crash must never look like a verdict, so it exits 3 like any other failure to run.
  process.stderr.write(e instanceof UsageError ? `aquinas: ${e.message}\n` : `aquinas crashed: ${e instanceof Error ? e.stack : String(e)}\n`);
  process.exitCode = 3;
}
