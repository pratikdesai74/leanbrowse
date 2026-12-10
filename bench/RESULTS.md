# Benchmark results

Run: 2026-12-10T16:17:35.021Z

Tool definitions (sent with every model request): leanbrowse 2,147, Playwright MCP 4,572, Chrome DevTools MCP 7,849 tokens.

Tokens returned to the model per task (o200k_base count; lower is better).

| Site | Task | leanbrowse | Playwright MCP | Chrome DevTools MCP | Saved vs Playwright MCP | Saved vs Chrome DevTools MCP |
|---|---|---:|---:|---:|---:|---:|
| Local shop fixture | open page | 512 | 2,268 | 2,073 | 77% | 75% |
| Local shop fixture | open + read text | 759 | 2,268 | 2,073 | 67% | 63% |
| Local shop fixture | re-observe | 512 | 2,127 | 1,987 | 76% | 74% |
| Local shop fixture | click + see result | 22 | 2,251 | 2,030 | 99% | 99% |
| Local shop fixture | search + see result | 56 | 250 | 122 | 78% | 54% |
| PyPI package page | open page | 1,076 | 8,058 | 7,079 | 87% | 85% |
| PyPI package page | open + read text | 2,057 | 8,058 | 7,079 | 74% | 71% |
| PyPI package page | re-observe | 1,076 | 8,213 | 6,960 | 87% | 85% |
| PyPI package page | click + see result | 433 | 31,873 | 20,174 | 99% | 98% |
| GitHub repo page | open page | 900 | 19,777 | 18,147 | 95% | 95% |
| GitHub repo page | open + read text | 2,833 | 19,777 | 18,147 | 86% | 84% |
| GitHub repo page | re-observe | 900 | 19,580 | 18,069 | 95% | 95% |
| GitHub repo page | click + see result | 479 | 13,745 | 8,475 | 97% | 94% |
| Node.js API docs | open page | 975 | 295,731 | 264,269 | 100% | 100% |
| Node.js API docs | open + read text | 2,856 | 295,731 | 264,269 | 99% | 99% |
| Node.js API docs | re-observe | 988 | 295,643 | 264,226 | 100% | 100% |
| Node.js API docs | click + see result (incl. finding the target) | 158 | 295,707 | 264,238 | 100% | 100% |
| **Total** (17 tasks all browsers completed) | | **16,592** | **1,321,057** | **1,169,417** | **99%** | **99%** |
