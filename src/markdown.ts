import TurndownService from 'turndown';
import { countTokens } from './tokens.js';

/** Links: keep text only unless asked for URLs (URLs are the costliest part of most pages). */
function configure(links: boolean): TurndownService {
  const t = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '_' });
  t.addRule('links', {
    filter: 'a',
    replacement: (content, node) => {
      const text = content.replace(/\s+/g, ' ').trim();
      if (!text || /^[#¶§🔗]$/u.test(text)) return ''; // heading anchor links
      const href = (node as HTMLElement).getAttribute('href') ?? '';
      if (!links || !href || href.startsWith('javascript:')) return text;
      return `[${text}](${href})`;
    },
  });
  t.addRule('images', {
    filter: 'img',
    replacement: (_c, node) => {
      const alt = ((node as HTMLElement).getAttribute('alt') ?? '').trim();
      return alt ? `[img: ${alt}]` : '';
    },
  });
  // Tables: turndown has no GFM tables by default; render rows as pipe lines.
  t.addRule('tableCell', {
    filter: ['th', 'td'],
    replacement: (content) => ` ${content.replace(/\s+/g, ' ').trim()} |`,
  });
  t.addRule('tableRow', {
    filter: 'tr',
    replacement: (content) => `\n|${content}`,
  });
  t.addRule('table', {
    filter: 'table',
    replacement: (content) => `\n${content.trim()}\n\n`,
  });
  return t;
}

export function htmlToMarkdown(html: string, links = false): string {
  const md = configure(links).turndown(html);
  return md
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface Section { heading: string; level: number; body: string }

export function splitSections(md: string): Section[] {
  const lines = md.split('\n');
  const out: Section[] = [{ heading: '', level: 0, body: '' }];
  let inFence = false;
  for (const line of lines) {
    if (line.startsWith('```')) inFence = !inFence;
    const m = !inFence && /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) out.push({ heading: m[2].trim(), level: m[1].length, body: line + '\n' });
    else out[out.length - 1].body += line + '\n';
  }
  return out.filter((s) => s.body.trim());
}

/** Return the section whose heading matches, including its sub-sections. */
export function pickSection(md: string, query: string): string | undefined {
  const secs = splitSections(md);
  const q = query.toLowerCase();
  const idx = secs.findIndex((s) => s.heading.toLowerCase().includes(q));
  if (idx < 0) return undefined;
  const lvl = secs[idx].level;
  let body = secs[idx].body;
  for (let i = idx + 1; i < secs.length && secs[i].level > lvl; i++) body += secs[i].body;
  return body.trim();
}

/** Paragraph-level search: return blocks that contain every term, with their heading. */
export function searchBlocks(md: string, query: string, limit = 20): string {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: string[] = [];
  for (const s of splitSections(md)) {
    for (const block of s.body.split(/\n\s*\n/)) {
      const b = block.toLowerCase();
      if (terms.every((t) => b.includes(t))) {
        const head = s.heading && !block.startsWith('#') ? `(§ ${s.heading})\n` : '';
        hits.push(head + block.trim());
        if (hits.length >= limit) break;
      }
    }
    if (hits.length >= limit) break;
  }
  return hits.length ? hits.join('\n\n') : `(no blocks match "${query}")`;
}

export function outline(md: string, maxItems = 40): string {
  const heads = splitSections(md).filter((s) => s.level > 0);
  const items = heads.slice(0, maxItems).map((s) => `${'  '.repeat(Math.max(0, s.level - 1))}- ${s.heading}`);
  if (heads.length > maxItems) items.push(`- … +${heads.length - maxItems} more`);
  return items.join('\n');
}

/**
 * Split text into pages of at most `maxTokens`, on block boundaries.
 * A single oversized block is hard-split by lines.
 */
export function paginate(md: string, maxTokens: number): string[] {
  const blocks = md.split(/\n\s*\n/);
  const pages: string[] = [];
  let cur: string[] = [];
  let used = 0;
  const push = () => { if (cur.length) pages.push(cur.join('\n\n')); cur = []; used = 0; };
  for (const block of blocks) {
    const t = countTokens(block) + 1;
    if (t > maxTokens) {
      push();
      let chunk: string[] = [];
      let cu = 0;
      for (const line of block.split('\n')) {
        const lt = countTokens(line) + 1;
        if (cu + lt > maxTokens && chunk.length) { pages.push(chunk.join('\n')); chunk = []; cu = 0; }
        chunk.push(lt > maxTokens ? line.slice(0, maxTokens * 3) : line);
        cu += lt;
      }
      if (chunk.length) pages.push(chunk.join('\n'));
      continue;
    }
    if (used + t > maxTokens) push();
    cur.push(block);
    used += t;
  }
  push();
  return pages.length ? pages : [''];
}
