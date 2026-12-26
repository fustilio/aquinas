import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "../scripts/aquinas.ts");
export const SPEC = "# Greeting\n\n- R1: `greet` returns a greeting with the name.\n- R2: The old `hello` helper is gone.\n";

export type Repo = ReturnType<typeof repo>;
export function repo(t: TestContext, { config, files = {} }: { config?: object; files?: Record<string, string> } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aq test ")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const sh = (cmd: string, args: string[], input?: string) => spawnSync(cmd, args, { cwd: dir, encoding: "utf8", env, input });
  const r = {
    dir,
    git: (...a: string[]) => { const x = sh("git", a); assert.equal(x.status, 0, x.stderr); return x.stdout; },
    write: (f: string, s: string | object) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof s === "string" ? s : JSON.stringify(s)); },
    aq: (...a: string[]) => { const x = sh(process.execPath, [CLI, ...a]); return { code: x.status, out: x.stdout + x.stderr }; },
    /** Label commits as an installed clone would, without the gate getting in the way of a test's pushes. */
    label: () => { const x = sh(process.execPath, [CLI, "gate", "--install"]); assert.equal(x.status, 0, x.stderr); fs.rmSync(path.join(dir, ".git/hooks/pre-push")); },
    hook: (kind: string, input: object) => sh(process.execPath, [CLI, "hook", kind], JSON.stringify({ cwd: dir, ...input })).stdout,
  };
  r.git("init", "-q", "-b", "main");
  r.write("src/a.js", "export const hello = () => 'hi';\n");
  r.write("test/a.test.js", "test('one', () => { expect(1).toBe(1); });\ntest('two', () => { expect(2).toBe(2); });\n");
  r.write("spec.md", SPEC);
  if (config) r.write(".aquinas/config.json", config);
  for (const [f, s] of Object.entries(files)) r.write(f, s);
  r.git("add", "-A"); r.git("commit", "-qm", "base"); r.git("checkout", "-qb", "work");
  return r;
}
export const good = (r: Repo) => r.write("src/a.js", "export const greet = (name) => `Hello, ${name}`;\n");
export const R1 = { id: "R1", status: "met", evidence: [{ file: "src/a.js", line: 1, quote: "`Hello, ${name}`" }] };
export const R2 = { id: "R2", status: "met", evidence: [{ absent: "const hello" }] };
export const REPORT = { requirements: [R1, R2] };
/** An attack that was made and found nothing. */
export const TRIED = [{ what: "greet with an empty name", result: "held" }];
export const NOTHING = { targets: TRIED, findings: [] };
export function judgeAll(r: Repo, report: object = REPORT, attack: object = NOTHING) {
  r.write(".aquinas/run/j.json", report); r.write(".aquinas/run/f.json", attack);
  if (fs.existsSync(path.join(r.dir, ".aquinas/run/state.json"))) { const x = r.aq("prudence", "review"); assert.equal(x.code, 0, x.out); }
  return [r.aq("temperance"), r.aq("justice", "--report", ".aquinas/run/j.json"), r.aq("fortitude", "--attack", ".aquinas/run/f.json")];
}
export const tally = (r: Repo) => JSON.parse(r.aq("prudence", "counts", "--json").out);
/** A run that reached SHIP, with the judged files committed. */
export function shipped(t: TestContext, config?: object) {
  const r = repo(t, { config });
  r.git("update-ref", "refs/remotes/origin/main", "main"); r.label();
  r.aq("prudence", "start", "--spec", "spec.md"); good(r); judgeAll(r);
  assert.match(r.aq("prudence", "decide").out, /^SHIP/);
  r.git("add", "-A"); r.git("commit", "-qm", "judged");
  return r;
}
