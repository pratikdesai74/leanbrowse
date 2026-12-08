/**
 * Benchmark scenarios. Each site runs three short tasks with both browsers:
 *  - open:  open the page (what an agent sees first)
 *  - read:  open the page and get its main text
 *  - click: open the page and click a link/button, then see the result
 *  - type:  open the page and type into a search box (when the site has one)
 *
 * `click` and `search` are regexes matched against an element's accessible
 * name in each browser's own output.
 *
 * PyPI's search is left out on purpose: it serves a CAPTCHA to headless
 * browsers, which would measure the CAPTCHA page rather than either tool.
 */
export interface Site {
  name: string;
  url: string;
  click: RegExp;
  /** Words leanbrowse's snapshot filter uses when the target is not in the first view. */
  find?: string;
  search?: RegExp;
  searchText?: string;
}

export const SITES: Site[] = [
  { name: 'PyPI package page', url: 'https://pypi.org/project/requests/', click: /^Release history/ },
  { name: 'GitHub repo page', url: 'https://github.com/microsoft/playwright', click: /^Issues/, },
  { name: 'Node.js API docs', url: 'https://nodejs.org/api/fs.html', click: /^fs\.readFile\(path\[, options\], callback\)/, find: 'fs.readFile callback' },
  { name: 'Wikipedia article', url: 'https://en.wikipedia.org/wiki/Web_browser', click: /^History$/, search: /^Search Wikipedia/i, searchText: 'Mosaic' },
  { name: 'Hacker News', url: 'https://news.ycombinator.com/', click: /^new$/ },
  { name: 'MDN reference', url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/a', click: /^Attributes$/ },
];
