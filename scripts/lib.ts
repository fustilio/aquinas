import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RUN_DIR = ".aquinas/run";
export const CONFIG = ".aquinas/config.json";
export const VERSION = "0.6.0";

export class UsageError extends Error {}

export type Level = "error" | "warning" | "note";
export type Judge = "temperance" | "justice" | "fortitude";
export interface Finding { rule: string; level: Level; message: string; file?: string; line?: number }
/** Places where a team plugs in its own way of working. Aquinas never assumes a tool for any of them. */
export const STATIONS = ["intake", "build", "ship", "learn"] as const;
export type Station = (typeof STATIONS)[number];
/** A judge the team brings. "use" tells the agent how to run it; its SARIF is weighed like any other. */
export interface CustomJudge { name: string; use: string }
/** "proof" is a pattern that the output must show. A number it captures must be above zero. */
export interface Check { name: string; run: string; timeout?: number; proof?: string }
export interface Config {
  budget: Budget;
  base?: string;
  limits: { files: number; lines: number; rounds: number };
  protect: string[];
  uncounted: string[];
  checks: Check[];
  stations: Partial<Record<Station, string>>;
  judges: CustomJudge[];
  setup?: string;
}
export interface ChangedLine { line: number; text: string }
export interface ChangedFile {
  path: string;
  oldPath: string;
  status: "added" | "deleted" | "modified" | "renamed";
  added: ChangedLine[];
  removed: ChangedLine[];
}
export interface Change { base: string; from: string; tree: string; fingerprint: string; empty: boolean; files: ChangedFile[] }
/** Parsed JSON whose shape has not been checked yet. */
export type Loose = Record<string, unknown>;
export const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Dollars per million tokens. Estimates at API prices: on a subscription they show the share of the limit, not a bill. */
export interface Rates { input: number; output: number; cacheRead: number; cacheWrite: number }
/**
 * Temperance for the process, not the change: how much a run may consume.
 * It limits how many agents run at once and asks before spending past the cap.
 * It never chooses a cheaper attacker: fortitude keeps the session's model unless a team sets one.
 */
export interface Budget { usd: number; parallel: number; handoff: number; models: Record<string, string>; rates: Record<string, Rates> }

export const BUDGET_DEFAULTS: Budget = { usd: 5, parallel: 2, handoff: 150_000, models: { justice: "sonnet" }, rates: {} };

export function parseBudget(raw: unknown, where: string): Budget {
  if (raw === undefined) return { ...BUDGET_DEFAULTS, models: { ...BUDGET_DEFAULTS.models } };
  if (!isObject(raw)) throw new UsageError(`${where}: "budget" must be an object`);
  for (const k of Object.keys(raw)) if (!["usd", "parallel", "handoff", "models", "rates"].includes(k)) throw new UsageError(`${where}: unknown budget key "${k}"`);
  const num = (k: "usd" | "parallel" | "handoff", whole: boolean, min: number): number => {
    const v = raw[k];
    if (v === undefined) return BUDGET_DEFAULTS[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || (whole && !Number.isInteger(v))) throw new UsageError(`${where}: budget.${k} must be ${whole ? "a whole number" : "a number"} of at least ${min}`);
    return v;
  };
  const models: Record<string, string> = { ...BUDGET_DEFAULTS.models };
  if (raw.models !== undefined) {
    if (!isObject(raw.models)) throw new UsageError(`${where}: budget.models must map a judge to a model`);
    for (const [k, v] of Object.entries(raw.models)) {
      if (typeof v !== "string" || !v.trim()) throw new UsageError(`${where}: budget.models.${k} must name a model`);
      models[k] = v.trim();
    }
  }
  const rates: Record<string, Rates> = {};
  if (raw.rates !== undefined) {
    if (!isObject(raw.rates)) throw new UsageError(`${where}: budget.rates must map part of a model name to its prices`);
    for (const [k, v] of Object.entries(raw.rates)) {
      const ok = isObject(v) && (["input", "output", "cacheRead", "cacheWrite"] as const).every((f) => typeof v[f] === "number" && (v[f] as number) >= 0);
      if (!ok) throw new UsageError(`${where}: budget.rates.${k} needs input, output, cacheRead and cacheWrite, in dollars per million tokens`);
      rates[k] = v as unknown as Rates;
    }
  }
  return { usd: num("usd", false, 0.01), parallel: num("parallel", true, 1), handoff: num("handoff", true, 1000), models, rates };
}

/** A pattern that matches an empty output would prove nothing. */
function parseProof(raw: unknown, where: string): string {
  if (typeof raw !== "string" || !raw.trim()) throw new UsageError(`${where}: "proof" must be a pattern`);
  let re: RegExp;
  try { re = new RegExp(raw, "m"); } catch (e) { throw new UsageError(`${where}: "proof" is not a valid pattern: ${errorText(e)}`); }
  if (re.test("")) throw new UsageError(`${where}: "proof" matches an empty output, so it would prove nothing`);
  return raw;
}

export const DEFAULTS: Config = {
  limits: { files: 20, lines: 400, rounds: 3 },
  budget: parseBudget(undefined, CONFIG),
  protect: [".github/workflows/**"],
  uncounted: ["**/package-lock.json", "**/*.lock", "**/*.lockb", "**/pnpm-lock.yaml", "**/*.snap"],
  checks: [],
  stations: {},
  judges: [],
};

interface GitOptions { env?: Record<string, string>; allowFail?: boolean; input?: string }
export function git(root: string, args: string[], opts: GitOptions = {}): SpawnSyncReturns<string> {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", input: opts.input, maxBuffer: 512 * 1024 * 1024, env: { ...process.env, ...opts.env } });
  if (r.error) throw new UsageError(`could not run git: ${r.error.message}`);
  if (r.status !== 0 && !opts.allowFail) {
    throw new UsageError(`git ${args[0]} failed: ${(r.stderr || "").trim()}`);
  }
  return r;
}

export function repoRoot(cwd: string = process.cwd()): string {
  const r = git(cwd, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (r.status !== 0) throw new UsageError("not inside a git repository");
  return fs.realpathSync(r.stdout.trim());
}

/** Validate rather than coerce: a typo in a limit must not silently switch the limit off. */
export function parseConfig(text: string, where = CONFIG): Config {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new UsageError(`${where} is not valid JSON: ${errorText(e)}`); }
  if (!isObject(raw)) throw new UsageError(`${where} must be an object`);
  const known = new Set(["base", "limits", "protect", "uncounted", "checks", "stations", "judges", "setup", "budget", "$schema"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) throw new UsageError(`${where}: unknown key "${k}"`);
  if (raw.base !== undefined && typeof raw.base !== "string") throw new UsageError(`${where}: "base" must be a string`);
  if (raw.setup !== undefined && (typeof raw.setup !== "string" || !raw.setup.trim())) throw new UsageError(`${where}: "setup" must be a command`);
  if (raw.limits !== undefined && !isObject(raw.limits)) throw new UsageError(`${where}: "limits" must be an object`);
  const limits = { ...DEFAULTS.limits, ...raw.limits };
  for (const [k, v] of Object.entries(limits)) {
    if (!(k in DEFAULTS.limits)) throw new UsageError(`${where}: unknown limit "${k}"`);
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new UsageError(`${where}: limits.${k} must be a whole number of at least 1`);
  }
  const patterns = (k: "protect" | "uncounted"): string[] => {
    const v = raw[k];
    if (v === undefined) return DEFAULTS[k];
    if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) throw new UsageError(`${where}: "${k}" must be a list of path patterns`);
    return v;
  };
  const list = raw.checks ?? [];
  if (!Array.isArray(list)) throw new UsageError(`${where}: "checks" must be a list`);
  const checks = list.map((c: unknown): Check => {
    if (!isObject(c) || typeof c.name !== "string" || typeof c.run !== "string") throw new UsageError(`${where}: each check needs "name" and "run"`);
    if (c.timeout !== undefined && !(typeof c.timeout === "number" && Number.isFinite(c.timeout) && c.timeout > 0)) throw new UsageError(`${where}: check "${c.name}" has an invalid timeout`);
    return { name: c.name, run: c.run, timeout: c.timeout, ...(c.proof === undefined ? {} : { proof: parseProof(c.proof, `${where}: check "${c.name}"`) }) };
  });
  const stations: Config["stations"] = {};
  if (raw.stations !== undefined && !isObject(raw.stations)) throw new UsageError(`${where}: "stations" must be an object`);
  for (const [k, v] of Object.entries(raw.stations ?? {})) {
    const station = STATIONS.find((s) => s === k);
    if (!station) throw new UsageError(`${where}: unknown station "${k}"; use ${STATIONS.join(", ")}`);
    if (typeof v !== "string" || !v.trim()) throw new UsageError(`${where}: stations.${k} must say what to use, in words`);
    stations[station] = v.trim();
  }
  const rawJudges = raw.judges ?? [];
  if (!Array.isArray(rawJudges)) throw new UsageError(`${where}: "judges" must be a list`);
  const judges: CustomJudge[] = [];
  for (const j of rawJudges as unknown[]) {
    if (!isObject(j) || typeof j.name !== "string" || typeof j.use !== "string" || !j.use.trim()) throw new UsageError(`${where}: each judge needs "name" and "use"`);
    if (!/^[a-z][a-z0-9-]*$/.test(j.name)) throw new UsageError(`${where}: judge name "${j.name}" must be lowercase words joined by hyphens`);
    if (["prudence", "justice", "fortitude", "temperance"].includes(j.name) || judges.some((o) => o.name === j.name)) throw new UsageError(`${where}: judge name "${j.name}" is already taken`);
    judges.push({ name: j.name, use: j.use.trim() });
  }
  return { base: raw.base, limits, protect: patterns("protect"), uncounted: patterns("uncounted"), checks, stations, judges, setup: raw.setup, budget: parseBudget(raw.budget, where) };
}

export function loadConfig(root: string): Config {
  const p = path.join(root, CONFIG);
  return fs.existsSync(p) ? parseConfig(fs.readFileSync(p, "utf8")) : { ...DEFAULTS };
}

export function resolveBase(root: string, wanted?: string): string {
  const exists = (ref: string) => git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true }).status === 0;
  if (wanted) {
    // A local copy of a branch is often stale, which would blame this change for other people's work.
    // Only branch names go to the remote: "HEAD" must not become origin/HEAD.
    const remote = exists(`refs/remotes/origin/${wanted}`);
    if (remote && (exists(`refs/heads/${wanted}`) || !exists(wanted))) return `origin/${wanted}`;
    if (exists(wanted)) return wanted;
    throw new UsageError(`base "${wanted}" does not exist here (fetch it first)`);
  }
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) if (exists(ref)) return ref;
  throw new UsageError("could not find a base branch; pass --base <ref>");
}

export const isAncestor = (root: string, a: string, b: string): boolean => git(root, ["merge-base", "--is-ancestor", a, b], { allowFail: true }).status === 0;

/** The working tree as a Git tree, untracked files included, without touching the real index. */
export function snapshot(root: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aquinas-"));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
    git(root, ["read-tree", "HEAD"], { env });
    // Git refuses an exclude pathspec that names an ignored folder, so add everything and then undo the run folder.
    git(root, ["add", "-A", "--", "."], { env });
    git(root, ["reset", "-q", "HEAD", "--", RUN_DIR], { env });
    return git(root, ["write-tree"], { env }).stdout.trim();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The change under judgement: merge base to working tree, untracked files included. */
export function readChange(root: string, baseRef?: string): Change {
  const base = resolveBase(root, baseRef);
  const mb = git(root, ["merge-base", base, "HEAD"], { allowFail: true });
  if (mb.status !== 0) throw new UsageError(`no common history between ${base} and HEAD`);
  return compare(root, base, mb.stdout.trim(), snapshot(root));
}

export function compare(root: string, base: string, from: string, tree: string): Change {
  const diff = ["-c", "core.quotepath=off", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", "--src-prefix=a/", "--dst-prefix=b/"];
  const full = git(root, [...diff, "--binary", "--full-index", from, tree]).stdout;
  const patch = git(root, [...diff, "-U0", from, tree]).stdout;
  // The tree counts too: merging the base into the branch gives code that no judge has seen, even if the diff looks the same.
  return { base, from, tree, fingerprint: sha(`${tree}\n${full}`), empty: full.length === 0, files: parsePatch(patch) };
}

export const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

function unquote(p: string): string {
  if (!p.startsWith('"')) return p.replace(/\t$/, "");
  const bytes: number[] = [];
  const body = p.slice(1, p.lastIndexOf('"'));
  const esc: Record<string, number> = { n: 10, t: 9, r: 13, b: 8, f: 12, v: 11, a: 7, '"': 34, "\\": 92 };
  for (let i = 0; i < body.length; i++) {
    const ch = body.charAt(i);
    if (ch !== "\\") { bytes.push(...Buffer.from(ch)); continue; }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) { bytes.push(parseInt(oct[0], 8)); i += 3; } else { bytes.push(esc[body.charAt(++i)] ?? 63); }
  }
  return Buffer.from(bytes).toString("utf8");
}

type PartialFile = Omit<ChangedFile, "path" | "oldPath"> & { path?: string; oldPath?: string };
export function parsePatch(patch: string): ChangedFile[] {
  const files: PartialFile[] = [];
  let f: PartialFile | null = null, oldLeft = 0, newLeft = 0, oldNo = 0, newNo = 0;
  for (const line of patch.split("\n")) {
    if (f && (oldLeft > 0 || newLeft > 0)) {
      if (line[0] === "-") { f.removed.push({ line: oldNo++, text: line.slice(1) }); oldLeft--; continue; }
      if (line[0] === "+") { f.added.push({ line: newNo++, text: line.slice(1) }); newLeft--; continue; }
      if (line[0] === "\\") continue;
    }
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.*) b\/\1$/.exec(line);
      f = { path: m?.[1], oldPath: m?.[1], status: "modified", added: [], removed: [] };
      files.push(f);
    } else if (!f) continue;
    else if (line.startsWith("new file")) f.status = "added";
    else if (line.startsWith("deleted file")) f.status = "deleted";
    else if (line.startsWith("rename from ")) { f.oldPath = unquote(line.slice(12)); f.status = "renamed"; }
    else if (line.startsWith("rename to ")) f.path = unquote(line.slice(10));
    else if (line.startsWith("--- ") && !line.startsWith("--- /dev/null")) f.oldPath = unquote(line.slice(4)).slice(2);
    else if (line.startsWith("+++ ") && !line.startsWith("+++ /dev/null")) f.path = unquote(line.slice(4)).slice(2);
    else if (line.startsWith("@@ ")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) throw new UsageError(`git printed a hunk header that could not be read: ${line}`);
      oldNo = Number(m[1]); oldLeft = Number(m[2] ?? 1);
      newNo = Number(m[3]); newLeft = Number(m[4] ?? 1);
    }
  }
  return files.map((x) => {
    const at = x.path ?? x.oldPath ?? "(unknown)";
    return { ...x, path: at, oldPath: x.oldPath ?? at };
  });
}

const globCache = new Map<string, RegExp>();
export function matches(file: string, globs: string[]): boolean {
  return globs.some((g) => {
    let compiled = globCache.get(g);
    if (!compiled) {
      let re = "";
      for (let i = 0; i < g.length; i++) {
        if (g.startsWith("**/", i)) { re += "(?:.*/)?"; i += 2; }
        else if (g.startsWith("**", i)) { re += ".*"; i += 1; }
        else if (g[i] === "*") re += "[^/]*";
        else if (g[i] === "?") re += "[^/]";
        else re += g.charAt(i).replace(/[.+^${}()|[\]\\]/g, "\\$&");
      }
      compiled = new RegExp(`^${re}$`);
      globCache.set(g, compiled);
    }
    return compiled.test(file);
  });
}

/** Resolve a path and refuse anything that lands outside the repository, symlinks included. */
export function insideRepo(root: string, file: string): string | null {
  const abs = path.resolve(root, file);
  let probe = abs, rest = "";
  while (!fs.existsSync(probe)) {
    const up = path.dirname(probe);
    if (up === probe) return null;
    rest = path.join(path.basename(probe), rest); probe = up;
  }
  const rel = path.relative(root, path.join(fs.realpathSync(probe), rest));
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel.split(path.sep).join("/");
}

export interface ShellResult { status: number | null; timedOut: boolean; output: string }
export function runShell(root: string, command: string, timeoutSec = 600, env: Record<string, string> = {}): ShellResult {
  const options: SpawnSyncOptionsWithStringEncoding = {
    cwd: root, shell: true, encoding: "utf8", timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: process.env.CI ?? "1", ...env },
  };
  const r = spawnSync(command, options);
  return { status: r.status, timedOut: (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT", output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

export const tail = (s: string, n = 1200): string => (s.length > n ? `...${s.slice(-n)}` : s).trim();

export function finding(rule: string, level: Level, message: string, file?: string, line?: number): Finding {
  return { rule, level, message, ...(file ? { file, line: line ?? 1 } : {}) };
}

export function toSarif(tool: string, findings: Finding[], properties: Loose = {}) {
  const rules = [...new Set(findings.map((f) => f.rule))].sort();
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: { driver: { name: `aquinas-${tool}`, version: VERSION, informationUri: "https://github.com/fustilio/aquinas", rules: rules.map((id) => ({ id })) } },
      properties,
      results: findings.map((f) => ({
        ruleId: f.rule, level: f.level, message: { text: f.message },
        ...(f.file ? { locations: [{ physicalLocation: { artifactLocation: { uri: encodeURI(f.file) }, region: { startLine: Math.max(1, f.line ?? 1) } } }] } : {}),
      })),
    }],
  };
}

/** The parts of SARIF read here. Every field is optional because other tools wrote it. */
interface SarifRule { id?: string; defaultConfiguration?: { level?: string } }
interface SarifResult {
  ruleId?: string; rule?: { id?: string }; level?: string; kind?: string; suppressions?: unknown[]; message?: { text?: string };
  locations?: { physicalLocation?: { artifactLocation?: { uri?: string }; region?: { startLine?: number } } }[];
}
export interface SarifLog {
  runs: { tool?: { driver?: { rules?: SarifRule[] }; extensions?: { rules?: SarifRule[] }[] }; properties?: Loose; results?: SarifResult[]; invocations?: { executionSuccessful?: boolean }[] }[];
}

export function fromSarif(text: string, where: string): Finding[] {
  let doc: SarifLog;
  try { doc = JSON.parse(text); } catch (e) { throw new UsageError(`${where} is not valid JSON: ${errorText(e)}`); }
  if (!Array.isArray(doc?.runs)) throw new UsageError(`${where} is not a SARIF file`);
  const out: Finding[] = [];
  for (const run of doc.runs) {
    const driver = run.tool?.driver ?? {};
    const rules = [driver, ...(run.tool?.extensions ?? [])].flatMap((d) => d.rules ?? []);
    for (const r of run.results ?? []) {
      if (r.suppressions?.length || (r.kind && r.kind !== "fail")) continue;
      const id = r.ruleId ?? r.rule?.id ?? "unknown";
      const level = r.level ?? rules.find((x) => x.id === id)?.defaultConfiguration?.level ?? "warning";
      if (level === "none") continue;
      if (level !== "error" && level !== "warning" && level !== "note") throw new UsageError(`${where}: unknown level "${level}"`);
      const loc = r.locations?.[0]?.physicalLocation;
      let file = loc?.artifactLocation?.uri;
      if (file) { try { file = decodeURI(file); } catch { /* keep the raw uri */ } file = file.replace(/^file:\/\//, "").replace(/^\.\//, ""); }
      out.push(finding(id, level, r.message?.text ?? id, file, loc?.region?.startLine));
    }
  }
  return out;
}

export function writeJson(root: string, name: string, value: unknown): string {
  const dir = path.join(root, RUN_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const gi = path.join(dir, ".gitignore");
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, "*\n");
  const p = path.join(dir, name);
  fs.writeFileSync(`${p}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(`${p}.tmp`, p);
  return p;
}

export function readJson<T>(root: string, name: string): T | null {
  const p = path.join(root, RUN_DIR, name);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { throw new UsageError(`${RUN_DIR}/${name} is damaged; delete it and run the tool again`); }
}
