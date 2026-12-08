import { chromium, type Browser, type BrowserContext, type ElementHandle, type Page } from 'playwright-core';
import { collectSnapshot, resolveId, waitForDomQuiet, type RawSnapshot } from './dom/collect.js';
import { extractContent } from './dom/extract.js';
import { htmlToMarkdown } from './markdown.js';

export interface SessionOptions {
  headless: boolean;
  executablePath?: string;
  channel?: string;
  userDataDir?: string;
  viewport: { width: number; height: number };
  proxy?: string;
}

/**
 * Owns the browser, the active page and the last snapshot taken of it, which
 * is the baseline for the next diff.
 */
export class BrowserSession {
  private browser?: Browser;
  private context?: BrowserContext;
  private pages: Page[] = [];
  private active = 0;
  private last = new WeakMap<Page, RawSnapshot>();
  private notes: string[] = [];
  private creating = false;

  constructor(private opts: SessionOptions) {}

  async page(): Promise<Page> {
    if (!this.context) await this.launch();
    if (!this.pages.length) {
      this.creating = true;
      try { this.track(await this.context!.newPage()); } finally { this.creating = false; }
    }
    return this.pages[this.active];
  }

  private async launch() {
    const launchOpts = {
      headless: this.opts.headless,
      executablePath: this.opts.executablePath,
      channel: this.opts.executablePath ? undefined : this.opts.channel,
      proxy: this.opts.proxy ? { server: this.opts.proxy, bypass: 'localhost,127.0.0.1' } : undefined,
    };
    const ctxOpts = { viewport: this.opts.viewport };
    if (this.opts.userDataDir) {
      this.context = await chromium.launchPersistentContext(this.opts.userDataDir, { ...launchOpts, ...ctxOpts });
      for (const p of this.context.pages()) this.track(p);
    } else {
      this.browser = await chromium.launch(launchOpts);
      this.context = await this.browser.newContext(ctxOpts);
    }
    this.context.on('page', (p) => {
      if (this.pages.includes(p) || this.creating) return;
      this.track(p);
      this.active = this.pages.length - 1;
      this.notes.push(`New tab opened (tab ${this.active}); switched to it.`);
    });
  }

  private track(p: Page) {
    if (this.pages.includes(p)) return;
    this.pages.push(p);
    p.on('close', () => {
      const i = this.pages.indexOf(p);
      if (i >= 0) this.pages.splice(i, 1);
      if (this.active >= this.pages.length) this.active = Math.max(0, this.pages.length - 1);
    });
    p.on('dialog', async (d) => {
      // Native alerts/confirms block the page; accept and report them.
      this.notes.push(`Browser ${d.type()} said: "${d.message().slice(0, 200)}" (auto-${d.type() === 'beforeunload' ? 'accepted' : 'dismissed'})`);
      if (d.type() === 'beforeunload') await d.accept().catch(() => {});
      else await d.dismiss().catch(() => {});
    });
  }

  /** Notes about side effects (new tabs, dialogs) since the last call. */
  takeNotes(): string {
    const n = this.notes.join('\n');
    this.notes = [];
    return n;
  }

  async close() {
    await this.context?.close().catch(() => {});
    await this.browser?.close().catch(() => {});
  }

  // ---- observation ---------------------------------------------------------

  async settle(page: Page, maxMs = 3000) {
    await page.waitForLoadState('domcontentloaded', { timeout: maxMs }).catch(() => {});
    await page.evaluate(waitForDomQuiet, { quietMs: 250, maxMs: Math.min(maxMs, 2000) }).catch(() => {});
  }

  async snapshot(page?: Page): Promise<RawSnapshot> {
    const p = page ?? (await this.page());
    let snap: RawSnapshot;
    try {
      snap = await p.evaluate(collectSnapshot);
    } catch {
      // Page was mid-navigation; wait and retry once.
      await this.settle(p);
      snap = await p.evaluate(collectSnapshot);
    }
    return snap;
  }

  previous(page: Page): RawSnapshot | undefined {
    return this.last.get(page);
  }

  remember(page: Page, snap: RawSnapshot) {
    this.last.set(page, snap);
  }

  async markdown(opts: { scope?: string; keepBoilerplate?: boolean; links?: boolean }): Promise<{ md: string; root: string }> {
    const p = await this.page();
    const { html, root } = await p.evaluate(extractContent, { scope: opts.scope, keepBoilerplate: opts.keepBoilerplate });
    return { md: htmlToMarkdown(html, opts.links ?? false), root };
  }

  // ---- actions --------------------------------------------------------------

  async handle(id: string): Promise<ElementHandle<Element>> {
    const p = await this.page();
    const h = await p.evaluateHandle(resolveId, id);
    const el = h.asElement();
    if (!el) {
      await h.dispose();
      throw new Error(`Element ${id} is no longer on the page. Call snapshot (or snapshot with filter) to get fresh ids.`);
    }
    return el as ElementHandle<Element>;
  }

  /**
   * Run an action, wait for the page to settle, and return the active page
   * (which may be a new tab the action opened).
   */
  async act(fn: (page: Page) => Promise<void>): Promise<Page> {
    const page = await this.page();
    const nav = page.waitForEvent('framenavigated', { timeout: 1500, predicate: (f) => f === page.mainFrame() }).catch(() => null);
    await fn(page);
    const navigated = await Promise.race([nav, new Promise((r) => setTimeout(() => r(null), 400))]);
    if (navigated) await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
    const now = await this.page();
    await this.settle(now);
    return now;
  }

  // ---- tabs -----------------------------------------------------------------

  async tabs(): Promise<string> {
    await this.page();
    const rows = await Promise.all(this.pages.map(async (p, i) => `${i === this.active ? '*' : ' '} ${i} ${(await p.title().catch(() => '')).slice(0, 60)} — ${p.url()}`));
    return rows.join('\n');
  }

  async switchTab(i: number): Promise<Page> {
    await this.page();
    if (i < 0 || i >= this.pages.length) throw new Error(`No tab ${i}. Open tabs: 0-${this.pages.length - 1}.`);
    this.active = i;
    await this.pages[i].bringToFront().catch(() => {});
    return this.pages[i];
  }

  async newTab(): Promise<Page> {
    await this.page();
    this.creating = true;
    try {
      const p = await this.context!.newPage();
      this.track(p);
      this.active = this.pages.indexOf(p);
      return p;
    } finally { this.creating = false; }
  }

  async closeTab(i?: number) {
    await this.page();
    const idx = i ?? this.active;
    const p = this.pages[idx];
    if (!p) throw new Error(`No tab ${idx}.`);
    await p.close();
  }
}
