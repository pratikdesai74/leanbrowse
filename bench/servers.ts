/**
 * How to start each browser's MCP server. Shared by the token benchmark
 * (bench/run.ts via bench/adapters.ts) and the agent benchmark (bench/agent.ts).
 *
 * Rivals that are not npm dev dependencies are found through env vars:
 *   TAPPI_BIN        path to `tappi` (pip install tappi 'mcp<2')
 *   BROWSER_USE_BIN  path to `browser-use` (pip install browser-use)
 *   AGENT_BROWSER_BIN overrides node_modules/.bin/agent-browser
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface LaunchOpts { exe?: string; proxy?: string }
export interface ServerSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Tools an agent must not call in a benchmark (they reach outside the browser). */
  exclude?: string[];
}
export interface Launched { spec: ServerSpec; cleanup: () => Promise<void> }

export const SERVER_NAMES: Record<string, string> = {
  lean: 'leanbrowse',
  pw: 'Playwright MCP',
  cdt: 'Chrome DevTools MCP',
  ab: 'agent-browser',
  tappi: 'Tappi',
  bu: 'Browser Use',
};

const none = async () => {};

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

/** A headless Chrome with remote debugging, for servers that attach over CDP (Tappi, Browser Use). */
async function cdpChrome({ exe, proxy }: LaunchOpts): Promise<{ url: string; cleanup: () => Promise<void> }> {
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), 'bench-cdp-'));
  const args = ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1280,800', 'about:blank'];
  if (proxy) args.push(`--proxy-server=${proxy}`, '--proxy-bypass-list=localhost;127.0.0.1');
  const chrome = spawn(exe ?? 'google-chrome', args, { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${url}/json/version`); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  return {
    url,
    cleanup: async () => {
      if (chrome.exitCode === null) {
        const exited = new Promise((r) => chrome.once('exit', r));
        chrome.kill();
        await exited;
      }
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still be writing */ }
    },
  };
}

export async function launchServer(id: string, { exe, proxy }: LaunchOpts): Promise<Launched> {
  switch (id) {
    case 'lean': {
      const args = ['dist/src/index.js', '--no-memory'];
      if (exe) args.push('--executable-path', exe);
      if (proxy) args.push('--proxy', proxy);
      return { spec: { command: process.execPath, args }, cleanup: none };
    }
    case 'pw': {
      const args = ['node_modules/@playwright/mcp/cli.js', '--headless', '--isolated', '--browser', 'chrome'];
      if (exe) args.push('--executable-path', exe);
      if (proxy) args.push('--proxy-server', proxy, '--proxy-bypass', 'localhost,127.0.0.1');
      return { spec: { command: process.execPath, args }, cleanup: none };
    }
    case 'cdt': {
      const args = ['node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js', '--headless', '--isolated', '--viewport', '1280x800'];
      if (exe) args.push('--executablePath', exe);
      if (proxy) args.push('--proxyServer', proxy, '--chrome-arg=--proxy-bypass-list=localhost;127.0.0.1');
      return { spec: { command: process.execPath, args }, cleanup: none };
    }
    case 'ab': {
      const env: Record<string, string> = { AGENT_BROWSER_SESSION: `bench-${process.pid}-${Date.now()}` };
      if (exe) env.AGENT_BROWSER_EXECUTABLE_PATH = exe;
      if (proxy) { env.AGENT_BROWSER_PROXY = proxy; env.AGENT_BROWSER_PROXY_BYPASS = 'localhost,127.0.0.1'; }
      return { spec: { command: process.env.AGENT_BROWSER_BIN ?? 'node_modules/.bin/agent-browser', args: ['mcp'], env }, cleanup: none };
    }
    case 'tappi': {
      const c = await cdpChrome({ exe, proxy });
      return {
        spec: { command: process.env.TAPPI_BIN ?? 'tappi', args: ['mcp'], env: { CDP_URL: c.url }, exclude: ['tappi_launch', 'tappi_read_file', 'tappi_read_image'] },
        cleanup: c.cleanup,
      };
    }
    case 'bu': {
      const c = await cdpChrome({ exe, proxy });
      return {
        spec: {
          command: process.env.BROWSER_USE_BIN ?? 'browser-use',
          args: ['--mcp'],
          env: { BU_CDP_URL: c.url, BROWSER_USE_NO_UPDATE_CHECK: '1', ANONYMIZED_TELEMETRY: 'false' },
          // Cloud sign-in and sending feedback to the vendor are outside the task.
          exclude: ['browser_login', 'browser_feedback'],
        },
        cleanup: c.cleanup,
      };
    }
    default:
      throw new Error(`Unknown browser "${id}". Known: ${Object.keys(SERVER_NAMES).join(', ')}`);
  }
}
