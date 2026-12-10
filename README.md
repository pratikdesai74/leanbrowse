# leanbrowse

**A browser for AI agents that spends tokens like they cost money.**

leanbrowse is an [MCP](https://modelcontextprotocol.io) server that gives an
agent a real Chrome browser, but shows it pages in a compact form built for
models instead of humans. It sends a short list of the controls on the page,
sends only what changed after each action, and returns page text as clean
Markdown on request. Each call can be given a token budget, and the browser
decides what to keep within it.

On the pages we tested, each task cost **67–100% fewer tokens** than with
Playwright MCP, and 91–99% fewer in total ([benchmark](#benchmark)).

> Status: early MVP (v0.1). The project name is a working title.

## Why

Most browser tools for agents send either screenshots or a full
accessibility tree after every step. A documentation page can be 300,000
tokens as a tree; a product page is 8,000–30,000. An agent that clicks ten
times pays for the whole page ten times.

leanbrowse is built around five ideas:

| Idea | What it means |
|---|---|
| **Compact view** | One line per control: `e12 button "Add to cart"`, grouped by page region and section heading. No wrapper divs, no URLs, no layout. |
| **Stable ids** | `e12` stays `e12` while the page lives, even when a framework re-renders the node. Ids are matched by role, name, region and section, so after a re-sort the "Details" link of product A keeps A's id. |
| **Diffs after actions** | `click`, `type`, `fill_form` and other actions return only what changed: `~ e12 link "Cart (1)"`, `+ e40 button "Checkout"`, `> Item added to cart`. A full view is sent only after a navigation or when most of the page changed. |
| **Read on request** | `read` returns the main content as Markdown, without navigation, footers, ads or cookie banners. Long pages are paged, with an outline, and you can jump to a `section` or `query` for matching paragraphs. |
| **Token budgets** | Every tool takes `max_tokens`. Views keep what matters most first (open dialogs, what's on screen, the main content and form fields) and say what they left out: `… not shown: 12 in [nav "Footer"]`. |

## Example

```text
> navigate("shop.example/trail-shoes")
# Acme Outfitters — Trail Shoes
https://shop.example/trail-shoes · 50 controls · 2 screens
[nav "Primary"]
e2 link "Men"
e3 link "Women"
[search]
e10 searchbox "Search products"
e11 button "Search"
[main] § Filters
e13 checkbox "Waterproof" [unchecked]
e14 combobox "Size" ="Any" {Any|8|9|10|11}
§ Ridge 3
e16 link "Details"
e17 button "Add Ridge 3 to cart"
...
[dialog "Cookie consent"]
e49 button "Accept all"
e50 button "Reject"

> click("e49")
- removed 2: e49,e50
text removed: 1 blocks

> click("e17")
~ e12 link "Cart (1)"
new text (1):
  > Ridge 3 added to cart

> read(section="Waterproofing")
### Waterproofing

Waterproof membranes keep out puddles but trap heat. In warm climates, choose mesh that drains fast.

| Model | Drop | Weight |
| Ridge 3 | 6 mm | 290 g |
```

## Install

Requires Node.js 20+ and Google Chrome (or any Chromium; see options).

```sh
git clone https://github.com/pratikdesai74/leanbrowse && cd leanbrowse
npm install && npm run build
```

### Use with Claude Code

```sh
claude mcp add leanbrowse -- node /path/to/leanbrowse/dist/src/index.js
```

### Use with Claude Desktop, Cursor and other MCP clients

```json
{
  "mcpServers": {
    "leanbrowse": {
      "command": "node",
      "args": ["/path/to/leanbrowse/dist/src/index.js"]
    }
  }
}
```

### Options

| Flag | Default | |
|---|---|---|
| `--headed` | headless | Show the browser window. |
| `--channel <name>` | `chrome` | Browser channel; `chromium` for Playwright's bundled Chromium. |
| `--executable-path <path>` | | Use a specific browser binary (or set `LEANBROWSE_EXECUTABLE_PATH`). |
| `--user-data-dir <dir>` | in-memory | Persistent profile, so cookies and logins survive restarts. |
| `--viewport <WxH>` | `1280x800` | Viewport size. |
| `--proxy <url>` | | Proxy server for the browser. |
| `--view-budget <n>` | `1500` | Default `max_tokens` for full views. |
| `--action-budget <n>` | `600` | Default `max_tokens` for action results. |
| `--read-budget <n>` | `2000` | Default `max_tokens` for `read`. |

## Tools

| Tool | Returns |
|---|---|
| `navigate(url)` | Compact view of the new page. |
| `snapshot(scope?, filter?)` | Compact view. `scope` narrows it to a region or heading (`"footer"`, `"Pricing"`); `filter` keeps only controls whose name contains the given words. |
| `read(section?, query?, page?, scope?, links?, full?)` | Page text as Markdown. Link URLs are left out unless `links=true`. |
| `click(id)`, `hover(id)` | What changed. |
| `type(id, text, submit?)` | What changed. |
| `select(id, values)` | What changed. |
| `fill_form(fields, submit_id?)` | Fills several fields (text, selects, checkboxes) in one call. What changed. |
| `press(key, id?)`, `scroll(direction?, id?)`, `back()` | What changed. |
| `tabs(action, index?, url?)` | List, open, switch or close tabs. Tabs opened by the page are followed automatically. |
| `screenshot(id?, width?)` | Small JPEG. Only for visual questions. |
| `stats()` | Tokens used so far, per tool. |

Every tool accepts `max_tokens`.

## Benchmark

`npm run bench` runs both leanbrowse and [Playwright MCP](https://github.com/microsoft/playwright-mcp)
(`@playwright/mcp` 0.0.86) as real MCP servers over stdio, drives them through
the same tasks, and counts the tokens in everything each tool returns
(o200k_base tokenizer). Exact counts differ by model, but the ratios hold.

Results from 2026-12-08 (full table in [bench/RESULTS.md](bench/RESULTS.md)):

| Site | Task | leanbrowse | Playwright MCP | Saved |
|---|---|---:|---:|---:|
| PyPI package page | open page | 1,074 | 8,050 | 87% |
| PyPI package page | click a tab + see result | 433 | 31,856 | 99% |
| GitHub repo page | open page | 900 | 19,630 | 95% |
| GitHub repo page | open + read text | 2,826 | 19,630 | 86% |
| GitHub repo page | click + see result | 506 | 13,900 | 96% |
| Node.js API docs | open page | 975 | 295,731 | 100% |
| Local shop fixture | click "Add to cart" + see result | 22 | 2,251 | 99% |
| **All 17 tasks** | | **16,692** | **1,320,445** | **99%** |

Without the Node.js docs page (one very large page), the total is 11,715 vs
137,633 tokens, **91% saved**. Tool definitions, which are sent with every
model request, are 2,147 tokens for leanbrowse and 4,572 for Playwright MCP.

**How to read these numbers:**

- Recent Playwright MCP versions save the snapshot to a file after
  `browser_navigate` and `browser_click`, and return a link to it. To see the
  page, an agent calls `browser_snapshot`, so the benchmark counts that call too.
- leanbrowse's views are capped by a budget (1,500 tokens by default). On a
  big page the agent may need a follow-up call (`snapshot` with a `filter`, or
  `read` with a `section`) to find something that didn't fit. The benchmark
  counts those calls when it needs them ("incl. 88 to find the target"), but a
  real agent may need more of them than a scripted run.
- "open + read text" for leanbrowse counts the first `read` page (up to 2,000
  tokens). Playwright MCP's snapshot contains all of the page text.
- The benchmark covers only the sites reachable from our build environment.
  Wikipedia, Hacker News and MDN are in `bench/sites.ts` and run when you can
  reach them. Add your own sites there.

## How it works

```
src/
  index.ts        CLI entry: parses flags, starts the MCP server on stdio
  server.ts       MCP tools; wraps every call with error handling and token stats
  session.ts      Browser, tabs, dialogs, actions and waiting for the page to settle
  view.ts         Compact view rendering, priority-based budget fitting, diffs
  markdown.ts     HTML → Markdown, sections, search, pagination, outline
  tokens.ts       Token counting (o200k_base)
  dom/collect.ts  Runs in the page: finds controls, names, states, regions, stable ids
  dom/extract.ts  Runs in the page: picks main content, strips boilerplate
test/             Smoke test (MCP client against local fixture pages)
bench/            Token benchmark against Playwright MCP
```

- **Finding controls.** One DOM pass collects links, buttons, form fields,
  ARIA widgets and clickable elements that are actually visible. Each gets a
  role, an accessible name (aria-label, label, placeholder, text, alt), its
  state (checked, expanded, disabled, value), its landmark (`header`, `nav`,
  `main`, `dialog`, ...) and the nearest heading above it.
- **Stable ids.** Ids live in a `WeakMap` in the page. If a node is replaced,
  the new node takes the old id when its fingerprint matches.
- **Settling.** After an action, the server waits for any navigation, then for
  the DOM to be quiet for 250 ms (up to 2 s), before it takes the diff.
- **Budgets.** Controls are ranked by priority (dialog > on screen > main
  content > form fields > far down the page > nav and footer), picked greedily
  and printed in page order. The result is checked with the real tokenizer and
  shrunk if needed.

## Roadmap

Planned, in rough order:

- [ ] iframes and shadow DOM
- [ ] Site memory: cache page structure and "recipes" so repeat visits cost almost nothing
- [ ] Secrets vault: fill passwords without the model ever seeing them
- [ ] Confirmation hooks for purchases, sends and deletes
- [ ] Prompt-injection hardening: mark page text as untrusted
- [ ] Replayable traces with per-step token counts
- [ ] Plain HTTP API alongside MCP, and parallel sessions
- [ ] Python client
- [ ] Publish to npm

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Any change to what the browser sends to
the model should come with before-and-after benchmark numbers.

## License

[MIT](LICENSE)
