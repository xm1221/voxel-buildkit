# Worldgen 结构配置速查 / Worldgen reference

覆盖 `worldgen/structure/`、`worldgen/structure_set/`、`worldgen/template_pool/` 三类文件。`voxel-buildkit worldgen lint <dir>` 会一次性审计整个目录。

Covers the three data-pack folders. `voxel-buildkit worldgen lint <dir>` audits a whole directory at once.

---

## 1. start_height 公式 / the start_height formula

**核心公式 / the formula:**

```
start_height = Y_jigsaw - Y_ground - 1
```

- `Y_ground`：结构自身天然地面层（草/沙/石基顶面）在结构局部坐标里的 `Y`
- `Y_jigsaw`：`start_jigsaw_name` 指向的那个拼图块的局部 `Y`（没有则按 `0` 算）

这样算出来的结构，地面正好和世界天然地表齐平。

Derivation: the jigsaw sits at local `Y_jigsaw`, the structure's own ground surface at local `Y_ground`, and the projected start anchors one block below the piece origin.

### 算例 1：地表小屋 / worked example, surface cabin

结构里：地面在局部 `Y=0`，`minecraft:jigsaw` 在局部 `Y=3`。

```
start_height = 3 - 0 - 1 = 2
```

```json
{
  "project_start_to_heightmap": "WORLD_SURFACE_WG",
  "start_height": { "absolute": 2 }
}
```

结构落地后，它的 `Y=0` 地面层正好压在世界地表上。

### 算例 2：jigsaw 在地面同层

地面 `Y=0`，jigsaw 也在 `Y=0`：

```
start_height = 0 - 0 - 1 = -1
```

`start_height` 可以是负数，这很正常——它把结构整体下移一格，让 jigsaw 底对齐地表。

`start_height` may be negative; that is normal, it drops the piece so the jigsaw's underside meets the surface.

### 算例 3：地基下沉的建筑

地基占 `Y=0..2`，可站立地面在 `Y=3`，jigsaw 在 `Y=6`：

```
start_height = 6 - 3 - 1 = 2
```

**禁止**给地表结构写死一个大数字（如 `"absolute": 68`）却不开启地形投影——那会让结构悬空或整个埋进地里。`worldgen lint` 会报 `structure-hardcoded-start-height`。

**Never** pin a surface structure to a magic height like `"absolute": 68` without `project_start_to_heightmap`. `worldgen lint` reports `structure-hardcoded-start-height` for exactly this.

---

## 2. 地下与特殊维度 / underground and other dimensions

地下结构不该用 `WORLD_SURFACE_WG`，改用 `uniform` 区间：

```json
{
  "start_height": {
    "type": "minecraft:uniform",
    "min_inclusive": { "absolute": -32 },
    "max_inclusive": { "absolute": 10 }
  }
}
```

| 场景 | 推荐区间 |
|---|---|
| 主世界地下遗迹 | `[-32, 10]` |
| 深暗溶洞 | `[-48, -18]` |
| 下界空腔 | `[34, 90]` |
| 末地外岛 | `[40, 70]` |

---

## 3. step 与 terrain_adaptation

| 结构类型 | `step` | `terrain_adaptation` | 拼图池 `size` |
|---|---|---|---|
| 地表废墟 / 塔 | `surface_structures` | `beard_thin` | `1` |
| 地表小屋 / 村庄房屋 | `surface_structures` | `beard_thin` | `1` |
| 地下大型拼图地牢 | `underground_structures` | `bury` 或 `beard_box` | `5..7` |
| 水下结构 | `surface_structures` | `beard_thin` | `1` |
| 要塞 | `strongholds` | — | — |

合法 `step` 值：`surface_structures`、`underground_structures`、`strongholds`、`underground_decoration`、`fluid_springs`、`top_layer_modification`、`air`、`lakes`、`noise`、`predicates`。

合法 `terrain_adaptation` 值：`none`、`beard_thin`、`beard_box`、`bury`、`encapsulate`。

`worldgen lint` 会拒绝拼错的 `step`（`structure-step-unknown`）和 `terrain_adaptation`（`structure-terrain-adaptation-unknown`）。

---

## 4. structure_set 分布与性能

### salt 必须全局唯一

每个 `structure_set` 的 `placement.salt` 必须是**正整数**且**全数据包唯一**。全填 `1024` 会让不同结构在同一个 chunk 里互相顶替。

Every `structure_set` needs its own positive `salt`. Two sets sharing one salt overwrite each other's placements.

```json
{ "placement": { "type": "minecraft:random_spread", "spacing": 32, "separation": 8, "salt": 1938641 } }
```

`worldgen lint` 报 `structure-set-salt-duplicate`（跨文件比对）与 `structure-set-salt-invalid`。

### separation < spacing

`random_spread` 必须满足 `0 <= separation < spacing`。相等或更大意味着结构可能重叠。

```json
// ✗ separation == spacing
{ "spacing": 32, "separation": 32 }

// ✓
{ "spacing": 32, "separation": 8 }
```

`worldgen lint` 报 `structure-set-separation-order`。

### 不要滥用 concentric_rings

`concentric_rings` 是为要塞这种"固定环带分布"设计的。普通结构用 `random_spread`。`count` 上千会显著拖慢世界生成。

`concentric_rings` is for strongholds. Ordinary structures want `random_spread`; a huge `count` slows world generation noticeably.

---

## 5. template_pool 完整性

```json
{
  "name": "voxel_buildkit:timber_cabin",
  "fallback": "minecraft:empty",
  "elements": [
    {
      "weight": 1,
      "element": {
        "element_type": "minecraft:single_pool_element",
        "location": "voxel_buildkit:timber_cabin",
        "processors": "minecraft:empty",
        "projection": "rigid"
      }
    }
  ]
}
```

必须有的字段：

- `fallback`（建议 `minecraft:empty`）
- `elements` 非空数组
- 每个 element 的 `element.element_type`
- `single_pool_element` 的 `element.location`

`worldgen lint` 对应：`template-pool-fallback-missing`、`template-pool-empty`、`template-pool-element-type-missing`、`template-pool-location-missing`、`template-pool-weight-invalid`。

> 注意 `element_type` 嵌在 `element` 对象里，不是直接在顶层。写错位置会被报出来。
> Note the descriptor nests under `element`, not at the top level.

---

## 6. 完整可用示例

见仓库 `examples/worldgen/`：

```
examples/worldgen/
├── structure/timber_cabin.json
├── structure_set/timber_cabins.json
└── template_pool/timber_cabin.json
```

三个文件互相引用，`voxel-buildkit worldgen lint examples/worldgen` 零发现。

---

## 7. lint 规则一览 / lint codes

| code | 级别 | 说明 |
|---|---|---|
| `structure-type-missing` | error | 缺 `type` |
| `structure-step-unknown` | error | `step` 值非法 |
| `structure-terrain-adaptation-unknown` | error | `terrain_adaptation` 值非法 |
| `structure-hardcoded-start-height` | error | 地表结构写死高度且无地形投影 |
| `structure-start-height-mismatch` | warning | 与按几何推算的值不符 |
| `structure-start-height-missing` | error | 开了投影却没写 `start_height` |
| `structure-size-invalid` | error | `size` 不是正整数 |
| `structure-set-separation-order` | error | `separation >= spacing` |
| `structure-set-separation-negative` | error | `separation` 为负 |
| `structure-set-salt-invalid` | error | `salt` 不是正整数 |
| `structure-set-salt-duplicate` | error | salt 与其他 `structure_set` 撞车 |
| `structure-set-weight-invalid` | error | `weight < 1` |
| `structure-set-structure-missing` | error | 缺 `structure` id |
| `structure-set-concentric-count` | warning | `concentric_rings` 的 `count` 过大 |
| `template-pool-fallback-missing` | warning | 缺 `fallback` |
| `template-pool-empty` | error | 没有 element |
| `template-pool-weight-invalid` | error | element 的 `weight < 1` |
| `template-pool-element-type-missing` | error | 缺 `element_type` |
| `template-pool-location-missing` | error | `single_pool_element` 缺 `location` |
| `worldgen-kind-unknown` | warning | 判断不出文件类型 |
