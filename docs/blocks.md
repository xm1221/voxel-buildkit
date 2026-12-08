# 方块朝向速查 / Block facing reference

Minecraft 结构坐标手性 / structure coordinate handedness：

`north = (0,0,-1)`、`south = (0,0,+1)`、`west = (-1,0,0)`、`east = (+1,0,0)`、`up = (0,+1,0)`、`down = (0,-1,0)`。

水平顺时针 / horizontal clockwise：`north → east → south → west`。

> 记号：`pos` 是方块自身坐标，`facing` 是方块属性。**「背面」= `pos - facing`；「正面」= `pos + facing`。**
> Notation: `pos` is the block's own cell, `facing` its property. **back = `pos - facing`, front = `pos + facing`.**

---

## 完整速查表 / Full reference

| 方块 / Block | `facing` 指向 | 依附支撑（完整实心整格） | 正面/上方净空 | 常见坑 |
|---|---|---|---|---|
| `chest`<br>`trapped_chest`<br>`barrel` | **锁扣 / 正门朝向**<br>latch or door side | 背部 `pos - facing` 宜靠墙（建议级） | `pos + facing` 必须是空气<br>`pos + up` 必须是空气（桶除外） | 靠北墙却写 `facing=north`，锁扣贴墙<br>placed against the north wall but written `facing=north` |
| `wall_torch`<br>`soul_wall_torch`<br>`redstone_wall_torch` | **火把伸出方向**（背离墙）<br>away from the wall | `pos - facing` 必须是完整实心整格 | `pos + facing` 必须是空气 | 写反 → 悬空或插进墙里<br>reversed → floating or embedded |
| `amethyst_cluster`<br>`large/medium/small_amethyst_bud` | **晶尖生长方向**（6 向）<br>crystal tip direction | `pos - facing` 必须是完整实心整格 | `pos + facing` 必须是空气 | 晶尖顶进对面方块，或长在台阶/半砖上<br>tip inside the opposite block |
| `*_stairs` | **楼梯较高侧（背部）方向**<br>the raised (back) side | — | — | 未算 `shape` → 拐角三角形裂缝<br>missing `shape` → corner gap |
| `*_button` (`face=wall`) | **按钮凸出方向**<br>the direction it sticks out | `pos - facing` 必须实心 | `pos + facing` 必须是空气 | `face=floor`/`ceiling` 时误看水平方向 |
| `*_button` (`face=floor`) | 看下方 | `pos + down` 实心 | — | — |
| `*_button` (`face=ceiling`) | 看上方 | `pos + up` 实心 | — | — |
| `lantern`<br>`soul_lantern` | 无 `facing`，看 `hanging` | `hanging=true`：上方须 `chain` 或完整实心块<br>`hanging=false`：下方须完整实心块 | — | 放在倒置半砖上悬空<br>floating on an upside-down slab |
| `*_bed` | 从 `foot` 指向 `head` | — | 双格水平连通 | 缺配对 `head`/`foot`，或两半 `facing` 不一致 |
| `*_door` | 关门时门板外侧面朝向 | 下格 `pos + down` 宜实心（建议级） | 门洞通路留空 | 上下格 `hinge`/`facing`/`open`/`powered` 不一致 |
| `minecraft:jigsaw` | `orientation`（12 向或 6 向） | — | 正前方通道须畅通 | 编辑时覆写或堵死门口 |
| `*_fence`<br>`glass_pane`<br>`iron_bars` | 四向 `north/south/east/west` 连接位 | 邻居决定 | — | 连接位过期 → 出现断口 |
| `*_leaves` | — | — | — | `distance` 越界或未设 `persistent=true` → 脱落 |

---

## 朝向写法的四个例子 / Four worked examples

### 1. 箱子靠北墙 / chest against the north wall

北墙在 `z = 0`，箱子放 `z = 1`，锁扣要朝屋里（南）：

```json
{ "pos": [2, 1, 1], "state": { "Name": "minecraft:chest", "Properties": { "facing": "south" } } }
```

- `pos - facing` = `(2,1,0)` → 北墙 ✓ 背部有支撑
- `pos + facing` = `(2,1,2)` → 屋里 ✓ 锁扣朝空气
- `pos + up` = `(2,2,1)` → 空气 ✓ 盖子能开

写成 `facing=north` 就是反的：锁扣顶进 `z=0` 的墙。**这是最高频的错误。**

### 2. 墙火把 / wall torch

墙在 `x = 0`，火把放 `x = 1`，火把要背离墙（朝东）：

```json
{ "state": { "Name": "minecraft:wall_torch", "Properties": {
  "facing": "east", "torch": "minecraft:wall_torch"
} } }
```

- `pos - facing` = `(0, y, z)` → 墙 ✓ 有支撑
- `pos + facing` = `(2, y, z)` → 空气 ✓ 不顶对面

### 3. 吊灯 / hanging lantern

```json
// 铁链
{ "pos": [3, 5, 3], "state": { "Name": "minecraft:chain", "Properties": { "axis": "y" } } },
// 灯笼挂在链子下面
{ "pos": [3, 4, 3], "state": { "Name": "minecraft:lantern", "Properties": {
  "hanging": "true", "waterlogged": "false"
} } }
```

灯笼的 `pos + up` = `(3,5,3)`，是 `chain` → 合规。

### 4. 楼梯拐角 / stair corner

两段楼梯相交时，`shape` 要按邻居算，不能全写 `straight`：

```
(5,1,1) facing=north   +  (5,1,2) facing=east
```

按 `StairBlock.getStairsShape`，`(5,1,1)` 应为 `inner_right`。写 `straight` 就会在拐角露出一个三角形缝隙。

---

## 依附支撑的判定标准

**算**完整实心整格 / counts as full solid：

- 石头、木板、砖、混凝土、羊毛、陶瓦这类整方块
- `*_block`、`*_bricks`、`*_planks`、`*_wool`、`*_concrete`
- 玻璃（`minecraft:glass`、染色玻璃）

**不算** / does not count：

- 空气、水、岩浆、蜘蛛网
- 台阶、楼梯、门、床、按钮、压力板、栅栏、栅栏门、墙、地毯、活板门
- 玻璃板、铁栏杆
- 树叶
- 火把、灯笼、铁链、梯子、箱子、漏斗、拼图块、屏障、光源
- 紫水晶簇与各级芽

完整清单在 `packages/core/src/grid.ts` 的 `NON_FULL_SOLIDS` 与 `NON_FULL_SUFFIXES`。

---

## 楼梯 shape 的计算规则

`StairBlock.getStairsShape()` 的判定顺序（与 `packages/core/src/grid.ts` 的 `autoStairShapes` 一致）：

1. 看**正面**邻居 `pos + facing`：若是同 `half` 的楼梯，且它的 `facing` 不是本格的 facing、也不是其反向 →
   看它背面 `pos - other.facing` 那格是否不是同朝向同 half 的楼梯 →
   是则 `outer_left` / `outer_right`（按 `other.facing` 相对本格 facing 是逆时针还是顺时针）
2. 否则看**背面**邻居 `pos - facing`：同理得 `inner_left` / `inner_right`
3. 都不满足 → `straight`

`outer_left` / `inner_left` 的"左"指**相对本格 facing 的逆时针侧**（`north → west`）。

---

## 方块实体预算

`BE <= 300` 是中型建筑的经验上限。计数方式：任何在结构 `blocks[].nbt` 里带 `nbt` 字段的方块。

常见带 BE 的方块：箱子、陷阱箱、桶、漏斗、熔炉、烟熏炉、高炉、酿造台、附魔台、告示牌、床、刷怪笼、命令方块、拼图块（`minecraft:jigsaw` 本身不带 BE）、旗帜。

用 `--severity blockentity-budget=warn` 或配置里的 `options.max` 调整上限，见 [rules.md](rules.md#blockentity-budget-的参数--options)。
