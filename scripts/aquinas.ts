#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  CONFIG, DEFAULTS, errorText, fromSarif, git, insideRepo, loadConfig, parseConfig, readChange, readJson, repoRoot, resolveBase, RUN_DIR, sha, STATIONS, toSarif, UsageError, VERSION, writeJson,
  type Change, type Check, type Finding, type Loose,
} from "./lib.ts";
import { isProtected, temperance } from "./temperance.ts";
import { reproduce, runChecks, weakenedGates } from "./fortitude.ts";
import { justice, readSpec } from "./justice.ts";
import { bench, habits, loadResults, record, resultFile, specChanged, weigh, type Decision, type State } from "./prudence.ts";

const HELP = `aquinas ${VERSION}: four tools for judging agent-written changes

  aquinas init                                   write ${CONFIG}
  aquinas prudence start --spec <file>           begin a run
  aquinas prudence skip <tool> --reason <why>    leave a tool out, on the record
  aquinas prudence decide                        ship, hold or ask
  aquinas prudence status | habits | end
  aquinas temperance                             size limits and protected paths
  aquinas justice list                           the requirements to judge
  aquinas justice --report <file>                check a judge's report and its evidence
  aquinas fortitude [--attack <file>] [--sarif <file>...]
                                                 weakened gates, your checks, reproduced breaks
  aquinas judge <name> --sarif <file>            record the result of a judge you added
  aquinas stations                               the tools this repository plugs in
  aquinas gate [--base <ref>] [--out <file>] [--fail-on error|warning]
  aquinas gate --install                         run the gate before every git push

Options: --base <ref>, --json
Exit codes: 0 pass or ship, 1 hold, 2 ask a human, 3 could not run`;

interface Options {
  base?: string; spec?: string; report?: string; attack?: string; reason?: string; out?: string; "fail-on"?: string; sarif?: string[]; json?: boolean; install?: boolean; help?: boolean;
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

function context(opts: Options) {
  const root = repoRoot();
  const config = loadConfig(root);
  const state = readJson<State>(root, "state.json");
  const change = readChange(root, opts.base ?? state?.base ?? config.base);
  if (change.empty) throw new UsageError(`nothing to judge: no changes against ${change.base}`);
  return { root, config, state, change };
}

function publish(root: string, tool: string, findings: Finding[], change: Change, opts: Options, extra: Loose = {}): void {
  const doc = toSarif(tool, findings, { fingerprint: change.fingerprint, ...extra });
  writeJson(root, resultFile(tool), doc);
  if (opts.json) say(JSON.stringify(doc, null, 2));
}

/** Never overwrites a hook: teams often have one already, so they get the line to add instead. */
function installGate(root: string): number {
  const file = path.resolve(root, git(root, ["rev-parse", "--git-path", "hooks/pre-push"]).stdout.trim());
  const script = fileURLToPath(import.meta.url).replace(/'/g, "'\\''");
  const line = `node '${script}' gate`;
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, "utf8").includes(line)) { say("The gate is already installed."); return 0; }
    throw new UsageError(`a pre-push hook already exists at ${file}. Add this line to it:\n  ${line} || exit 1`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh
# Installed by aquinas. Delete this file to remove the gate.
if [ ! -f '${script}' ]; then
  echo "aquinas has moved. Run 'aquinas gate --install' again after deleting this hook: $0" >&2
  exit 1
fi
${line}
`, { mode: 0o755 });
  say(`The gate now runs before every push from this clone: ${file}`);
  return 0;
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
    if (sub === "list") {
      const { reqs } = readSpec(root, spec);
      if (opts.json) say(JSON.stringify(reqs, null, 2)); else for (const r of reqs) say(`${r.id}: ${r.text}`);
      return 0;
    }
    if (sub) throw new UsageError(`unknown justice command: ${sub}`);
    if (!opts.report) throw new UsageError("justice needs --report <file>");
    const { change } = context(opts);
    const { findings, total, met } = justice(root, spec, readInput(root, opts.report));
    publish(root, "justice", findings, change, opts, { spec, specHash: sha(fs.readFileSync(path.resolve(root, spec), "utf8")), met, total });
    if (!opts.json) { say(`justice: ${met} of ${total} requirement(s) met with proof, ${findings.length} finding(s)`); show(findings); }
    return worst(findings);
  },

  fortitude(_, opts) {
    const { root, config, change } = context(opts);
    const findings = weakenedGates(change);
    let dropped: string[] = [];
    if (opts.attack) { const r = reproduce(root, readInput(root, opts.attack)); findings.push(...r.kept); dropped = r.dropped; }
    const changed = new Set(change.files.map((f) => f.path));
    for (const file of opts.sarif ?? []) {
      for (const f of fromSarif(readText(root, file), file)) {
        if (f.file && path.isAbsolute(f.file)) f.file = insideRepo(root, f.file) ?? f.file;
        if (!f.file || changed.has(f.file)) findings.push(f);
      }
    }
    findings.push(...runChecks(root, config.checks));
    if (readChange(root, change.base).fingerprint !== change.fingerprint) {
      throw new UsageError("running the checks changed files in the repository, so no verdict would hold. Ignore their output in .gitignore, or stop them writing it");
    }
    const incomplete = opts.attack ? undefined : "nobody has tried to break the change; pass --attack <file>";
    publish(root, "fortitude", findings, change, opts, { checks: config.checks.map((c) => c.name), dropped, ...(incomplete ? { incomplete } : {}) });
    if (!opts.json) {
      say(`fortitude: ${config.checks.length} check(s) run, ${findings.length} finding(s)${dropped.length ? `, ${dropped.length} unproven claim(s) dropped` : ""}`);
      show(findings);
      for (const d of dropped) say(`  dropped  ${d}`);
      if (!config.checks.length) say(`  note  no checks are configured in ${CONFIG}`);
      if (incomplete) say(`  note  incomplete: ${incomplete}`);
    }
    return worst(findings) || (incomplete ? 1 : 0);
  },

  judge([name], opts) {
    const { root, config, change } = context(opts);
    const known = config.judges.map((j) => j.name);
    if (!name || !known.includes(name)) throw new UsageError(known.length ? `name one of your judges: ${known.join(", ")}` : `no judges are configured; add them under "judges" in ${CONFIG}`);
    if (!opts.sarif?.length) throw new UsageError(`judge ${name} needs --sarif <file>; an empty result is a valid pass`);
    const findings = opts.sarif.flatMap((file) => fromSarif(readText(root, file), file));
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
      for (const f of [...bench(config.judges).map(resultFile), "decision.json"]) fs.rmSync(path.join(root, RUN_DIR, f), { force: true });
      const id = `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}-${sha(`${process.pid}${process.hrtime.bigint()}`).slice(0, 4)}`;
      writeJson(root, "state.json", { id, active: true, spec: opts.spec, specHash: sha(text), base, skips: {}, holds: [] });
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
    const state = readJson<State>(root, "state.json");
    if (!state) throw new UsageError("no run: begin with prudence start --spec <file>");
    if (sub === "end") { writeJson(root, "state.json", { ...state, active: false }); say(`Run ${state.id} ended.`); return 0; }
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
    const holds = [...state.holds];
    const args = { judges, results, skips: state.skips, fingerprint: change.fingerprint, specChanged: specChanged(root, state), maxRounds: config.limits.rounds };
    const fresh = judges.flatMap((t) => { const r = results[t]; return r?.fingerprint === change.fingerprint ? [r] : []; });
    // Only a judged failure uses up a round. Forgetting to run a tool does not.
    const judgedFailure = fresh.some((r) => r.findings.some((f) => f.level === "error"));
    if (judgedFailure && !holds.includes(change.fingerprint)) holds.push(change.fingerprint);
    const { verdict, reasons } = weigh({ ...args, rounds: holds.length });
    if (sub === "decide") {
      const rules = fresh.flatMap((r) => r.findings.map((f) => f.rule));
      record(root, { run: state.id, at: new Date().toISOString(), verdict, fingerprint: change.fingerprint, reasons, rules });
      writeJson(root, "state.json", { ...state, holds, active: verdict === "hold" });
    }
    if (opts.json) say(JSON.stringify({ verdict, reasons, base: change.base, fingerprint: change.fingerprint, rounds: holds.length }, null, 2));
    else { say(`${verdict.toUpperCase()}  ${change.fingerprint.slice(0, 12)}  round ${holds.length} of ${config.limits.rounds}  against ${change.base}`); for (const r of reasons) say(`  - ${r}`); }
    return EXIT[verdict];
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
    const findings = [...temperance(change, config).findings, ...weakenedGates(change), ...runChecks(root, config.checks)];
    if (opts.out) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(path.resolve(opts.out), `${JSON.stringify(toSarif("gate", findings, { fingerprint: change.fingerprint }), null, 2)}\n`);
    }
    say(`aquinas gate: ${findings.length} finding(s) against ${change.base}`);
    show(findings);
    return findings.some((f) => f.level === "error" || (failOn === "warning" && f.level === "warning")) ? 1 : 0;
  },
};

/** Claude Code hooks. They stay silent unless the repository has opted in with a config or a run. */
interface HookInput { cwd?: string; stop_hook_active?: boolean; tool_input?: { file_path?: string; notebook_path?: string } }
function hook(kind: string | undefined): number {
  let input: HookInput;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")) as HookInput; } catch { return 0; }
  let root: string;
  try { root = repoRoot(input.cwd ?? process.cwd()); } catch { return 0; }
  if (kind === "edit") {
    if (!fs.existsSync(path.join(root, CONFIG))) return 0;
    const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
    if (!target) return 0;
    const rel = insideRepo(root, path.resolve(input.cwd ?? root, target));
    let reason: string | null = null;
    try { if (rel && isProtected(rel, loadConfig(root))) reason = `temperance: ${rel} is protected, so a human should approve this edit.`; }
    catch (e) { reason = `temperance: ${errorText(e)}. Fix the config before editing further.`; }
    if (reason) say(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } }));
    return 0;
  }
  if (kind === "stop") {
    if (input.stop_hook_active) return 0;
    try {
      const state = readJson<State>(root, "state.json");
      if (!state?.active) return 0;
      const change = readChange(root, state.base);
      if (change.empty) return 0;
      const last = readJson<Decision>(root, "decision.json");
      const reason = last?.fingerprint === change.fingerprint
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
        out: { type: "string" }, "fail-on": { type: "string" }, sarif: { type: "string", multiple: true }, json: { type: "boolean" }, install: { type: "boolean" }, help: { type: "boolean", short: "h" },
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
