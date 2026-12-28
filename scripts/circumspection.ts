import { finding, type Check, type Finding, type SarifLog } from "./lib.ts";

/**
 * A part of prudence: look at the circumstances, not only at the answer.
 * A check that exits successfully has passed only if it tested something here.
 */
const PLAIN = /\x1b\[[0-9;]*m/g;

/** Ways test runners, linters and home-made scripts say that they had nothing to do. */
const NOTHING = [
  /\bno tests? (?:files? )?(?:were )?(?:found|ran|run|to run|matched|collected|executed)\b/i, /\[no test files\]/, /^\s*tests\s+no tests\s*$/im,
  /\b0 (?:out )?of 0\b/i, /\b(?:collected|ran|running|executed) 0 (?:items|tests?|specs?)\b/i, /\btests run: 0\b/i, /^\W*tests:? 0\b/im, /^1\.\.0\b/m,
  /\b0 (?:tests?|specs?)\b(?! (?:failed|failing|skipped|pending|todo|ignored))/i, /\b0 pass(?:ed|ing)?\b/i, /\b0 successful, 0 total\b/i, /\bno projects matched\b/i, /\b(?:checked|linted|scanned|tested) 0 \w+/i,
];
/** Everything skipped is nothing tested. These count only when no line reports a pass. */
const SKIPPED = [/^\W*pass 0$/im, /^\W*tests:?\s+[1-9]\d* skipped\b/im, /^[\s=]*[1-9]\d* skipped\b/im, /^\s*--- SKIP: /m];
/** Ways of saying that something was tested. One package of many may be empty, so any of these settles it. */
const SOMETHING = [
  /\b[1-9][\d,]* (?:\w+ )?pass(?:ed|es|ing)?\b/i, /^\W*pass [1-9]/im, /(?<!\brunning )\b[1-9][\d,]* (?:tests?|specs?)\b(?! (?:files? )?(?:skipped|pending|todo|ignored|deselected|filtered))/i,
  /\btests run: [1-9]/i, /\b(?:checked|linted|scanned|tested) [1-9]/i, /\b\d+ (?:out )?of [1-9][\d,]* (?:tests?|specs?|stories|files?|pages?|cases?)\b/i,
];
/** Go says only "ok" for a package, unless it was asked to name each test. */
const GO_OK = /^ok\s+\S+\s+(?:[\d.]+s|\(cached\))(?!.*\[no tests to run\])/m;
/** Python's unittest counts skipped tests as run. */
const ALL_SKIPPED = /\bRan (\d+) tests?\b[^]*?^OK \(skipped=\1\)/m;
const any = (res: RegExp[], text: string): boolean => res.some((re) => re.test(text));
const something = (text: string): boolean => !ALL_SKIPPED.test(text) && (any(SOMETHING, text) || (GO_OK.test(text) && (/--- PASS: /.test(text) || !/--- SKIP: /.test(text))));

/** The line in which a command admits that it tested nothing, or null if it does not say so. */
export function testedNothing(output: string): string | null {
  const text = output.replace(PLAIN, "");
  if (something(text)) return null;
  if (ALL_SKIPPED.test(text)) return "every test was skipped";
  return text.split("\n").find((l) => any(NOTHING, l) || any(SKIPPED, l))?.trim().slice(0, 200) ?? null;
}

const numbers = (m: RegExpMatchArray): number[] => m.slice(1).map((g) => Number((g ?? "").replace(/,/g, "") || Number.NaN)).filter((n) => !Number.isNaN(n));

/** Did a check that exited successfully show what it tested? "quiet" means it said nothing either way. */
export function shown(check: Check, output: string): { how: "shown" | "quiet" | "nothing"; why?: Finding } {
  const ask = (rule: string, message: string) => ({ how: "nothing" as const, why: finding(`circumspection/${rule}`, "warning", `Check "${check.name}" exited as a success, but ${message}. It is not counted as a pass: make it run here, or ask the user.\nCheck: ${check.run}`) });
  if (check.proof) {
    const found = [...output.replace(PLAIN, "").matchAll(new RegExp(check.proof, "gm"))];
    if (!found.length) return ask("no-proof", `its output does not show the proof it must give, /${check.proof}/`);
    if (!found.some((m) => { const ns = numbers(m); return !ns.length || ns.some((n) => n > 0); })) return ask("tested-nothing", `it says "${found[0]?.[0].trim()}"`);
    return { how: "shown" };
  }
  const nothing = testedNothing(output);
  if (nothing) return ask("tested-nothing", `it says "${nothing}"`);
  return { how: something(output.replace(PLAIN, "")) ? "shown" : "quiet" };
}

/** An empty result list is a pass only if a tool ran to produce it. */
export function unfinished(doc: SarifLog, where: string): Finding[] {
  const ask = (message: string): Finding[] => [finding("circumspection/tested-nothing", "warning", `${where} ${message}, so its empty result is not a pass.`)];
  if (!doc.runs.length) return ask("holds no run of any tool");
  return doc.runs.some((r) => r.invocations?.some((i) => i.executionSuccessful === false)) ? ask("says that its tool did not finish") : [];
}
