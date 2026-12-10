# leanbrowse

**A browser for AI agents that spends tokens like they cost money.**

leanbrowse is an [MCP](https://modelcontextprotocol.io) server that gives an
agent a real Chrome browser, but shows it pages in a compact form built for
models instead of humans. It sends a short list of the controls on the page,
sends only what changed after each action, and returns page text as clean
Markdown on request. Each call can be given a token budget, and the browser
decides what to keep within it.

On the pages we tested, each task used **54–100% fewer tokens** than with
Playwright MCP or Chrome DevTools MCP, and about 90% fewer overall even
without the largest page ([benchmark](#benchmark)).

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

Once it's published to npm, `npx leanbrowse` will be all you need. Until then:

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

`npm run bench` runs leanbrowse, [Playwright MCP](https://github.com/microsoft/playwright-mcp)
(`@playwright/mcp` 0.0.86) and [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp)
(`chrome-devtools-mcp` 1.16.0) as real MCP servers over stdio. It drives them
all through the same tasks and counts the tokens in everything each one
returns (o200k_base tokenizer). Exact counts differ by model, but the ratios
hold. [TESTING.md](TESTING.md) explains how to rerun it, add your own sites
and browsers, and check the results with a real agent.

Results from 2026-12-10 (full table in [bench/RESULTS.md](bench/RESULTS.md)):

| Site | Task | leanbrowse | Playwright MCP | Chrome DevTools MCP |
|---|---|---:|---:|---:|
| PyPI package page | open page | 1,076 | 8,058 | 7,079 |
| PyPI package page | click a tab + see result | 433 | 31,873 | 20,174 |
| GitHub repo page | open page | 900 | 19,777 | 18,147 |
| GitHub repo page | open + read text | 2,833 | 19,777 | 18,147 |
| GitHub repo page | click + see result | 479 | 13,745 | 8,475 |
| Node.js API docs | open page | 975 | 295,731 | 264,269 |
| Local shop fixture | click "Add to cart" + see result | 22 | 2,251 | 2,030 |
| Local shop fixture | search + see result | 56 | 250 | 122 |
| **All 17 tasks** | | **16,592** | **1,321,057** | **1,169,417** |
| **Without Node.js docs** (13 tasks) | | **11,615** | **138,245** (−92%) | **112,415** (−90%) |

Tool definitions, which are sent with every model request, are 2,147 tokens for
leanbrowse, 4,572 for Playwright MCP and 7,849 for Chrome DevTools MCP.

**How to read these numbers:**

- Playwright MCP and Chrome DevTools MCP often answer an action with only a
  confirmation or a link to a snapshot file. An agent then has to call their
  snapshot tool to see the page, so the benchmark counts that call too.
- leanbrowse's views are capped by a budget (1,500 tokens by default). On a
  big page the agent may need a follow-up call (`snapshot` with a `filter`, or
  `read` with a `section`) to find something that didn't fit. The benchmark
  counts those calls when it needs them, but a real agent may need more of them
  than a scripted run. The agent run in [TESTING.md](TESTING.md#3-agent-run-the-real-test)
  measures this.
- "open + read text" for leanbrowse counts the first `read` page (up to 2,000
  tokens). The other browsers' snapshots contain all of the page text.
- The published run covers the sites our build environment could reach.
  Wikipedia, Hacker News and MDN are in `bench/sites.ts` and run on your machine.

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
bench/            Token benchmark: browser adapters, sites, results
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
- [ ] More browsers in the benchmark (Browser Use, Stagehand, Steel)
- [ ] Agent-level benchmark: task success rate and total tokens per task

## Testing

```sh
npm test               # end-to-end tests against local fixture pages
npm run bench          # token benchmark vs Playwright MCP and Chrome DevTools MCP
npm run bench:offline  # the same, on the local fixture only (no network)
```

[TESTING.md](TESTING.md) covers all three levels of testing: automated tests,
the token benchmark, and a side-by-side run with a real agent.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Any change to what the browser sends to
the model should come with before-and-after benchmark numbers.

## Contributors

- **Pratik** ([@pratikdesai74](https://github.com/pratikdesai74)): creator and maintainer
- **Claude** (Anthropic's AI model, via [Claude Code](https://claude.com/claude-code)): co-author

## License

[MIT](LICENSE)
