import { chromium, type Browser, type BrowserContext, type ElementHandle, type Frame, type Page } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';
import type { DomainPolicy } from './safety.js';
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
  /** Where files the page downloads are saved. */
  downloadsDir?: string;
  /** Allow/block lists for top-level navigation. */
  domainPolicy?: DomainPolicy;
  /** Start with this saved storage state (cookies and local storage) file. */
  storageState?: string;
  /** Share one browser process between sessions (HTTP mode): each session gets its own context. */
  sharedBrowser?: () => Promise<Browser>;
}

/** A non-HTML document (currently PDF) opened in a tab, read as text. */
export interface TextDocument { url: string; kind: 'pdf'; pages: string[] }

const MAX_FRAMES = 10;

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
  private frameIds = new WeakMap<Frame, number>();
  private nextFrameId = 1;
  private docs = new WeakMap<Page, TextDocument>();
  /** Last snapshot of each URL seen this session (for cheap revisits). */
  private visits = new Map<string, RawSnapshot>();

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
    if (this.opts.sharedBrowser) {
      const b = await this.opts.sharedBrowser();
      this.context = await b.newContext({ ...ctxOpts, storageState: this.opts.storageState });
    } else if (this.opts.userDataDir) {
      this.context = await chromium.launchPersistentContext(this.opts.userDataDir, { ...launchOpts, ...ctxOpts });
      for (const p of this.context.pages()) this.track(p);
    } else {
      this.browser = await chromium.launch(launchOpts);
      this.context = await this.browser.newContext({ ...ctxOpts, storageState: this.opts.storageState });
    }
    const policy = this.opts.domainPolicy;
    if (policy?.active) {
      // Also stops links, redirects and scripts from taking a tab off the allow list.
      await this.context.route('**/*', async (route) => {
        const req = route.request();
        const frame = req.frame();
        if (req.isNavigationRequest() && frame === frame.page().mainFrame()) {
          const why = policy.check(req.url());
          if (why) { this.notes.push(`Blocked navigation to ${req.url()}: ${why}`); return route.abort('blockedbyclient'); }
        }
        return route.continue();
      });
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
    p.on('download', async (d) => {
      const dir = this.opts.downloadsDir ?? join(tmpdir(), 'leanbrowse-downloads');
      try {
        mkdirSync(dir, { recursive: true });
        const file = join(dir, d.suggestedFilename());
        await d.saveAs(file);
        this.notes.push(`Downloaded "${d.suggestedFilename()}" to ${file}`);
      } catch (e: any) {
        this.notes.push(`Download of "${d.suggestedFilename()}" failed: ${String(e?.message ?? e).split('\n')[0]}`);
      }
    });
    p.on('framenavigated', (f) => { if (f === p.mainFrame()) this.docs.delete(p); });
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

  private frameId(f: Frame): number {
    let id = this.frameIds.get(f);
    if (!id) { id = this.nextFrameId++; this.frameIds.set(f, id); }
    return id;
  }

  /** Child frames worth showing: attached, visible and big enough to hold content (ads and trackers are usually tiny). */
  private async contentFrames(p: Page): Promise<{ frame: Frame; label: string; box: { x: number; y: number; width: number; height: number } }[]> {
    const out = [];
    for (const f of p.frames()) {
      if (f === p.mainFrame() || f.isDetached()) continue;
      const el = await f.frameElement().catch(() => null);
      if (!el) continue;
      const box = await el.boundingBox().catch(() => null);
      if (!box || box.width < 60 || box.height < 30) continue;
      const attr = (await el.getAttribute('title').catch(() => null)) || (await el.getAttribute('name').catch(() => null));
      let label = attr || '';
      if (!label) { try { label = new URL(f.url()).hostname; } catch { label = 'frame'; } }
      out.push({ frame: f, label: label.slice(0, 40), box });
      if (out.length >= MAX_FRAMES) break;
    }
    return out;
  }

  /** The snapshot from the last visit to this URL in this session, if any. */
  visited(url: string): RawSnapshot | undefined {
    return this.visits.get(url.split('#')[0]);
  }

  async snapshot(page?: Page): Promise<RawSnapshot> {
    const p = page ?? (await this.page());
    const collect = async () => {
      // On a fresh document, seed ids from the last visit to the same URL.
      const fresh = await p.evaluate(() => !(window as any).__lb);
      const prev = fresh ? this.visited(p.url()) : undefined;
      const seed = prev?.fps && prev.next ? { fps: prev.fps, next: prev.next } : undefined;
      return p.evaluate(collectSnapshot, { seed, withFps: true });
    };
    let snap: RawSnapshot;
    try {
      snap = await collect();
    } catch {
      // Page was mid-navigation; wait and retry once.
      await this.settle(p);
      snap = await collect();
    }
    const key = snap.url.split('#')[0];
    this.visits.delete(key);
    this.visits.set(key, snap);
    if (this.visits.size > 100) this.visits.delete(this.visits.keys().next().value!);
    // Same- and cross-origin iframes: collected separately, ids prefixed "f<n>".
    const vh = snap.viewportHeight;
    for (const { frame, label, box } of await this.contentFrames(p)) {
      try {
        const sub = await frame.evaluate(collectSnapshot, { prefix: `f${this.frameId(frame)}` });
        for (const e of sub.elements) {
          e.landmark = `iframe "${label}"${e.landmark ? ` › ${e.landmark}` : ''}`;
          e.inViewport = e.inViewport && box.y < vh && box.y + box.height > 0;
          e.screen = Math.round(((box.y + snap.scrollY) / vh + e.screen) * 10) / 10;
        }
        snap.elements.push(...sub.elements);
        snap.texts.push(...sub.texts);
      } catch { /* frame navigated or blocked; skip it */ }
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
    const doc = this.docs.get(p);
    if (doc) return { md: doc.pages.map((t, i) => `## Page ${i + 1}\n\n${t.trim()}`).join('\n\n'), root: 'pdf' };
    const { html, root } = await p.evaluate(extractContent, { scope: opts.scope, keepBoilerplate: opts.keepBoilerplate });
    const parts = [htmlToMarkdown(html, opts.links ?? false)];
    if (!opts.scope) {
      for (const { frame, label } of await this.contentFrames(p)) {
        try {
          const sub = await frame.evaluate(extractContent, { keepBoilerplate: opts.keepBoilerplate });
          const md = htmlToMarkdown(sub.html, opts.links ?? false).trim();
          if (md) parts.push(`## [iframe: ${label}]\n\n${md}`);
        } catch { /* skip */ }
      }
    }
    return { md: parts.join('\n\n'), root };
  }

  /** The text document (PDF) open in the current tab, if any. */
  async document(): Promise<TextDocument | undefined> {
    return this.docs.get(await this.page());
  }

  /**
   * Open a URL. PDFs are fetched and turned into text instead of being shown in
   * Chrome's viewer, which has no readable DOM.
   */
  async open(url: string): Promise<{ page: Page; pdf?: TextDocument }> {
    const page = await this.page();
    let isPdf = false;
    try {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      isPdf = /application\/pdf/i.test(resp?.headers()['content-type'] ?? '');
    } catch (e: any) {
      // Headless Chrome downloads PDFs instead of rendering them.
      if (!/Download is starting|net::ERR_ABORTED/.test(String(e?.message))) throw e;
      isPdf = true;
    }
    if (isPdf) {
      const r = await this.context!.request.get(url, { timeout: 30000 });
      const type = r.headers()['content-type'] ?? '';
      if (!/pdf/i.test(type)) throw new Error(`${url} started a download of type ${type || 'unknown'}; only PDFs can be read.`);
      const pdf = await getDocumentProxy(new Uint8Array(await r.body()));
      const { text } = await extractText(pdf, { mergePages: false });
      const doc: TextDocument = { url, kind: 'pdf', pages: (text as string[]).map((t) => t.replace(/[ \t]+/g, ' ')) };
      this.docs.set(page, doc);
      return { page, pdf: doc };
    }
    await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {});
    await this.settle(page);
    return { page };
  }

  // ---- actions --------------------------------------------------------------

  async handle(id: string): Promise<ElementHandle<Element>> {
    const p = await this.page();
    let target: Page | Frame = p;
    const m = /^f(\d+)e\d+$/.exec(id);
    if (m) {
      const frame = p.frames().find((f) => this.frameIds.get(f) === Number(m[1]) && !f.isDetached());
      if (!frame) throw new Error(`The iframe holding ${id} is gone. Call snapshot to get fresh ids.`);
      target = frame;
    }
    const h = await target.evaluateHandle(resolveId, id);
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

  // ---- saved sessions -----------------------------------------------------------

  async storageState() {
    await this.page();
    return this.context!.storageState();
  }

  /** Add saved cookies, and restore saved localStorage on each origin's next load. */
  async loadStorageState(state: { cookies: any[]; origins: { origin: string; localStorage: { name: string; value: string }[] }[] }): Promise<number> {
    await this.page();
    if (state.cookies?.length) await this.context!.addCookies(state.cookies);
    if (state.origins?.length) {
      await this.context!.addInitScript((origins: { origin: string; localStorage: { name: string; value: string }[] }[]) => {
        const o = origins.find((x) => x.origin === location.origin);
        if (!o) return;
        try { for (const { name, value } of o.localStorage) if (localStorage.getItem(name) === null) localStorage.setItem(name, value); } catch { /* storage blocked */ }
      }, state.origins);
    }
    return state.cookies?.length ?? 0;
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
