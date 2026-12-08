# Contributing

Thanks for helping make browsing cheaper for agents.

## Setup

```sh
npm install
npm run build
npm test            # end-to-end smoke test against local fixture pages
npm run bench       # token benchmark vs Playwright MCP (needs network)
```

Tests and benchmarks drive a real Chrome. If Chrome is not at its default
location, set `LEANBROWSE_EXECUTABLE_PATH=/path/to/chrome`.

## Ground rules

- **Every output change is a token change.** If you touch `src/view.ts`,
  `src/markdown.ts` or the collectors in `src/dom/`, run `npm run bench` before
  and after and put both tables in the PR.
- Code in `src/dom/` runs inside the page via `page.evaluate`. It must stay
  self-contained: no imports and no references to anything outside the function.
- Keep the tool surface small. A new tool costs tokens in every model request
  (tool definitions are sent each turn), so prefer a parameter on an existing tool.
- Add a fixture under `test/fixtures/` and a step in `test/smoke.ts` for any
  behaviour you fix or add.
