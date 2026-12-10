import type { RawElement, RawSnapshot } from './dom/collect.js';
import { countTokens, estimateTokens, truncateToTokens } from './tokens.js';

/**
 * Rendering of the compact interactive view, and of diffs between two views.
 *
 * Format (one element per line, grouped by landmark and section heading):
 *
 *   # Page title
 *   https://example.com/page · 142 controls, showing 60 · scrolled 0% of 3 screens
 *   [header]
 *   e1 link "Home"
 *   [main] § Search results
 *   e7 searchbox "Search" ="shoes"
 *   e8 button "Go"
 *   … +23 in [footer]
 */

export function elementLine(e: RawElement): string {
  let s = `${e.id} ${e.role}`;
  if (e.name) s += ` "${e.name.replace(/"/g, "'")}"`;
  if (e.value !== undefined && e.value !== '') s += ` ="${e.value.replace(/"/g, "'")}"`;
  if (e.states?.length) s += ` [${e.states.join(',')}]`;
  if (e.options?.length) {
    const opts = e.options.slice(0, 6).join('|');
    s += ` {${opts}${e.options.length > 6 ? `|…+${e.options.length - 6}` : ''}}`;
  }
  return s;
}

function groupKey(e: RawElement): string {
  const lm = e.landmark ? `[${e.landmark}]` : '[page]';
  return e.section ? `${lm} § ${e.section}` : lm;
}

function landmarkKind(e: RawElement): string {
  return (e.landmark || 'page').split(' ')[0];
}

/** Higher = more likely to matter to the agent right now. */
function priority(e: RawElement, currentScreen: number): number {
  let p = 0;
  const kind = landmarkKind(e);
  if (kind === 'dialog') p += 10;
  if (e.inViewport) p += 6;
  else p -= Math.min(4, Math.abs(e.screen - currentScreen) * 0.4);
  if (!e.name) p -= 3;
  if (kind === 'main' || kind === 'form' || kind === 'search') p += 2;
  if (kind === 'nav' || kind === 'footer' || kind === 'aside') p -= 2;
  if (['textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider', 'listbox'].includes(e.role)) p += 1.5;
  if (e.role === 'button') p += 0.5;
  if (e.states?.includes('disabled')) p -= 1;
  return p;
}

export interface ViewOptions {
  maxTokens: number;
  /** Only elements whose landmark or section matches (case-insensitive substring). */
  scope?: string;
  /** Only elements whose name/value/role matches (case-insensitive substring). */
  filter?: string;
}

export function filterElements(snap: RawSnapshot, opts: Pick<ViewOptions, 'scope' | 'filter'>): RawElement[] {
  let els = snap.elements;
  if (opts.scope) {
    const s = opts.scope.toLowerCase();
    els = els.filter((e) => e.landmark.toLowerCase().includes(s) || e.section.toLowerCase().includes(s));
  }
  if (opts.filter) {
    const terms = opts.filter.toLowerCase().split(/\s+/).filter(Boolean);
    els = els.filter((e) => {
      const hay = `${e.role} ${e.name} ${e.value ?? ''} ${e.href ?? ''}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  return els;
}

export function renderView(snap: RawSnapshot, opts: ViewOptions): string {
  const all = filterElements(snap, opts);
  const screens = Math.max(1, Math.round(snap.pageHeight / Math.max(1, snap.viewportHeight)));
  const scrollPct = snap.pageHeight > snap.viewportHeight
    ? Math.round((snap.scrollY / (snap.pageHeight - snap.viewportHeight)) * 100) : 0;
  const currentScreen = snap.scrollY / Math.max(1, snap.viewportHeight);
  const order = all.map((e, i) => ({ e, i, p: priority(e, currentScreen), cost: estimateTokens(elementLine(e)) }))
    .sort((a, b) => b.p - a.p || a.i - b.i);

  const render = (chosen: Set<number>): string => {
    const lines: string[] = [`# ${snap.title || '(untitled)'}`];
    let meta = `${snap.url} · ${all.length}${snap.capped ? '+' : ''} controls`;
    if (chosen.size < all.length) meta += `, showing ${chosen.size} (use scope/filter for more)`;
    if (opts.scope || opts.filter) meta += ` · scope=${opts.scope ?? '*'} filter=${opts.filter ?? '*'}`;
    meta += ` · ${screens} screen${screens > 1 ? 's' : ''}${scrollPct ? `, at ${scrollPct}%` : ''}`;
    lines.push(meta);
    let lastLm: string | undefined;
    let lastSec: string | undefined;
    const omitted = new Map<string, number>();
    all.forEach((e, i) => {
      const lm = `[${e.landmark || 'page'}]`;
      if (!chosen.has(i)) { omitted.set(lm, (omitted.get(lm) ?? 0) + 1); return; }
      if (lm !== lastLm) {
        lines.push(e.section ? `${lm} § ${e.section}` : lm);
        lastLm = lm; lastSec = e.section;
      } else if (e.section !== lastSec) {
        if (e.section) lines.push(`§ ${e.section}`);
        lastSec = e.section;
      }
      lines.push(elementLine(e));
    });
    if (omitted.size) lines.push(`… not shown: ${[...omitted].map(([g, n]) => `${n} in ${g}`).join(', ')}`);
    if (!all.length) lines.push('(no interactive elements match)');
    return lines.join('\n');
  };

  // Greedy pick by priority; if the rendered result overshoots (group headers,
  // summaries), shrink the element budget and pick again. Priority order is kept,
  // so the most important elements survive any budget.
  let elementBudget = opts.maxTokens - estimateTokens(snap.title + snap.url) - 30;
  let out = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    const chosen = new Set<number>();
    let used = 0;
    for (const { i, cost } of order) {
      if (used + cost > elementBudget) continue;
      chosen.add(i);
      used += cost;
    }
    out = render(chosen);
    const total = countTokens(out);
    if (total <= opts.maxTokens) return out;
    elementBudget -= Math.max(10, (total - opts.maxTokens) * 1.2);
    if (elementBudget <= 0) break;
  }
  // Degenerate budget: hard cut.
  return truncateToTokens(out, opts.maxTokens).text;
}

export interface DiffResult {
  text: string;
  /** True when the change was big enough that a full view was sent instead. */
  full: boolean;
}

function sameDoc(a: RawSnapshot, b: RawSnapshot): boolean {
  const strip = (u: string) => u.split('#')[0];
  return a.docId === b.docId && strip(a.url) === strip(b.url);
}

/**
 * Describe what changed between two snapshots. Falls back to a full view when
 * the page navigated or most of it changed.
 */
export function renderDiff(prev: RawSnapshot | undefined, next: RawSnapshot, maxTokens: number, note = '', opts: { revisit?: boolean } = {}): DiffResult {
  const prefix = note ? `${note}\n` : '';
  // A revisit compares against the cached view of the same URL from an earlier visit;
  // ids were carried over, so the element-level diff is meaningful across documents.
  if (!prev || (!opts.revisit && !sameDoc(prev, next))) {
    const how = prev ? `Navigated → ${next.url}` : '';
    const view = renderView(next, { maxTokens: maxTokens - countTokens(prefix + how) - 2 });
    return { text: [prefix + how, view].filter(Boolean).join('\n'), full: true };
  }

  const before = new Map(prev.elements.map((e) => [e.id, e]));
  const after = new Map(next.elements.map((e) => [e.id, e]));
  const added: RawElement[] = [];
  const changed: RawElement[] = [];
  const removed: RawElement[] = [];
  for (const e of next.elements) {
    const old = before.get(e.id);
    if (!old) added.push(e);
    else if (elementLine(old) !== elementLine(e)) changed.push(e);
  }
  for (const e of prev.elements) if (!after.has(e.id)) removed.push(e);

  const prevTexts = new Set(prev.texts);
  const newTexts = next.texts.filter((t) => !prevTexts.has(t));
  const nextTexts = new Set(next.texts);
  const goneTexts = prev.texts.filter((t) => !nextTexts.has(t)).length;

  const churn = added.length + removed.length + changed.length;
  if (churn > 0 && churn > 0.6 * Math.max(prev.elements.length, next.elements.length) && churn > 20) {
    const view = renderView(next, { maxTokens: maxTokens - 20 });
    return { text: `${prefix}Page changed substantially (${churn} controls).\n${view}`, full: true };
  }

  const lines: string[] = [];
  if (prev.title !== next.title) lines.push(`title: "${next.title}"`);
  if (prev.url !== next.url) lines.push(`url: ${next.url}`);
  if (Math.abs(prev.scrollY - next.scrollY) > 50) {
    const pct = next.pageHeight > next.viewportHeight
      ? Math.round((next.scrollY / (next.pageHeight - next.viewportHeight)) * 100) : 0;
    lines.push(`scrolled to ${pct}%`);
  }
  // Group added elements by landmark/section for context.
  let lastGroup = '';
  for (const e of added) {
    const g = groupKey(e);
    if (g !== lastGroup) { lines.push(`+ ${g}`); lastGroup = g; }
    lines.push(`+ ${elementLine(e)}`);
  }
  for (const e of changed) lines.push(`~ ${elementLine(e)}`);
  if (removed.length) {
    const ids = removed.slice(0, 30).map((e) => e.id).join(',');
    lines.push(`- removed ${removed.length}: ${ids}${removed.length > 30 ? ',…' : ''}`);
  }
  if (newTexts.length) {
    lines.push(`new text (${newTexts.length}):`);
    for (const t of newTexts.slice(0, 12)) lines.push(`  > ${t}`);
    if (newTexts.length > 12) lines.push(`  … +${newTexts.length - 12} more (use read)`);
  }
  if (goneTexts) lines.push(`text removed: ${goneTexts} blocks`);
  if (!lines.length) lines.push('No visible change.');

  let out = prefix + lines.join('\n');
  if (countTokens(out) > maxTokens) {
    const kept: string[] = [];
    let used = countTokens(prefix) + 20;
    for (const l of lines) {
      const t = countTokens(l) + 1;
      if (used + t > maxTokens) break;
      kept.push(l);
      used += t;
    }
    out = prefix + kept.join('\n') + `\n… +${lines.length - kept.length} more change lines (call snapshot)`;
  }
  return { text: out, full: false };
}
