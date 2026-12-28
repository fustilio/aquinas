import fs from "node:fs";
import path from "node:path";
import { isObject, readJson, RUN_DIR, sha, writeJson, type Loose, type Rates } from "./lib.ts";

/** Most specific first. Prices from Anthropic's model table of 2026-12-10; a 5-minute cache write is taken as 1.25 times input. */
const RATES: [string, Rates][] = [
  ["fable-5-2", { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 }],
  ["mythos-5-2", { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 }],
  ["fable", { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 }],
  ["mythos", { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 }],
  ["opus-5-6", { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  ["opus-5-5", { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  ["opus", { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }],
  ["sonnet-5", { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
  ["sonnet", { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }],
  ["haiku-5", { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }],
  ["haiku", { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }],
];
const FALLBACK: Rates = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

export function rateFor(model: string, own: Record<string, Rates> = {}): { rates: Rates; guessed: boolean } {
  const m = model.toLowerCase();
  const hit = [...Object.entries(own).sort((a, b) => b[0].length - a[0].length), ...RATES].find(([k]) => m.includes(k.toLowerCase()));
  return hit ? { rates: hit[1], guessed: false } : { rates: FALLBACK, guessed: true };
}

export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }
interface Message { id: string; model: string; usage: Usage; side: boolean }
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Each model reply in a Claude Code transcript, once, from the given time on. A reply split over several lines repeats its usage. */
export function replies(file: string, since = ""): Message[] {
  if (!file || !fs.existsSync(file)) return [];
  const out = new Map<string, Message>();
  // Compare times as times: "...:11.000Z" sorts before "...:11Z" as text.
  const from = since ? Date.parse(since) : Number.NaN;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"usage"')) continue;
    let e: Loose;
    try { e = JSON.parse(line) as Loose; } catch { continue; }
    const msg = e.message;
    if (e.type !== "assistant" || !isObject(msg) || !isObject(msg.usage)) continue;
    if (!Number.isNaN(from) && typeof e.timestamp === "string" && Date.parse(e.timestamp) < from) continue;
    const u = msg.usage;
    const id = typeof msg.id === "string" ? msg.id : typeof e.uuid === "string" ? e.uuid : sha(line);
    const usage = { input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) };
    const seen = out.get(id);
    // Keep the largest count of each kind, so a line written mid-reply never lowers the total.
    if (seen) for (const k of Object.keys(usage) as (keyof Usage)[]) seen.usage[k] = Math.max(seen.usage[k], usage[k]);
    else out.set(id, { id, model: typeof msg.model === "string" ? msg.model : "unknown", usage, side: e.isSidechain === true });
  }
  return [...out.values()];
}

/** How much the session re-reads on every turn: the prompt of its latest reply. */
export function contextOf(file: string): number {
  const own = replies(file).filter((m) => !m.side && m.model !== "<synthetic>");
  const last = own.at(-1);
  return last ? last.usage.input + last.usage.cacheRead + last.usage.cacheWrite : 0;
}

export function price(messages: Message[], own: Record<string, Rates> = {}): { usd: number; tokens: number; guessed: boolean } {
  let usd = 0, tokens = 0, guessed = false;
  for (const m of messages) {
    if (m.model === "<synthetic>") continue;
    const r = rateFor(m.model, own);
    guessed ||= r.guessed;
    const u = m.usage;
    usd += (u.input * r.rates.input + u.output * r.rates.output + u.cacheRead * r.rates.cacheRead + u.cacheWrite * r.rates.cacheWrite) / 1e6;
    tokens += u.input + u.output + u.cacheRead + u.cacheWrite;
  }
  return { usd, tokens, guessed };
}

/** An agent started during a run. It counts as running until it stops, or until it is too old to still be at work. */
export interface Started { id: string; at: string; prompt: string; type?: string; done?: string }
export interface Spend { run: string; since: string; transcripts: Record<string, "session" | "agent">; usd: number; tokens: number; guessed: boolean; agents: Started[] }

const FILE = "spend.json";
export const STALE_MINUTES = 45;

/** A run's id begins with the moment it started, which is where its spending begins. */
export function startOf(run: string): string {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(run);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : "";
}

export function loadSpend(root: string, run: string): Spend {
  const s = readJson<Spend>(root, FILE);
  return s?.run === run ? s : { run, since: startOf(run), transcripts: {}, usd: 0, tokens: 0, guessed: false, agents: [] };
}

/** Prices every transcript the run has touched, again from the start, so that running it twice never counts twice. */
export function meter(root: string, spend: Spend, add: Record<string, "session" | "agent">, own: Record<string, Rates>): Spend {
  const transcripts = { ...spend.transcripts };
  for (const [file, role] of Object.entries(add)) if (file && fs.existsSync(file) && !transcripts[file]) transcripts[file] = role;
  // Older transcripts hold a subagent's replies too, so a reply seen in two files is counted once.
  const all = new Map<string, Message>();
  for (const file of Object.keys(transcripts)) for (const m of replies(file, spend.since)) if (!all.has(m.id)) all.set(m.id, m);
  const p = price([...all.values()], own);
  const next = { ...spend, transcripts, usd: p.usd, tokens: p.tokens, guessed: p.guessed };
  writeJson(root, FILE, next);
  return next;
}

export const running = (spend: Spend, now = Date.now()): Started[] =>
  spend.agents.filter((a) => !a.done && now - Date.parse(a.at) < STALE_MINUTES * 60_000);

export function started(root: string, spend: Spend, agent: Started): Spend {
  const next = { ...spend, agents: [...spend.agents.filter((a) => a.id !== agent.id), agent] };
  writeJson(root, FILE, next);
  return next;
}

/** The first thing a subagent's transcript says is the prompt it was given, which ties it to the launch that started it. */
export function promptOf(file: string): string {
  if (!file || !fs.existsSync(file)) return "";
  for (const line of fs.readFileSync(file, "utf8").split("\n").slice(0, 20)) {
    try {
      const e = JSON.parse(line) as Loose;
      if (e.type !== "user" || !isObject(e.message)) continue;
      const c = e.message.content;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (isObject(b) && typeof b.text === "string" ? b.text : "")).join("") : "";
      if (text) return sha(text);
    } catch { /* not a line of JSON */ }
  }
  return "";
}

/** Marks the agent that stopped. If its prompt cannot be matched, the oldest one still running is taken to be it. */
export function stopped(root: string, spend: Spend, prompt: string, now = new Date().toISOString()): Spend {
  const live = running(spend);
  const which = live.find((a) => prompt && a.prompt === prompt) ?? live[0];
  if (!which) return spend;
  const next = { ...spend, agents: spend.agents.map((a) => (a === which ? { ...a, done: now } : a)) };
  writeJson(root, FILE, next);
  return next;
}

/** Where Claude Code keeps a subagent's transcript, when the hook does not say. */
export function agentTranscript(input: { transcript_path?: string; agent_transcript_path?: string; session_id?: string; agent_id?: string }): string {
  if (input.agent_transcript_path) return input.agent_transcript_path;
  if (!input.transcript_path || !input.agent_id) return "";
  const dir = path.dirname(input.transcript_path);
  const session = input.session_id ?? path.basename(input.transcript_path, ".jsonl");
  return path.join(dir, session, "subagents", `agent-${input.agent_id}.jsonl`);
}

/** What a run spent, or null when no transcript was there to measure it. Nothing measured is not nothing spent. */
export function measured(root: string, run: string): Spend | null {
  const s = readJson<Spend>(root, FILE);
  return s?.run === run && s.tokens > 0 ? s : null;
}

export const dollars = (usd: number): string => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(0)}`;
export const spendFile = (root: string): string => path.join(root, RUN_DIR, FILE);
