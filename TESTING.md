# Testing and validating leanbrowse

There are three levels of checks, from quickest to most realistic:

1. **Automated tests.** Does every tool work? (about 1 minute)
2. **Token benchmark.** How many tokens does each browser send for the same tasks? (2–5 minutes)
3. **Agent benchmark.** Does a real agent finish real tasks, and what does it cost? (about 20–40 minutes, uses API credits)

Level 2 proves leanbrowse is cheaper. Level 3 proves it is cheaper *and still
good enough to finish the job*. Both matter: a browser that sends nothing is
very cheap but useless.

## Setup

You need Node.js 20 or newer and Google Chrome.

```sh
git clone https://github.com/pratikdesai74/leanbrowse && cd leanbrowse
npm install
npm run build
```

If Chrome is not installed in its standard location, point to it:

```sh
# macOS
export LEANBROWSE_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
# Linux
export LEANBROWSE_EXECUTABLE_PATH=/usr/bin/google-chrome
# Windows (PowerShell)
$env:LEANBROWSE_EXECUTABLE_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

## 1. Automated tests

```sh
npm test            # pass/fail per behaviour
npm run test:verbose  # also prints every tool output and its token count
```

The tests start leanbrowse as a real MCP server, open a local fixture shop
page (`test/fixtures/shop.html`) and check that:

- the compact view lists controls with ids and fits its budget,
- a tiny budget keeps the cookie dialog and summarizes the rest,
- clicks return diffs (`~ e12 link "Cart (1)"`, new toast text),
- ids survive a re-render and a re-sort,
- `fill_form` fills and submits in one call,
- `read` returns clean Markdown, sections, search results and pages,
- navigation, stale ids, screenshots and `stats` behave,
- going back to a page seen earlier returns only the changes, with the same ids,
- iframes (cross-origin), shadow DOM, uploads, `wait_for` and PDFs work,
- secrets are filled but never shown, and refused on other domains,
- a "Pay" button needs confirmation, injection text is flagged, blocked domains are blocked,
- site notes, saved sessions and the trace file work,
- HTTP mode runs isolated sessions in parallel and checks the API key.

All 33 should print `ok`. CI runs them on every pull request.

## 2. Token benchmark against other browsers

```sh
npm run bench                       # every site in bench/sites.ts, every browser
npm run bench:offline               # only the local fixture page, no network needed
npm run bench -- --sites wikipedia,hacker   # pick sites by name
npm run bench -- --browsers lean,pw         # pick browsers
npm run bench -- --out results.md --json results.json   # save the tables
```

Browsers compared today:

| id | Browser | How it is installed |
|---|---|---|
| `lean` | leanbrowse | this repo |
| `pw` | [Playwright MCP](https://github.com/microsoft/playwright-mcp) | dev dependency `@playwright/mcp` |
| `cdt` | [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) | dev dependency `chrome-devtools-mcp` |
| `ab` | [agent-browser](https://github.com/vercel-labs/agent-browser), interactive snapshots | dev dependency `agent-browser` |
| `abd` | agent-browser with `delta: true` snapshots | dev dependency `agent-browser` |
| `tappi` | [Tappi](https://pypi.org/project/tappi/) | `pip install tappi 'mcp<2'` in a venv, then `TAPPI_BIN=/path/to/venv/bin/tappi` |

Tappi 0.9.0 doesn't start with the `mcp` 2.x Python package, so install it with
`mcp<2`. The benchmark starts a headless Chrome with remote debugging for it.
`npm run bench` runs `lean,pw,cdt` by default; add the others with
`--browsers lean,pw,cdt,ab,abd,tappi`.

For every site, each browser does the same six tasks: open the page, open
and read its text, look at it again, click a named link or button and see
the result, go back to the page, and search (when the site has a search box). The benchmark counts
the tokens in **everything each server returns**, using the o200k_base
tokenizer. Exact counts differ by model, but the ratios between browsers do not.

### Why you can trust the comparison

- Every browser runs as a real MCP server, driven by the same client code, in
  the same Chrome, with the same viewport. Nothing is mocked.
- **An agent must see the result of each step.** Playwright MCP and Chrome
  DevTools MCP often answer an action with only "clicked" or a link to a file.
  When that happens, the benchmark calls that browser's own snapshot tool and
  counts it, because an agent has to do the same to continue.
- **leanbrowse pays for its own shortcuts.** Its views are capped at about
  1,500 tokens. When the click target isn't in the first view, the benchmark
  calls `snapshot(filter=…)` to find it and adds those tokens to the task.
- **A fast answer must still be a right one.** After "open + read text", the
  benchmark checks that what came back contains a fact from the top of the
  page's main content (`fact` in `bench/sites.ts`) and prints a ✓/✗ table.
- The total row only counts tasks that **every** browser completed.
- Tool definitions are reported separately. They're sent with every model
  request, so they're a fixed cost per turn.

### Checking the numbers yourself

1. Run `npm run bench -- --sites pypi --out mine.md`, then compare with
   `bench/RESULTS.md`. Numbers move a little as sites change, but the ratios
   should stay close.
2. Look at the raw outputs: `npm run test:verbose` prints what leanbrowse
   sends. Then open the same page in Playwright MCP or Chrome DevTools MCP from
   your MCP client and look at its snapshot.
3. Add a site you care about to `bench/sites.ts`. You only need a URL and the
   name of something to click:

   ```ts
   { name: 'My site', url: 'https://example.com/', click: /^Pricing$/, search: /Search/i, searchText: 'shoes' },
   ```

### Adding another browser

Add how to start its MCP server to `launchServer` in `bench/servers.ts`.
That is all the agent benchmark needs. For the token benchmark, also implement
`BrowserAdapter` in `bench/adapters.ts` (start, open, read, observe, find,
click, type) and register it in `ADAPTERS`. Stagehand, Steel and Hyperbrowser
are good next candidates.

## 3. Agent benchmark (the real test)

This checks that an agent actually **finishes tasks**, not just that each
call is smaller. `bench/agent.ts` gives a Claude agent one browser's MCP tools
(and nothing else), asks it to do a task, and checks the final answer against
the expected one. Same model, same prompt, same tasks for every browser.

```sh
ant auth login                        # or: export ANTHROPIC_API_KEY=...
npm run bench:agent -- --dry-run      # start every server and list its tools; no API calls
npm run bench:agent -- --browsers lean,pw --tasks shop    # a cheap first run
npm run bench:agent -- --out agent.md --json agent.json   # everything
```

| Flag | Default | Meaning |
|---|---|---|
| `--browsers` | `lean,pw,cdt,ab,tappi,bu` | Which servers (ids as in the token benchmark, plus `bu` for Browser Use) |
| `--tasks` | all | Task ids to run, matched by substring (`shop`, `pypi`, `node`, ...) |
| `--model` | `claude-opus-5-5` | Any Claude model id |
| `--effort` | the model's default | `low`, `medium` or `high` |
| `--runs` | 1 | Repeat each task to measure how steady the success rate is |
| `--max-turns` | 25 | A task fails if the agent hasn't answered by then |
| `--max-input` | 1,500,000 | A task fails once the agent has read this many input tokens |

Browser Use needs `pip install browser-use` and `BROWSER_USE_BIN=/path/to/browser-use`.
Its cloud sign-in and feedback tools are hidden from the agent.

**The tasks** (in `bench/agent.ts`): four on the local shop fixture (add two
items to the cart, re-sort the list, fill in and submit a form, find a price)
and five on public sites (PyPI, GitHub, the Node.js `fs` docs, a Wikipedia
search, MDN). Each has a regex for the right answer.

**What it reports**, per browser and per task:

- **Success:** right answer, wrong answer, or why it stopped (`max_turns`,
  `input_budget`, `context_overflow`, `refusal`, `error`).
- **Input tokens:** everything the model read, cached or not, so it includes
  the tool definitions on every turn and the growing conversation.
- **Output tokens, turns, tool calls,** and a **cost estimate** from the
  model's list price (cache reads and writes priced separately).

**What it costs to run.** Every task is a multi-turn agent run. With
leanbrowse a task usually reads tens of thousands of input tokens. Browsers
that send whole pages can read hundreds of thousands, and the Node.js docs task
can hit the `--max-input` cap. Start with `--tasks shop` and two browsers to see
the cost on your account before running everything.

**Reading the result.** leanbrowse wins only if its success rate is at least
the other browser's **and** it costs less. If it fails a task another browser
passes, please open an issue with the task id and the output. That is the
most useful bug report this project can get.

You can also compare by hand in Claude Code: add two servers
(`claude mcp add leanbrowse -- node "$(pwd)/dist/src/index.js"` and
`claude mcp add playwright -- npx @playwright/mcp@latest --headless --isolated`),
run the same prompt in a fresh session with each one, and compare `/cost`.

## Troubleshooting

- **`Executable doesn't exist` / Chrome not found:** set `LEANBROWSE_EXECUTABLE_PATH`
  (see Setup), or start with `--channel chromium` after `npx playwright install chromium`.
- **A site shows a CAPTCHA:** some sites block headless browsers. Use `--headed`
  or a persistent profile (`--user-data-dir`), and leave that site out of the benchmark.
- **Behind a proxy:** pass `--proxy http://host:port` to both `leanbrowse` and the benchmark.
