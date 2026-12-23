import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RUN_DIR = ".aquinas/run";
export const CONFIG = ".aquinas/config.json";
export const VERSION = "0.1.0";

export class UsageError extends Error {}

export const DEFAULTS = {
  limits: { files: 20, lines: 400, rounds: 3 },
  protect: [".github/workflows/**"],
  uncounted: ["**/package-lock.json", "**/*.lock", "**/*.lockb", "**/pnpm-lock.yaml", "**/*.snap"],
  checks: [],
};

export function git(root, args, opts = {}) {
  const r = spawnSync("git", args, {
    cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, ...opts,
    env: { ...process.env, ...opts.env },
  });
  if (r.error) throw new UsageError(`could not run git: ${r.error.message}`);
  if (r.status !== 0 && !opts.allowFail) {
    throw new UsageError(`git ${args[0]} failed: ${(r.stderr || "").trim()}`);
  }
  return r;
}

export function repoRoot(cwd = process.cwd()) {
  const r = git(cwd, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (r.status !== 0) throw new UsageError("not inside a git repository");
  return fs.realpathSync(r.stdout.trim());
}

/** Validate rather than coerce: a typo in a limit must not silently switch the limit off. */
export function parseConfig(text, where = CONFIG) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new UsageError(`${where} is not valid JSON: ${e.message}`); }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new UsageError(`${where} must be an object`);
  const known = new Set(["base", "limits", "protect", "uncounted", "checks", "$schema"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) throw new UsageError(`${where}: unknown key "${k}"`);
  if (raw.base !== undefined && typeof raw.base !== "string") throw new UsageError(`${where}: "base" must be a string`);
  const limits = { ...DEFAULTS.limits, ...raw.limits };
  for (const [k, v] of Object.entries(limits)) {
    if (!(k in DEFAULTS.limits)) throw new UsageError(`${where}: unknown limit "${k}"`);
    if (!Number.isInteger(v) || v < 1) throw new UsageError(`${where}: limits.${k} must be a whole number of at least 1`);
  }
  for (const k of ["protect", "uncounted"]) {
    if (raw[k] !== undefined && !(Array.isArray(raw[k]) && raw[k].every((s) => typeof s === "string"))) {
      throw new UsageError(`${where}: "${k}" must be a list of path patterns`);
    }
  }
  const checks = raw.checks ?? [];
  if (!Array.isArray(checks)) throw new UsageError(`${where}: "checks" must be a list`);
  for (const c of checks) {
    if (!c || typeof c.name !== "string" || typeof c.run !== "string") throw new UsageError(`${where}: each check needs "name" and "run"`);
    if (c.timeout !== undefined && !(Number.isFinite(c.timeout) && c.timeout > 0)) throw new UsageError(`${where}: check "${c.name}" has an invalid timeout`);
  }
  return { base: raw.base, limits, protect: raw.protect ?? DEFAULTS.protect, uncounted: raw.uncounted ?? DEFAULTS.uncounted, checks };
}

export function loadConfig(root) {
  const p = path.join(root, CONFIG);
  return fs.existsSync(p) ? parseConfig(fs.readFileSync(p, "utf8")) : { ...DEFAULTS };
}

export function resolveBase(root, wanted) {
  const exists = (ref) => git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true }).status === 0;
  if (wanted) {
    if (exists(wanted)) return wanted;
    if (exists(`origin/${wanted}`)) return `origin/${wanted}`;
    throw new UsageError(`base "${wanted}" does not exist here (in CI, fetch the full history)`);
  }
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) if (exists(ref)) return ref;
  throw new UsageError("could not find a base branch; pass --base <ref>");
}

/** The change under judgement: merge base to working tree, untracked files included. */
export function readChange(root, baseRef) {
  const base = resolveBase(root, baseRef);
  const mb = git(root, ["merge-base", base, "HEAD"], { allowFail: true });
  if (mb.status !== 0) throw new UsageError(`no common history between ${base} and HEAD`);
  const from = mb.stdout.trim();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aquinas-"));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
    git(root, ["read-tree", "HEAD"], { env });
    git(root, ["add", "-A", "--", ".", `:(exclude)${RUN_DIR}`], { env });
    const tree = git(root, ["write-tree"], { env }).stdout.trim();
    const flags = ["-c", "core.quotepath=off", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", "--src-prefix=a/", "--dst-prefix=b/", from, tree];
    const full = git(root, [...flags.slice(0, -2), "--binary", "--full-index", from, tree]).stdout;
    const patch = git(root, [...flags.slice(0, -2), "-U0", from, tree]).stdout;
    return { base, from, tree, fingerprint: sha(full), empty: full.length === 0, files: parsePatch(patch) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export const sha = (s) => createHash("sha256").update(s).digest("hex");

function unquote(p) {
  if (!p.startsWith('"')) return p.replace(/\t$/, "");
  const bytes = [];
  const body = p.slice(1, p.lastIndexOf('"'));
  const esc = { n: 10, t: 9, r: 13, b: 8, f: 12, v: 11, a: 7, '"': 34, "\\": 92 };
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "\\") { bytes.push(...Buffer.from(body[i])); continue; }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) { bytes.push(parseInt(oct[0], 8)); i += 3; } else { bytes.push(esc[body[++i]]); }
  }
  return Buffer.from(bytes).toString("utf8");
}

export function parsePatch(patch) {
  const files = [];
  let f = null, oldLeft = 0, newLeft = 0, oldNo = 0, newNo = 0;
  for (const line of patch.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line[0] === "-") { f.removed.push({ line: oldNo++, text: line.slice(1) }); oldLeft--; continue; }
      if (line[0] === "+") { f.added.push({ line: newNo++, text: line.slice(1) }); newLeft--; continue; }
      if (line[0] === "\\") continue;
    }
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.*) b\/\1$/.exec(line);
      f = { path: m ? m[1] : null, oldPath: m ? m[1] : null, status: "modified", added: [], removed: [] };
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
      oldNo = +m[1]; oldLeft = m[2] === undefined ? 1 : +m[2];
      newNo = +m[3]; newLeft = m[4] === undefined ? 1 : +m[4];
    }
  }
  for (const x of files) x.path ??= x.oldPath ?? "(unknown)";
  return files;
}

const globCache = new Map();
export function matches(file, globs) {
  return globs.some((g) => {
    if (!globCache.has(g)) {
      let re = "";
      for (let i = 0; i < g.length; i++) {
        if (g.startsWith("**/", i)) { re += "(?:.*/)?"; i += 2; }
        else if (g.startsWith("**", i)) { re += ".*"; i += 1; }
        else if (g[i] === "*") re += "[^/]*";
        else if (g[i] === "?") re += "[^/]";
        else re += g[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
      }
      globCache.set(g, new RegExp(`^${re}$`));
    }
    return globCache.get(g).test(file);
  });
}

/** Resolve a path and refuse anything that lands outside the repository, symlinks included. */
export function insideRepo(root, file) {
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

export function runShell(root, command, timeoutSec = 600) {
  const r = spawnSync(command, {
    cwd: root, shell: true, encoding: "utf8", timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: process.env.CI ?? "1" },
  });
  return { status: r.status, timedOut: r.error?.code === "ETIMEDOUT", output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

export const tail = (s, n = 1200) => (s.length > n ? `...${s.slice(-n)}` : s).trim();

export function finding(rule, level, message, file, line) {
  return { rule, level, message, ...(file ? { file, line: line ?? 1 } : {}) };
}

export function toSarif(tool, findings, properties = {}) {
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

export function fromSarif(text, where) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new UsageError(`${where} is not valid JSON: ${e.message}`); }
  if (!Array.isArray(doc?.runs)) throw new UsageError(`${where} is not a SARIF file`);
  const out = [];
  for (const run of doc.runs) {
    const driver = run.tool?.driver ?? {};
    const rules = [driver, ...(run.tool?.extensions ?? [])].flatMap((d) => d.rules ?? []);
    for (const r of run.results ?? []) {
      if (r.suppressions?.length || (r.kind && r.kind !== "fail")) continue;
      const id = r.ruleId ?? r.rule?.id ?? "unknown";
      const level = r.level ?? rules.find((x) => x.id === id)?.defaultConfiguration?.level ?? "warning";
      if (level === "none") continue;
      const loc = r.locations?.[0]?.physicalLocation;
      let file = loc?.artifactLocation?.uri;
      if (file) { try { file = decodeURI(file); } catch { /* keep the raw uri */ } file = file.replace(/^file:\/\//, "").replace(/^\.\//, ""); }
      out.push(finding(id, level, r.message?.text ?? id, file, loc?.region?.startLine));
    }
  }
  return out;
}

export function writeJson(root, name, value) {
  const dir = path.join(root, RUN_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const gi = path.join(dir, ".gitignore");
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, "*\n");
  const p = path.join(dir, name);
  fs.writeFileSync(`${p}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(`${p}.tmp`, p);
  return p;
}

export function readJson(root, name) {
  const p = path.join(root, RUN_DIR, name);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { throw new UsageError(`${RUN_DIR}/${name} is damaged; delete it and run the tool again`); }
}
