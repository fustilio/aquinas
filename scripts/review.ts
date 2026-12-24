import fs from "node:fs";
import path from "node:path";
import { git, isAncestor, resolveBase, runShell, RUN_DIR, sha, snapshot, tail, UsageError, writeJson, type Change, type Check, type Config } from "./lib.ts";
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

/** The judge's own copy, proven untouched. A result from an altered copy says nothing about the change. */
export function judgeTree(root: string, state: State, judge: string, live: string): string {
  const review = state.review;
  const dir = treePath(root, judge);
  if (!review?.open) throw new UsageError(`no review is open for ${judge}: run "prudence review" first, or "prudence end" if the run is over`);
  const broken = () => note(root, { run: state.id, event: "interference", key: `${review.id} ${judge} copy`, judge, where: "copy" });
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
export function restoreTree(dir: string, pin: string): void {
  assertCopy(dir);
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
  const next = { ...state, tip, branch: git(root, ["branch", "--show-current"]).stdout.trim() || undefined };
  writeJson(root, "state.json", next);
  return next;
}

/** A commit is this run's work only if it builds on one seen during the run, or on the files that were judged. */
export function isOurs(root: string, state: State, commit: string): boolean {
  if (state.tip && isAncestor(root, state.tip, commit)) return true;
  return !!state.settled && !!state.from && list(root, ["log", "--format=%T", `${state.from}..${commit}`]).includes(state.settled.tree);
}

/** Has this run's work reached the base, and did anything go in that no verdict covered? */
export function landing(root: string, state: State): { tip: string; unreviewed: number; trunk: boolean } | null {
  const base = baseOf(root, state), { from, settled } = state;
  if (!base || !from) return null;
  const newest = (tips: string[]) => tips.reduce<string | undefined>((a, b) => (!a || isAncestor(root, a, b) ? b : a), undefined);
  const branches = new Set([state.branch, git(root, ["branch", "--show-current"]).stdout.trim()].filter((b) => b && b !== base.replace(/^origin\//, "")));
  const refs = [...branches].flatMap((b) => [commitOf(root, `refs/heads/${b}`), commitOf(root, `refs/remotes/origin/${b}`)]).flatMap((c) => (c && isOurs(root, state, c) ? [c] : []));
  const landed = [...(state.tip ? [state.tip] : []), ...refs].filter((t) => t !== state.old && reached(root, t, base));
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
  const l = landing(root, state);
  // After a fast-forward the base's own later commits look like ours, so one of those is not a second merge.
  const again = l?.trunk && ledger(root).some((e) => "event" in e && e.event === "merged" && e.run === state.id);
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
