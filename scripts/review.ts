import fs from "node:fs";
import path from "node:path";
import { compare, git, isAncestor, resolveBase, runShell, RUN_DIR, sha, snapshot, tail, UsageError, writeJson, type Change, type Check, type Config } from "./lib.ts";
import { ledger, note, treeOf, type State } from "./prudence.ts";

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
  const who = { GIT_AUTHOR_NAME: "aquinas", GIT_AUTHOR_EMAIL: "aquinas@localhost", GIT_COMMITTER_NAME: "aquinas", GIT_COMMITTER_EMAIL: "aquinas@localhost" };
  const pin = git(root, ["commit-tree", change.tree, "-p", change.from, "-m", "Change under review"], { env: who }).stdout.trim();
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

const commitOf = (root: string, ref: string): string | null => {
  const r = git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true });
  return r.status === 0 ? r.stdout.trim() : null;
};
const list = (root: string, args: string[]): string[] => git(root, args).stdout.split("\n").filter(Boolean);

/** The base may be a parent branch that was deleted after it merged. That must not trap the run. */
function baseOf(root: string, state: State): string | null {
  try { return resolveBase(root, state.base); } catch { return null; }
}

/** Remember where the work went, because the branch is often made after the verdict and deleted after the merge. */
export function remember(root: string, state: State): State {
  const tip = commitOf(root, "HEAD"), base = baseOf(root, state);
  if (!tip || !base || tip === state.tip || isAncestor(root, tip, base)) return state;
  const branch = currentBranch(root);
  // Once there is a review to compare with, an unrelated branch that happens to be checked out is left alone.
  if (state.review?.tree && !isOurs(root, state, tip, branch)) return state;
  const next = { ...state, tip, branch: branch || undefined };
  writeJson(root, "state.json", next);
  return next;
}
const currentBranch = (root: string): string => git(root, ["branch", "--show-current"]).stdout.trim();

const headLog = (root: string): string[] => git(root, ["log", "-g", "--format=%H %gs", "HEAD"], { allowFail: true }).stdout.split("\n").filter(Boolean).reverse();
/** How many moves of HEAD Git has logged in this checkout. Marks where a run begins and ends. */
export const logLength = (root: string): number => headLog(root).length;

/** Commits made in this checkout during the run, with the branch each was made on. Git logs these even if no aquinas command ran. */
function made(root: string, state: State): { commit: string; branch: string }[] {
  if (state.logFrom === undefined) return [];
  const log = headLog(root).slice(state.logFrom, state.logTo).map((l) => ({ commit: l.slice(0, l.indexOf(" ")), what: l.slice(l.indexOf(" ") + 1) }));
  const moves = log.map((e) => /^checkout: moving from (\S+) to (\S+)$/.exec(e.what));
  let branch = moves.find(Boolean)?.[1] ?? currentBranch(root);
  return log.flatMap(({ commit, what }, i) => {
    branch = moves[i]?.[2] ?? branch;
    return /^(?:commit\b|cherry-pick|revert|am\b|(?:pull .*)?rebase.*\((?:pick|continue|squash|fixup|reword|edit)\)|merge .*: Merge made)/.test(what) ? [{ commit, branch }] : [];
  }).slice(-200);
}

/** Commits that carry the judged work: made here, changing a judged file, and either sharing its new lines or made on the run's branch. */
function seeds(root: string, state: State): string[] {
  const { from, settled, review, branch } = state;
  const judged = settled?.tree ?? review?.tree;
  if (!from || !judged) return [];
  const lines = new Map(compare(root, "", from, judged).files.map((f) => [f.path, new Set(f.added.map((l) => l.text.trim()).filter((l) => l.length >= 8))]));
  return made(root, state).filter((m) => {
    const parents = git(root, ["rev-list", "--parents", "-n", "1", m.commit]).stdout.trim().split(" ").slice(1);
    // A merge brings in work; it does not make any.
    if (parents.length !== 1 || !parents[0] || isAncestor(root, m.commit, from)) return false;
    return compare(root, "", parents[0], m.commit).files.some((f) => {
      const want = lines.get(f.path);
      return !!want && (!want.size || m.branch === branch || f.added.some((l) => want.has(l.text.trim())));
    });
  }).map((m) => m.commit);
}

/**
 * Is this commit the run's work? Its own line of history must lead back to a commit seen during the run, one that carries
 * the judged work, or the judged files themselves. Once those have reached the base, a branch cut from there is other work.
 */
export function isOurs(root: string, state: State, commit: string, branch?: string, carriers = seeds(root, state)): boolean {
  if (!state.from) return false;
  const anchors = new Set([...(state.tip ? [state.tip] : []), ...carriers]);
  const line = list(root, ["log", "--first-parent", "--format=%H %T", `${state.from}..${commit}`]).map((l) => l.split(" "));
  const found = line.flatMap(([c = "", tree]) => (anchors.has(c) || tree === state.settled?.tree ? [c] : []));
  if (!found.length) return false;
  if ((branch && branch === state.branch) || found.includes(commit)) return true;
  const base = baseOf(root, state);
  if (!base) return true;
  // The base's own log shows whether it once ended exactly at the judged work, so that what follows is a separate merge.
  const stops = new Set(git(root, ["log", "-g", "--format=%H", base], { allowFail: true }).stdout.split("\n"));
  return found.some((c) => !stops.has(c) && (isAncestor(root, commit, base) || !isAncestor(root, c, base)));
}

/** Has this run's work reached the base, and did anything go in that no verdict covered? */
export function landing(root: string, state: State): { tip: string; unreviewed: number; trunk: boolean } | null {
  const base = baseOf(root, state), { from, settled } = state;
  if (!base || !from) return null;
  const newest = (tips: string[]) => tips.reduce<string | undefined>((a, b) => (!a || isAncestor(root, a, b) ? b : a), undefined);
  const branches = new Set([state.branch, currentBranch(root)].filter((b) => b && b !== base.replace(/^origin\//, "")));
  const carriers = seeds(root, state);
  const refs = [...branches].flatMap((b) => [`refs/heads/${b}`, `refs/remotes/origin/${b}`].flatMap((ref) => { const c = commitOf(root, ref); return c && isOurs(root, state, c, b, carriers) ? [c] : []; }));
  const own = made(root, state).flatMap((m) => (isOurs(root, state, m.commit, undefined, carriers) ? [m.commit] : []));
  const landed = [...(state.tip ? [state.tip] : []), ...own, ...refs].filter((t) => t !== state.old && reached(root, t, base));
  // A branch updated from the base after its merge points at other people's commits, so prefer one that was merged in.
  const trunk = new Set(list(root, ["rev-list", "--first-parent", `${from}..${base}`]));
  const tip = newest(landed.filter((t) => !trunk.has(t))) ?? newest(landed);
  if (!tip) return null;
  if (settled && !settled.void && settled.tree === treeOf(root, tip)) return { tip, unreviewed: 0, trunk: trunk.has(tip) };
  const since = list(root, ["rev-list", `${settled?.head ?? from}..${tip}`]);
  const judged = settled?.void ? -1 : since.findIndex((c) => treeOf(root, c) === settled?.tree);
  return { tip, unreviewed: judged === -1 ? Math.max(1, since.length) : judged, trunk: trunk.has(tip) };
}

/** Work that was in the base before the run began cannot be merged by it. */
export function alreadyIn(root: string, base: string): string | undefined {
  const head = commitOf(root, "HEAD");
  return head && reached(root, head, base) ? head : undefined;
}

function reached(root: string, tip: string, base: string): boolean {
  if (isAncestor(root, tip, base)) return true;
  const mb = git(root, ["merge-base", tip, base], { allowFail: true }).stdout.trim();
  if (!mb) return false;
  const cherry = git(root, ["cherry", base, tip]).stdout.split("\n").filter(Boolean);
  if (cherry.length && cherry.every((l) => l.startsWith("-"))) return true;
  // A squash merge leaves one new commit whose patch equals the whole branch.
  const ids = (patch: string) => git(root, ["patch-id", "--stable"], { input: patch }).stdout.split("\n").filter(Boolean).map((l) => l.split(" ")[0]);
  const [whole] = ids(git(root, ["diff", "--no-ext-diff", mb, tip]).stdout);
  return !!whole && ids(git(root, ["log", "-p", "--no-ext-diff", "--no-merges", "-n", "500", "--format=commit %H", `${mb}..${base}`]).stdout).includes(whole);
}

export function noteLanding(root: string, state: State): ReturnType<typeof landing> {
  const known = ledger(root).some((e) => "event" in e && e.event === "merged" && e.run === state.id);
  // Whatever happens after a run has merged and ended belongs to other work.
  if (known && state.ended) return { tip: state.tip ?? "", unreviewed: 0, trunk: false };
  const l = landing(root, state);
  // After a fast-forward the base's own later commits look like ours, so one of those is not a second merge.
  const again = l?.trunk && known;
  if (l && !again) note(root, { run: state.id, event: "merged", key: l.tip, unreviewed: l.unreviewed });
  return l && again ? { ...l, unreviewed: 0 } : l;
}

export function counts(root: string) {
  const events = ledger(root).flatMap((e) => ("event" in e ? [e] : []));
  const of = (name: string) => events.filter((e) => e.event === name);
  return {
    reviews: of("review").length,
    interference: of("interference").length,
    interferenceInCheckout: of("interference").filter((e) => e.where === "checkout").length,
    interferenceInCopy: of("interference").filter((e) => e.where === "copy").length,
    specEditsAfterReview: of("spec-edited").length,
    merges: of("merged").length,
    unreviewedMerges: of("merged").filter((e) => (e.unreviewed ?? 0) > 0).length,
  };
}
