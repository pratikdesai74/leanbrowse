/**
 * HTTP mode test: parallel isolated sessions over the JSON API, MCP over
 * Streamable HTTP, and API-key auth.
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startHttp } from '../src/http.js';
import { serveFixtures } from './serve.js';

const { url, server: fixtures } = await serveFixtures();
const KEY = 'test-key';
const http = await startHttp({
  headless: true,
  executablePath: process.env.LEANBROWSE_EXECUTABLE_PATH,
  channel: 'chrome',
  viewport: { width: 1280, height: 800 },
  viewBudget: 1500, actionBudget: 600, readBudget: 2000,
  dataDir: mkdtempSync(join(tmpdir(), 'leanbrowse-http-')),
  port: 0, host: '127.0.0.1', apiKey: KEY, idleMs: 60_000, maxSessions: 5,
});
const base = `http://127.0.0.1:${http.port}`;
const auth = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };
const api = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: auth, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as any };
};
let failures = 0;
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e: any) { failures++; console.log(`FAIL ${name}\n     ${String(e.message).split('\n').join('\n     ')}`); }
}

await step('requests without the API key are rejected', async () => {
  const r = await fetch(`${base}/api/sessions`, { method: 'POST' });
  assert.equal(r.status, 401);
});

await step('two API sessions run in parallel and are isolated', async () => {
  const a = (await api('POST', '/api/sessions')).json.id;
  const b = (await api('POST', '/api/sessions')).json.id;
  const [ra, rb] = await Promise.all([
    api('POST', `/api/sessions/${a}/navigate`, { url: `${url}/shop.html` }),
    api('POST', `/api/sessions/${b}/navigate`, { url: `${url}/p/1` }),
  ]);
  assert.match(ra.json.text, /# Acme Outfitters/);
  assert.match(rb.json.text, /# Ridge 3/);
  assert.ok(ra.json.tokens > 0);
  // The shop sets a cookie in session A only.
  const sa = await api('POST', `/api/sessions/${a}/session`, { action: 'save', name: 'a' });
  const sb = await api('POST', `/api/sessions/${b}/session`, { action: 'save', name: 'b' });
  assert.match(sa.json.text, /\(1 cookies/);
  assert.match(sb.json.text, /\(0 cookies/);
  const list = await api('GET', '/api/sessions');
  assert.equal(list.json.length, 2);
  assert.equal((await api('DELETE', `/api/sessions/${a}`)).json.closed, true);
  await api('DELETE', `/api/sessions/${b}`);
});

await step('MCP over Streamable HTTP', async () => {
  const client = new Client({ name: 't', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${KEY}` } } }));
  const r: any = await client.callTool({ name: 'navigate', arguments: { url: `${url}/p/2` } });
  assert.match(r.content[0].text, /# Ridge 3/);
  await client.close();
});

await http.shutdown();
fixtures.close();
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
