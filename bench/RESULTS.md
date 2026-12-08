# Benchmark results

Run: 2026-12-08T19:24:39.566Z

Tool definitions (sent with every model request): leanbrowse 2,147 tokens, Playwright MCP 4,572 tokens.

Tokens returned to the model per task (o200k_base count; lower is better).

| Site | Task | leanbrowse | Playwright MCP | Saved |
|---|---|---:|---:|---:|
| Local shop fixture | open page | 512 | 2,268 | 77% |
| Local shop fixture | open + read text | 759 | 2,268 | 67% |
| Local shop fixture | re-observe | 512 | 2,127 | 76% |
| Local shop fixture | click + see result | 22 | 2,251 | 99% |
| Local shop fixture | search + see result | 56 | 250 | 78% |
| PyPI package page | open page | 1,074 | 8,050 | 87% |
| PyPI package page | open + read text | 2,093 | 8,050 | 74% |
| PyPI package page | re-observe | 1,122 | 7,882 | 86% |
| PyPI package page | click + see result | 433 | 31,856 | 99% |
| GitHub repo page | open page | 900 | 19,630 | 95% |
| GitHub repo page | open + read text | 2,826 | 19,630 | 86% |
| GitHub repo page | re-observe | 900 | 19,471 | 95% |
| GitHub repo page | click + see result | 506 | 13,900 | 96% |
| Node.js API docs | open page | 975 | 295,731 | 100% |
| Node.js API docs | open + read text | 2,856 | 295,731 | 99% |
| Node.js API docs | re-observe | 988 | 295,643 | 100% |
| Node.js API docs | click + see result (incl. 88 to find the target) | 158 | 295,707 | 100% |
| **Total** | | **16,692** | **1,320,445** | **99%** |
