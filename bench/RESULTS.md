# Benchmark results

Run: 2026-12-10T18:51:16.528Z

Tool definitions (sent with every model request): leanbrowse 2,230, Playwright MCP 4,572, Chrome DevTools MCP 7,849 tokens.

Tokens returned to the model per task (o200k_base count; lower is better).

| Site | Task | leanbrowse | Playwright MCP | Chrome DevTools MCP | Saved vs Playwright MCP | Saved vs Chrome DevTools MCP |
|---|---|---:|---:|---:|---:|---:|
| Local shop fixture | open page | 512 | 2,268 | 2,073 | 77% | 75% |
| Local shop fixture | open + read text | 759 | 2,268 | 2,073 | 67% | 63% |
| Local shop fixture | re-observe | 512 | 2,127 | 1,987 | 76% | 74% |
| Local shop fixture | click + see result | 22 | 2,251 | 2,030 | 99% | 99% |
| Local shop fixture | return to the page | 42 | 2,455 | 2,037 | 98% | 98% |
| Local shop fixture | search + see result | 56 | 250 | 122 | 78% | 54% |
| PyPI package page | open page | 1,076 | 8,058 | 7,032 | 87% | 85% |
| PyPI package page | open + read text | 2,057 | 8,058 | 7,032 | 74% | 71% |
| PyPI package page | re-observe | 1,124 | 7,890 | 7,097 | 86% | 84% |
| PyPI package page | click + see result | 433 | 31,864 | 20,174 | 99% | 98% |
| PyPI package page | return to the page | 1,154 | 8,343 | 7,220 | 86% | 84% |
| GitHub repo page | open page | 900 | 19,777 | 18,147 | 95% | 95% |
| GitHub repo page | open + read text | 2,833 | 19,777 | 18,147 | 86% | 84% |
| GitHub repo page | re-observe | 900 | 19,618 | 18,069 | 95% | 95% |
| GitHub repo page | click + see result | 528 | 14,262 | 8,688 | 96% | 94% |
| GitHub repo page | return to the page | 25 | 19,775 | 18,147 | 100% | 100% |
| Node.js API docs | open page | 975 | 295,731 | 264,269 | 100% | 100% |
| Node.js API docs | open + read text | 2,856 | 295,731 | 264,269 | 99% | 99% |
| Node.js API docs | re-observe | 988 | 295,643 | 264,226 | 100% | 100% |
| Node.js API docs | click + see result (incl. finding the target) | 158 | 295,707 | 264,238 | 100% | 100% |
| Node.js API docs | return to the page | 96 | 295,731 | 264,269 | 100% | 100% |
| **Total** (21 tasks all browsers completed) | | **18,006** | **1,647,584** | **1,461,346** | **99%** | **99%** |
