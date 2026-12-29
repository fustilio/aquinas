import fs from "node:fs";
import path from "node:path";
import { shown } from "./circumspection.ts";
import { finding, git, isObject, RUN_DIR, runShell, sha, snapshot, tail, writeJson, type Change, type Finding } from "./lib.ts";

/**
 * A part of fortitude: hold on to what was won.
 * The script that proved a bug waits outside the judge's copy until the bug is fixed, then becomes a check that every later change runs.
 */
export const KEPT = ".aquinas/kept";
const REPROS = `${RUN_DIR}/repros`, WAITING = "proofs";

/** "run" already names the kept place. "by" is the run that proved it, "aside" why it was given up, "stuck" why it cannot be kept. "held" means that it says "held: ..." when it passes, so it must keep saying so. */
export interface Proof { title: string; run: string; output: string; by?: string; aside?: string; stuck?: string; held?: boolean }
export type Named = Proof & { name: string };

const waitingDir = (root: string, name = ""): string => path.join(root, RUN_DIR, WAITING, name);
const keptDir = (root: string, name = ""): string => path.join(root, KEPT, name);
const folders = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : []);
const remove = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true });
function load(dir: string): Proof | null {
  try {
    const p: unknown = JSON.parse(fs.readFileSync(path.join(dir, "proof.json"), "utf8"));
    return isObject(p) && [p.title, p.run, p.output].every((v) => typeof v === "string" && v.trim()) ? (p as unknown as Proof) : null;
  } catch { return null; }
}

/** Proofs whose bug has not been seen fixed yet. */
export const waiting = (root: string): Named[] => folders(waitingDir(root)).flatMap((name) => { const p = load(waitingDir(root, name)); return p ? [{ ...p, name }] : []; });
export function wait(root: string, { name, ...proof }: Named): void {
  fs.mkdirSync(waitingDir(root, name), { recursive: true });
  writeJson(root, path.join(WAITING, name, "proof.json"), proof);
}

type Outcome = { state: "held" | "quiet" | "broke"; says?: boolean } | { state: "unsure"; why: Finding };
/** "broke" needs the promised words. Any other failure may only mean that the proof has aged, so a human decides. */
function attempt(at: string, name: string, p: Proof): Outcome {
  const r = runShell(at, p.run, 300);
  if (r.status === 0) {
    const says = /^held: \S/m.test(r.output);
    const { how, why } = shown({ name, run: p.run, ...(p.held ? { proof: "^held: \\S" } : {}) }, r.output);
    return why ? { state: "unsure", why } : { state: how === "quiet" && !says ? "quiet" : "held", says };
  }
  const started = !r.timedOut && r.status !== 126 && r.status !== 127;
  if (started && r.output.includes(p.output.trim())) return { state: "broke" };
  const how = r.timedOut ? "timed out" : started ? `failed without saying "${p.output.trim()}"` : "could not run";
  return { state: "unsure", why: finding("perseverance/stale-proof", "warning", `${p.title}: the proof ${how}. Either the bug is back in another form, or the proof is out of date.\nProof: ${p.run}\n${tail(r.output, 400)}`, `${KEPT}/${name}/proof.json`) };
}

/** Run a waiting proof from the place where it would be kept, and leave nothing behind. */
function visit(root: string, at: string, p: Named): Outcome {
  fs.cpSync(waitingDir(root, p.name), keptDir(at, p.name), { recursive: true });
  try { return attempt(at, p.name, p); } finally { remove(keptDir(at, p.name)); }
}

/** The scripts that a command needs: the ones it names, and the ones those name. */
function needed(dir: string, run: string): string[] {
  const all = fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => !f.includes("node_modules") && fs.lstatSync(path.join(dir, f)).isFile()) : [];
  const out = new Set<string>();
  let text = run;
  for (let size = -1; size < out.size;) {
    size = out.size;
    for (const f of all) if (!out.has(f) && text.includes(path.parse(f).name)) { out.add(f); text += fs.readFileSync(path.join(dir, f), "utf8"); }
  }
  return out.size || !run.includes(REPROS) ? [...out] : all;
}

/** Save each reproduced break before the copy it was found in is deleted, and test that it still proves the bug from another folder. */
export function capture(root: string, at: string, room: string, breaks: Proof[], by: string | undefined, restore?: () => void): Named[] {
  return breaks.flatMap((b) => {
    const slug = b.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/^-|-$/g, "") || "proof";
    const name = `${slug}-${sha(`${b.title}\n${b.run}\n${b.output}`).slice(0, 4)}`;
    if (b.run.includes(`${KEPT}/`) || fs.existsSync(keptDir(at, name))) return [];
    const move = (s: string): string => s.replaceAll(`${at}/${REPROS}`, REPROS).replaceAll(REPROS, `${KEPT}/${name}`);
    const p: Named = { name, title: b.title, run: move(b.run).replaceAll(`${at}/`, "").replaceAll(at, "."), output: b.output, by, aside: load(waitingDir(root, name))?.aside };
    remove(waitingDir(root, name));
    wait(root, p);
    let size = 0, fixed = false;
    for (const f of needed(path.join(at, REPROS), b.run)) {
      const raw = fs.readFileSync(path.join(at, REPROS, f)), text = raw.toString("utf8"), to = path.join(waitingDir(root, name), f);
      size += raw.length;
      fixed ||= move(text).includes(root);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, text.includes(REPROS) ? move(text) : raw);
    }
    if (fixed || p.run.includes(root)) p.stuck = "it names a folder on this machine";
    else if (p.run.includes(`${RUN_DIR}/`)) p.stuck = `its script is not in ${REPROS}`;
    else if (size > 256 * 1024) p.stuck = "its files are larger than 256 KB";
    else { if (visit(root, room, p).state !== "broke") p.stuck = "it does not fail the same way from another folder"; restore?.(); }
    if (p.stuck) wait(root, p);
    return [p];
  });
}

/** Rerun the proofs kept in the change, and the ones still waiting for a fix. */
export function persevere(root: string, room: string, open: Named[], restore?: () => void): { findings: Finding[]; quiet: string[]; back: string[]; ran: number } {
  const findings: Finding[] = [], quiet: string[] = [], back: string[] = [];
  const kept = folders(keptDir(room));
  for (const name of kept) {
    const p = load(keptDir(room, name)), at = `${KEPT}/${name}/proof.json`;
    if (!p) { findings.push(finding("perseverance/stale-proof", "warning", "This kept proof cannot be read, so its bug is no longer watched.", at)); continue; }
    const o = attempt(room, name, p);
    restore?.();
    if (o.state === "broke") { back.push(name); findings.push(finding("perseverance/bug-returned", "error", `A bug that was fixed before is back: ${p.title}\nReproduce: ${p.run}`, at)); }
    else if (o.state === "unsure") findings.push(o.why);
    else if (o.state === "quiet") quiet.push(name);
  }
  for (const p of open) {
    if (p.aside) { findings.push(finding("perseverance/set-aside", "warning", `A proven break was set aside: ${p.title}\nReason given: ${p.aside}`)); continue; }
    if (p.stuck) continue;
    const o = visit(root, room, p);
    restore?.();
    if (o.state === "broke") findings.push(finding("perseverance/not-fixed", "error", `An earlier round proved this break, and it is still there: ${p.title}\nScript: ${path.join(RUN_DIR, WAITING, p.name)}`));
    else if (o.state === "unsure") findings.push({ ...o.why, file: undefined, line: undefined });
  }
  return { findings, quiet, back, ran: kept.length };
}

/** Keep each waiting proof that now passes. It has then failed on the bug and passed on the fix, from the place where it stays. */
export function keepFixed(root: string, open: Named[]): { kept: Named[]; left: string[] } {
  const kept: Named[] = [], left: string[] = [];
  for (const p of open.filter((o) => !o.aside)) {
    const to = keptDir(root, p.name), stay = (why: string) => left.push(`${p.title} (${why})`);
    if (p.stuck) { stay(`${p.stuck}; write a test from ${path.join(RUN_DIR, WAITING, p.name)}`); continue; }
    if (git(root, ["check-ignore", "-q", `${KEPT}/${p.name}/proof.json`], { allowFail: true }).status === 0) { stay(`Git ignores ${KEPT}, so it would be lost`); continue; }
    if (fs.existsSync(to)) { remove(waitingDir(root, p.name)); continue; }
    const before = snapshot(root);
    const o = visit(root, root, p);
    if (snapshot(root) !== before) stay("running it changed files in the repository; put them back");
    else if (o.state === "broke") stay("still broken");
    else if (o.state === "unsure") stay(o.why.message.split("\n")[0] ?? "");
    else {
      fs.cpSync(waitingDir(root, p.name), to, { recursive: true });
      fs.writeFileSync(path.join(to, "proof.json"), `${JSON.stringify({ title: p.title, run: p.run, output: p.output, held: o.says }, null, 2)}\n`);
      remove(waitingDir(root, p.name));
      kept.push(p);
    }
  }
  return { kept, left };
}

/** Dropping or rewriting a kept proof can be right, for example when the feature is gone. A human should say so. */
export function changedProofs(change: Change): Finding[] {
  const hit = new Map(change.files.filter((f) => f.status !== "added").flatMap((f) => [f.oldPath, f.path]).filter((f) => f.startsWith(`${KEPT}/`)).map((f) => [f.split("/")[2] ?? f, f]));
  return [...hit].map(([name, file]) => finding("perseverance/proof-changed", "warning", `The kept proof ${name} was edited or removed. Does something else still catch its bug?`, file));
}
