#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';
import { traceReport } from './memory.js';

const HELP = `leanbrowse — a token-efficient browser for AI agents (MCP over stdio)

Options:
  --headed                 show the browser window (default: headless)
  --executable-path <p>    browser executable to use
  --channel <name>         browser channel (default: chrome; use "chromium" for bundled Chromium)
  --user-data-dir <dir>    persistent profile (keeps cookies and logins between runs)
  --viewport <WxH>         viewport size (default 1280x800)
  --proxy <url>            proxy server for the browser
  --view-budget <n>        default max_tokens for full page views (default 1500)
  --action-budget <n>      default max_tokens for action results (default 600)
  --read-budget <n>        default max_tokens for read (default 2000)

Safety:
  --secrets <file.json>    secrets usable as {{secret:name}}, never shown to the model
                           (also LEANBROWSE_SECRET_<NAME>=value environment variables)
  --confirm <mode>         risky (default): payments, sends and deletes need approval; never
  --allow-domains <list>   only allow navigation to these domains (comma-separated)
  --block-domains <list>   never navigate to these domains

Memory and observability:
  --data-dir <dir>         where site notes and saved sessions live (default ~/.leanbrowse)
  --no-memory              don't keep or show site notes
  --storage-state <file>   start with saved cookies/local storage (Playwright storage-state JSON)
  --trace <file.jsonl>     append one line per tool call (tool, args, url, tokens, time)
  --trace-output           also record each (redacted) output in the trace

Reports:
  leanbrowse report <trace.jsonl>   token usage per tool and site, costliest calls
`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

if (process.argv[2] === 'report') {
  if (!process.argv[3]) { process.stderr.write('usage: leanbrowse report <trace.jsonl>\n'); process.exit(1); }
  process.stdout.write(traceReport(process.argv[3]) + '\n');
  process.exit(0);
}

if (flag('help') || flag('h')) {
  process.stdout.write(HELP);
  process.exit(0);
}

const [w, h] = (arg('viewport') ?? '1280x800').split('x').map(Number);
const { server, session } = createServer({
  headless: !flag('headed'),
  executablePath: arg('executable-path') ?? process.env.LEANBROWSE_EXECUTABLE_PATH,
  channel: arg('channel') ?? 'chrome',
  userDataDir: arg('user-data-dir'),
  viewport: { width: w || 1280, height: h || 800 },
  proxy: arg('proxy'),
  viewBudget: Number(arg('view-budget') ?? 1500),
  actionBudget: Number(arg('action-budget') ?? 600),
  readBudget: Number(arg('read-budget') ?? 2000),
  secretsFile: arg('secrets'),
  confirm: (arg('confirm') as 'risky' | 'never' | undefined) ?? 'risky',
  allowDomains: arg('allow-domains')?.split(',').map((d) => d.trim()).filter(Boolean),
  blockDomains: arg('block-domains')?.split(',').map((d) => d.trim()).filter(Boolean),
  dataDir: arg('data-dir'),
  noMemory: flag('no-memory'),
  storageState: arg('storage-state'),
  traceFile: arg('trace'),
  traceOutput: flag('trace-output'),
});

await server.connect(new StdioServerTransport());
const shutdown = async () => { await session.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);
