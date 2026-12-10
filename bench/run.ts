/**
 * Token benchmark: leanbrowse vs other MCP browsers.
 *
 * Every browser runs as a real MCP server over stdio and is driven through the
 * same tasks by the same client. We count tokens (o200k_base) in everything
 * each server returns, which is what an agent pays for as input on its next turn.
 *
 *   npm run bench                                # all sites, all browsers
 *   npm run bench -- --sites pypi,github         # subset of bench/sites.ts (by name)
 *   npm run bench -- --browsers lean,pw          # subset of browsers (lean, pw, cdt, ab, abd, tappi)
 *   npm run bench -- --fixture                   # offline: local fixture page only
 *   Options: --executable-path <chrome> --proxy <url> --out <file.md> --json <file.json>
 */
import { writeFileSync } from 'node:fs';
import { serveFixtures } from '../test/serve.js';
import { ADAPTERS, type BrowserAdapter } from './adapters.js';
import { SITES, type Site } from './sites.js';

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const exe = opt('executable-path') ?? process.env.LEANBROWSE_EXECUTABLE_PATH;
const proxy = opt('proxy');

const browserIds = (opt('browsers') ?? 'lean,pw,cdt').split(',');
if (!browserIds.includes('lean')) browserIds.unshift('lean');
const browsers: BrowserAdapter[] = browserIds.map((id) => {
  const make = ADAPTERS[id];
  if (!make) throw new Error(`Unknown browser "${id}". Known: ${Object.keys(ADAPTERS).join(', ')}`);
  return make();
});

/** tokens[browserId] for one site/task; undefined = that browser could not do it. */
interface Row { site: string; task: string; tokens: Record<string, number | undefined>; note?: string }
const rows: Row[] = [];
/** facts[site][browserId]: did "open + read text" return the site's fact? */
const facts: Record<string, Record<string, boolean>> = {};

const ROLES_CLICK = /link|button|tab|menuitem|checkbox/;
const ROLES_TEXT = /searchbox|textbox|combobox/;

function unreachable(text: string) {
  return /net::ERR|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|chrome-error:\/\/|This site can.t be reached|ERR_[A-Z_]{6,}/.test(text.slice(0, 4000));
}

async function runSite(site: Site) {
  const row = (task: string, note?: string): Row => {
    const r: Row = { site: site.name, task, tokens: {}, note };
    rows.push(r);
    return r;
  };
  const open = row('open page');
  const read = row('open + read text');
  const again = row('re-observe');
  const click = row('click + see result');
  const ret = row('return to the page');
  const opened: Record<string, string> = {};

  for (const b of browsers) {
    try {
      const o = await b.open(site.url);
      // Some browsers only return a title on open, so judge reachability on the text too.
      const r = await b.read();
      if (unreachable(`${o.text}\n${r.text}`)) { console.log(`  ${b.name}: ${site.url} not reachable`); continue; }
      opened[b.id] = o.text;
      open.tokens[b.id] = o.tokens;
      read.tokens[b.id] = o.tokens + r.tokens;
      if (site.fact) (facts[site.name] ??= {})[b.id] = site.fact.test(`${o.text}\n${r.text}`);
      const s = await b.observe();
      again.tokens[b.id] = s.tokens;
      const { target, cost } = await b.find(s.text, site.click, ROLES_CLICK, site.find);
      if (!target) { console.log(`  ${b.name}: click target ${site.click} not found`); continue; }
      const c = await b.click(target);
      click.tokens[b.id] = c.tokens + cost;
      if (cost) click.note = `incl. finding the target`;
      // Go back to the page the agent saw at the start (a very common step).
      const r2 = await b.open(site.url);
      ret.tokens[b.id] = r2.tokens;
    } catch (e: any) {
      console.log(`  ${b.name}: error ${String(e.message).split('\n')[0]}`);
    }
  }

  if (site.search) {
    const search = row('search + see result');
    for (const b of browsers) {
      if (opened[b.id] === undefined) continue;
      try {
        const o = await b.open(site.url);
        const { target, cost } = await b.find(o.text, site.search, ROLES_TEXT);
        if (!target) { console.log(`  ${b.name}: search box ${site.search} not found`); continue; }
        const t = await b.type(target, site.searchText ?? 'test');
        search.tokens[b.id] = t.tokens + cost;
      } catch (e: any) {
        console.log(`  ${b.name}: error ${String(e.message).split('\n')[0]}`);
      }
    }
  }
  // Drop rows nobody could run (site unreachable).
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].site === site.name && Object.keys(rows[i].tokens).length === 0) rows.splice(i, 1);
  }
}

// ---- sites -------------------------------------------------------------------------
const fixtureOnly = argv.includes('--fixture');
let sites = SITES;
const filter = opt('sites');
if (filter) sites = sites.filter((s) => filter.split(',').some((f) => s.name.toLowerCase().includes(f.toLowerCase())));
let fixture: Awaited<ReturnType<typeof serveFixtures>> | undefined;
if (fixtureOnly || !filter) {
  fixture = await serveFixtures();
  const f: Site = { name: 'Local shop fixture', url: `${fixture.url}/shop.html`, click: /^Add Ridge 3 to cart$/, fact: /290 g/, search: /^Search(?: products)?$/, searchText: 'gaiters' };
  sites = fixtureOnly ? [f] : [f, ...sites];
}

// ---- run -----------------------------------------------------------------------------
const defs: Record<string, number> = {};
for (const b of browsers) {
  await b.start({ exe, proxy });
  defs[b.id] = await b.toolDefTokens();
}
for (const site of sites) {
  console.log(`• ${site.name}`);
  await runSite(site);
}
for (const b of browsers) await b.stop().catch(() => {});
fixture?.server.close();

// ---- report --------------------------------------------------------------------------
const fmt = (n: number | undefined) => (n === undefined ? '–' : n.toLocaleString());
const others = browsers.filter((b) => b.id !== 'lean');
const saved = (lean: number | undefined, other: number | undefined) =>
  lean === undefined || !other ? '–' : `${Math.round((1 - lean / other) * 100)}%`;

const head = ['Site', 'Task', ...browsers.map((b) => b.name), ...others.map((o) => `Saved vs ${o.name}`)];
const tail = (cells: string[]) => (cells.length ? ` ${cells.join(' | ')} |` : '');
const lines = [
  `| ${head.join(' | ')} |`,
  `|${head.map((_, i) => (i < 2 ? '---' : '---:')).join('|')}|`,
  ...rows.map((r) => `| ${r.site} | ${r.task}${r.note ? ` (${r.note})` : ''} | ${browsers.map((b) => fmt(r.tokens[b.id])).join(' | ')} |${tail(others.map((o) => saved(r.tokens.lean, r.tokens[o.id])))}`),
];

// Totals only over tasks every browser completed, so the comparison is like for like.
const complete = rows.filter((r) => browsers.every((b) => r.tokens[b.id] !== undefined));
const total = (id: string) => complete.reduce((n, r) => n + (r.tokens[id] ?? 0), 0);
lines.push(`| **Total** (${complete.length} tasks all browsers completed) | | ${browsers.map((b) => `**${fmt(total(b.id))}**`).join(' | ')} |${tail(others.map((o) => `**${saved(total('lean'), total(o.id))}**`))}`);

const factSites = Object.keys(facts);
if (factSites.length) {
  lines.push('', 'Did "open + read text" return a fact from the top of the main content? (✓ yes, ✗ no, – not run)', '');
  lines.push(`| Site | ${browsers.map((b) => b.name).join(' | ')} |`, `|---|${browsers.map(() => ':---:').join('|')}|`);
  for (const s of factSites) lines.push(`| ${s} | ${browsers.map((b) => (facts[s][b.id] === undefined ? '–' : facts[s][b.id] ? '✓' : '✗')).join(' | ')} |`);
}

const defLine = `Tool definitions (sent with every model request): ${browsers.map((b) => `${b.name} ${fmt(defs[b.id])}`).join(', ')} tokens.`;
const report = `${defLine}\n\nTokens returned to the model per task (o200k_base count; lower is better).\n\n${lines.join('\n')}\n`;
console.log(`\n${report}`);
const out = opt('out');
if (out) writeFileSync(out, `# Benchmark results\n\nRun: ${new Date().toISOString()}\n\n${report}`);
const json = opt('json');
if (json) writeFileSync(json, JSON.stringify({ date: new Date().toISOString(), toolDefinitions: defs, rows, facts }, null, 2));
