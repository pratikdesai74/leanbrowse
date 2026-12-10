import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { chromium, type Browser } from 'playwright-core';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createServer, type ServerOptions } from './server.js';
import { countTokens } from './tokens.js';

/**
 * HTTP mode: many isolated sessions on one browser process.
 *
 *   POST/GET/DELETE /mcp          MCP Streamable HTTP. Each MCP session gets its own
 *                                 browser context (cookies, tabs, ids, memory of views).
 *   POST   /api/sessions          plain JSON API: create a session → { id }
 *   POST   /api/sessions/:id/:tool   call a tool with a JSON body of arguments
 *                                 → { text, tokens, isError }
 *   GET    /api/sessions          list sessions
 *   DELETE /api/sessions/:id      close a session
 *   GET    /health
 *
 * Binds to 127.0.0.1 unless --host says otherwise. With --api-key, every request
 * must send "Authorization: Bearer <key>".
 */
export interface HttpOptions extends ServerOptions {
  port: number;
  host: string;
  apiKey?: string;
  /** Close sessions idle for this long (ms). */
  idleMs: number;
  maxSessions: number;
}

interface Live {
  id: string;
  kind: 'mcp' | 'api';
  close: () => Promise<void>;
  lastUsed: number;
  transport?: StreamableHTTPServerTransport;
  client?: Client;
}

export async function startHttp(opts: HttpOptions) {
  let browser: Promise<Browser> | undefined;
  const sharedBrowser = () => (browser ??= chromium.launch({
    headless: opts.headless,
    executablePath: opts.executablePath,
    channel: opts.executablePath ? undefined : opts.channel,
    proxy: opts.proxy ? { server: opts.proxy, bypass: 'localhost,127.0.0.1' } : undefined,
  }));
  const sessions = new Map<string, Live>();

  const newSession = (kind: 'mcp' | 'api') => {
    if (sessions.size >= opts.maxSessions) throw Object.assign(new Error(`Too many sessions (max ${opts.maxSessions}).`), { status: 429 });
    return createServer({ ...opts, sharedBrowser });
  };

  const closeSession = async (id: string) => {
    const s = sessions.get(id);
    if (!s) return false;
    sessions.delete(id);
    await s.close().catch(() => {});
    return true;
  };

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) if (now - s.lastUsed > opts.idleMs) void closeSession(s.id);
  }, 60_000);
  sweeper.unref();

  const authorized = (req: IncomingMessage) => {
    if (!opts.apiKey) return true;
    const got = Buffer.from(String(req.headers.authorization ?? ''));
    const want = Buffer.from(`Bearer ${opts.apiKey}`);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  const readJson = (req: IncomingMessage): Promise<any> => new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; if (body.length > 5_000_000) req.destroy(); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : undefined); } catch (e) { reject(Object.assign(new Error('Invalid JSON body'), { status: 400 })); } });
    req.on('error', reject);
  });

  const send = (res: ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  };

  const server = createHttpServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/health') return send(res, 200, { ok: true, sessions: sessions.size });
      if (!authorized(req)) return send(res, 401, { error: 'Missing or wrong API key.' });

      // ---- MCP Streamable HTTP -------------------------------------------------------
      if (url.pathname === '/mcp') {
        const sid = req.headers['mcp-session-id'] as string | undefined;
        const body = req.method === 'POST' ? await readJson(req) : undefined;
        let live = sid ? sessions.get(sid) : undefined;
        if (!live) {
          if (sid || req.method !== 'POST' || !isInitializeRequest(body)) {
            return send(res, sid ? 404 : 400, { jsonrpc: '2.0', error: { code: -32000, message: sid ? 'Unknown session' : 'Start with an initialize request' }, id: null });
          }
          const { server: mcp, session } = newSession('mcp');
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id) => {
              sessions.set(id, { id, kind: 'mcp', transport, lastUsed: Date.now(), close: async () => { await transport.close(); await session.close(); } });
            },
          });
          transport.onclose = () => { if (transport.sessionId) void closeSession(transport.sessionId); };
          await mcp.connect(transport);
          await transport.handleRequest(req, res, body);
          return;
        }
        live.lastUsed = Date.now();
        await live.transport!.handleRequest(req, res, body);
        if (req.method === 'DELETE') await closeSession(live.id);
        return;
      }

      // ---- plain JSON API --------------------------------------------------------------
      const m = /^\/api\/sessions(?:\/([\w-]+))?(?:\/([\w]+))?\/?$/.exec(url.pathname);
      if (m) {
        const [, id, toolName] = m;
        if (!id && req.method === 'POST') {
          const { server: mcp, session } = newSession('api');
          const [a, b] = InMemoryTransport.createLinkedPair();
          await mcp.connect(a);
          const client = new Client({ name: 'leanbrowse-http', version: '0.1.0' });
          await client.connect(b);
          const newId = randomUUID();
          sessions.set(newId, { id: newId, kind: 'api', client, lastUsed: Date.now(), close: async () => { await client.close(); await session.close(); } });
          return send(res, 201, { id: newId });
        }
        if (!id && req.method === 'GET') {
          return send(res, 200, [...sessions.values()].map((s) => ({ id: s.id, kind: s.kind, idleSeconds: Math.round((Date.now() - s.lastUsed) / 1000) })));
        }
        const live = id ? sessions.get(id) : undefined;
        if (!live) return send(res, 404, { error: 'Unknown session' });
        if (!toolName && req.method === 'DELETE') { await closeSession(live.id); return send(res, 200, { closed: true }); }
        if (toolName && req.method === 'POST') {
          if (live.kind !== 'api') return send(res, 400, { error: 'MCP sessions are driven over /mcp' });
          live.lastUsed = Date.now();
          const args = (await readJson(req)) ?? {};
          const r: any = await live.client!.callTool({ name: toolName, arguments: args }, undefined, { timeout: 180_000 });
          const text = (r.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
          const images = (r.content ?? []).filter((c: any) => c.type === 'image').map((c: any) => ({ data: c.data, mimeType: c.mimeType }));
          return send(res, 200, { text, tokens: countTokens(text), isError: !!r.isError, ...(images.length ? { images } : {}) });
        }
        if (!toolName && req.method === 'GET') {
          const tools = await live.client?.listTools();
          return send(res, 200, { id: live.id, kind: live.kind, tools: tools?.tools.map((t) => t.name) });
        }
      }
      return send(res, 404, { error: 'Not found' });
    } catch (e: any) {
      if (!res.headersSent) send(res, e?.status ?? 500, { error: String(e?.message ?? e).split('\n')[0] });
    }
  });

  await new Promise<void>((r) => server.listen(opts.port, opts.host, r));
  const address = server.address() as { port: number };

  const shutdown = async () => {
    clearInterval(sweeper);
    await Promise.all([...sessions.keys()].map(closeSession));
    if (browser) await (await browser).close().catch(() => {});
    await new Promise((r) => server.close(r));
  };
  return { port: address.port, shutdown, sessions };
}
