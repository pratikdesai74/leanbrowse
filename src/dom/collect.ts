/**
 * In-page collector. This function is serialized and run inside the page by
 * `page.evaluate`, so it must be fully self-contained: no imports, no helpers
 * from outside its own body.
 *
 * It walks the DOM once and returns:
 *  - every visible interactive element, with a stable id, role, accessible
 *    name, state, the landmark it lives in and the nearest section heading;
 *  - visible text blocks (used to report new text in diffs).
 *
 * Stable ids: elements are remembered in a WeakMap on `window.__lb`. When a
 * framework re-renders and replaces a node, the new node inherits the old id
 * if it has the same fingerprint (role + name + landmark + ordinal) and the old
 * node is gone. Ids therefore survive most re-renders within one document.
 */

export interface RawElement {
  id: string;
  role: string;
  name: string;
  value?: string;
  states?: string[];
  options?: string[];
  landmark: string;
  section: string;
  inViewport: boolean;
  /** Vertical position in screens from the top of the page (0 = first screen). */
  screen: number;
  href?: string;
}

export interface RawSnapshot {
  docId: string;
  url: string;
  title: string;
  elements: RawElement[];
  texts: string[];
  /** True when the element cap was hit and the page has more controls. */
  capped: boolean;
  /** Fingerprint → id map and next id counter (main frame only), used to keep ids across visits. */
  fps?: [string, string][];
  next?: number;
  scrollY: number;
  pageHeight: number;
  viewportHeight: number;
}

export function collectSnapshot(args?: { prefix?: string; seed?: { fps: [string, string][]; next: number }; withFps?: boolean }): RawSnapshot {
  const prefix = args?.prefix ?? '';
  const w = window as any;
  if (!w.__lb) {
    // A seed from an earlier visit to the same URL lets controls keep their old ids.
    w.__lb = {
      docId: Math.random().toString(36).slice(2, 10),
      next: args?.seed?.next ?? 1,
      ids: new WeakMap<Element, string>(),
      byId: new Map<string, WeakRef<Element>>(),
      byFp: new Map<string, string>(args?.seed?.fps ?? []),
    };
  }
  const lb = w.__lb;

  const INTERACTIVE = [
    'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
    '[role=button]', '[role=link]', '[role=checkbox]', '[role=radio]', '[role=tab]',
    '[role=menuitem]', '[role=menuitemcheckbox]', '[role=menuitemradio]', '[role=option]',
    '[role=switch]', '[role=combobox]', '[role=textbox]', '[role=searchbox]', '[role=slider]',
    '[role=treeitem]', '[contenteditable=""]', '[contenteditable=true]',
    '[tabindex]:not([tabindex="-1"])', '[onclick]',
  ].join(',');
  const HEADING = 'h1,h2,h3,h4,h5,h6,[role=heading]';
  const STRONG = INTERACTIVE.replace(',[tabindex]:not([tabindex="-1"])', '');

  const clean = (s: string | null | undefined, max = 80): string => {
    if (!s) return '';
    const t = s.replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  };

  /** Element.closest that continues past shadow-root boundaries to the host. */
  const closestDeep = (start: Element, sel: string): Element | null => {
    let el: Element | null = start;
    while (el) {
      const c = el.closest(sel);
      if (c) return c;
      const root = el.getRootNode();
      el = root instanceof ShadowRoot ? root.host : null;
    }
    return null;
  };

  const isVisible = (el: Element): boolean => {
    const anyEl = el as any;
    if (typeof anyEl.checkVisibility === 'function') {
      if (!anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) {
      // Allow visually-hidden native checkboxes/radios that are styled via a label.
      const tag = el.tagName;
      if (!(tag === 'INPUT' && /checkbox|radio/.test((el as HTMLInputElement).type))) return false;
    }
    if (closestDeep(el, '[aria-hidden=true],[inert]')) return false;
    return true;
  };

  const implicitRole = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(' ')[0];
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return (el as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = ((el as HTMLInputElement).type || 'text').toLowerCase();
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'range') return 'slider';
      if (t === 'search') return 'searchbox';
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'file') return 'file';
      return 'textbox';
    }
    if ((el as HTMLElement).isContentEditable) return 'textbox';
    return 'clickable';
  };

  const textOf = (el: Element): string => clean((el as HTMLElement).innerText ?? el.textContent);

  /**
   * Visible text of a control, with a space between child elements, so
   * <span>Issues</span><span>25</span> reads "Issues 25" and not "Issues25".
   */
  const nameText = (el: Element): string => {
    const parts: string[] = [];
    let budget = 400;
    const walk = (n: Node) => {
      for (const c of Array.from(n.childNodes)) {
        if (budget <= 0) return;
        if (c.nodeType === Node.TEXT_NODE) {
          const t = c.textContent ?? '';
          if (t.trim()) { parts.push(t); budget -= t.length; }
        } else if (c.nodeType === Node.ELEMENT_NODE) {
          const e = c as Element;
          if (/^(SCRIPT|STYLE|SVG|TEMPLATE|NOSCRIPT)$/i.test(e.tagName)) continue;
          const ce = e as any;
          if (typeof ce.checkVisibility === 'function' && !ce.checkVisibility({ checkVisibilityCSS: true })) continue;
          walk(e);
        }
      }
    };
    walk(el);
    return clean(parts.join(' '));
  };

  const accName = (el: Element): string => {
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const t = labelledby.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean)
        .map((n) => textOf(n as Element)).join(' ');
      if (t.trim()) return clean(t);
    }
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return clean(aria);
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      const labels = (el as HTMLInputElement).labels;
      if (labels && labels.length) {
        // A wrapping <label> also contains the control (and a <select>'s options): drop those.
        const t = Array.from(labels).map((l) => {
          const c = l.cloneNode(true) as Element;
          c.querySelectorAll('select,input,textarea,option,datalist').forEach((n) => n.remove());
          return clean(c.textContent);
        }).join(' ');
        if (t.trim()) return clean(t);
      }
      const input = el as HTMLInputElement;
      if (tag === 'INPUT' && ['button', 'submit', 'reset'].includes(input.type)) {
        return clean(input.value || input.type);
      }
      if (tag === 'INPUT' && input.type === 'image') return clean(input.alt || 'image');
      const ph = el.getAttribute('placeholder');
      if (ph) return clean(ph);
    }
    const inner = nameText(el);
    if (inner) return inner;
    const img = el.querySelector('img[alt],svg[aria-label],[role=img][aria-label]');
    if (img) {
      const alt = img.getAttribute('alt') || img.getAttribute('aria-label');
      if (alt) return clean(alt);
    }
    const title = el.getAttribute('title') || el.querySelector('[title]')?.getAttribute('title');
    if (title) return clean(title);
    const name = el.getAttribute('name');
    if (name) return clean(name);
    return '';
  };

  const landmarkOf = (el: Element): string => {
    const lm = closestDeep(el, 
      'dialog,[role=dialog],[role=alertdialog],nav,[role=navigation],header,[role=banner],footer,' +
      '[role=contentinfo],aside,[role=complementary],[role=search],main,[role=main],form,[role=form]',
    );
    if (!lm) return '';
    const tag = lm.tagName.toLowerCase();
    const role = lm.getAttribute('role');
    let kind = role || tag;
    if (kind === 'navigation') kind = 'nav';
    if (kind === 'banner') kind = 'header';
    if (kind === 'contentinfo') kind = 'footer';
    if (kind === 'complementary') kind = 'aside';
    if (kind === 'alertdialog') kind = 'dialog';
    // header/footer inside an article are not page landmarks.
    if ((kind === 'header' || kind === 'footer') && tag !== 'body' && lm.closest('article,section,main') && !role) {
      const parent = lm.parentElement ? landmarkOf(lm.parentElement) : '';
      return parent;
    }
    const label = clean(lm.getAttribute('aria-label'), 30);
    return label ? `${kind} "${label}"` : kind;
  };

  const statesOf = (el: Element, role: string): string[] => {
    const s: string[] = [];
    const h = el as HTMLInputElement;
    if ((h.disabled ?? false) || el.getAttribute('aria-disabled') === 'true') s.push('disabled');
    if (role === 'checkbox' || role === 'radio' || role === 'switch' || role === 'menuitemcheckbox') {
      const checked = el.tagName === 'INPUT' ? h.checked : el.getAttribute('aria-checked') === 'true';
      s.push(checked ? 'checked' : 'unchecked');
    }
    const exp = el.getAttribute('aria-expanded');
    if (exp) s.push(exp === 'true' ? 'expanded' : 'collapsed');
    if (el.tagName === 'DETAILS' || (el.tagName === 'SUMMARY' && el.parentElement?.tagName === 'DETAILS')) {
      const d = el.tagName === 'DETAILS' ? el : el.parentElement;
      s.push((d as HTMLDetailsElement).open ? 'expanded' : 'collapsed');
    }
    if (el.getAttribute('aria-selected') === 'true') s.push('selected');
    if (el.getAttribute('aria-current') && el.getAttribute('aria-current') !== 'false') s.push('current');
    if (h.required || el.getAttribute('aria-required') === 'true') s.push('required');
    if (el.getAttribute('aria-invalid') === 'true') s.push('invalid');
    if (h.readOnly) s.push('readonly');
    return s;
  };

  /**
   * querySelectorAll that also looks inside open shadow roots, in document order.
   * Falls back to the fast native call when the page has no shadow roots.
   */
  const deepQueryAll = (selector: string): Element[] => {
    const hasShadow = Array.from(document.querySelectorAll('*')).some((e) => (e as any).shadowRoot);
    if (!hasShadow) return Array.from(document.querySelectorAll(selector));
    const out: Element[] = [];
    const walk = (root: Document | ShadowRoot) => {
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let n = tw.nextNode() as Element | null;
      while (n) {
        if (n.matches(selector)) out.push(n);
        const sr = (n as any).shadowRoot as ShadowRoot | null;
        if (sr) walk(sr);
        n = tw.nextNode() as Element | null;
      }
    };
    walk(document);
    return out;
  };

  const vh = window.innerHeight;
  const elements: RawElement[] = [];
  let capped = false;
  const seenFp = new Map<string, number>();
  let section = '';
  let sectionLandmark = '';
  const nodes = deepQueryAll(`${HEADING},${INTERACTIVE}`);
  for (const el of nodes) {
    if (el.matches(HEADING)) {
      if (isVisible(el)) { section = clean(textOf(el).replace(/\s*[#¶§🔗]\s*$/u, ''), 50); sectionLandmark = landmarkOf(el); }
      continue;
    }
    if (!isVisible(el)) continue;
    // Skip an element nested in another interactive element (e.g. a span[tabindex]
    // inside a link), unless it is a form control.
    const parentInteractive = el.parentElement?.closest(INTERACTIVE);
    if (parentInteractive && !/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName) && isVisible(parentInteractive)) continue;

    // Elements that are only focusable (tabindex) are usually scroll containers or code
    // blocks; keep them only if they look clickable.
    if (!el.matches(STRONG) && el.hasAttribute('tabindex') && !el.hasAttribute('onclick')
        && getComputedStyle(el).cursor !== 'pointer') continue;
    const role = implicitRole(el);
    const name = accName(el);
    if (role === 'clickable' && !name) continue; // invisible-purpose wrappers
    const landmark = landmarkOf(el);

    // A heading only labels controls in the same region (a <main> heading does not label the footer).
    const sec = sectionLandmark === landmark ? section : '';

    // Stable id assignment. The section is part of the fingerprint so that, after a
    // re-sort, the "Details" link of product A keeps A's id rather than taking over
    // whichever "Details" link now sits in the same position.
    const base = `${role}|${name}|${landmark}|${sec}`;
    const ord = (seenFp.get(base) ?? 0) + 1;
    seenFp.set(base, ord);
    const fp = `${base}|${ord}`;
    let id: string | undefined = lb.ids.get(el);
    if (!id) {
      const prev = lb.byFp.get(fp);
      const prevEl = prev ? lb.byId.get(prev)?.deref() : undefined;
      if (prev && (!prevEl || !prevEl.isConnected)) id = prev;
      else id = `${prefix}e${lb.next++}`;
      lb.ids.set(el, id);
    }
    lb.byId.set(id, new WeakRef(el));
    lb.byFp.set(fp, id);

    const item: RawElement = { id: id!, role, name, landmark, section: sec, inViewport: false, screen: 0 };
    const r = el.getBoundingClientRect();
    item.inViewport = r.bottom > 0 && r.top < vh;
    item.screen = Math.round(((r.top + window.scrollY) / vh) * 10) / 10;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const inp = el as HTMLInputElement;
      if (!['checkbox', 'radio', 'button', 'submit', 'reset', 'image'].includes(inp.type)) {
        const v = inp.type === 'password' ? (inp.value ? '••••' : '') : inp.value;
        if (v) item.value = clean(v, 60);
      }
    } else if (tag === 'SELECT') {
      const sel = el as HTMLSelectElement;
      const chosen = Array.from(sel.selectedOptions).map((o) => clean(o.label, 30));
      if (chosen.length) item.value = chosen.join(', ');
      item.options = Array.from(sel.options).map((o) => clean(o.label, 30));
    } else if ((el as HTMLElement).isContentEditable && role === 'textbox') {
      const v = textOf(el);
      if (v) item.value = clean(v, 60);
    }
    const st = statesOf(el, role);
    if (st.length) item.states = st;
    if (tag === 'A') item.href = (el as HTMLAnchorElement).href;
    elements.push(item);
    if (elements.length >= 3000) { capped = true; break; }
  }

  // Visible text blocks, used for "what text appeared" in diffs.
  const texts: string[] = [];
  const seenText = new Set<string>();
  const blocks = deepQueryAll(
    'p,li,h1,h2,h3,h4,h5,h6,td,th,dd,dt,pre,blockquote,figcaption,label,[role=alert],[role=status],[aria-live]',
  );
  for (const b of blocks) {
    if (texts.length >= 1500) break;
    if (!isVisible(b)) continue;
    const t = clean(textOf(b), 200);
    if (t.length < 2 || seenText.has(t)) continue;
    seenText.add(t);
    texts.push(t);
  }

  return {
    ...(args?.withFps ? { fps: Array.from(lb.byFp.entries()) as [string, string][], next: lb.next } : {}),
    docId: lb.docId,
    url: location.href,
    title: document.title,
    elements,
    texts,
    capped,
    scrollY: Math.round(window.scrollY),
    pageHeight: Math.round(document.documentElement.scrollHeight),
    viewportHeight: vh,
  };
}

/** Runs in the page: resolves a stable id back to its element. */
export function resolveId(id: string): Element | null {
  const lb = (window as any).__lb;
  if (!lb) return null;
  const el = lb.byId.get(id)?.deref();
  return el && el.isConnected ? el : null;
}

/** Runs in the page: resolves when the DOM has been quiet for `quietMs`, or after `maxMs`. */
export function waitForDomQuiet(args: { quietMs: number; maxMs: number }): Promise<void> {
  return new Promise((resolve) => {
    let timer: any;
    const done = () => { obs.disconnect(); clearTimeout(timer); clearTimeout(cap); resolve(); };
    const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, args.quietMs); });
    obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    timer = setTimeout(done, args.quietMs);
    const cap = setTimeout(done, args.maxMs);
  });
}
