# 校验规则 / Validation rules

全部 26 条规则由 `packages/core/src/rules/catalog.ts` 定义。`code` 是**契约**：配置文件、CLI `--skip`、MCP 参数、面板开关全靠它，永不改名。

All 26 rules are defined in `packages/core/src/rules/catalog.ts`. `code` is a **contract** — config files, `--skip`, MCP arguments, and the panel all key off it, and it never changes.

- `默认` / `default` 是 `recommended` 预设下的级别。
- `自动修` / `fix` 表示 `autofix` 能修（且只有该规则处于 `error` 级别时才会动手）。
- 级别：`error` 阻断（退出码 1）、`warn` 建议、`off` 关闭。

---

## 规则表 / Rule table

| code | 规则 / Rule | 默认 Default | 自动修 Fix |
|---|---|---|---|
| `chest-facing-blocked` | 箱子锁扣朝向被堵 / Chest latch faces a wall | error | ✓ |
| `chest-facing-invalid` | 箱子的 facing 不合法 / Chest facing is invalid | error | ✓ |
| `chest-lid-blocked` | 箱子上方被压住 / Something sits on the chest lid | error | ✓ |
| `chest-back-unbacked` | 箱子背部没贴实心块 / Chest back is not against a full block | warn | — |
| `attachment-unsupported` | 火把/梯子/晶簇背后悬空 / Torch, ladder, or cluster has no wall behind it | error | ✓ |
| `attachment-facing-missing` | 依附方块缺 facing / Attached block has no facing | error | ✓ |
| `attachment-front-blocked` | 依附方块正面被堵 / Attached block front is blocked | error | ✓ |
| `lantern-hanging-unsupported` | 吊灯上方没支撑 / Hanging lantern has no support above | error | ✓ |
| `lantern-standing-unsupported` | 灯笼下方没支撑 / Standing lantern has no support below | error | ✓ |
| `button-unsupported` | 按钮没有贴面 / Button is not attached | error | ✓ |
| `door-unpaired` | 门缺配对的一半 / Door is missing its other half | error | ✓ |
| `door-half-mismatch` | 门的两半属性不一致 / Door halves disagree | error | ✓ |
| `bed-unpaired` | 床缺配对的一半 / Bed is missing its other half | error | ✓ |
| `bed-half-mismatch` | 床的两半不一致 / Bed halves disagree | error | ✓ |
| `bed-facing-invalid` | 床的 facing 不合法 / Bed facing is invalid | error | ✓ |
| `stairs-shape-crack` | 楼梯拐角有三角形裂缝 / Stairs leave a corner gap | error | ✓ |
| `pane-connection-stale` | 玻璃板/铁栏杆连接过期 / Pane or bar connection is stale | error | ✓ |
| `fence-connection-stale` | 栅栏连接过期 / Fence connection is stale | error | ✓ |
| `leaf-distance-range` | 树叶 distance 越界 / Leaf distance is out of range | error | ✓ |
| `leaf-not-persistent` | 树叶没设 persistent / Leaf is not persistent | warn | ✓ |
| `jigsaw-mismatch` | 拼接块与基线不一致 / Jigsaw blocks differ from baseline | error | — |
| `jigsaw-front-blocked` | 拼接块前方被堵 / Jigsaw front is blocked | error | ✓ |
| `blockentity-budget` | 方块实体超预算 / Too many block entities | error | — |
| `block-banned` | 用了禁止的方块 / Banned block used | error | — |
| `block-unknown` | 方块 ID 不在原版清单里 / Block id is not in the vanilla list | warn | — |
| `structure-empty` | 结构是空的 / The structure is empty | error | — |

### blockentity-budget 的参数 / options

| 参数 / option | 类型 | 默认 | 说明 |
|---|---|---|---|
| `max` | number | `300` | 允许的方块实体上限 / maximum allowed block entities |

---

## 每条规则在防什么 / What each rule prevents

### chest-facing-blocked

箱子的锁扣朝向那一格必须是空气。写反（比如靠北墙放却写 `facing=north`）会让锁扣贴进墙里，箱子打不开，视觉上也像嵌进了石头。

The cell the chest latch faces must be air. Getting it wrong (placed against the north wall but written `facing=north`) presses the latch into the wall: the chest cannot open.

### chest-lid-blocked

箱子上方必须是空气，否则盖子掀不开。`minecraft:barrel` 不受此限制（它从上方开，没有盖子动画）。

The cell above a chest must be air. Barrels are exempt — they have no lid animation.

### attachment-unsupported

`wall_torch`、`soul_wall_torch`、`redstone_wall_torch`、梯子、紫水晶簇与各级芽，都必须背靠**完整实心整格**。台阶、楼梯、玻璃板、栅栏、树叶都不算。

Wall torches, ladders, and amethyst clusters/buds need a full solid block behind them. Stairs, slabs, panes, fences, and leaves do not count.

### lantern-hanging / standing-unsupported

`hanging="true"` 的灯笼上方必须是铁链或完整实心块；`hanging="false"` 的下方必须是完整实心块。放在倒置半砖或台阶上会悬空。

A hanging lantern needs chain or a full block above; a standing one needs a full block below.

### door-unpaired / bed-unpaired

门必须上下两格成对（`half` 为 `lower` / `upper`，且是同一种门）。床必须有 `head` 和 `foot` 且 `facing` 相同。结构方块导出时丢掉一半，进游戏就是半扇门/半张床。

Doors need both halves; beds need head and foot with matching facing. Lose one half in an export and the game shows a broken door or bed.

### stairs-shape-crack

相邻楼梯的 `shape` 必须按原版 `StairBlock.getStairsShape` 计算。全写 `straight` 会在拐角露出三角形裂缝。

Neighbouring stairs need their `shape` recomputed the way `StairBlock.getStairsShape` does. Hardcoding `straight` leaves a triangular gap at corners.

### pane-connection-stale / fence-connection-stale

玻璃板、铁栏杆、栅栏的 `north/south/east/west` 连接位必须与邻居一致。

Pane, bar, and fence connection flags must agree with neighbours.

### leaf-distance-range

树叶的 `distance` 必须在 `1..7`，否则加载后会异常脱落。

Leaf `distance` must be 1..7 or leaves decay unexpectedly.

### jigsaw-mismatch

给了 `--baseline` 时，所有 `minecraft:jigsaw` 的位置、`Properties`、`nbt` 必须与基线逐字一致。改结构时不小心覆写 jigsaw 是最常见的拼图失效原因。

With `--baseline`, every jigsaw must match exactly. Accidentally overwriting one is the most common cause of pieces failing to connect.

### blockentity-budget

单个结构里方块实体（箱子、漏斗、熔炉、告示牌…）太多会拖慢区块加载与网络发包。中型建筑 300 是合理上限。

Too many block entities in one structure slows chunk loading. 300 is a sensible ceiling for a medium build.

---

## 什么时候你该关掉某条规则 / When to turn a rule off

校验规则来自"往地图里摆装饰"这个场景。有些合法玩法故意违反它们，这时候关掉比硬改结构合理。**关掉会留痕**：CLI 的 `--json` 里有 `disabledRules`，面板顶部会显示"当前已关闭 N 条规则"。

The rules come from the "decorate a map" scenario. Some legitimate builds deliberately break them, and switching the rule off is more sensible than mangling the structure. **Turning a rule off leaves a trace**: `--json` reports `disabledRules` and the panel shows how many are off.

### 红石机器 / Redstone contraptions

红石机器里大量"看起来悬空"的方块其实是靠红石信号、粘性活塞或脚手架支撑的，原版结构校验一律看不懂。

- 关掉 `attachment-unsupported`（火把常放在机器内部的特殊位置）
- 关掉 `leaf-not-persistent`
- 考虑整体用 `--preset lenient`，再单独把真正在意的规则调回 `error`

Redstone machines contain many blocks that *look* unsupported but are held by signals, sticky pistons, or scaffolding. Turn off `attachment-unsupported`, and consider `--preset lenient` plus re-enabling the few rules you care about.

### 浮空岛 / 悬空装饰 / Floating islands

刻意悬浮的建筑必然触发依附类规则。

```
voxel-buildkit validate my_sky_island.nbt \
  --severity attachment-unsupported=off \
  --severity lantern-standing-unsupported=off \
  --severity lantern-hanging-unsupported=off
```

Deliberately floating builds will always trip the attachment rules. Switch them off per build.

### 模组方块 / Modded blocks

`hexcasting:amethyst_sconce` 这类模组的壁挂灯在结构粘贴/旋转时朝向语义和原版不同，几何校验会误报。

- 关掉 `attachment-front-blocked`
- 加 `--severity block-unknown=off` 如果你不想看见"不认识这个方块"的提示

Modded wall-mounted lights often use orientation semantics that differ from vanilla, so geometry checks misfire. Turn off `attachment-front-blocked`.

### 故意做大 / Deliberately large builds

巨构的方块实体会自然超过 300。

```json
{
  "extends": "recommended",
  "rules": {
    "blockentity-budget": { "severity": "warn", "options": { "max": 2000 } }
  }
}
```

Mega-builds naturally exceed 300 block entities. Raise `max` instead of disabling the rule, so the report still tells you the number.

### 完全不校验 / Skip validation entirely

做实验、只想看渲染图、或文件本身不是给人玩的：

```bash
voxel-buildkit validate hall.nbt --no-validate     # 退出码 0，第一行固定是跳过警告
voxel-buildkit validate hall.nbt --no-validate --json   # {"validated": false, "skipped": true, ...}
```

`--no-validate` 的返回永远带 `validated: false`。**任何调用方都不该把 `ok: true` 当作"结构干净"**，必须同时看 `validated`。

`--no-validate` always returns `validated: false`. **No caller should treat `ok: true` as "clean"** without also checking `validated`.

---

## 自定义规则 / Custom rules

### 声明式 / Declarative

```json
{
  "extends": "recommended",
  "rules": {
    "blockentity-budget": { "severity": "warn", "options": { "max": 800 } },
    "lantern-hanging-unsupported": "off"
  },
  "custom": [
    {
      "code": "no-floating-torches-in-hall",
      "title": { "zh": "大厅内不许有悬空火把", "en": "No floating torches in the hall" },
      "severity": "warn",
      "when": {
        "block": "minecraft:torch",
        "region": { "y": [0, 4] }
      },
      "require": { "below": "solid" }
    }
  ]
}
```

支持的匹配条件 / matching conditions：

| 字段 | 作用 |
|---|---|
| `when.block` | 单个方块 id 或 id 数组 / one block id or an array |
| `when.blockSuffix` | 按后缀匹配，如 `"_stairs"` / suffix match |
| `when.region.x/y/z` | `[min, max]` 闭区间 / inclusive range |

支持的要求 / requirements（一条规则用一种）：

| 字段 | 作用 |
|---|---|
| `require.below` | `"solid"` / `"air"` / 具体方块 id |
| `require.above` | 同上 |
| `require.neighbours` | `{ "north": "solid", ... }` 逐方向检查 |
| `require.adjacentTo` | 六个方向里至少一个是指定方块之一 |
| `forbid: true` | 匹配到的方块直接算违规 |
| `maxCount` | 匹配数量上限 |

### JS 逃生舱 / JS escape hatch

复杂逻辑（连通性 BFS、依赖多项属性的计算）用模块：

```json
{
  "custom": [
    { "code": "my-rule", "title": { "zh": "自定义", "en": "Custom" }, "severity": "warn", "module": "./my-rule.mjs" }
  ]
}
```

```js
// my-rule.mjs — 默认导出一个 (grid) => Finding[] 函数
export default function (grid) {
  const out = [];
  if (grid.sx > 64) out.push({ message: "too wide", pos: [0, 0, 0] });
  return out;
}
```

返回项只需要 `message`，可选 `pos` 与 `block`。`code` 由配置里的 `code` 提供。

**加载失败不会中断校验**：报一条 `custom-rule-load-failed` 警告，其余规则照常跑完，退出码按其余规则决定。运行期抛异常同样处理。

Only `message` is required; `pos` and `block` are optional. **A load failure never stops validation** — it emits a `custom-rule-load-failed` warning and everything else still runs.

---

## 预设 / Presets

| 预设 | 行为 |
|---|---|
| `strict` | 全部规则按 `error` 跑 |
| `recommended` | 上表的默认级别（推荐） |
| `lenient` | 几何类降为 `warn`，只保留真正会崩的为 `error` |

`lenient` 降级的规则：`chest-back-unbacked`、`stairs-shape-crack`、`pane-connection-stale`、`fence-connection-stale`、`leaf-not-persistent`、`leaf-distance-range`、`block-unknown`、`blockentity-budget`、`jigsaw-front-blocked`。

---

## 配置查找顺序 / Config resolution

优先级从低到高 / lowest to highest:

1. 预设默认 / preset defaults
2. `extends` 链 / the `extends` chain（可以是预设名，也可以是另一个配置文件路径）
3. 本文件自己的 `rules`
4. CLI `--severity` / MCP `severity`
5. CLI `--skip` / MCP `skip`（最高，等价于 `off`）

`.voxelbuildkit.json` 从当前目录向上查找；`--rules <path>` 指定则只用指定的那份。

`.voxelbuildkit.json` is searched upward from the current directory; `--rules <path>` overrides the search.
