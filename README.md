# leanbrowse

**A browser for AI agents that spends tokens like they cost money.**

leanbrowse is an [MCP](https://modelcontextprotocol.io) server (and HTTP API)
that gives an agent a real Chrome browser, but shows it pages in a compact form
built for models instead of humans. It sends a short list of the controls on
the page, sends only what changed after each action, and returns page text as
clean Markdown on request. Each call can be given a token budget, and the
browser decides what to keep within it.

It also covers the rest of what an agent needs to work on the real web:
iframes, shadow DOM, PDFs, uploads and downloads, a vault for passwords the
model never sees, confirmation before payments and deletes, prompt-injection
warnings, notes that it keeps per site, saved logins, token traces, and
parallel sessions over HTTP.

On the pages we tested, leanbrowse used **92% fewer tokens than Playwright MCP,
91% fewer than Chrome DevTools MCP, 83% fewer than agent-browser and 77% fewer
than Tappi**, leaving out one huge documentation page where the gap was even
bigger ([benchmark](#benchmark)).

```sh
claude mcp add leanbrowse -- npx -y leanbrowse
```

## Why

Most browser tools for agents send either screenshots or a full
accessibility tree after every step. A documentation page can be 300,000
tokens as a tree; a product page is 8,000–30,000. An agent that clicks ten
times pays for the whole page ten times.

leanbrowse is built around six ideas:

| Idea | What it means |
|---|---|
| **Compact view** | One line per control: `e12 button "Add to cart"`, grouped by page region and section heading. No wrapper divs, no URLs, no layout. |
| **Stable ids** | `e12` stays `e12` while the page lives, even when a framework re-renders the node. Ids are matched by role, name, region and section, so after a re-sort the "Details" link of product A keeps A's id. |
| **Diffs after actions** | `click`, `type`, `fill_form` and other actions return only what changed: `~ e12 link "Cart (1)"`, `+ e40 button "Checkout"`, `> Item added to cart`. A full view is sent only after a navigation or when most of the page changed. |
| **Read on request** | `read` returns the main content as Markdown, without navigation, footers, ads or cookie banners. Long pages are paged, with an outline, and you can jump to a `section` or `query` for matching paragraphs. |
| **Token budgets** | Every tool takes `max_tokens`. Views keep what matters most first (open dialogs, what's on screen, the main content and form fields) and say what they left out: `… not shown: 12 in [nav "Footer"]`. |
| **Cheap revisits** | Going back to a page seen earlier returns only what changed since, with the same ids, often in under 100 tokens. |

## Features

| Area | What you get |
|---|---|
| **Reading pages** | Compact control view, diffs, Markdown `read` with sections, search and paging. Same- and cross-origin **iframes** (ids like `f2e5`) and **shadow DOM** web components. **PDFs** open as text documents. |
| **Acting** | `click`, `type`, `select`, `fill_form` (many fields in one call), `press`, `hover`, `scroll`, `wait_for` (text appears or disappears), `upload` (file inputs and file pickers), tabs. New tabs and downloads are followed and reported. Native alerts are handled for you. |
| **Safety** | **Secrets vault:** the agent writes `{{secret:github_password}}`, leanbrowse fills the value, and every response is scrubbed, so the model never sees it. Secrets can be locked to domains. **Confirmation:** clicks that look like payments, sends or deletes need the user's OK, asked through MCP elicitation when the client supports it. **Prompt injection:** page text that tries to instruct the agent is flagged. **Domain allow and block lists.** |
| **Memory** | **Site notes:** the agent saves notes per site ("search is e5; results need a wait"), and they're shown next time it arrives, so repeat tasks skip the exploring. **Saved sessions:** keep logins by name. |
| **Observability** | `stats` per session; `--trace` writes one JSON line per call (tool, args, URL, tokens, time); `leanbrowse report trace.jsonl` summarizes it. |
| **Scale** | `--port` serves MCP over Streamable HTTP and a JSON API. Every session gets its own isolated browser context on one shared Chrome. API keys, idle timeouts and a session cap are built in. A Python client is included. |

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

### Use with Claude Code

```sh
claude mcp add leanbrowse -- npx -y leanbrowse
```

### Use with Claude Desktop, Cursor and other MCP clients

```json
{
  "mcpServers": {
    "leanbrowse": {
      "command": "npx",
      "args": ["-y", "leanbrowse"]
    }
  }
}
```

### From source

```sh
git clone https://github.com/pratikdesai74/leanbrowse && cd leanbrowse
npm install && npm run build
claude mcp add leanbrowse -- node "$(pwd)/dist/src/index.js"
```

### Passwords and other secrets

Put them in a JSON file (or `LEANBROWSE_SECRET_<NAME>` environment variables)
and start with `--secrets`:

```json
{ "github_password": { "value": "…", "domains": ["github.com"] } }
```

```sh
claude mcp add leanbrowse -- npx -y leanbrowse --secrets ~/.leanbrowse/secrets.json
```

The agent types `{{secret:github_password}}`. The value is filled in the browser,
removed from every response and trace, and refused on any other domain.

### HTTP mode and the Python client

```sh
npx leanbrowse --port 8931            # MCP at http://127.0.0.1:8931/mcp, JSON API at /api/sessions
```

```python
from leanbrowse_client import LeanBrowse        # clients/python/leanbrowse_client.py
with LeanBrowse("http://127.0.0.1:8931") as b:
    print(b.navigate(url="https://pypi.org/project/requests/"))
    print(b.read(section="Installation"), b.last_tokens)
```

```sh
curl -X POST localhost:8931/api/sessions                                   # → {"id": "…"}
curl -X POST localhost:8931/api/sessions/<id>/navigate -d '{"url":"pypi.org"}'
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
| `--secrets <file>` | | Secrets usable as `{{secret:name}}`. |
| `--confirm <mode>` | `risky` | `risky`: payments, sends and deletes need approval. `never`: no checks. |
| `--allow-domains <list>` | | Only these domains (comma-separated). |
| `--block-domains <list>` | | Never these domains. |
| `--data-dir <dir>` | `~/.leanbrowse` | Site notes and saved sessions. |
| `--no-memory` | | Don't keep or show site notes. |
| `--storage-state <file>` | | Start with saved cookies and local storage. |
| `--trace <file>` | | Append one JSON line per tool call. Add `--trace-output` to include outputs (redacted). |
| `--port <n>` | | HTTP mode. `--host`, `--api-key`, `--max-sessions`, `--idle-minutes` go with it. Any host other than localhost requires `--api-key`. |

## Tools

18 tools, 2,230 tokens of definitions in total (Playwright MCP: 4,572; Chrome DevTools MCP: 7,849).

| Tool | Returns |
|---|---|
| `navigate(url, fresh?)` | Compact view of the page, or only the changes if it was seen earlier. `url` can also be `back`, `forward` or `reload`. PDFs return a summary. |
| `snapshot(scope?, filter?)` | Compact view. `scope` narrows it to a region or heading (`"footer"`, `"Pricing"`); `filter` keeps only controls whose name contains the given words. |
| `read(section?, query?, page?, scope?, links?, full?)` | Page (or PDF) text as Markdown. Link URLs are left out unless `links=true`. |
| `click(id, confirm?)`, `hover(id)` | What changed. |
| `type(id, text, submit?)` | What changed. `text` may contain `{{secret:name}}`. |
| `select(id, values)` | What changed. |
| `fill_form(fields, submit_id?, confirm?)` | Fills several fields (text, selects, checkboxes, secrets) in one call. What changed. |
| `press(key, id?)`, `scroll(direction?, id?)` | What changed. |
| `wait_for(text?, gone?, seconds?)` | What changed once the text appears or disappears. |
| `upload(id, paths)` | What changed. Works with file inputs and buttons that open a file picker. |
| `tabs(action, index?, url?)` | List, open, switch or close tabs. |
| `screenshot(id?, width?)` | Small JPEG. Only for visual questions. |
| `secrets()` | Names of usable secrets (never values). |
| `notes(add?, forget?, site?, all?)` | Site notes: save, list or delete. |
| `session(action, name)` | Save or load cookies and local storage. |
| `stats()` | Tokens used so far, per tool. |

Every tool that returns a page accepts `max_tokens`.

## Benchmark

`npm run bench` runs leanbrowse and four other browsers for agents as real MCP
servers over stdio, drives them all through the same tasks, and counts the
tokens in everything each one returns (o200k_base tokenizer):

- [Playwright MCP](https://github.com/microsoft/playwright-mcp) (`@playwright/mcp` 0.0.86)
- [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) (`chrome-devtools-mcp` 1.16.0)
- [agent-browser](https://github.com/vercel-labs/agent-browser) (0.45.0, `agent-browser mcp`), with its
  interactive snapshot (`snapshot -i`), and again in its `delta` snapshot mode
- [Tappi](https://pypi.org/project/tappi/) (0.9.0, `tappi mcp`)

Exact counts differ by model, but the ratios hold. [TESTING.md](TESTING.md)
explains how to rerun it, add your own sites and browsers, and run the agent
benchmark (success rate and cost with a real Claude agent).

Results from 2026-12-10 (full table in [bench/RESULTS.md](bench/RESULTS.md)):

| Site | Task | leanbrowse | Playwright MCP | Chrome DevTools MCP | agent-browser | Tappi |
|---|---|---:|---:|---:|---:|---:|
| PyPI package page | open page | 1,076 | 8,379 | 7,083 | 1,942 | 2,609 |
| PyPI package page | open + read text | 2,057 | 8,379 | 7,083 | 9,436 | 3,619 |
| PyPI package page | click a tab + see result | 433 | 31,873 | 20,174 | 13,992 | 15,059 |
| GitHub repo page | open page | 900 | 19,775 | 18,147 | 7,592 | 4,390 |
| GitHub repo page | click + see result | 528 | 14,224 | 8,688 | 5,599 | 3,463 |
| GitHub repo page | return to the page | 25 | 19,777 | 18,147 | 7,592 | 4,390 |
| Node.js API docs | open page | 975 | 295,731 | 264,269 | 75,103 | 25,014 |
| Local shop fixture | click "Add to cart" + see result | 22 | 2,251 | 2,030 | 1,317 | 955 |
| **All 21 tasks** | | **17,910** | **1,648,269** | **1,461,307** | **521,143** | **182,181** |
| **Without Node.js docs** (16 tasks) | | **12,837** | **169,726** (−92%) | **140,036** (−91%) | **74,689** (−83%) | **55,208** (−77%) |

Tool definitions are sent with every model request. They cost 2,230 tokens for
leanbrowse, 4,572 for Playwright MCP, 7,849 for Chrome DevTools MCP, 6,054 for
agent-browser and 4,048 for Tappi.

**How to read these numbers:**

- Several browsers answer an action with only a confirmation ("clicked", a
  title, a link to a snapshot file). An agent then has to look at the page, so
  the benchmark calls that browser's own snapshot tool and counts it. For
  agent-browser and Tappi it also counts a wait for the page to load, because
  without one their snapshot after a click shows a half-loaded page.
- leanbrowse's views are capped by a budget (1,500 tokens by default). On a
  big page the agent may need a follow-up call (`snapshot` with a `filter`, or
  `read` with a `section`) to find something that didn't fit. The benchmark
  counts those calls when it needs them. The agent benchmark measures whether
  a real agent copes with this.
- "open + read text" for leanbrowse counts the first `read` page (up to 2,000
  tokens). The benchmark also checks that this text contains a fact from the
  top of the main content. Every browser passed on every site except Tappi on
  the Node.js docs, where its 8 KB text cap cut the page off.
- Where agent-browser is cheaper: in `delta` mode, looking again at a page
  that hasn't changed costs about 160 tokens, against leanbrowse's full view
  (500 to 1,100 tokens). Its first view in `delta` mode is a large JSON object,
  so it costs more overall (906,818 tokens for all 21 tasks). leanbrowse
  already sends only changes after an action; an "unchanged" answer for a
  repeated `snapshot` is on the roadmap.
- [Browser Use](https://github.com/browser-use/browser-use) 1.0 has no fixed
  page view: its MCP server runs Python that the agent writes. It is left out
  of the token benchmark and included in the agent benchmark.
- The published run covers the sites our build environment could reach.
  Wikipedia, Hacker News and MDN are in `bench/sites.ts` and run on your machine.

## How it works

```
src/
  index.ts        CLI entry: flags, stdio or HTTP mode, `report` subcommand
  server.ts       MCP tools; wraps every call with redaction, injection checks, stats, tracing
  http.ts         HTTP mode: MCP over Streamable HTTP + JSON API, isolated sessions
  safety.ts       Secrets vault, risky-action detection, injection patterns, domain policy
  memory.ts       Site notes, trace writer and report
  session.ts      Browser, tabs, frames, dialogs, downloads, PDFs, revisit cache, settling
  view.ts         Compact view rendering, priority-based budget fitting, diffs
  markdown.ts     HTML → Markdown, sections, search, pagination, outline
  tokens.ts       Token counting (o200k_base)
  dom/collect.ts  Runs in the page: finds controls, names, states, regions, stable ids
  dom/extract.ts  Runs in the page: picks main content, strips boilerplate
test/             Smoke tests (30 steps) and HTTP-mode tests against local fixture pages
clients/python/   Standard-library Python client for the HTTP API
bench/            Token benchmark (run.ts, adapters.ts, sites.ts), agent benchmark (agent.ts), server launch specs (servers.ts), results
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

Done in v0.2: iframes and shadow DOM, PDFs, uploads and downloads, `wait_for`,
secrets vault, confirmation for risky actions, prompt-injection warnings,
domain lists, site notes, cheap revisits, saved sessions, traces, HTTP mode
with parallel sessions, Python client, a second comparison browser.

Next:

- [x] Agent benchmark: task success rate, tokens and cost per task with a real Claude agent (`npm run bench:agent`)
- [x] agent-browser, Tappi and Browser Use in the benchmarks
- [ ] Publish agent benchmark results, and run a small version in CI
- [ ] `snapshot` answers "unchanged" when the page hasn't changed since the last view
- [ ] More browsers in the benchmark (Stagehand, Steel)
- [ ] Learned site recipes: replay a successful action sequence without the model
- [ ] Closed shadow roots and canvas apps (via the accessibility tree)
- [ ] CAPTCHA and 2FA hand-off to the human
- [ ] Python package on PyPI

## Testing

```sh
npm test               # 33 end-to-end tests (stdio and HTTP) against local fixture pages
npm run bench          # token benchmark vs Playwright MCP, Chrome DevTools MCP, agent-browser, Tappi
npm run bench:offline  # the same, on the local fixture only (no network)
npm run bench:agent    # agent benchmark: a Claude agent does tasks with each browser (needs an API key)
```

[TESTING.md](TESTING.md) covers all three levels of testing: automated tests,
the token benchmark, and the agent benchmark.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Any change to what the browser sends to
the model should come with before-and-after benchmark numbers.

## Contributors

- **Pratik** ([@pratikdesai74](https://github.com/pratikdesai74)): creator and maintainer
- **Claude** (Anthropic's AI model, via [Claude Code](https://claude.com/claude-code)): co-author

## License

[MIT](LICENSE)
