import { CONFIG, finding, matches, type Change, type Config, type Finding } from "./lib.ts";
import { KEPT } from "./perseverance.ts";

/** Is this more than we need? Size, and paths that need a human's say. */
export function temperance(change: Change, config: Config) {
  const out: Finding[] = [];
  const counted = change.files.filter((f) => !matches(f.path, [...config.uncounted, `${KEPT}/**`]));
  const lines = counted.reduce((n, f) => n + f.added.length + f.removed.length, 0);
  const { files: maxFiles, lines: maxLines } = config.limits;
  if (counted.length > maxFiles) out.push(finding("temperance/too-many-files", "warning", `${counted.length} files changed; the limit is ${maxFiles}. Split the change or ask a human.`));
  if (lines > maxLines) out.push(finding("temperance/too-many-lines", "warning", `${lines} lines changed; the limit is ${maxLines}. Split the change or ask a human.`));
  for (const f of change.files) {
    const hit = [f.path, f.oldPath].find((p) => isProtected(p, config));
    if (hit) out.push(finding("temperance/protected-path", "warning", `${hit} is protected, so a human should approve this edit.`, f.path, f.added[0]?.line));
  }
  return { findings: out, stats: { files: counted.length, lines } };
}

/** The config is always protected, whatever the config itself says. */
export const isProtected = (file: string, config: Config): boolean => file === CONFIG || matches(file, config.protect);
