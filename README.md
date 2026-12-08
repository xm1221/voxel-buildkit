# Voxel Buildkit

Minecraft 建筑工具包：读写、校验、修复、预览 `.nbt` 结构，并审计 worldgen JSON。给 AI agent 用（CLI + MCP + SKILL.md），也给人用（网页面板，拖进去就知道哪里放反了）。

A Minecraft building toolkit: read, validate, fix, and preview `.nbt` structures, and audit worldgen JSON. Built for AI agents (CLI + MCP + SKILL.md) and for humans (a web panel where you drop a file in and immediately see what faces the wrong way).

**线上 / Live:**
- 公网 / Public: <https://xm1221.github.io/voxel-buildkit/>
- Tailnet: <https://xm1221-4c8g.tail29e57f.ts.net:8448/>（仅我的 tailnet / tailnet only）

- **零账号、零水印、零后端**：面板是纯静态站，文件不出浏览器。
- **校验规则是数据**：26 条规则可开关、可调参数、可加自定义规则，跳过校验一定留痕。
- **MCP 返回结构化 code**：agent 按 `chest-facing-blocked` 分支，不用解析人话。

许可证 / License: **MIT**（见 [LICENSE](LICENSE) 与 [依赖审计](docs/license-audit.md)）。

---

## 三十秒上手 / Thirty seconds

面板三步：

1. 打开 <https://xm1221.github.io/voxel-buildkit/>。
2. 把 `.nbt` 拖进虚线框（或者点下面的模板，比如「小木屋」）。
3. 右边列出问题，点一条 → 3D 视角飞到那个方块并红框描边 → 点「一键修复」→ 点「导出 .nbt」。

没有文件时不会给你一片空白：直接展示 4 个内置模板。

Panel, three steps: open the site, drop a `.nbt` in (or pick a built-in template), click an issue to fly to the block, hit Auto-fix, then Export.

---

## 给 agent 接入 / Wiring it into an agent

> **尚未发布到 npm / Not published to npm.** 本仓库三个包都是 `private: true`，npm registry 上查不到，任何 `npx` 形式的包名都会返回 404。
> 下面全部是从源码跑的路径，照抄即可用。发布到 npm 是后续的事，不是现在的能力。
>
> All three packages here are `private: true`. They are not on the npm registry,
> so any `npx <package-name>` for them 404s. Every command below runs from a clone.

### MCP（三行配置）

先构建一次，然后让宿主直接跑构建产物：

```bash
git clone https://github.com/xm1221/voxel-buildkit
cd voxel-buildkit && pnpm install && pnpm -r build
```

```json
{
  "mcpServers": {
    "voxel-buildkit": {
      "command": "node",
      "args": ["/绝对路径/voxel-buildkit/packages/mcp/dist/server.js"]
    }
  }
}
```

把 `args` 里的路径换成你 clone 下来的真实位置。服务器走 stdio，日志只写 stderr。

七个工具，全部返回结构化 JSON：

| 工具 | 干什么 |
|---|---|
| `nbt_info` | 尺寸 / DataVersion / 方块数 / BE 预算 / 方块分布 |
| `nbt_validate` | 规则校验，每条 finding 带稳定 `code` + `pos` + `suggestion` |
| `nbt_fix` | 自动修复并**回读校验**，返回改动清单 |
| `nbt_render_svg` | 等轴测 / 剖面 / 单层俯视 SVG |
| `worldgen_lint` | structure / structure_set / template_pool 审计 |
| `nbt_list_dir` | 列出目录里的结构（含尺寸方块数） |
| `nbt_rules` | 列出全部规则 code、标题、默认级别、可调参数 |

### CLI

```bash
git clone https://github.com/xm1221/voxel-buildkit
cd voxel-buildkit && pnpm install && pnpm -r build

./packages/cli/dist/main.js validate my_house.nbt
```

构建产物带 shebang 且可执行（`npm run build` 会 `chmod +x`），所以可以直接调用。想全局用就软链到 PATH：

```bash
ln -s "$PWD/packages/cli/dist/main.js" ~/.local/bin/voxel-buildkit
voxel-buildkit validate my_house.nbt
```

包名是 **`voxel-buildkit`**（无 scope，和 bin 同名）。`packages/mcp` 的包名是 `@voxel-buildkit/mcp`，`packages/core` 是 `@voxel-buildkit/core` —— 三个都是 workspace 内部包，`private: true`。

### SKILL.md

`skills/minecraft-building/SKILL.md` 是给 agent 加载的完整建筑知识 + 本工具调用说明。放进宿主的 skills 目录即可。

One drop-in skill file with the full building knowledge plus how to call this toolkit.

---

## 规则清单 / Rules

26 条规则，全部有稳定的 kebab-case `code`。完整表格、每条在防什么、**以及什么时候你该关掉它**，见 [`docs/rules.md`](docs/rules.md)。

| 分组 | 规则 |
|---|---|
| 箱子 | `chest-facing-blocked`、`chest-facing-invalid`、`chest-lid-blocked`、`chest-back-unbacked` |
| 依附方块 | `attachment-unsupported`、`attachment-facing-missing`、`attachment-front-blocked` |
| 灯笼 | `lantern-hanging-unsupported`、`lantern-standing-unsupported` |
| 按钮 | `button-unsupported` |
| 门与床 | `door-unpaired`、`door-half-mismatch`、`bed-unpaired`、`bed-half-mismatch`、`bed-facing-invalid` |
| 派生几何 | `stairs-shape-crack`、`pane-connection-stale`、`fence-connection-stale`、`leaf-distance-range`、`leaf-not-persistent` |
| 拼图 | `jigsaw-mismatch`、`jigsaw-front-blocked` |
| 结构体检 | `blockentity-budget`、`block-banned`、`block-unknown`、`structure-empty` |

Worldgen 侧另有 20 条 lint code，见 [`docs/worldgen.md`](docs/worldgen.md)。

---

## 规则可配置 / Configurable rules

规则表外置在 `packages/core/src/rules/catalog.ts`，启用状态、级别、参数全部来自配置。

```json
{
  "extends": "recommended",
  "rules": {
    "blockentity-budget": { "severity": "warn", "options": { "max": 800 } },
    "lantern-hanging-unsupported": "off",
    "chest-facing-blocked": "error"
  },
  "custom": [
    {
      "code": "no-floating-torches-in-hall",
      "title": { "zh": "大厅内不许有悬空火把", "en": "No floating torches in the hall" },
      "severity": "warn",
      "when": { "block": "minecraft:torch", "region": { "y": [0, 4] } },
      "require": { "below": "solid" }
    }
  ]
}
```

三个预设：`strict`（全 error）/ `recommended`（默认）/ `lenient`（几何类降 warn）。

配置文件 `.voxelbuildkit.json` 从当前目录向上查找，或用 `--rules <path>` 指定。`extends` 可以写预设名，也可以指向另一份配置。

```bash
voxel-buildkit validate house.nbt --preset strict
voxel-buildkit validate house.nbt --skip chest-facing-blocked,lantern-hanging-unsupported
voxel-buildkit validate house.nbt --severity chest-facing-blocked=warn
voxel-buildkit validate house.nbt --no-validate          # 跳过校验，退出码 0，但一定留痕
```

### 跳过校验一定留痕 / Skipping always leaves a trace

校验可以被显式跳过（做红石机器、故意悬空的浮岛、模组方块时确实需要），但**不会假装结构是干净的**：

```bash
$ voxel-buildkit validate hall.nbt --no-validate
⚠ 校验已跳过，本结构未经检查  (validation skipped — this structure was NOT checked)
hall.nbt  184 blocks, 9×6×9
no rules were run
```

```json
{ "ok": true, "validated": false, "skipped": true, "checkedRules": [], "disabledRules": [] }
```

**任何调用方都不该只看 `ok`** —— 必须同时看 `validated`。正常校验的 `--json` 也会列出 `disabledRules`，告诉你"没检查什么"。

Never read `ok` alone; check `validated`. A normal `--json` run also lists `disabledRules`.

面板的规则抽屉可以逐条开关、改 `blockentity-budget` 的 300、切换预设、导入导出配置，改动存 localStorage，顶部常驻"当前已关闭 N 条规则"。

---

## 三个交付面 / Three surfaces

| | 给谁 | 入口 |
|---|---|---|
| `packages/core` | 库，同构（浏览器 + Node） | `@voxel-buildkit/core` |
| `packages/cli` | 人 / CI / shell | `./packages/cli/dist/main.js`（包名 `voxel-buildkit`，未发布） |
| `packages/mcp` | AI agent | `node packages/mcp/dist/server.js`（stdio，包名 `@voxel-buildkit/mcp`，未发布） |
| `apps/web` | 人 | 静态站 |

CLI 五个子命令：

```bash
voxel-buildkit info     <file.nbt>                  # 尺寸/DataVersion/方块数/BE/palette
voxel-buildkit validate <file.nbt> [--json]         # 错误 → 退出码 1
voxel-buildkit fix      <in.nbt> -o <out.nbt>       # 自动修，打印改了什么
voxel-buildkit render   <file.nbt> -o <out.svg> [--cut-y N] [--slice N]
voxel-buildkit worldgen lint <dir>
voxel-buildkit templates [--out DIR]
```

退出码：`0` 通过 / `1` 有错误或文件不可用 / `2` 用法错误。

---

## 数据与资产 / Data & assets

这个仓库**不包含**任何 Mojang 版权资产。贴图和测试夹具都在构建期抓取，落在 git 忽略的目录里。

This repository **contains no Mojang copyrighted assets**. Textures and test fixtures are fetched at build time into git-ignored directories.

### 什么在仓库里 / What is committed

| 路径 | 内容 |
|---|---|
| `packages/core/src/palette.ts` | 1288 条方块注册表 + 1266 个方块的平均色（**算出来的数值**，非资产） |
| `apps/web/public/vanilla/SOURCE.md` | 贴图来源说明（仅此一个文件，`vanilla/` 其余全忽略） |
| `examples/samples/`、`examples/templates/`、`examples/worldgen/` | 自建夹具与示例，全部由 `scripts/make-samples.mjs` 程序化生成（`broken_room.nbt` 是故意做坏的对照件） |
| `docs/screenshots/` | 面板截图 |

`palette.ts` 是可再生的：`node scripts/derive-palette.mjs` 从贴图重算，`--check` 校验是否漂移（漂移退出码 1，CI 用）。

`palette.ts` is reproducible: `derive-palette.mjs` regenerates it; `--check` fails on drift.

### 什么是本地抓取的 / What is fetched locally

| 路径 | 内容 | 大小 |
|---|---|---|
| `apps/web/public/vanilla/<version>/block/*.png` | 1300 张原版方块贴图 | ~375 KB |
| `apps/web/public/vanilla/<version>/colormap/*.png` | 3 张生物群系染色图 | — |
| `.cache/fixtures/<version>/` | 1511 个原版结构 `.nbt`（往返测试用） | ~4 MB |
| `.cache/vanilla/` | 抓取缓存 / 标记文件 | — |

全部在 `.gitignore` 里。client jar 本体**从不落盘**——抓取脚本用 HTTP Range 请求流式读取 ZIP 中央目录，只取需要的条目。

All git-ignored. The client jar is **never written to disk** — the fetcher reads the ZIP central directory over HTTP Range requests and pulls only the entries it needs.

### 环境变量 / Environment variables

| 变量 | 默认 | 作用 |
|---|---|---|
| `MOJANG_MANIFEST_URL` | `https://piston-meta.mojang.com/mc/game/version_manifest_v2.json` | 版本清单地址 |
| `MOJANG_PISTON_BASE` | `https://piston-meta.mojang.com` | 版本元数据 host |
| `MOJANG_DATA_BASE` | `https://piston-data.mojang.com` | 对象（jar）host |
| `VANILLA_VERSION` | `26.3` | 目标 Minecraft 版本 |
| `VANILLA_MIRROR` | 空 | **整站镜像**：`bmclapi` 或任意 base URL，覆盖上面三个 host |
| `ASSET_CACHE_DIR` | `.cache/vanilla` | 贴图抓取的缓存/标记目录 |
| `FIXTURE_CACHE_DIR` | `.cache/fixtures` | 夹具目录 |

### 换镜像站 / Using a mirror

Mojang 直连不通时（国内网络常态），一条命令换整站：

```bash
# 用内置的 BMCLAPI 镜像
VANILLA_MIRROR=bmclapi pnpm fetch-assets
VANILLA_MIRROR=bmclapi pnpm fetch-fixtures

# 或者自建/指定任意镜像
VANILLA_MIRROR=https://mirror.example.org pnpm fetch-assets

# 只换某一个 host
MOJANG_DATA_BASE=https://my-cdn.example.org pnpm fetch-assets
```

**两种抓取模式**（脚本自动选，实测过）：

| 模式 | 何时用 | 行为 |
|---|---|---|
| `range`（默认） | 直连 Mojang | HTTP Range 逐条取需要的条目，**41 MB jar 不落盘** |
| `whole` | 配置了 `VANILLA_MIRROR` | 整份下载一次到 `.cache/vanilla/jar/` 再本地解包 |

镜像会限速几百个小 Range 请求（BMCLAPI 在几百次后返回 429），所以配了镜像就自动切 `whole`。强制指定用 `ZIP_FETCH_MODE=range|whole`。两种情况产物字节完全一样。

CI 里用 repo variable 覆盖，见 `.github/workflows/deploy.yml` 的 `VANILLA_MIRROR` 一行。

In CI, override with a repo variable — see the `VANILLA_MIRROR` line in the deploy workflow.

### 缺贴图时面板会怎样 / What happens without textures

面板开不了贴图就**退回调色板纯色**，校验、修复、导出全部照常，顶部给一条不打断使用的提示：

> 贴图未加载 — 方块按调色板纯色显示，校验与修复不受影响。想用贴图请运行 `pnpm fetch-assets` 后重建。

不会白屏，不会崩，不会挡住任何功能。

![缺贴图时的面板](docs/screenshots/10-no-textures.png)

---

## 面板 / The panel

![空状态](docs/screenshots/01-empty.png)

拖入一个坏结构，右侧按「阻断 / 建议」分组，每条显示人话标题、坐标和稳定的 `code`：

![问题清单](docs/screenshots/02-issues.png)

**点一条，3D 视图飞到那个方块并红框描边** —— 这是新手能不能看懂的分水岭：

![定位到方块](docs/screenshots/03-focus.png)

一键修复后列出每一条改动，可撤销，再导出：

![修复后](docs/screenshots/06-fixed.png)

规则抽屉：预设切换、逐条开关、`blockentity-budget` 数字框、导入导出配置：

![规则抽屉](docs/screenshots/04-rules.png)

剖面滑块只看某层及以下：

![剖面](docs/screenshots/09-cutaway.png)

内置 4 个模板，全部由本工具程序化生成，不抄任何人的作品（`scripts/make-samples.mjs` 生成，同一份字节同时写进 `examples/templates/` 和站点可下载目录）：

![模板](docs/screenshots/08-template.png)

**直接下载 .nbt**（gzip 压缩，可直接丢进结构方块或数据包）：

| 模板 | 尺寸 | 下载 |
|---|---|---|
| 小木屋 / Timber cabin | 11 × 11 × 9 | <https://xm1221.github.io/voxel-buildkit/templates/cabin.nbt> |
| 塔楼 / Stone tower | 9 × 22 × 9 | <https://xm1221.github.io/voxel-buildkit/templates/tower.nbt> |
| 地下地牢房间 / Dungeon room | 15 × 8 × 15 | <https://xm1221.github.io/voxel-buildkit/templates/dungeon.nbt> |
| 贴地废墟 / Ground ruin | 13 × 6 × 13 | <https://xm1221.github.io/voxel-buildkit/templates/ruin.nbt> |

tailnet 镜像同样可下：`https://xm1221-4c8g.tail29e57f.ts.net:8448/templates/cabin.nbt`。

---

## 目录结构 / Layout

```
voxel-buildkit/
├── packages/
│   ├── core/                    纯 TS，同构
│   │   └── src/
│   │       ├── nbt/tags.ts      NBT 标签模型（保留 tag id 才能字节级往返）
│   │       ├── nbt/codec.ts     编解码（fflate，无 node:zlib）
│   │       ├── grid.ts          StructureGrid + 三个自动收尾器
│   │       ├── rules/catalog.ts 26 条规则的数据定义
│   │       ├── rules/config.ts  预设 / 配置解析 / 自定义声明式规则
│   │       ├── config-file.ts   仅 Node：配置文件向上查找与 extends 链
│   │       ├── validate.ts      校验实现（全部经规则表）
│   │       ├── autofix.ts       自动修复（只动 error 级规则）
│   │       ├── palette.ts       方块色表（生成 + 手写尾）
│   │       ├── render-svg.ts    等轴测 / 剖面 / 图例
│   │       ├── worldgen.ts      worldgen 审计
│   │       └── templates.ts     4 个内置模板
│   ├── cli/src/main.ts          五个子命令
│   └── mcp/src/server.ts        7 个 MCP 工具（stdio）
├── apps/web/                    Vite + React + three.js 静态站
├── examples/                    自建夹具、模板、worldgen 示例
├── scripts/                     fetch-assets / fetch-fixtures / derive-palette / shoot-panel
├── skills/minecraft-building/  给 agent 的 SKILL.md
├── docs/                        blocks / worldgen / rules / license-audit / screenshots
└── .github/workflows/deploy.yml build → GitHub Pages
```

---

## 开发 / Development

```bash
pnpm install
pnpm fetch-assets        # 抓原版贴图（可加 VANILLA_MIRROR=bmclapi）
pnpm fetch-fixtures      # 抓往返测试用的原版结构
pnpm -r build
pnpm -r test
```

面板开发：`pnpm --filter @voxel-buildkit/web dev`

面板截图：`node scripts/shoot-panel.mjs`（需要本机 headless Chromium 与已启动的 preview）

### 测试覆盖面

- **NBT 往返**：对 1511 个真实原版结构断言 `decode → encode` 与原始 **payload 字节完全一致**。gzip 容器不可复现（Java Deflater ≠ zlib），所以容器层只断言"能解回同一棵树"，这条限制由测试本身断言，不是口头说明。
- **校验反向对照**：手工构造箱子锁扣堵死 / 火把悬空 / 门缺配对 / 床缺配对 / 楼梯拐角的结构，断言 `validate` 真报错且退出码非零，修复后变干净。另有"只差锁扣前方一格"的 A/B 对照，证明不是靠方块名蒙对。
- **规则开关反向对照**：关掉规则后原报错必须真的消失，打开必须回来；`--severity off` 与 `--skip` 等价；autofix 不得触碰 `off`/`warn` 的规则。
- **worldgen 负向对照**：7 处故意错误逐条报出，合规样例零发现。
- **MCP**：手写 stdio JSON-RPC 客户端真实调用，不是进程内调函数。

---

## 方块几何 / Block geometry

方块按原版模型画，不是一律画成立方体。楼梯有台阶，门是薄板，栅栏会和邻居连上，工作台顶面显示的是顶面而不是正面。

```bash
pnpm fetch-assets      # 从客户端 jar 取 blockstates + models
pnpm fetch-geometry    # 生成 apps/web/public/geometry/blocks-26.3.json
```

Minecraft 26.3 实测覆盖率（用 `pnpm survey-geometry` 复现）：

| | |
| --- | --- |
| 能解析出几何的方块 | **1192 / 1288**（92.5%） |
| 非立方几何的方块 | 767 |
| 用到多张贴图的方块 | 248 |
| 带逐面旋转的 element | 10,872 |
| 解析失败 | **0** |

剩下 96 个不是解析失败，是本来就没有 JSON 几何：11 个根本不渲染（空气、水、光源），85 个由游戏引擎绘制（箱子、旗帜、头颅、潜影盒）。这些退回纯色方块。

![方块几何](docs/screenshots/16-uv-witnesses.png)

UV 朝向、tint 规则、性能数字和明确不做的部分见 **[docs/geometry.md](docs/geometry.md)**。

**面板里的操作** —— 拖拽旋转、滚轮缩放、右键平移、点击任意方块看它的坐标和完整 blockstate；WASD 平移、Q/E 调剖面、R 复位、Esc 取消选中；「只看这一层」把当前剖面单独显示；等轴测/顶视/前视三个视角按钮；右上角常驻 FPS、draw call 和三角面数。

![首次打开的操作提示](docs/screenshots/11-tour.png)

## 已知限制 / Known limitations

- **gzip 容器不逐字节复现**：`decode → encode` 的 gzip 输出与 Mojang 原文件字节不同（Java `Deflater` 与 zlib 对同样输入产出的 deflate 流不同）。解压后的 NBT payload 逐字节一致，这是 1511 个文件实测的结论，也有测试盯着这条限制。
- **DataVersion 上限**：认到 `5023`（Minecraft 26.3）。更新的方块会显示成占位色，但结构仍能打开。
- **方块实体预算 300 是经验值**，不是硬规则，可以调。
- **模组方块**：渲染用确定性哈希色；几何校验按原版规则，模组自己的朝向语义可能误报，用 `--skip` 或配置关掉对应规则。
- **`structure_block` 的 legacy `blockData` 格式**（1.13 以前）不支持。
- **没有光照和 AO**：只有平行光 + 环境光，墙角不会变暗，纯色大墙面看起来比游戏里平。
- **动画贴图取第一帧**：水、岩浆、海晶灯、火、传送门都是静止的第一帧。
- **不渲染方块实体**：箱子、旗帜、头颅、潜影盒在原版里没有 JSON 几何，画成纯色方块。
- **没有生物群系差异**：所有带 tint 的面统一用平原的 colormap 采样。

---

## 致谢 / Credits

- 贴图版权归 **Mojang**。本项目不隶属 Mojang，不拥有这些文件，只在构建期抓取用于显示你已经载入的结构里的方块。详见 [`apps/web/public/vanilla/SOURCE.md`](apps/web/public/vanilla/SOURCE.md)。
- 贴图组织方式与版权声明结构参考了 [xm1221/voxel-studio](https://github.com/xm1221/voxel-studio)（MIT）。
- 建筑知识与校验规则来自本仓库 `skills/minecraft-building/SKILL.md` 的前身底本。

Textures are Mojang's copyright. This project is not affiliated with Mojang and does not own them; they are fetched at build time only to show blocks already inside the structures you load.
