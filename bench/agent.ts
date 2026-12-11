/**
 * Agent benchmark: a real Claude agent does real tasks with each browser.
 *
 * The token benchmark (bench/run.ts) measures what each browser returns for a
 * fixed script. This one measures what matters in the end: does the agent get
 * the right answer, and how many tokens (and dollars) does it spend getting
 * there? Each browser runs as its own MCP server; the agent sees that server's
 * own tools and nothing else, and the same model, prompt and tasks are used for
 * every browser.
 *
 *   ANTHROPIC_API_KEY=... npm run bench:agent                 # all tasks, all browsers
 *   npm run bench:agent -- --browsers lean,ab --tasks shop    # subsets (match by id)
 *   npm run bench:agent -- --dry-run                          # start servers, list tools; no API calls
 *   Options: --model <id> (default claude-opus-5-5) --effort <low|medium|high> --runs <n>
 *            --max-turns <n> (25) --max-input <tokens per task, 1500000> --out <file.md> --json <file.json>
 *            --executable-path <chrome> --proxy <url>
 *
 * Credentials: `ant auth login` or ANTHROPIC_API_KEY (the SDK picks either up).
 * Cost: every task is a multi-turn agent run; see the estimate printed at the end.
 */
import { writeFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { serveFixtures } from '../test/serve.js';
import { countTokens } from '../src/tokens.js';
import { launchServer, SERVER_NAMES } from './servers.js';

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const exe = opt('executable-path') ?? process.env.LEANBROWSE_EXECUTABLE_PATH;
const proxy = opt('proxy');
const model = opt('model') ?? 'claude-opus-5-5';
const effort = opt('effort') as 'low' | 'medium' | 'high' | undefined;
const runs = Number(opt('runs') ?? 1);
const maxTurns = Number(opt('max-turns') ?? 25);
const maxInput = Number(opt('max-input') ?? 1_500_000);
const dryRun = argv.includes('--dry-run');
const browserIds = (opt('browsers') ?? 'lean,pw,cdt,ab,tappi,bu').split(',');

// ---- tasks -------------------------------------------------------------------------------

interface Task { id: string; prompt: (fixture: string) => string; answer: RegExp; note?: string }

const TASKS: Task[] = [
  // Local fixture (always reachable, deterministic).
  { id: 'shop-cart', prompt: (f) => `Go to ${f}/shop.html. Add "Ridge 3" and "Talus Lite" to the cart. What does the cart link say afterwards?`, answer: /Cart \(2\)/ },
  { id: 'shop-sort', prompt: (f) => `Go to ${f}/shop.html. Change the sort order to "Price: high to low". Which product is listed first in the results now?`, answer: /\bArete\b/ },
  { id: 'shop-form', prompt: (f) => `Go to ${f}/shop.html. Sign up for the newsletter with the email test@example.com, accepting the terms. What message does the page show after you submit?`, answer: /Thanks! Check your inbox/i },
  { id: 'shop-price', prompt: (f) => `Go to ${f}/shop.html. What is the price of the Moraine GTX?`, answer: /\$?129(\.00)?/ },
  // Public sites (answers are stable facts).
  { id: 'pypi-python', prompt: () => 'On PyPI, open the page of the Python package "requests". Which Python versions does it officially support?', answer: /3\.10\+?|3\.10 (and|or) (later|newer|above)/i },
  { id: 'github-license', prompt: () => 'Open https://github.com/microsoft/playwright. Which license is the project released under?', answer: /Apache/i },
  { id: 'node-signal', prompt: () => 'In the Node.js docs at https://nodejs.org/api/fs.html, find fs.readFile (the callback version). In which Node.js versions was support for an AbortSignal in its options added?', answer: /15\.2\.0|14\.17\.0/ },
  { id: 'wiki-mosaic', prompt: () => 'Go to https://en.wikipedia.org, use the site search to find the article on the Mosaic web browser, and tell me the year it was first released.', answer: /\b1993\b/ },
  { id: 'mdn-download', prompt: () => 'On MDN, open the reference page for the HTML <a> element (https://developer.mozilla.org/en-US/docs/Web/HTML/Element/a). Which attribute makes the browser download the linked URL instead of navigating to it?', answer: /\bdownload\b/ },
];

const SYSTEM = `You are a web agent. Use the browser tools you are given to complete the task. Do not guess: base your answer on what the pages show.
When you are done, end your reply with one line: ANSWER: <the answer>`;

// ---- pricing (USD per million tokens) for the cost estimate --------------------------------

const PRICES: Record<string, { in: number; out: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

// ---- one browser server --------------------------------------------------------------------

interface Server {
  id: string;
  name: string;
  client: Client;
  tools: Anthropic.Tool[];
  toolDefTokens: number;
  close(): Promise<void>;
}

async function openServer(id: string): Promise<Server> {
  const { spec, cleanup } = await launchServer(id, { exe, proxy });
  const transport = new StdioClientTransport({ command: spec.command, args: spec.args, env: { ...process.env, ...spec.env } as Record<string, string>, stderr: 'ignore' });
  const client = new Client({ name: 'leanbrowse-agent-bench', version: '0.0.0' });
  await client.connect(transport);
  const listed = (await client.listTools()).tools.filter((t) => !spec.exclude?.includes(t.name));
  const tools: Anthropic.Tool[] = listed.map((t) => ({
    name: t.name,
    description: t.description ?? '',
    input_schema: { ...(t.inputSchema as any), type: 'object' },
  }));
  return {
    id,
    name: SERVER_NAMES[id] ?? id,
    client,
    tools,
    toolDefTokens: countTokens(JSON.stringify(listed)),
    close: async () => { await client.close().catch(() => {}); await cleanup(); },
  };
}

type ResultBlock = Anthropic.TextBlockParam | Anthropic.ImageBlockParam;

async function callTool(server: Server, name: string, input: unknown): Promise<{ content: ResultBlock[]; isError: boolean }> {
  try {
    const r: any = await server.client.callTool({ name, arguments: (input ?? {}) as Record<string, unknown> }, undefined, { timeout: 120000 });
    const content: ResultBlock[] = [];
    for (const c of r.content ?? []) {
      if (c.type === 'text') content.push({ type: 'text', text: c.text || '(empty)' });
      else if (c.type === 'image') content.push({ type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } });
      else if (c.type === 'resource') content.push({ type: 'text', text: c.resource?.text ?? `[resource ${c.resource?.uri}]` });
      else content.push({ type: 'text', text: `[${c.type}]` });
    }
    if (!content.length) content.push({ type: 'text', text: '(no output)' });
    return { content, isError: Boolean(r.isError) };
  } catch (e: any) {
    return { content: [{ type: 'text', text: `Tool error: ${String(e.message ?? e).slice(0, 500)}` }], isError: true };
  }
}

// ---- one agent run ---------------------------------------------------------------------------

interface RunResult {
  browser: string;
  task: string;
  run: number;
  success: boolean;
  outcome: 'answered' | 'max_turns' | 'context_overflow' | 'input_budget' | 'refusal' | 'error';
  answer: string;
  turns: number;
  toolCalls: number;
  /** Everything the model read: uncached + cache writes + cache reads. */
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  /** Tokens of tool results the browser returned (o200k count), the browser's own share of the input. */
  toolResultTokens: number;
  costUsd?: number;
  seconds: number;
}

const anthropic = dryRun ? undefined : new Anthropic();

async function runTask(server: Server, task: Task, fixtureUrl: string, run: number): Promise<RunResult> {
  const t0 = Date.now();
  const r: RunResult = {
    browser: server.id, task: task.id, run, success: false, outcome: 'error', answer: '', turns: 0, toolCalls: 0,
    inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, toolResultTokens: 0, seconds: 0,
  };
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: task.prompt(fixtureUrl) }];
  try {
    for (;;) {
      if (r.turns >= maxTurns) { r.outcome = 'max_turns'; break; }
      if (r.inputTokens >= maxInput) { r.outcome = 'input_budget'; break; }
      r.turns++;
      const response = await anthropic!.messages.create({
        model,
        max_tokens: 16000,
        system: SYSTEM,
        tools: server.tools,
        messages,
        cache_control: { type: 'ephemeral' },
        ...(effort ? { output_config: { effort } } : {}),
      } as any);
      const u: any = response.usage;
      r.cacheReadTokens += u.cache_read_input_tokens ?? 0;
      r.cacheWriteTokens += u.cache_creation_input_tokens ?? 0;
      r.inputTokens += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      r.outputTokens += u.output_tokens ?? 0;
      messages.push({ role: 'assistant', content: response.content });

      if (response.stop_reason === 'refusal') { r.outcome = 'refusal'; break; }
      const calls = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      if (response.stop_reason !== 'tool_use' || !calls.length) {
        const text = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n');
        r.answer = (/ANSWER:\s*(.+)/i.exec(text)?.[1] ?? text).trim().slice(0, 300);
        r.outcome = 'answered';
        r.success = task.answer.test(r.answer);
        break;
      }
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const c of calls) {
        r.toolCalls++;
        const out = await callTool(server, c.name, c.input);
        r.toolResultTokens += out.content.reduce((n, b) => n + (b.type === 'text' ? countTokens(b.text) : 0), 0);
        results.push({ type: 'tool_result', tool_use_id: c.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    r.outcome = /prompt is too long|context|too many tokens|exceed/i.test(msg) ? 'context_overflow' : 'error';
    r.answer = msg.slice(0, 200);
  }
  const p = PRICES[model];
  if (p) {
    const uncached = r.inputTokens - r.cacheReadTokens - r.cacheWriteTokens;
    r.costUsd = (uncached * p.in + r.cacheReadTokens * p.cacheRead + r.cacheWriteTokens * p.cacheWrite + r.outputTokens * p.out) / 1e6;
  }
  r.seconds = Math.round((Date.now() - t0) / 1000);
  return r;
}

// ---- main ------------------------------------------------------------------------------------

const taskFilter = opt('tasks');
const tasks = taskFilter ? TASKS.filter((t) => taskFilter.split(',').some((f) => t.id.includes(f))) : TASKS;
const fixture = await serveFixtures();
const results: RunResult[] = [];
const defs: Record<string, number> = {};

for (const id of browserIds) {
  let server: Server;
  try { server = await openServer(id); } catch (e: any) {
    console.log(`• ${SERVER_NAMES[id] ?? id}: could not start (${String(e.message).split('\n')[0]}). Skipped.`);
    continue;
  }
  defs[id] = server.toolDefTokens;
  console.log(`• ${server.name}: ${server.tools.length} tools, ${server.toolDefTokens.toLocaleString()} tokens of definitions`);
  if (dryRun) { await server.close(); continue; }
  for (const task of tasks) {
    for (let run = 1; run <= runs; run++) {
      const r = await runTask(server, task, fixture.url, run);
      results.push(r);
      console.log(`  ${task.id}${runs > 1 ? ` #${run}` : ''}: ${r.success ? 'pass' : `FAIL (${r.outcome})`} · ${r.turns} turns · ${r.inputTokens.toLocaleString()} in / ${r.outputTokens.toLocaleString()} out${r.costUsd !== undefined ? ` · $${r.costUsd.toFixed(3)}` : ''} · ${r.answer.slice(0, 80)}`);
    }
  }
  await server.close();
}
fixture.server.close();
if (dryRun) process.exit(0);

// ---- report ----------------------------------------------------------------------------------

const ids = Object.keys(defs).filter((id) => results.some((r) => r.browser === id));
const of = (id: string) => results.filter((r) => r.browser === id);
const sum = (rs: RunResult[], k: keyof RunResult) => rs.reduce((n, r) => n + (Number(r[k]) || 0), 0);
const fmt = (n: number) => Math.round(n).toLocaleString();
const lines: string[] = [];
lines.push(`Model: ${model}${effort ? ` (effort ${effort})` : ''} · ${tasks.length} tasks × ${runs} run(s) · max ${maxTurns} turns and ${fmt(maxInput)} input tokens per task.`, '');
lines.push('| Browser | Success | Input tokens | Output tokens | Turns | Tool calls | Cost (USD) | Tool defs |', '|---|---:|---:|---:|---:|---:|---:|---:|');
for (const id of ids) {
  const rs = of(id);
  const ok = rs.filter((r) => r.success).length;
  const cost = rs.every((r) => r.costUsd !== undefined) ? `$${sum(rs, 'costUsd').toFixed(2)}` : '–';
  lines.push(`| ${SERVER_NAMES[id] ?? id} | ${ok}/${rs.length} | ${fmt(sum(rs, 'inputTokens'))} | ${fmt(sum(rs, 'outputTokens'))} | ${fmt(sum(rs, 'turns'))} | ${fmt(sum(rs, 'toolCalls'))} | ${cost} | ${fmt(defs[id])} |`);
}
lines.push('', 'Per task (✓ right answer, ✗ wrong or none; input tokens in thousands):', '');
lines.push(`| Task | ${ids.map((id) => SERVER_NAMES[id] ?? id).join(' | ')} |`, `|---|${ids.map(() => '---:').join('|')}|`);
for (const t of tasks) {
  const cells = ids.map((id) => {
    const rs = results.filter((r) => r.browser === id && r.task === t.id);
    if (!rs.length) return '–';
    const ok = rs.filter((r) => r.success).length;
    const mark = rs.length === 1 ? (ok ? '✓' : `✗ ${rs[0].outcome === 'answered' ? '' : rs[0].outcome}`.trim()) : `${ok}/${rs.length}`;
    return `${mark} ${Math.round(sum(rs, 'inputTokens') / rs.length / 1000)}k`;
  });
  lines.push(`| ${t.id} | ${cells.join(' | ')} |`);
}
const report = lines.join('\n');
console.log(`\n${report}\n`);
const out = opt('out');
if (out) writeFileSync(out, `# Agent benchmark results\n\nRun: ${new Date().toISOString()}\n\n${report}\n`);
const json = opt('json');
if (json) writeFileSync(json, JSON.stringify({ date: new Date().toISOString(), model, effort, runs, toolDefinitions: defs, results }, null, 2));
// Browser daemons and the fixture server's keep-alive sockets can hold the event loop open.
process.exit(0);
