/**
 * Browser adapters for the benchmark. Each adapter drives one MCP browser
 * server the way an agent would, and reports the tokens of everything the
 * server returned. To compare another browser, add an adapter here and list it
 * in ADAPTERS.
 *
 * Rule for fairness: an agent must *see* the page after opening it or acting
 * on it. When a server's action response does not include the page (it only
 * says "clicked" or links to a file), the adapter makes the server's own
 * snapshot call and counts it.
 */
import { connect, type McpHandle } from '../test/client.js';
import { countTokens } from '../src/tokens.js';
import { launchServer } from './servers.js';

/** Start a server from bench/servers.ts and connect to it. */
async function start(id: string, opts: { exe?: string; proxy?: string }) {
  const { spec, cleanup } = await launchServer(id, opts);
  const mcp = await connect(spec.command, spec.args, spec.env);
  return { mcp, cleanup };
}

export interface Seen { text: string; tokens: number }
export interface Target { ref: string; label: string }

export interface BrowserAdapter {
  /** Short id used on the command line (--browsers lean,pw,cdt). */
  id: string;
  /** Column name in the report. */
  name: string;
  start(opts: { exe?: string; proxy?: string }): Promise<void>;
  stop(): Promise<void>;
  toolDefTokens(): Promise<number>;
  open(url: string): Promise<Seen>;
  /** Get the page text an agent would read. Returns 0 tokens when open() already contained it. */
  read(): Promise<Seen>;
  observe(): Promise<Seen>;
  /** Find a control in the adapter's own output. May spend tokens (counted in `cost`). */
  find(seen: string, name: RegExp, roles: RegExp, hint?: string): Promise<{ target?: Target; cost: number }>;
  click(t: Target): Promise<Seen>;
  type(t: Target, text: string): Promise<Seen>;
}

const seen = (text: string, extra = 0): Seen => ({ text, tokens: countTokens(text) + extra });

/** Matches a line in a YAML/indented accessibility tree; walks up to an interactive ancestor if needed. */
type LineMatcher = (line: string) => { role?: string; label?: string; ref?: string } | undefined;

function findInTree(snap: string, name: RegExp, roles: RegExp, match: LineMatcher, ancestor: LineMatcher = match): Target | undefined {
  const lines = snap.split('\n');
  const indent = (l: string) => l.length - l.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    const m = match(lines[i]);
    if (!m) continue;
    const { role, label, ref } = m;
    if (label === undefined || !name.test(label)) continue;
    if (role && roles.test(role) && ref) return { ref, label: `${role} "${label}"` };
    for (let j = i - 1, ind = indent(lines[i]); j >= 0 && j > i - 6; j--) {
      if (indent(lines[j]) >= ind) continue;
      ind = indent(lines[j]);
      const a = ancestor(lines[j]);
      if (a?.ref && a.role && roles.test(a.role)) return { ref: a.ref, label: `${a.role} "${label}"` };
    }
  }
  return undefined;
}

// ---- leanbrowse ------------------------------------------------------------------

export class LeanAdapter implements BrowserAdapter {
  id = 'lean';
  name = 'leanbrowse';
  private mcp!: McpHandle;
  /** What the agent has seen so far: on a revisit leanbrowse sends only changes, so ids come from earlier views. */
  private seenViews: string[] = [];
  private remember(s: Seen) { this.seenViews.push(s.text); if (this.seenViews.length > 20) this.seenViews.shift(); return s; }
  async start(opts: { exe?: string; proxy?: string }) { ({ mcp: this.mcp } = await start('lean', opts)); }
  stop() { return this.mcp.close(); }
  async toolDefTokens() { return countTokens(JSON.stringify(await this.mcp.tools())); }
  async open(url: string) { return this.remember(seen(await this.mcp.call('navigate', { url }))); }
  async read() { return seen(await this.mcp.call('read')); }
  async observe() { return this.remember(seen(await this.mcp.call('snapshot'))); }
  async find(view: string, name: RegExp, roles: RegExp, hint?: string) {
    const scan = (v: string) => {
      for (const line of v.split('\n')) {
        const m = /^[+~]? ?((?:f\d+)?e\d+) (\S+) "([^"]*)"/.exec(line);
        if (m && roles.test(m[2]) && name.test(m[3])) return { ref: m[1], label: m[3] };
      }
      return undefined;
    };
    const direct = scan(view) ?? [...this.seenViews].reverse().map(scan).find(Boolean);
    if (direct) return { target: direct, cost: 0 };
    // Not in the budgeted first view: ask for it, as an agent would, and count it.
    const words = hint ?? name.source.replace(/[\^$\\()[\]|.*+?]/g, ' ').trim().split(/\s+/)[0];
    const f = await this.mcp.call('snapshot', { filter: words });
    return { target: scan(f), cost: countTokens(f) };
  }
  async click(t: Target) { return seen(await this.mcp.call('click', { id: t.ref })); }
  async type(t: Target, text: string) { return seen(await this.mcp.call('type', { id: t.ref, text, submit: true })); }
}

// ---- Playwright MCP --------------------------------------------------------------

export class PlaywrightMcpAdapter implements BrowserAdapter {
  id = 'pw';
  name = 'Playwright MCP';
  private mcp!: McpHandle;
  async start(opts: { exe?: string; proxy?: string }) { ({ mcp: this.mcp } = await start('pw', opts)); }
  stop() { return this.mcp.close(); }
  async toolDefTokens() { return countTokens(JSON.stringify(await this.mcp.tools())); }
  /** Recent versions save the snapshot to a file and return a link; then the agent calls browser_snapshot. */
  private async see(response: string): Promise<Seen> {
    if (/```yaml/.test(response)) return seen(response);
    const snap = await this.mcp.call('browser_snapshot');
    return seen(snap, countTokens(response));
  }
  async open(url: string) { return this.see(await this.mcp.call('browser_navigate', { url })); }
  async read() { return seen(''); } // the snapshot already holds the page text
  async observe() { return seen(await this.mcp.call('browser_snapshot')); }
  async find(snap: string, name: RegExp, roles: RegExp) {
    // `- link "Docs" [ref=e12]`, or a nameless `- link [ref=e12]:` wrapping `- code [ref=e13]: text`.
    const named: LineMatcher = (l) => /- (?<role>\w+)(?: "(?<label>(?:[^"\\]|\\.)*)")?(?:.*\[ref=(?<ref>\w+)\])?/.exec(l)?.groups;
    const text: LineMatcher = (l) => /- (?<role>\w+)(?: \[[^\]]*\])*: (?<label>.+)$/.exec(l)?.groups;
    const t = findInTree(snap, name, roles, (l) => { const n = named(l); return n?.label !== undefined ? n : text(l); }, named);
    return { target: t, cost: 0 };
  }
  async click(t: Target) { return this.see(await this.mcp.call('browser_click', { element: t.label, target: t.ref })); }
  async type(t: Target, text: string) {
    return this.see(await this.mcp.call('browser_type', { element: t.label, target: t.ref, text, submit: true }));
  }
}

// ---- Chrome DevTools MCP ---------------------------------------------------------

export class ChromeDevToolsMcpAdapter implements BrowserAdapter {
  id = 'cdt';
  name = 'Chrome DevTools MCP';
  private mcp!: McpHandle;
  async start(opts: { exe?: string; proxy?: string }) { ({ mcp: this.mcp } = await start('cdt', opts)); }
  stop() { return this.mcp.close(); }
  async toolDefTokens() { return countTokens(JSON.stringify(await this.mcp.tools())); }
  /** navigate/click/fill only confirm the action; the agent calls take_snapshot to see the page. */
  private async see(response: string): Promise<Seen> {
    if (/## Latest page snapshot/.test(response)) return seen(response);
    const snap = await this.mcp.call('take_snapshot', { pageId: 1 });
    return seen(snap, countTokens(response));
  }
  async open(url: string) { return this.see(await this.mcp.call('navigate_page', { pageId: 1, type: 'url', url })); }
  async read() { return seen(''); } // the snapshot already holds the page text
  async observe() { return seen(await this.mcp.call('take_snapshot', { pageId: 1 })); }
  async find(snap: string, name: RegExp, roles: RegExp) {
    const line: LineMatcher = (l) => /uid=(?<ref>\S+)(?: (?<role>[a-zA-Z]+))?(?: "(?<label>(?:[^"\\]|\\.)*)")?/.exec(l)?.groups;
    return { target: findInTree(snap, name, roles, line), cost: 0 };
  }
  async click(t: Target) { return this.see(await this.mcp.call('click', { pageId: 1, uid: t.ref })); }
  async type(t: Target, text: string) {
    const r = await this.mcp.call('fill', { pageId: 1, uid: t.ref, value: text });
    const k = await this.mcp.call('press_key', { pageId: 1, key: 'Enter' });
    return this.see(`${r}\n${k}`);
  }
}


// ---- agent-browser (Vercel Labs) ------------------------------------------------------

/**
 * agent-browser's MCP server (`agent-browser mcp`). open returns only the title,
 * so the agent takes an interactive snapshot (`snapshot -i`, the mode its docs
 * recommend for agents) to see the page, and calls `read` for the page text.
 * With `delta: true` the snapshot is a JSON envelope that sends the full tree
 * once and then only changes.
 */
export class AgentBrowserAdapter implements BrowserAdapter {
  id = 'ab';
  name = 'agent-browser';
  protected mcp!: McpHandle;
  protected snapArgs: Record<string, unknown> = { interactive: true };
  async start(opts: { exe?: string; proxy?: string }) { ({ mcp: this.mcp } = await start('ab', opts)); }
  async stop() { await this.mcp.call('agent_browser_close').catch(() => {}); await this.mcp.close(); }
  async toolDefTokens() { return countTokens(JSON.stringify(await this.mcp.tools())); }
  protected snap() { return this.mcp.call('agent_browser_snapshot', this.snapArgs); }
  /** Action responses don't include the page, so the agent snapshots after each one. */
  protected async see(response: string): Promise<Seen> {
    const s = await this.snap();
    return seen(s, countTokens(response));
  }
  async open(url: string) { return this.see(await this.mcp.call('agent_browser_open', { url })); }
  async read() { return seen(await this.mcp.call('agent_browser_read', {})); }
  async observe() { return seen(await this.snap()); }
  async find(snap: string, name: RegExp, roles: RegExp) {
    const line: LineMatcher = (l) => /- (?<role>\w+)(?: "(?<label>(?:[^"\\]|\\.)*)")?(?:.*\bref=(?<ref>e\d+))?/.exec(l)?.groups;
    return { target: findInTree(snap, name, roles, line), cost: 0 };
  }
  /** Actions return before a navigation finishes, so the agent waits for load before it looks (counted). */
  protected settle() {
    return this.mcp.call('agent_browser_wait_for_load', { state: 'load', waitTimeoutMs: 10000 }).catch((e) => String(e));
  }
  async click(t: Target) {
    const c = await this.mcp.call('agent_browser_click', { selector: `@${t.ref}` });
    return this.see(`${c}\n${await this.settle()}`);
  }
  async type(t: Target, text: string) {
    const f = await this.mcp.call('agent_browser_fill', { selector: `@${t.ref}`, text });
    const k = await this.mcp.call('agent_browser_press', { key: 'Enter' });
    return this.see(`${f}\n${k}\n${await this.settle()}`);
  }
}

/** agent-browser with `snapshot delta: true` (full tree once, then changes). */
export class AgentBrowserDeltaAdapter extends AgentBrowserAdapter {
  id = 'abd';
  name = 'agent-browser (delta)';
  protected snapArgs = { interactive: true, delta: true };
  /** Refs the agent has seen so far: a delta only lists what changed. */
  private refs = new Map<string, { role: string; name: string }>();
  protected snap() {
    return super.snap().then((s) => {
      for (const m of s.matchAll(/"(e\d+)":\s*\{\s*"name":\s*"((?:[^"\\]|\\.)*)",\s*"role":\s*"(\w+)"/g)) this.refs.set(m[1], { name: JSON.parse(`"${m[2]}"`), role: m[3] });
      return s;
    });
  }
  async find(_snap: string, name: RegExp, roles: RegExp) {
    const hits = [...this.refs].filter(([, r]) => roles.test(r.role) && name.test(r.name));
    const last = hits.at(-1); // newest ids win
    return { target: last && { ref: last[0], label: `${last[1].role} "${last[1].name}"` }, cost: 0 };
  }
}

// ---- Tappi ----------------------------------------------------------------------------

/**
 * Tappi's MCP server (`tappi mcp`, Python, needs `mcp<2`). It attaches to Chrome
 * over CDP, so the adapter starts a headless Chrome with remote debugging. The
 * agent sees the page with `tappi_elements` (numbered list) and reads it with
 * `tappi_text` (which Tappi caps at 8 KB).
 */
export class TappiAdapter implements BrowserAdapter {
  id = 'tappi';
  name = 'Tappi';
  private mcp!: McpHandle;
  private cleanup = async () => {};
  async start(opts: { exe?: string; proxy?: string }) { ({ mcp: this.mcp, cleanup: this.cleanup } = await start('tappi', opts)); }
  async stop() { await this.mcp.close().catch(() => {}); await this.cleanup(); }
  async toolDefTokens() { return countTokens(JSON.stringify(await this.mcp.tools())); }
  private async see(response: string): Promise<Seen> {
    const e = await this.mcp.call('tappi_elements', {});
    return seen(e, countTokens(response));
  }
  async open(url: string) { return this.see(await this.mcp.call('tappi_open', { url })); }
  async read() { return seen(await this.mcp.call('tappi_text', {})); }
  async observe() { return seen(await this.mcp.call('tappi_elements', {})); }
  async find(list: string, name: RegExp, roles: RegExp) {
    for (const l of list.split('\n')) {
      const m = /^\[(\d+)\] \(([^)]+)\) (.*?)(?: → \S+)?$/.exec(l.trim());
      if (!m) continue;
      const role = m[2].startsWith('input:') || m[2] === 'textarea' ? 'textbox' : m[2];
      if (roles.test(role) && name.test(m[3])) return { target: { ref: m[1], label: `${role} "${m[3]}"` }, cost: 0 };
    }
    return { cost: 0 };
  }
  /** Tappi has no load wait; the agent uses tappi_wait so a navigation can finish (counted). */
  private settle() { return this.mcp.call('tappi_wait', { ms: 2000 }); }
  async click(t: Target) {
    const c = await this.mcp.call('tappi_click', { index: Number(t.ref) });
    return this.see(`${c}\n${await this.settle()}`);
  }
  async type(t: Target, text: string) {
    const r = await this.mcp.call('tappi_type', { index: Number(t.ref), text });
    const k = await this.mcp.call('tappi_keys', { actions: ['--enter'] });
    return this.see(`${r}\n${k}\n${await this.settle()}`);
  }
}

export const ADAPTERS: Record<string, () => BrowserAdapter> = {
  lean: () => new LeanAdapter(),
  pw: () => new PlaywrightMcpAdapter(),
  cdt: () => new ChromeDevToolsMcpAdapter(),
  ab: () => new AgentBrowserAdapter(),
  abd: () => new AgentBrowserDeltaAdapter(),
  tappi: () => new TappiAdapter(),
};
