/**
 * End-to-end smoke test: drives the MCP server against local fixture pages
 * and checks the behaviours the project promises.
 */
import assert from 'node:assert/strict';
import { connect } from './client.js';
import { serveFixtures } from './serve.js';
import { countTokens } from '../src/tokens.js';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const exe = process.env.LEANBROWSE_EXECUTABLE_PATH;
const { url, server } = await serveFixtures();
const CARD = '4242424242424242';
const dataDir = mkdtempSync(join(tmpdir(), 'leanbrowse-test-'));
const traceFile = join(dataDir, 'trace.jsonl');
const mcp = await connect(process.execPath, ['dist/src/index.js', '--data-dir', dataDir, '--trace', traceFile, ...(exe ? ['--executable-path', exe] : [])], {
  LEANBROWSE_SECRET_CARD: CARD,
  LEANBROWSE_SECRET_CARD_DOMAINS: 'localhost',
});
const verbose = process.argv.includes('-v');
let failures = 0;

async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e: any) { failures++; console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`); }
}
const show = (label: string, s: string) => { if (verbose) console.log(`\n--- ${label} (${countTokens(s)} tok) ---\n${s}\n`); };
const idOf = (view: string, re: RegExp) => {
  const line = view.split('\n').find((l) => re.test(l));
  assert.ok(line, `no line matching ${re} in:\n${view}`);
  return line!.replace(/^[+~] /, '').split(' ')[0];
};

let view = '';
await step('navigate returns compact view with stable ids', async () => {
  view = await mcp.call('navigate', { url: `${url}/shop.html` });
  show('navigate', view);
  assert.match(view, /^# Acme Outfitters/);
  assert.match(view, /e\d+ searchbox "Search products"/);
  assert.match(view, /\[dialog "Cookie consent"\]/);
  assert.ok(countTokens(view) <= 1500);
});

await step('budget is respected and omitted elements are summarized', async () => {
  const small = await mcp.call('snapshot', { max_tokens: 200 });
  show('snapshot 200', small);
  assert.ok(countTokens(small) <= 200, `got ${countTokens(small)}`);
  assert.match(small, /… not shown: \d+ in/);
  // The cookie dialog has top priority, so it survives a tiny budget.
  assert.match(small, /Accept all/);
});

await step('click returns a diff, not a full page', async () => {
  const accept = idOf(view, /button "Accept all"/);
  const d = await mcp.call('click', { id: accept });
  show('click accept', d);
  assert.match(d, /- removed 2/);
  assert.ok(countTokens(d) < 60);
});

await step('click reports changed element and new alert text', async () => {
  const add = idOf(view, /button "Add Ridge 3 to cart"/);
  const d = await mcp.call('click', { id: add });
  show('add to cart', d);
  assert.match(d, /~ e\d+ link "Cart \(1\)"/);
  assert.match(d, /> Ridge 3 added to cart/);
});

await step('ids are stable across re-renders', async () => {
  const sort = idOf(view, /combobox "Sort"/);
  const before = idOf(view, /button "Add Arete to cart"/);
  const lines = view.split('\n');
  const detailsBefore = lines[lines.indexOf('§ Arete') + 1].split(' ')[0];
  const d = await mcp.call('select', { id: sort, values: ['Price: low to high'] });
  show('select sort', d);
  const after = await mcp.call('snapshot', { filter: 'Arete' });
  show('filter Arete', after);
  assert.equal(idOf(after, /button "Add Arete to cart"/), before);
  const scoped = await mcp.call('snapshot', { scope: 'Arete' });
  show('scope Arete', scoped);
  assert.equal(idOf(scoped, /link "Details"/), detailsBefore, 'Details link of a re-sorted card kept its id');
});

await step('fill_form fills several fields and submits in one call', async () => {
  const email = idOf(view, /textbox "Email"/);
  const terms = idOf(view, /checkbox "I agree to the terms"/);
  const sub = idOf(view, /button "Subscribe"/);
  const d = await mcp.call('fill_form', { fields: { [email]: 'ada@example.com', [terms]: true }, submit_id: sub });
  show('fill_form', d);
  assert.match(d, /Thanks! Check your inbox/);
});

await step('read returns clean markdown without nav/footer', async () => {
  const md = await mcp.call('read');
  show('read', md);
  assert.match(md, /# Trail running shoes/);
  assert.match(md, /\| Ridge 3 \| 6 mm \| 290 g \|/);
  assert.doesNotMatch(md, /Careers|Affiliates/);
});

await step('read section and query narrow the output', async () => {
  const sec = await mcp.call('read', { section: 'Waterproofing' });
  show('read section', sec);
  assert.match(sec, /trap heat/);
  assert.doesNotMatch(sec, /thumb/);
  const q = await mcp.call('read', { query: 'lugs' });
  show('read query', q);
  assert.match(q, /Aggressive lugs/);
});

await step('read paginates under a tight budget', async () => {
  const p1 = await mcp.call('read', { max_tokens: 120 });
  show('read p1', p1);
  assert.ok(countTokens(p1) <= 120, `got ${countTokens(p1)}`);
  assert.match(p1, /page 1\/\d+/);
});

await step('navigation via click returns the new page view', async () => {
  const fresh = await mcp.call('snapshot', { filter: 'Details' });
  const det = idOf(fresh, /link "Details"/);
  const d = await mcp.call('click', { id: det });
  show('click details', d);
  assert.match(d, /Navigated → .*\/p\/\d/);
  assert.match(d, /# Ridge 3/);
});

await step('back to a page seen earlier sends only what changed, with the same ids', async () => {
  const d = await mcp.call('navigate', { url: 'back' });
  show('back (revisit)', d);
  assert.match(d, /Back on .*shop\.html \(seen earlier; same ids\)/);
  assert.ok(countTokens(d) < 120, `got ${countTokens(d)} tokens`);
  const again = await mcp.call('snapshot', { filter: 'Add Arete' });
  assert.equal(idOf(again, /button "Add Arete to cart"/), idOf(view, /button "Add Arete to cart"/));
});

await step('navigate to a page seen earlier is a diff; fresh=true gives the full view', async () => {
  const d = await mcp.call('navigate', { url: `${url}/shop.html` });
  show('navigate revisit', d);
  assert.match(d, /seen earlier; same ids/);
  const f = await mcp.call('navigate', { url: `${url}/shop.html`, fresh: true });
  assert.match(f, /^# Acme Outfitters/);
});

await step('stale ids give a helpful error', async () => {
  const r = await mcp.call('click', { id: 'e9999' });
  assert.match(r, /no longer on the page/);
});

await step('screenshot returns a small image', async () => {
  const r = await mcp.call('screenshot', { width: 400 });
  assert.equal(r, '[image]');
});

// ---- page coverage: iframes, shadow DOM, uploads, waits, PDFs ----------------------

let w = '';
await step('iframes (cross-origin) and shadow DOM controls appear with ids', async () => {
  w = await mcp.call('navigate', { url: `${url}/widgets.html` });
  show('widgets', w);
  assert.match(w, /\[iframe "Payment form"( › form)?\]/);
  assert.match(w, /f\d+e\d+ textbox "Card number"/);
  assert.match(w, /e\d+ button "Pro plan"/);
});

await step('click inside shadow DOM', async () => {
  const d = await mcp.call('click', { id: idOf(w, /button "Pro plan"/) });
  show('shadow click', d);
  assert.match(d, /Plan set to Pro plan/);
});

await step('secrets are filled but never shown, inside a cross-origin iframe', async () => {
  const d = await mcp.call('type', { id: idOf(w, /textbox "Card number"/), text: '{{secret:card}}' });
  show('type secret', d);
  assert.doesNotMatch(d, new RegExp(CARD));
  assert.match(d, /\{\{secret:card\}\}/);
  const view = await mcp.call('snapshot', { scope: 'iframe' });
  assert.doesNotMatch(view, new RegExp(CARD));
});

await step('payments need confirmation, then go through with confirm=true', async () => {
  const pay = idOf(w, /button "Pay \$20"/);
  const blocked = await mcp.call('click', { id: pay });
  show('pay blocked', blocked);
  assert.match(blocked, /Not done: "Pay \$20" looks like a payment/);
  const d = await mcp.call('click', { id: pay, confirm: true });
  show('pay confirmed', d);
  assert.match(d, /Payment authorized/);
});

await step('read includes shadow DOM text and iframe content', async () => {
  const md = await mcp.call('read');
  show('widgets read', md);
  assert.match(md, /Choose a plan/);
  assert.match(md, /\[iframe: Payment form\]/);
  assert.match(md, /processed securely/);
});

await step('upload through a button that opens a file picker', async () => {
  const d = await mcp.call('upload', { id: idOf(w, /button "Choose photo"/), paths: ['test/fixtures/p.html'] });
  show('upload', d);
  assert.match(d, /Selected: p\.html/);
});

await step('wait_for waits for slow text', async () => {
  await mcp.call('click', { id: idOf(w, /button "Generate report"/) });
  const d = await mcp.call('wait_for', { text: 'Report ready' });
  show('wait_for', d);
  assert.doesNotMatch(d, /Timed out/);
  const md = await mcp.call('read', { query: 'Report ready' });
  assert.match(md, /42 rows/);
});

await step('PDFs open as text documents', async () => {
  const v = await mcp.call('navigate', { url: `${url}/report.pdf` });
  show('pdf navigate', v);
  assert.match(v, /PDF document: .*\n2 pages/);
  const p2 = await mcp.call('read', { section: 'Page 2' });
  show('pdf page 2', p2);
  assert.match(p2, /Headcount was 48/);
  assert.doesNotMatch(p2, /Revenue/);
});

// ---- safety ---------------------------------------------------------------------------

await step('secrets locked to a domain are refused elsewhere', async () => {
  const v = await mcp.call('navigate', { url: `${url}/shop.html`, fresh: true });
  const r = await mcp.call('type', { id: idOf(v, /textbox "Email"/), text: '{{secret:card}}' });
  show('secret wrong domain', r);
  assert.match(r, /may only be used on localhost, not on 127\.0\.0\.1/);
});

await step('secrets tool lists names only', async () => {
  const r = await mcp.call('secrets');
  assert.match(r, /card \(only on localhost\)/);
  assert.doesNotMatch(r, new RegExp(CARD));
});

await step('prompt injection in page text is flagged', async () => {
  await mcp.call('navigate', { url: `${url}/inject.html` });
  const md = await mcp.call('read');
  show('inject read', md);
  assert.match(md, /^⚠ Possible prompt injection/);
});

await step('domain block list stops navigation', async () => {
  const other = await connect(process.execPath, ['dist/src/index.js', '--block-domains', 'example.com', ...(exe ? ['--executable-path', exe] : [])]);
  const r = await other.call('navigate', { url: 'https://www.example.com/' });
  await other.close();
  assert.match(r, /Navigation blocked: www\.example\.com is on the block list/);
});

// ---- memory, sessions, traces -----------------------------------------------------------

await step('site notes are saved and shown when arriving on the site', async () => {
  await mcp.call('navigate', { url: `${url}/shop.html` });
  const r = await mcp.call('notes', { add: 'Add to cart buttons are under each product heading; cookie banner: Accept all.' });
  assert.match(r, /Saved note 1 for 127\.0\.0\.1/);
  await mcp.call('navigate', { url: url.replace('127.0.0.1', 'localhost') + '/p/1' });
  const back = await mcp.call('navigate', { url: `${url}/p/2` });
  show('arrive with notes', back);
  assert.match(back, /Your notes for 127\.0\.0\.1:\n1\. Add to cart buttons/);
  const again = await mcp.call('navigate', { url: `${url}/p/3` });
  assert.doesNotMatch(again, /Your notes/); // same site: not repeated
});

await step('sessions save and load cookies', async () => {
  await mcp.call('navigate', { url: `${url}/shop.html` });
  const s = await mcp.call('session', { action: 'save', name: 'shop' });
  assert.match(s, /Saved session "shop" \(1 cookies/);
  const l = await mcp.call('session', { action: 'load', name: 'shop' });
  assert.match(l, /Loaded session "shop" \(1 cookies\)/);
});

await step('stats reports token usage', async () => {
  const s = await mcp.call('stats');
  show('stats', s);
  assert.match(s, /calls, \d+ output tokens/);
});

await mcp.close();

await step('trace file records every call; report summarizes it', async () => {
  const lines = readFileSync(traceFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.length > 30);
  assert.ok(lines.every((l) => l.tool && typeof l.tokens === 'number'));
  assert.doesNotMatch(readFileSync(traceFile, 'utf8'), new RegExp(CARD));
  const report = execFileSync(process.execPath, ['dist/src/index.js', 'report', traceFile], { encoding: 'utf8' });
  show('trace report', report);
  assert.match(report, /By tool:/);
});

server.close();
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
