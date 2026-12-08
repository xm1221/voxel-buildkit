# 依赖审计 / Dependency license audit

审计日期 / Audited: 2026-12
结论 / Verdict: **MIT** — 没有任何 GPL / AGPL / LGPL 运行时依赖。
No GPL, AGPL, or LGPL runtime dependency anywhere in the tree.

本项目的协议选择由这份审计决定：只有出现**绕不开的** GPL/AGPL 运行时依赖时才会改用 GPL-3.0，而实际上没有出现。开发期依赖（TypeScript、Vite、@types/*、playwright-core 等）按惯例不计入运行时分发，但仍然全部是宽松协议。

The project license follows this audit: it would only become GPL-3.0 if an unavoidable GPL/AGPL runtime dependency appeared, and none did. Development-only tooling (TypeScript, Vite, `@types/*`, playwright-core…) is excluded by convention from runtime distribution, and is permissively licensed regardless.

## 运行时依赖 / Runtime dependencies

直接依赖，按 workspace 包列出。Direct dependencies, by workspace package.

| 包 / Package | 版本 / Version | 协议 / License | 用在哪 / Used by | 用途 / Purpose |
|---|---|---|---|---|
| `fflate` | 0.8.4 | MIT | `packages/core` | gzip/zlib 解压，浏览器与 Node 同构 / isomorphic gzip+zlib |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | `packages/mcp` | MCP stdio 传输 / MCP stdio transport |
| `zod` | 4.6.7 | MIT | `packages/mcp` | 工具输入 schema / tool input schemas |
| `react` | 19.3.1 | MIT | `apps/web` | 面板 UI / panel UI |
| `react-dom` | 19.3.1 | MIT | `apps/web` | 面板渲染 / panel rendering |
| `three` | 0.187.0 | MIT | `apps/web` | 3D 体素预览 / 3D voxel preview |

## 传递依赖 / Transitive runtime dependencies

已逐个解析安装版本与协议。Resolved individually with installed version and license.

| 包 / Package | 版本 / Version | 协议 / License | 来源 / Pulled in by |
|---|---|---|---|
| `ajv` | 8.20.0 | MIT | `@modelcontextprotocol/sdk` |
| `ajv-formats` | 3.0.1 | MIT | `@modelcontextprotocol/sdk` |
| `content-type` | 2.1.0 | MIT | `express` |
| `cors` | 2.8.6 | MIT | `@modelcontextprotocol/sdk` |
| `cross-spawn` | 7.1.2 | MIT | `@modelcontextprotocol/sdk` |
| `eventsource` | 3.0.7 | MIT | `@modelcontextprotocol/sdk` |
| `eventsource-parser` | 3.1.1 | MIT | `@modelcontextprotocol/sdk` |
| `express` | 5.3.0 | MIT | `@modelcontextprotocol/sdk` |
| `express-rate-limit` | 8.7.5 | MIT | `@modelcontextprotocol/sdk` |
| `hono` | 4.13.24 | MIT | `@modelcontextprotocol/sdk` |
| `@hono/node-server` | 2.1.11 | MIT | `@modelcontextprotocol/sdk` |
| `jose` | 6.3.0 | MIT | `@modelcontextprotocol/sdk` |
| `json-schema-typed` | 8.0.2 | **BSD-2-Clause** | `@modelcontextprotocol/sdk` |
| `pkce-challenge` | 5.0.2 | MIT | `@modelcontextprotocol/sdk` |
| `raw-body` | 3.0.2 | MIT | `express` |
| `scheduler` | 0.28.0 | MIT | `react-dom` |
| `zod-to-json-schema` | 3.25.2 | **ISC** | `@modelcontextprotocol/sdk` |

**共 6 个直接依赖 + 17 个传递依赖 = 23 个运行时包。**
协议分布：MIT × 21、BSD-2-Clause × 1、ISC × 1。
MIT、BSD-2-Clause、ISC 都是宽松协议，允许再许可为 MIT，且不要求衍生作品开源。

**6 direct + 17 transitive = 23 runtime packages.**
MIT × 21, BSD-2-Clause × 1, ISC × 1. All permissive, all MIT-compatible.

## 为什么没有 GPL

没有出现任何 GPL / AGPL / LGPL 运行时依赖，因此不存在"换协议"的触发条件。
No GPL/AGPL/LGPL runtime dependency appeared, so the GPL fallback was never triggered.

## 资源与数据不是代码依赖

`apps/web/public/vanilla/` 里的原版贴图与测试夹具是 **Mojang 版权资产**，不是本项目的代码依赖，也不进仓库——它们由 `scripts/fetch-assets.mjs` / `scripts/fetch-fixtures.mjs` 在构建期抓取。详情见 [`apps/web/public/vanilla/SOURCE.md`](../apps/web/public/vanilla/SOURCE.md) 与 README 的「数据与资产」一节。

The vanilla textures and test fixtures are **Mojang's copyrighted assets**, not code dependencies of this project, and they are not committed — they are fetched at build time. See `apps/web/public/vanilla/SOURCE.md` and the README's Data & assets section.

`palette-data`（每个方块的平均颜色）是由这些贴图**计算出来**的数值表，属于数据而非资产，随代码一起提交，任何人都能按 `scripts/derive-palette.mjs` 复现。它不含任何贴图像素。

The per-block average colours in `packages/core/src/palette.ts` are *computed numbers* derived from those textures. They are data, not assets, they contain no texture pixels, and `scripts/derive-palette.mjs` reproduces them from scratch.
