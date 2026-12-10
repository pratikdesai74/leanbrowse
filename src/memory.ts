import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function defaultDataDir(): string {
  return process.env.LEANBROWSE_DATA_DIR ?? join(homedir(), '.leanbrowse');
}

export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

interface Note { text: string; at: string }

/**
 * Site memory: short notes the agent keeps per site ("search box is e5;
 * results load after 2s; login is under Account > Sign in"). They're shown
 * when the agent arrives on the site, so a repeat task skips the exploring.
 * Stored as JSON in <data-dir>/memory.json.
 */
export class SiteMemory {
  private file: string;
  private data: Record<string, Note[]> = {};

  constructor(dataDir: string, private enabled = true) {
    this.file = join(dataDir, 'memory.json');
    if (enabled && existsSync(this.file)) {
      try { this.data = JSON.parse(readFileSync(this.file, 'utf8')); } catch { this.data = {}; }
    }
  }

  private save() {
    if (!this.enabled) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  add(url: string, text: string): number {
    const host = hostOf(url);
    if (!host) throw new Error('Open a web page first: notes are kept per site.');
    const list = (this.data[host] ??= []);
    list.push({ text: text.replace(/\s+/g, ' ').trim().slice(0, 300), at: new Date().toISOString() });
    if (list.length > 20) list.shift();
    this.save();
    return list.length;
  }

  remove(host: string, index: number): void {
    const list = this.data[host];
    if (!list?.[index - 1]) throw new Error(`No note ${index} for ${host}.`);
    list.splice(index - 1, 1);
    if (!list.length) delete this.data[host];
    this.save();
  }

  list(host?: string): string {
    const hosts = host ? [host] : Object.keys(this.data).sort();
    const out: string[] = [];
    for (const h of hosts) {
      const notes = this.data[h];
      if (!notes?.length) continue;
      out.push(`${h}:`);
      notes.forEach((n, i) => out.push(`  ${i + 1}. ${n.text}`));
    }
    return out.length ? out.join('\n') : host ? `No notes for ${host}.` : 'No notes yet.';
  }

  /** Notes to show on arrival, or '' when staying on the same site (already shown). */
  notesFor(url: string, fromHost: string): string {
    if (!this.enabled) return '';
    const host = hostOf(url);
    if (!host || host === fromHost) return '';
    const notes = this.data[host];
    if (!notes?.length) return '';
    return `Your notes for ${host}:\n${notes.map((n, i) => `${i + 1}. ${n.text}`).join('\n')}`;
  }
}

export interface TraceEvent {
  ts: string;
  tool: string;
  args: unknown;
  url?: string;
  tokens: number;
  ms: number;
  error?: boolean;
  output?: string;
}

/** Appends one JSON line per tool call. Pair with `leanbrowse report <file>`. */
export class Tracer {
  constructor(private file?: string, private withOutput = false) {
    if (file) mkdirSync(dirname(file), { recursive: true });
  }
  get on() { return !!this.file; }
  write(e: TraceEvent) {
    if (!this.file) return;
    if (!this.withOutput) delete e.output;
    appendFileSync(this.file, JSON.stringify(e) + '\n');
  }
}

/** Summarize a trace file: totals per tool and per site, and the costliest calls. */
export function traceReport(file: string): string {
  const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TraceEvent);
  if (!events.length) return 'Empty trace.';
  const total = events.reduce((n, e) => n + e.tokens, 0);
  const by = (key: (e: TraceEvent) => string) => {
    const m = new Map<string, { calls: number; tokens: number; ms: number }>();
    for (const e of events) {
      const k = key(e) || '(none)';
      const v = m.get(k) ?? { calls: 0, tokens: 0, ms: 0 };
      v.calls++; v.tokens += e.tokens; v.ms += e.ms;
      m.set(k, v);
    }
    return [...m].sort((a, b) => b[1].tokens - a[1].tokens);
  };
  const lines = [
    `${events.length} calls, ${total.toLocaleString()} tokens returned, ${events.filter((e) => e.error).length} errors`,
    `${events[0].ts} → ${events[events.length - 1].ts}`,
    '',
    'By tool:',
    ...by((e) => e.tool).map(([k, v]) => `  ${k.padEnd(12)} ${String(v.calls).padStart(4)} calls ${v.tokens.toLocaleString().padStart(9)} tokens  avg ${Math.round(v.tokens / v.calls)}`),
    '',
    'By site:',
    ...by((e) => hostOf(e.url ?? '')).slice(0, 15).map(([k, v]) => `  ${k.padEnd(28)} ${String(v.calls).padStart(4)} calls ${v.tokens.toLocaleString().padStart(9)} tokens`),
    '',
    'Costliest calls:',
    ...[...events].sort((a, b) => b.tokens - a.tokens).slice(0, 5)
      .map((e) => `  ${e.tokens.toLocaleString().padStart(7)} tokens  ${e.tool} ${JSON.stringify(e.args).slice(0, 60)}  ${e.url ?? ''}`),
  ];
  return lines.join('\n');
}
