# Benchmark results

Run: 2026-12-10T19:16:51.551Z

Tool definitions (sent with every model request): leanbrowse 2,230, Playwright MCP 4,572, Chrome DevTools MCP 7,849, agent-browser 6,054, agent-browser (delta) 6,054, Tappi 4,048 tokens.

Tokens returned to the model per task (o200k_base count; lower is better).

| Site | Task | leanbrowse | Playwright MCP | Chrome DevTools MCP | agent-browser | agent-browser (delta) | Tappi | Saved vs Playwright MCP | Saved vs Chrome DevTools MCP | Saved vs agent-browser | Saved vs agent-browser (delta) | Saved vs Tappi |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Local shop fixture | open page | 512 | 2,268 | 2,073 | 1,077 | 3,304 | 954 | 77% | 75% | 52% | 85% | 46% |
| Local shop fixture | open + read text | 759 | 2,268 | 2,073 | 1,454 | 3,681 | 1,250 | 67% | 63% | 48% | 79% | 39% |
| Local shop fixture | re-observe | 512 | 2,127 | 1,987 | 1,070 | 166 | 937 | 76% | 74% | 52% | -208% | 45% |
| Local shop fixture | click + see result | 22 | 2,251 | 2,030 | 1,317 | 499 | 955 | 99% | 99% | 98% | 96% | 98% |
| Local shop fixture | return to the page | 42 | 2,455 | 2,037 | 1,077 | 3,304 | 954 | 98% | 98% | 96% | 99% | 96% |
| Local shop fixture | search + see result | 56 | 250 | 122 | 385 | 579 | 969 | 78% | 54% | 85% | 90% | 94% |
| PyPI package page | open page | 1,076 | 8,379 | 7,083 | 1,942 | 5,540 | 2,609 | 87% | 85% | 45% | 81% | 59% |
| PyPI package page | open + read text | 2,057 | 8,379 | 7,083 | 9,436 | 13,034 | 3,619 | 75% | 71% | 78% | 84% | 43% |
| PyPI package page | re-observe | 1,076 | 8,251 | 6,960 | 1,938 | 161 | 2,596 | 87% | 85% | 44% | -568% | 59% |
| PyPI package page | click + see result | 433 | 31,873 | 20,174 | 13,992 | 32,848 | 15,059 | 99% | 98% | 97% | 99% | 97% |
| PyPI package page | return to the page | 1,106 | 8,056 | 7,216 | 2,146 | 6,013 | 2,609 | 86% | 85% | 48% | 82% | 58% |
| GitHub repo page | open page | 900 | 19,775 | 18,147 | 7,592 | 20,309 | 4,390 | 95% | 95% | 88% | 96% | 79% |
| GitHub repo page | open + read text | 2,833 | 19,775 | 18,147 | 10,515 | 23,232 | 6,075 | 86% | 84% | 73% | 88% | 53% |
| GitHub repo page | re-observe | 900 | 19,618 | 18,069 | 7,557 | 160 | 4,379 | 95% | 95% | 88% | -462% | 79% |
| GitHub repo page | click + see result | 528 | 14,224 | 8,688 | 5,599 | 13,699 | 3,463 | 96% | 94% | 91% | 96% | 85% |
| GitHub repo page | return to the page | 25 | 19,777 | 18,147 | 7,592 | 20,309 | 4,390 | 100% | 100% | 100% | 100% | 99% |
| Node.js API docs | open page | 975 | 295,731 | 264,269 | 75,103 | 172,236 | 25,014 | 100% | 100% | 99% | 99% | 96% |
| Node.js API docs | open + read text | 2,856 | 295,731 | 264,269 | 145,870 | 243,003 | 26,922 | 99% | 99% | 98% | 99% | 89% |
| Node.js API docs | re-observe | 988 | 295,643 | 264,226 | 75,091 | 160 | 25,003 | 100% | 100% | 99% | -517% | 96% |
| Node.js API docs | click + see result (incl. finding the target) | 158 | 295,707 | 264,238 | 75,287 | 172,345 | 25,020 | 100% | 100% | 100% | 100% | 99% |
| Node.js API docs | return to the page | 96 | 295,731 | 264,269 | 75,103 | 172,236 | 25,014 | 100% | 100% | 100% | 100% | 100% |
| **Total** (21 tasks all browsers completed) | | **17,910** | **1,648,269** | **1,461,307** | **521,143** | **906,818** | **182,181** | **99%** | **99%** | **97%** | **98%** | **90%** |

Did "open + read text" return a fact from the top of the main content? (✓ yes, ✗ no, – not run)

| Site | leanbrowse | Playwright MCP | Chrome DevTools MCP | agent-browser | agent-browser (delta) | Tappi |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Local shop fixture | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| PyPI package page | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| GitHub repo page | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Node.js API docs | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ |
