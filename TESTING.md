# Testing and validating leanbrowse

There are three levels of checks, from quickest to most realistic:

1. **Automated tests.** Does every tool work? (about 1 minute)
2. **Token benchmark.** How many tokens does each browser send for the same tasks? (2–5 minutes)
3. **Agent run.** Does a real agent finish real tasks with fewer tokens? (about 15 minutes)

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

Implement `BrowserAdapter` in `bench/adapters.ts` (start, open, read,
observe, find, click, type) and register it in `ADAPTERS`. Any MCP browser
server works. Browser Use, Stagehand, Steel and Hyperbrowser are good next
candidates.

## 3. Agent run (the real test)

This checks that an agent actually **finishes tasks** with leanbrowse, not
just that each call is smaller.

**1. Add both servers to Claude Code:**

```sh
claude mcp add leanbrowse -- node "$(pwd)/dist/src/index.js"
claude mcp add playwright -- npx @playwright/mcp@latest --headless --isolated
```

**2. Run each task twice in a fresh session**, once with each browser. Use
`/mcp` to turn off the other server, or name the browser in the prompt:

| # | Task prompt |
|---|---|
| 1 | Using the browser, open pypi.org/project/requests and tell me the latest version and the date it was released. |
| 2 | Using the browser, go to github.com/microsoft/playwright and tell me how many open issues it has and the newest release name. |
| 3 | Using the browser, on nodejs.org/api/fs.html find what `fs.readFile` returns when no encoding is given. |
| 4 | Using the browser, search Wikipedia for "Mosaic web browser" and tell me what year it was released. |
| 5 | Using the browser, on news.ycombinator.com open the top story's comments and summarize the top comment in one line. |

**3. Record three things for each run:**

- **Success:** was the answer correct? (yes or no)
- **Tokens:** run `/cost` (or check your API usage) at the end of the session.
  For leanbrowse you can also ask the agent to call the `stats` tool.
- **Steps:** how many browser tool calls the agent made.

**4. Compare.** leanbrowse wins only if its success rate is the same as the
other browser's **and** it uses fewer tokens. If it fails a task the other
browser passes, please open an issue with the prompt and the transcript. That
is the most useful bug report this project can get.

## Troubleshooting

- **`Executable doesn't exist` / Chrome not found:** set `LEANBROWSE_EXECUTABLE_PATH`
  (see Setup), or start with `--channel chromium` after `npx playwright install chromium`.
- **A site shows a CAPTCHA:** some sites block headless browsers. Use `--headed`
  or a persistent profile (`--user-data-dir`), and leave that site out of the benchmark.
- **Behind a proxy:** pass `--proxy http://host:port` to both `leanbrowse` and the benchmark.
