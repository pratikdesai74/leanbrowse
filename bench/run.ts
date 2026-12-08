/**
 * Token benchmark: leanbrowse vs Playwright MCP (@playwright/mcp).
 *
 * Both servers run as real MCP servers over stdio, driven by the same client.
 * We count tokens (o200k_base) in everything each tool call returns, which is
 * what an agent would pay for as input on its next turn.
 *
 *   npm run bench                         # all sites in bench/sites.ts
 *   npm run bench -- --sites pypi,github  # subset (matched against names)
 *   npm run bench -- --fixture            # offline: local fixture page only
 *   Options: --executable-path <chrome> --proxy <url> --out <file.md>
 */
import { writeFileSync } from 'node:fs';
import { connect, type McpHandle } from '../test/client.js';
import { serveFixtures } from '../test/serve.js';
import { countTokens } from '../src/tokens.js';
import { SITES, type Site } from './sites.js';

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const exe = opt('executable-path') ?? process.env.LEANBROWSE_EXECUTABLE_PATH;
const proxy = opt('proxy');
const out = opt('out');

interface Row { site: string; task: string; lean: number; pw: number; note?: string }
const rows: Row[] = [];

function startLean(): Promise<McpHandle> {
  const a = ['dist/src/index.js'];
  if (exe) a.push('--executable-path', exe);
  if (proxy) a.push('--proxy', proxy);
  return connect(process.execPath, a);
}
function startPw(): Promise<McpHandle> {
  const a = ['node_modules/@playwright/mcp/cli.js', '--headless', '--isolated', '--browser', 'chrome'];
  if (exe) a.push('--executable-path', exe);
  if (proxy) a.push('--proxy-server', proxy, '--proxy-bypass', 'localhost,127.0.0.1');
  return connect(process.execPath, a);
}

// --- finding targets in each browser's own output ---------------------------------
function leanFind(view: string, name: RegExp, roles = /link|button|tab|searchbox|textbox|combobox/): string | undefined {
  for (const line of view.split('\n')) {
    const m = /^[+~]? ?(e\d+) (\S+) "([^"]*)"/.exec(line);
    if (m && roles.test(m[2]) && name.test(m[3])) return m[1];
  }
  return undefined;
}
function pwFind(snap: string, name: RegExp, roles = /link|button|tab|searchbox|textbox|combobox/): { ref: string; label: string } | undefined {
  const lines = snap.split('\n');
  const indent = (l: string) => l.length - l.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    // Either `- role "name" [ref=..]` or a child like `- code [ref=..]: text`.
    const named = /- (\w+) "((?:[^"\\]|\\.)*)".*\[ref=(\w+)\]/.exec(lines[i]);
    const text = /- (\w+)(?: \[[^\]]*\])*: (.*)$/.exec(lines[i]);
    const label = named?.[2] ?? text?.[2]?.replace(/^"|"$/g, '');
    if (!label || !name.test(label)) continue;
    if (named && roles.test(named[1])) return { ref: named[3], label: `${named[1]} "${named[2]}"` };
    // Walk up to the nearest interactive ancestor (e.g. a nameless link wrapping <code>).
    for (let j = i - 1, ind = indent(lines[i]); j >= 0 && j > i - 6; j--) {
      if (indent(lines[j]) >= ind) continue;
      ind = indent(lines[j]);
      const anc = /- (\w+)(?: "[^"]*")?.*\[ref=(\w+)\]/.exec(lines[j]);
      if (anc && roles.test(anc[1])) return { ref: anc[2], label: `${anc[1]} "${label}"` };
    }
  }
  return undefined;
}

/**
 * Recent Playwright MCP versions save the snapshot to a file after navigate/click
 * and return only a link, so an agent has to call browser_snapshot to see the
 * page. We count that call when the response has no inline snapshot.
 */
async function pwSee(pw: McpHandle, response: string): Promise<{ text: string; tokens: number }> {
  if (/```yaml/.test(response)) return { text: response, tokens: countTokens(response) };
  const snap = await pw.call('browser_snapshot');
  return { text: snap, tokens: countTokens(response) + countTokens(snap) };
}

async function runSite(site: Site, lean: McpHandle, pw: McpHandle) {
  const T = countTokens;
  // open
  const lOpen = await lean.call('navigate', { url: site.url });
  const pNav = await pw.call('browser_navigate', { url: site.url });
  if (/^Error|ERR_|net::/.test(lOpen.slice(0, 300)) || /net::ERR/.test(pNav.slice(0, 600))) {
    console.log(`  skipped (${site.url} not reachable)`);
    return;
  }
  const pOpen = await pwSee(pw, pNav);
  rows.push({ site: site.name, task: 'open page', lean: T(lOpen), pw: pOpen.tokens });

  // read: leanbrowse needs navigate + read; Playwright MCP's snapshot already holds the text.
  const lRead = await lean.call('read');
  rows.push({ site: site.name, task: 'open + read text', lean: T(lOpen) + T(lRead), pw: pOpen.tokens });

  // look again with nothing changed
  const lSnap = await lean.call('snapshot');
  const pSnap = await pw.call('browser_snapshot');
  rows.push({ site: site.name, task: 're-observe', lean: T(lSnap), pw: T(pSnap) });

  // click
  let lId = leanFind(lOpen, site.click);
  let lExtra = 0;
  if (!lId) {
    const words = site.find ?? site.click.source.replace(/[\^$\\()[\]|.*+?]/g, ' ').trim().split(/\s+/)[0];
    const f = await lean.call('snapshot', { filter: words });
    lExtra += T(f);
    lId = leanFind(f, site.click);
  }
  const pRef = pwFind(pSnap, site.click);
  if (lId && pRef) {
    const lClick = await lean.call('click', { id: lId });
    const pClick = await pwSee(pw, await pw.call('browser_click', { element: pRef.label, target: pRef.ref }));
    rows.push({ site: site.name, task: 'click + see result', lean: T(lClick) + lExtra, pw: pClick.tokens, note: lExtra ? `incl. ${lExtra} to find the target` : undefined });
  } else {
    console.log(`  click target ${site.click} not found (lean=${lId ?? '-'} pw=${pRef?.ref ?? '-'})`);
  }

  // type into search
  if (site.search) {
    const l2 = await lean.call('navigate', { url: site.url });
    const p2 = (await pwSee(pw, await pw.call('browser_navigate', { url: site.url }))).text;
    const roles = /searchbox|textbox|combobox/;
    const lid = leanFind(l2, site.search, roles);
    const pref = pwFind(p2, site.search, roles);
    if (lid && pref) {
      const lt = await lean.call('type', { id: lid, text: site.searchText ?? 'test', submit: true });
      const pt = await pwSee(pw, await pw.call('browser_type', { element: pref.label, target: pref.ref, text: site.searchText ?? 'test', submit: true }));
      rows.push({ site: site.name, task: 'search + see result', lean: T(lt), pw: pt.tokens });
    } else {
      console.log(`  search box ${site.search} not found (lean=${lid ?? '-'} pw=${pref?.ref ?? '-'})`);
    }
  }
}

const fixtureOnly = argv.includes('--fixture');
let sites = SITES;
const filter = opt('sites');
if (filter) sites = sites.filter((s) => filter.split(',').some((f) => s.name.toLowerCase().includes(f.toLowerCase())));
let fixture: Awaited<ReturnType<typeof serveFixtures>> | undefined;
if (fixtureOnly || !filter) {
  fixture = await serveFixtures();
  const f: Site = { name: 'Local shop fixture', url: `${fixture.url}/shop.html`, click: /^Add Ridge 3 to cart$/, search: /^Search products$/, searchText: 'gaiters' };
  sites = fixtureOnly ? [f] : [f, ...sites];
}

const lean = await startLean();
const pw = await startPw();
const toolDefs = { lean: countTokens(JSON.stringify(await lean.tools())), pw: countTokens(JSON.stringify(await pw.tools())) };
for (const site of sites) {
  console.log(`• ${site.name}`);
  try { await runSite(site, lean, pw); }
  catch (e: any) { console.log(`  error: ${String(e.message).split('\n')[0]}`); }
}
await lean.close();
await pw.close();
fixture?.server.close();

// --- report ----------------------------------------------------------------------
const pct = (l: number, p: number) => (p ? `${Math.round((1 - l / p) * 100)}%` : '–');
const lines = [
  '| Site | Task | leanbrowse | Playwright MCP | Saved |',
  '|---|---|---:|---:|---:|',
  ...rows.map((r) => `| ${r.site} | ${r.task}${r.note ? ` (${r.note})` : ''} | ${r.lean.toLocaleString()} | ${r.pw.toLocaleString()} | ${pct(r.lean, r.pw)} |`),
];
const sum = (k: 'lean' | 'pw') => rows.reduce((n, r) => n + r[k], 0);
const tl = sum('lean'); const tp = sum('pw');
lines.push(`| **Total** | | **${tl.toLocaleString()}** | **${tp.toLocaleString()}** | **${pct(tl, tp)}** |`);
const defs = `Tool definitions (sent with every model request): leanbrowse ${toolDefs.lean.toLocaleString()} tokens, Playwright MCP ${toolDefs.pw.toLocaleString()} tokens.`;
const report = `${defs}\n\nTokens returned to the model per task (o200k_base count; lower is better).\n\n${lines.join('\n')}\n`;
console.log(`\n${report}`);
if (out) writeFileSync(out, `# Benchmark results\n\nRun: ${new Date().toISOString()}\n\n${report}`);
