import fs from "node:fs";
import path from "node:path";
import { git, isAncestor, resolveBase, runShell, RUN_DIR, sha, snapshot, tail, UsageError, type Change, type Check, type Config } from "./lib.ts";
import { ledger, note, type State } from "./prudence.ts";

/** One pinned version of the change. Every judge gets a private copy of it. */
export interface Review { id: string; open: boolean; base: string; from: string; tree: string; fingerprint: string; pin: string; checks: Check[] }

export const treePath = (root: string, judge: string): string => path.join(root, RUN_DIR, "trees", judge);
export const lockedSpec = (tree: string): string => path.join(tree, RUN_DIR, "spec.md");

/** Where the configured checks run. No judge is given it, so nothing a judge leaves behind can sway them. */
export const CHECKS = "_checks";

/** A copy whose .git is gone or redirected would send Git commands to the author's repository. Never run one there. */
export function assertCopy(dir: string): void {
  const own = fs.existsSync(path.join(dir, ".git")) && git(dir, ["rev-parse", "--absolute-git-dir", "--show-toplevel"], { allowFail: true });
  const [gitDir = "", top = ""] = own ? own.stdout.trim().split("\n") : [];
  if (path.basename(path.dirname(gitDir)) !== "worktrees" || top !== fs.realpathSync(dir)) throw new UsageError(`the copy in ${dir} is no longer a Git worktree, so nothing from it can count. Run "prudence review" again`);
}

/** Workspace packages are links back into the checkout. Point each copy at its own, or it would test the author's files. */
function relinkPackages(root: string, dir: string): void {
  const modules = path.join(root, "node_modules");
  const names = (at: string) => (fs.existsSync(at) ? fs.readdirSync(at) : []);
  for (const name of names(modules).flatMap((n) => (n.startsWith("@") ? names(path.join(modules, n)).map((s) => `${n}/${s}`) : [n]))) {
    const link = path.join(modules, name);
    if (!fs.lstatSync(link).isSymbolicLink() || !fs.existsSync(link)) continue;
    const target = path.relative(root, fs.realpathSync(link));
    const mine = path.join(dir, "node_modules", name);
    if (target.startsWith("..") || path.isAbsolute(target) || target.split(path.sep).includes("node_modules") || fs.existsSync(mine)) continue;
    fs.mkdirSync(path.dirname(mine), { recursive: true });
    fs.rmSync(mine, { force: true });
    fs.symlinkSync(path.relative(path.dirname(mine), path.join(dir, target)), mine);
  }
}

export function closeTrees(root: string): void {
  const dir = path.join(root, RUN_DIR, "trees");
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) git(root, ["worktree", "remove", "--force", "--force", path.join(dir, name)], { allowFail: true });
  fs.rmSync(dir, { recursive: true, force: true });
}

export function openReview(root: string, change: Change, judges: string[], specText: string, config: Config): Review {
  closeTrees(root);
  // One commit on the merge base, so "git diff <base> HEAD" in a copy is exactly the change under judgement.
  const pin = pinTree(root, change.from, change.tree);
  try {
    for (const judge of [...judges, CHECKS]) {
      const dir = treePath(root, judge);
      git(root, ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--force", "--detach", "--quiet", dir, pin]);
      fs.mkdirSync(path.dirname(lockedSpec(dir)), { recursive: true });
      if (config.setup) {
        const r = runShell(dir, config.setup, 1800, { AQUINAS_ROOT: root });
        if (r.status !== 0) throw new UsageError(`"setup" failed in the copy for ${judge}: ${config.setup}\n${tail(r.output)}`);
      }
      relinkPackages(root, dir);
      if (snapshot(dir) !== change.tree) throw new UsageError(`preparing the copy changed files under review: ${changedFiles(dir, change.tree).join(", ")}. Ignore them in .gitignore, or stop "setup" writing them`);
      fs.writeFileSync(lockedSpec(dir), specText);
    }
  } catch (e) { closeTrees(root); throw e; }
  return { id: pin.slice(0, 12), open: true, base: change.base, from: change.from, tree: change.tree, fingerprint: change.fingerprint, pin, checks: config.checks };
}

const changedFiles = (dir: string, tree: string): string[] =>
  git(dir, ["-c", "core.quotepath=off", "diff", "--name-only", tree, snapshot(dir)]).stdout.split("\n").filter(Boolean).slice(0, 5);

const noteBroken = (root: string, state: State, review: string, judge: string): void =>
  note(root, { run: state.id, event: "interference", key: `${review} ${judge} copy`, judge, where: "copy" });

/** The judge's own copy, proven untouched. A result from an altered copy says nothing about the change. */
export function judgeTree(root: string, state: State, judge: string, live: string): string {
  const review = state.review;
  const dir = treePath(root, judge);
  if (!review?.open) throw new UsageError(`no review is open for ${judge}: run "prudence review" first, or "prudence end" if the run is over`);
  const broken = () => noteBroken(root, state, review.id, judge);
  if (live !== review.fingerprint) note(root, { run: state.id, event: "interference", key: `${review.id} ${judge} checkout`, judge, where: "checkout" });
  try { assertCopy(dir); } catch (e) { broken(); throw e; }
  const changed = changedFiles(dir, review.tree);
  if (!fs.existsSync(lockedSpec(dir)) || sha(fs.readFileSync(lockedSpec(dir), "utf8")) !== state.specHash) changed.push("the locked spec");
  if (changed.length) {
    broken();
    throw new UsageError(`the copy ${judge} was judging has changed (${changed.join(", ")}), so its result cannot count. Run "prudence review" and judge again`);
  }
  return dir;
}

/** Put a copy back after rerunning a judge's commands, so their leftovers are not mistaken for interference. */
export function restoreTree(root: string, state: State, judge: string): void {
  const dir = treePath(root, judge), { id = "", pin = "" } = state.review ?? {};
  try { assertCopy(dir); } catch (e) { noteBroken(root, state, id, judge); throw e; }
  // Not "reset": if a command switched to a branch, that would move the user's branch.
  git(dir, ["-c", "core.hooksPath=/dev/null", "checkout", "-q", "--force", "--detach", pin]);
  git(dir, ["clean", "-fdq", "-e", ".aquinas"]);
}

const list = (root: string, args: string[]): string[] => git(root, args).stdout.split("\n").filter(Boolean);

/** The base may be a parent branch that was deleted after it merged. That must not trap the run. */
function baseName(root: string, base: string): string | null {
  for (const b of [base, undefined]) try { return resolveBase(root, b); } catch { /* Try the default branch, where the parent went. */ }
  return null;
}
function baseOf(root: string, base: string): string | null {
  const name = baseName(root, base);
  return name && git(root, ["rev-parse", `${name}^{commit}`]).stdout.trim();
}

export const LABEL = "Aquinas-Run";
const who = { GIT_AUTHOR_NAME: "aquinas", GIT_AUTHOR_EMAIL: "aquinas@localhost", GIT_COMMITTER_NAME: "aquinas", GIT_COMMITTER_EMAIL: "aquinas@localhost" };
const pinTree = (root: string, from: string, tree: string): string =>
  git(root, ["commit-tree", tree, "-p", from, "-m", "Change under review"], { env: who }).stdout.trim();
/** Git deletes commits that nothing points to, and this one may be needed weeks later. */
function keep(root: string, pin: string): string { git(root, ["update-ref", `refs/aquinas/${pin}`, pin]); return pin; }
/** A judged change, kept as a commit so that Git can replay it on a base that has moved. "early" lists its commits that this run did not label. */
export interface Judged { from: string; tree: string; pin: string; early: string[] }
/** What is kept of a run so that its merge can be recognised later, perhaps after another run has begun. */
export interface Tracked { id: string; base: string; from: string; labels: string[]; commits: string[]; judged: Judged[] }
export const track = (s: State): Tracked[] => (s.from ? [{ id: s.id, base: s.base, from: s.from, labels: s.labels ?? [s.id], commits: s.commits ?? [], judged: s.judged ?? [] }] : []);
const tracked = (state: State): Tracked[] => [...(state.past ?? []), ...track(state)];

interface Logged { commit: string; tree: string; parents: string[]; labels: string[] }
/** Labels are read from the whole message, because a squash merge can leave them in the middle of it. */
const logged = (root: string, range: string[]): Logged[] =>
  git(root, ["log", "--no-show-signature", "--topo-order", "--format=%H %T %P%n%B%x00", ...range]).stdout.split("\0").map((e) => e.trim()).filter(Boolean).map((e) => {
    const [commit = "", tree = "", ...parents] = (e.split("\n")[0] ?? "").split(" ");
    return { commit, tree, parents, labels: [...e.matchAll(new RegExp(`^\\s*${LABEL}: (\\S+)\\s*$`, "gm"))].map((m) => m[1] ?? "") };
  });
/** The label decides. A commit without one belongs to the first run that found it on its branch. */
function owners(c: Logged, runs: Tracked[]): Tracked[] {
  const named = runs.filter((r) => c.labels.some((l) => r.labels.includes(l)));
  return named.length ? named : runs.filter((r) => r.commits.includes(c.commit)).slice(0, 1);
}

/** Commits the base does not have, noted when the run is reviewed or decided. They are its work whether or not they are labelled. */
export function onBranch(root: string, state: State): string[] {
  const base = baseOf(root, state.base);
  return [...new Set([...(state.commits ?? []), ...(base ? list(root, ["rev-list", "-n", "500", "HEAD", `^${base}`]) : [])])].slice(-1000);
}
export function judgedNow(root: string, state: State, from: string, tree: string): Judged[] {
  const early = logged(root, ["HEAD", `^${from}`]).filter((c) => !owners(c, track({ ...state, commits: [] })).length).map((c) => c.commit);
  return [...(state.judged ?? []).filter((j) => j.tree !== tree || j.from !== from), { from, tree, pin: keep(root, pinTree(root, from, tree)), early }];
}

/** Where remotes have this base branch. A local copy proves nothing: a push may be what publishes it. */
function published(root: string, wanted: string): string[] {
  const base = baseName(root, wanted) ?? wanted;
  const remotes = list(root, ["for-each-ref", "--format=%(refname)", "refs/remotes"]);
  const known = remotes.find((r) => r === `refs/remotes/${base}`);
  const name = known ? known.split("/").slice(3).join("/") : base;
  return remotes.filter((r) => r.split("/").slice(3).join("/") === name);
}
export const isPublished = (root: string, commit: string, base: string): boolean => published(root, base).some((r) => isAncestor(root, commit, r));
export function holdsRun(root: string, state: State, commit: string): boolean {
  const known = published(root, state.base).map((r) => `^${r}`);
  return [...track(state), ...(state.past ?? []).filter((r) => state.guards?.includes(r.id))].some((run) => logged(root, [commit, `^${run.from}`, ...known]).some((c) => run.commits.includes(c.commit) || owners(c, [run]).length));
}

/** Merges stay unlabelled, so what a run merges in is noted here as it happens. Updates from the base are not the run's doing. */
export function noteMerge(root: string, state: State, heads: string[]): void {
  const base = baseOf(root, state.base);
  const brought = heads.filter((h) => !isPublished(root, h, state.base) && !(base && isAncestor(root, h, base)));
  if (brought.length) fs.appendFileSync(path.join(root, RUN_DIR, "brought"), brought.map((h) => `${state.id} ${h}\n`).join(""));
}
function broughtBy(root: string): Map<string, string[]> {
  const file = path.join(root, RUN_DIR, "brought");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")) : [];
  return new Map([...Map.groupBy(lines, ([, head = ""]) => head)].map(([head, ls]) => [head, ls.map(([id = ""]) => id)]));
}

/** Which of these runs have reached the base, and whether everything that went in with each had been judged. */
function landings(root: string, base: string, runs: Tracked[]): Map<string, boolean> {
  const start = git(root, ["merge-base", "--octopus", base, ...runs.map((r) => r.from)], { allowFail: true }).stdout.trim();
  const log = new Map(logged(root, [base, ...(start ? [`^${start}`] : [])]).map((c) => [c.commit, c]));
  const own = new Map([...log.values()].map((c) => [c.commit, owners(c, runs)] as const).filter(([, o]) => o.length));
  const out = new Map([...own.values()].flat().map((r) => [r.id, true]));
  if (!own.size) return out;
  const verdicts = runs.flatMap((r) => r.judged), covered = new Set<string>();
  for (const v of verdicts) for (const c of v.early) covered.add(c);
  // Files exactly as judged: everything that led to them was part of what was judged. If someone else's commit restored them, it was not.
  for (const c of log.values()) for (const v of verdicts) if (c.tree === v.tree && own.has(c.commit)) for (const x of list(root, ["rev-list", c.commit, `^${v.from}`])) covered.add(x);
  // Otherwise, replay the judged change on what was there before. The result must be exactly what landed.
  const replays = new Map<string, string>();
  const replay = (onto: string, v: Judged): string => {
    const key = `${onto} ${v.pin}`;
    if (!replays.has(key)) { const x = git(root, ["merge-tree", "--write-tree", "--no-messages", onto, v.pin], { allowFail: true }); replays.set(key, x.status === 0 ? x.stdout.trim() : ""); }
    return replays.get(key) ?? "";
  };
  const line = (from: string): Logged[] => { const l: Logged[] = []; for (let c = log.get(from); c; c = log.get(c.parents[0] ?? "")) l.unshift(c); return l; };
  const match = (l: Logged[]): void => l.forEach((c, i) => {
    for (const v of verdicts) {
      // A rebase gives the commits without a label new names, so allow for as many as were judged.
      let end = i, spare = v.early.length;
      while (l[end] && (own.has(l[end]?.commit ?? "") || spare-- > 0)) end++;
      const span = l.slice(i, end), onto = c.parents[0];
      if (!onto || !span.some((x) => own.has(x.commit))) continue;
      const want = replay(onto, v), last = span.findLastIndex((x) => x.tree === want);
      for (const x of l.slice(i, i + last + 1)) covered.add(x.commit);
    }
  });
  match(line(base));
  const sides: { l: Logged[]; fresh: Set<string> }[] = [];
  for (const m of log.values()) for (const p of m.parents.slice(1)) {
    const [first = ""] = m.parents;
    if (!line(p).some((c) => own.has(c.commit))) continue;
    const fresh = new Set(list(root, ["rev-list", p, `^${first}`])), l = line(p).filter((c) => fresh.has(c.commit));
    if (!l.some((c) => own.has(c.commit))) continue;
    match(l);
    // The branch as a whole, which may have had its base merged into it on the way.
    const from = git(root, ["merge-base", first, p]).stdout.trim(), tree = log.get(p)?.tree;
    if (verdicts.some((v) => replay(from, v) === tree)) for (const c of l) covered.add(c.commit);
    sides.push({ l, fresh });
  }
  // A squash repeats the labels of earlier runs on the same branch whose work had already landed. The newest run is always to blame.
  const clean = new Set([...own].flatMap(([c, rs]) => (covered.has(c) ? rs : [])));
  for (const [c, rs] of own) if (!covered.has(c)) for (const r of rs) if (!clean.has(r) || r === rs.at(-1)) out.set(r.id, false);
  const unknown = (c: string): boolean => (log.get(c)?.parents.length ?? 2) === 1 && !own.has(c) && !covered.has(c);
  const brings = (c: Logged): string[] => (c.parents.length > 1 ? list(root, ["rev-list", ...c.parents.slice(1), `^${c.parents[0]}`]) : [c.commit]);
  // An unlabelled commit on top of the run's work in a merged branch came in with it, for example an edit made on GitHub.
  for (const { l, fresh } of sides) {
    const above = l.slice(l.findIndex((c) => own.has(c.commit)));
    if (above.some((c) => brings(c).some((x) => fresh.has(x) && unknown(x)))) for (const c of above) for (const r of own.get(c.commit) ?? []) out.set(r.id, false);
  }
  // So did anything the run itself merged on top of its work. After a fast-forward, only the note made then can show that.
  const brought = broughtBy(root);
  for (const m of log.values()) {
    const by = m.parents.slice(1).flatMap((p) => brought.get(p) ?? []);
    if (!by.length || !brings(m).some(unknown)) continue;
    const under = new Set(line(m.commit).flatMap((c) => own.get(c.commit) ?? []));
    for (const r of under) if (r.labels.some((id) => by.includes(id))) out.set(r.id, false);
  }
  return out;
}

/** Record runs that have reached the base. Returns whether this run has, and how many turned out to hold unjudged work. */
export function noteLandings(root: string, state: State): { merged: boolean; unreviewed: number } {
  const before = counts(root).unreviewedMerges;
  let merged = false;
  for (const [base, runs] of Map.groupBy(tracked(state), (r) => baseOf(root, r.base))) {
    if (!base) continue;
    for (const [id, reviewed] of landings(root, base, runs)) {
      if (id === state.id) merged = true;
      note(root, { run: id, event: "merged", key: reviewed ? "judged" : "unjudged" });
    }
  }
  return { merged, unreviewed: counts(root).unreviewedMerges - before };
}

export function counts(root: string) {
  const events = ledger(root).flatMap((e) => ("event" in e ? [e] : []));
  const of = (name: string) => events.filter((e) => e.event === name);
  const runs = (es: typeof events) => new Set(es.map((e) => e.run));
  return {
    reviews: of("review").length,
    interference: of("interference").length,
    interferenceInCheckout: of("interference").filter((e) => e.where === "checkout").length,
    interferenceInCopy: of("interference").filter((e) => e.where === "copy").length,
    specEditsAfterReview: of("spec-edited").length,
    merges: runs(of("merged")).size,
    unreviewedMerges: runs(of("merged").filter((e) => e.key === "unjudged" || (e.unreviewed ?? 0) > 0)).size,
    runsWithNoMergeSeen: [...runs(of("ended"))].filter((r) => !runs(of("merged")).has(r)).length,
    ...spending(root),
    budgetWaits: of("budget-wait").length,
    budgetAsks: of("budget-cap").length,
    largeContextStarts: of("context-large").length,
    emptyChecks: of("empty-check").length,
    proofsKept: of("proof-kept").length,
    bugsReturned: of("bug-returned").length,
    emptyCheckNames: Object.fromEntries([...Map.groupBy(of("empty-check"), (e) => e.key)].map(([name, es]) => [name, es.length])),
  };
}

/**
 * What runs cost, and what the cost bought. A break counts when fortitude reproduced it with a command;
 * one that survives a failed round is counted again, so fix it before judging again.
 */
export function spending(root: string) {
  const usd = new Map<string, number>();
  const found = new Map<string, number>();
  for (const e of ledger(root)) {
    if (!("event" in e)) found.set(e.run, (found.get(e.run) ?? 0) + e.rules.filter((r) => r === "fortitude/reproduced").length);
    // Zero comes from versions that could not tell "nothing measured" from "nothing spent".
    if (typeof e.usd === "number" && e.usd > 0) usd.set(e.run, Math.max(usd.get(e.run) ?? 0, e.usd));
  }
  const total = [...usd.values()].reduce((a, b) => a + b, 0);
  // Only metered runs, so that breaks found before the meter existed do not make breaks look cheap.
  const breaks = [...usd.keys()].reduce((a, run) => a + (found.get(run) ?? 0), 0);
  const round = (v: number): number => Math.round(v * 100) / 100;
  return { meteredRuns: usd.size, unmeteredRuns: [...found.keys()].filter((r) => !usd.has(r)).length, usd: round(total), usdPerRun: usd.size ? round(total / usd.size) : null, reproducedBreaks: breaks, usdPerBreak: breaks ? round(total / breaks) : null };
}
