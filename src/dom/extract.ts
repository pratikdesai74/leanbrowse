/**
 * In-page content extractor. Serialized into the page by `page.evaluate`, so it
 * must be self-contained.
 *
 * Picks the main content root, then builds a pruned clone that drops hidden
 * nodes and boilerplate (navigation, headers, footers, cookie banners, ads,
 * scripts, styles, SVG). Returns HTML that the Node side turns into Markdown.
 */
export interface ExtractArgs {
  scope?: string; // CSS selector or landmark name ("main", "nav", "footer", "dialog", ...)
  keepBoilerplate?: boolean;
}

export interface ExtractResult {
  html: string;
  root: string;
}

export function extractContent(args: ExtractArgs): ExtractResult {
  const LANDMARKS: Record<string, string> = {
    main: 'main,[role=main]',
    nav: 'nav,[role=navigation]',
    header: 'header,[role=banner]',
    footer: 'footer,[role=contentinfo]',
    aside: 'aside,[role=complementary]',
    dialog: 'dialog[open],[role=dialog],[role=alertdialog]',
    form: 'form',
    article: 'article',
  };

  let root: Element | null = null;
  let rootDesc = '';
  if (args.scope) {
    const sel = LANDMARKS[args.scope.toLowerCase()] ?? args.scope;
    try { root = document.querySelector(sel); } catch { root = null; }
    rootDesc = args.scope;
  }
  if (!root) {
    const candidates = ['main', '[role=main]', 'article', '#content', '#main', '.content', '#main-content'];
    for (const c of candidates) {
      const el = document.querySelector(c);
      if (el && (el as HTMLElement).innerText && (el as HTMLElement).innerText.trim().length > 200) { root = el; rootDesc = c; break; }
    }
    if (!root) { root = document.body; rootDesc = 'body'; }
  }

  const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IFRAME', 'TEMPLATE', 'CANVAS', 'OBJECT', 'EMBED', 'LINK', 'META', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL']);
  const BOILER_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE']);
  const BOILER_ROLES = /^(navigation|banner|contentinfo|complementary|search)$/;
  const JUNK = /(^|[\s_-])(cookie|consent|gdpr|advert|ads?|ad-slot|sponsor|promo|newsletter|subscribe|popup|social|share|sharing|breadcrumbs?|skip-link|sr-only|visually-hidden|related-posts|comments?)($|[\s_-])/i;

  const hidden = (el: Element): boolean => {
    const anyEl = el as any;
    if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return true;
    if (typeof anyEl.checkVisibility === 'function') return !anyEl.checkVisibility({ checkVisibilityCSS: true });
    const cs = getComputedStyle(el);
    return cs.display === 'none' || cs.visibility === 'hidden';
  };

  const isBoilerplate = (el: Element): boolean => {
    if (args.keepBoilerplate) return false;
    if (el === root) return false;
    if (BOILER_TAGS.has(el.tagName)) {
      // <header>/<footer> inside an article are usually content (bylines, notes).
      if ((el.tagName === 'HEADER' || el.tagName === 'FOOTER') && el.parentElement?.closest('article')) return false;
      return true;
    }
    const role = el.getAttribute('role');
    if (role && BOILER_ROLES.test(role)) return true;
    const idc = `${el.id} ${typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : ''}`;
    if (idc.trim() && JUNK.test(idc)) return true;
    return false;
  };

  const cloneClean = (node: Node): Node | null => {
    if (node.nodeType === Node.TEXT_NODE) return node.cloneNode();
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const el = node as Element;
    if (DROP_TAGS.has(el.tagName.toUpperCase())) return null;
    if (hidden(el) || isBoilerplate(el)) return null;
    const copy = el.cloneNode(false) as Element;
    // Strip attributes except the few that carry meaning for Markdown.
    for (const a of Array.from(copy.attributes)) {
      if (!['href', 'alt', 'colspan', 'rowspan'].includes(a.name)) copy.removeAttribute(a.name);
    }
    if (el.tagName === 'A') copy.setAttribute('href', (el as HTMLAnchorElement).href);
    // Web components: render the shadow tree, with each <slot> replaced by the
    // light-DOM nodes assigned to it (what the user actually sees).
    const sr = (el as any).shadowRoot as ShadowRoot | null;
    const kids: Node[] = [];
    const pushKids = (nodes: NodeListOf<ChildNode> | Node[]) => {
      for (const n of Array.from(nodes)) {
        if (n.nodeType === Node.ELEMENT_NODE && (n as Element).tagName === 'SLOT') {
          const assigned = (n as HTMLSlotElement).assignedNodes({ flatten: true });
          pushKids(assigned.length ? assigned : Array.from(n.childNodes));
        } else kids.push(n);
      }
    };
    pushKids(sr ? sr.childNodes : el.childNodes);
    for (const child of kids) {
      const c = cloneClean(child);
      if (c) copy.appendChild(c);
    }
    return copy;
  };

  const parts: string[] = [];
  const dlg = document.querySelector('dialog[open],[role=dialog][aria-modal=true]');
  // An open modal dialog is what the user is looking at: put it first.
  if (dlg && !args.scope && !root!.contains(dlg)) {
    const d = cloneClean(dlg) as Element | null;
    if (d) parts.push(`<h2>[dialog]</h2>${d.innerHTML}<hr>`);
  }
  const cleaned = cloneClean(root!) as Element | null;
  if (cleaned) parts.push(cleaned.innerHTML);
  return { html: parts.join('\n'), root: rootDesc };
}
