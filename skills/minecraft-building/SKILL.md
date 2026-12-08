---
name: minecraft-building
description: >-
  Design, inspect, repair, and validate Minecraft Java structure (.nbt) files and
  worldgen structure/structure_set/template_pool JSON. Covers block orientation
  rules, the 3+2 material principle, gabled roofs and towers, jigsaw dungeons,
  the start_height formula, and the three auto-finishers (stair shapes, pane/fence
  connections, leaf distances). Uses the voxel-buildkit CLI and MCP tools for all
  mechanics — no inline NBT code required.
whenToUse: >-
  Use when the task involves a Minecraft structure file (.nbt), a jigsaw dungeon,
  a worldgen data pack, or "why does my chest/torch/door face the wrong way".
---

# Minecraft building & structure engineering

You are working on **Minecraft Java Edition** structures. All mechanics go through
**voxel-buildkit** — a CLI and an MCP server that read, validate, fix, and render
`.nbt` files. Do not hand-roll NBT parsing; do not write your own validator. The
toolkit already knows the orientation rules, and its findings carry stable codes
you can branch on.

## 0. Pick your surface

| You have | Use |
|---|---|
| MCP tools available (Claude / Cursor / DSH …) | `nbt_*` and `worldgen_lint` tools |
| A shell | `voxel-buildkit <cmd>` |
| Neither | ask the user to run the CLI and paste `--json` output |

The toolkit is **not on npm yet** — it runs from a clone. Build once:

```bash
git clone https://github.com/xm1221/voxel-buildkit
cd voxel-buildkit && pnpm install && pnpm -r build
```

MCP config (point `args` at your clone):

```json
{
  "mcpServers": {
    "voxel-buildkit": {
      "command": "node",
      "args": ["/absolute/path/voxel-buildkit/packages/mcp/dist/server.js"]
    }
  }
}
```

CLI (the build output is executable):

```bash
./packages/cli/dist/main.js info     file.nbt [--json]
./packages/cli/dist/main.js validate file.nbt [--json] [--baseline before.nbt]
./packages/cli/dist/main.js fix      in.nbt -o out.nbt [--json]
./packages/cli/dist/main.js render   file.nbt -o out.svg [--cut-y N] [--slice N]
./packages/cli/dist/main.js worldgen lint <dir> [--json]
./packages/cli/dist/main.js templates [--out DIR]
```

Or symlink it once: `ln -s "$PWD/packages/cli/dist/main.js" ~/.local/bin/voxel-buildkit`
and then use plain `voxel-buildkit …`.

Exit codes: `0` pass, `1` errors or unusable file, `2` bad invocation.

**Always read `validated` in JSON output, not just `ok`.** `ok: true` with
`validated: false` means validation was skipped and the structure is unchecked.

---

## 1. Scope and default parameters

**In scope:** designing or improving `.nbt` structures (huts, towers, dungeons,
ruins, megabuilds); diagnosing and repairing reversed chests, wall torches stuck in
walls, floating decorations, stair corner gaps, unpaired doors and beds, excessive
block entities; auditing data pack `worldgen/structure/`, `structure_set/`, and
`template_pool/` for spawn height, generation step, and salt conflicts.

**Out of scope:** mod Java/Kotlin registration code, GUI work, texture painting.

`DataVersion` reference (default `1.20.1` when unspecified):

| Minecraft | `DataVersion` |
|---|---|
| `1.20.1` (default) | `3465` |
| `1.20.4` | `3700` |
| `1.21.1` | `3955` |
| `1.21.4` | `4189` |
| `26.3` | `5023` |

> Minecraft **26.3** renamed structure palette keys from `Name`/`Properties` to
> `id`/`properties`, and some vanilla files carry plural `palettes` (parallel
> rotation variants). voxel-buildkit detects the dialect per file and writes it
> back the same way, so you do not have to care — but do not "fix" a 26.3 file into
> classic spelling, and do not assume `palette` (singular) exists.

---

## 2. Four things to align before you code

Parse the existing structure first, then settle these. If the user gave only a
broad goal, proceed on the defaults below and state your assumptions.

1. **Scope of change — polish vs rebuild.**
   If the ask is "improve / repair / tweak" and the original already has a complete
   footprint or a characterful silhouette (a ground-level ruin ring, an existing
   hut), **keep the outline and volume**; work on texture, detail, circulation, and
   damage. Do not raise towers or overturn the silhouette on your own initiative.
   Only rebuild aggressively when the original is obviously a half-finished
   homogeneous blob, or the user asked for a reshape.

2. **Block namespace allow-list.**
   Default to vanilla `minecraft:*` only. If the task involves a mod (e.g.
   `hexcasting:*`), use **only** mod block ids that appear in the uploaded structure
   or an explicitly authorised list. **Never invent block ids or property names.**

3. **Lighting and modded directional blocks.**
   Prefer lights with unambiguous orientation and robust rendering:
   `minecraft:lantern`, `minecraft:soul_lantern`, `minecraft:torch` /
   `minecraft:wall_torch`, `minecraft:candle`, `minecraft:glowstone`,
   `minecraft:shroomlight`, `minecraft:end_rod`.
   Avoid modded wall lights with off-centre models that break on paste/rotate
   (for example `hexcasting:amethyst_sconce` — disabled by default unless the user
   explicitly asks and has confirmed the blockstate definition).

4. **Worldgen coupling.**
   Changing a `minecraft:jigsaw`'s relative `Y` or the foundation depth means the
   matching `worldgen/structure/*.json` needs updating. If the user did not ask to
   change spawn frequency, do not touch `structure_set`.

---

## 3. Standard workflow

### Step 1 — Read the baseline, keep it

```bash
voxel-buildkit info original.nbt --json      # assumes the symlink above
```

Read `size`, `dataVersion`, `blocks`, `blockEntities`, `jigsaws`, `blocksByName`.
Keep the input read-only. Never overwrite the original filename; export as
`improved_<name>.nbt` or a version suffix.

MCP: `nbt_info`, then `nbt_list_dir` if you need to see what else is around.

### Step 2 — Design and plan materials (the 3+2 principle)

Before writing a single placement loop, decide the plan's functional zones, height
levels, and material table.

**Silhouette and depth:**
- Roofs use real slopes: `*_stairs` for the pitch, `*_slab` for the ridge cap. Do not
  stack whole blocks into a staircase.
- Walls get at least one block of relief: corner posts / pilasters + recessed infill
  + a cornice of upside-down stairs at the top.
- Ground-hugging micro-ruins (9×9 to 13×13 spell circles and the like): fix the floor
  texture, half-slab gaps, and weathered debris. Resist raising them.

**Material restraint (3+2):** lock **three structural materials** (dark foundation /
corner post + main wall + roof or door frame) plus **one or two logical weathering
variants** (mossy stone or coarse dirt at the base; cracked bricks or slabs at broken
edges; geode layering as `smooth basalt → calcite → amethyst → cluster`).

**Circulation and playability:** corridors 1–3 blocks wide, at least 2–3 blocks
tall; at least 3 blocks of diagonal clearance above stairs; main paths flat and
walkable; no fall-through holes on a required route.

**Block entity budget: `BE <= 300`** for a medium-to-large build. Swap decorative
block entities for plain blocks; keep functional blocks only where they actually
store or connect something. This prevents chunk-load and packet stutter.

Check it: `blockentity-budget` reports the count; raise `max` in config for
deliberate megabuilds rather than disabling the rule.

### Step 3 — Model, then run the three auto-finishers

1. Keep the original `size` and `DataVersion` unless the user asked to expand.
2. Copy every `minecraft:jigsaw` from the baseline **verbatim** — `pos`,
   `Properties`, and `nbt` unchanged — and keep the passage in front of each one
   clear.
3. Preserve chest and container `LootTable` and other key `nbt` payloads.
4. Always run the three finishers at the end:
   - **stair shapes** — recompute `inner_left` / `outer_right` corners the way
     `StairBlock.getStairsShape` does;
   - **pane / fence connections** — recompute the four horizontal connection flags;
   - **leaf distances** — BFS from logs, set `distance` to `1..7`, and set
     `persistent="true"`.

With the CLI these run as part of `fix` (they are on by default; `--no-autofinish`
turns them off). Via MCP, `nbt_fix` runs them unless `autoFinish: false`.

> The finishers are the fix for the three most common "it looks almost right"
> defects. Skipping them is why hand-built structures have triangular gaps at stair
> corners and panes that do not connect.

### Step 4 — Validate; zero errors before delivery

```bash
voxel-buildkit validate structure.nbt --json
```

Every finding has `code`, `message`, `pos`, `block`, `suggestion`. Branch on `code`:

```js
const report = await nbt_validate({ path: "structure.nbt" });
const blocking = report.errors.filter(e => e.code === "chest-facing-blocked");
```

Rules enforced (26 total; run `nbt_rules` for the live list with titles):

**Chests** — `pos + facing` must be air (latch outward); `pos + up` must be air (lid
lifts); the back should rest against a wall (advisory). Barrels are exempt from the
lid rule.

**Wall-mounted blocks** — `wall_torch`, `soul_wall_torch`, `redstone_wall_torch`,
amethyst clusters and buds, ladders: `pos - facing` must be a **full solid block**
(not a slab, stair, pane, or fence), and `pos + facing` must be air.

**Lanterns** — `hanging="true"`: the cell above must be `chain` or a full solid
block. `hanging="false"`: the cell below must be a full solid block.

**Doors and beds** — both halves present, with matching `half` / `part` / `facing`
(and `hinge`, `open`, `powered` for doors).

**Jigsaw and budget** — jigsaw identical to baseline (when a baseline is given);
`BE <= 300`.

If the structure contains a modded connected network (e.g. `hexcasting:akashic_record`),
additionally BFS the 6-neighbourhood to confirm every shelf is connected, its
`facing` points at air, and `dummy` is `Byte(0)`. This is outside the 26 rules;
do it as a custom `module` rule or by inspection.

### Step 5 — Render, cross-check orientation as text, then export

Isometric voxel images **cannot** show a chest latch or a torch's mount clearly.
Do both:

1. Render a preview and look at it:
   ```bash
   voxel-buildkit render structure.nbt -o preview.svg
   voxel-buildkit render structure.nbt -o slice.svg --slice 1     # top-down plan
   voxel-buildkit render structure.nbt -o cut.svg --cut-y 3       # cutaway
   ```
   MCP: `nbt_render_svg` with `slice` or `cutY`. Check for floating blocks, roof
   clipping, blocked openings.
2. Print and read the orientation table: every chest, wall light, button, cluster,
   door, bed, and shelf with `(pos, block, facing, block behind, block in front)`.
   This is the step that catches "placed against the north wall but written
   `facing=north`".
3. Save gzip `.nbt`, then **immediately read it back and validate**:
   ```bash
   voxel-buildkit fix draft.nbt -o final.nbt    # writes, then re-reads and re-validates
   voxel-buildkit validate final.nbt
   ```
   `fix` never claims success without re-reading the file it wrote — rely on that,
   and quote its `after` numbers.

---

## 4. Facing and coordinate reference

Coordinates: `north = (0,0,-1)`, `south = (0,0,+1)`, `west = (-1,0,0)`,
`east = (+1,0,0)`, `up = (0,+1,0)`, `down = (0,-1,0)`.
Horizontal clockwise: `north → east → south → west`.

**back = `pos - facing`; front = `pos + facing`.**

| Block | `facing` points at | Support (full solid) | Front / above clearance | Common trap |
|---|---|---|---|---|
| `chest` / `trapped_chest` / `barrel` | **the latch / door side** | back `pos - facing` against a wall (advisory) | `pos + facing` air; `pos + up` air (barrel exempt) | placed against the north wall but written `facing=north` |
| `wall_torch` / `soul_wall_torch` | **away from the wall** | `pos - facing` full solid | `pos + facing` air | reversed → floating or embedded |
| `amethyst_cluster` / `*_bud` | **crystal tip direction** (6-way) | `pos - facing` full solid | `pos + facing` air | tip inside the opposite block, or grown on a slab |
| `*_stairs` | **the raised (back) side** | — | — | missing `shape` → triangular corner gap |
| `*_button` (`face=wall`) | **the direction it sticks out** | `pos - facing` solid | `pos + facing` air | with `face=floor`/`ceiling`, looking horizontally instead of `pos±y` |
| `lantern` / `soul_lantern` | no `facing`; use `hanging` | `true`: above is `chain` or solid; `false`: below solid | — | floating on an upside-down slab |
| `*_bed` | `foot` → `head` | — | two-cell horizontal span | missing `head`/`foot`, or mismatched `facing` |
| `*_door` | outer face when closed | lower half's `pos + down` should be solid (advisory) | doorway clear | halves disagree on `hinge`/`facing`/`open`/`powered` |
| `minecraft:jigsaw` | `orientation` (12- or 6-way) | — | front passage must be clear | overwritten or blocked while editing |
| `*_fence` / `glass_pane` / `iron_bars` | four-way `north/south/east/west` flags | neighbours decide | — | stale flags → visible gaps |
| `*_leaves` | — | — | — | `distance` out of range, or not `persistent="true"` → decay |

### What counts as "full solid"

**Counts:** stone, planks, bricks, concrete, wool, terracotta, `*_block`,
`*_bricks`, `*_planks`, `*_wool`, `*_concrete`, glass.

**Does not count:** air/water/lava/cobweb; slabs, stairs, doors, beds, buttons,
pressure plates, fences, fence gates, walls, carpets, trapdoors; panes and iron bars;
leaves; torches, lanterns, chain, ladders, chests, hoppers, jigsaw, barrier, light;
amethyst clusters and buds.

### Worked example — chest against the north wall

North wall at `z = 0`, chest at `z = 1`, latch must face into the room (south):

```
pos = (2, 1, 1), facing = south
back  = (2, 1, 0) → wall          OK support
front = (2, 1, 2) → air           OK latch clear
above = (2, 2, 1) → air           OK lid opens
```

Writing `facing = north` puts the latch into the `z = 0` wall. This is the single
most common defect the validator catches (`chest-facing-blocked`).

### Stair shape order

1. Look at the front neighbour `pos + facing`. If it is a stair of the same `half`
   whose `facing` is neither this one nor its opposite, then look at that stair's
   own back `pos - other.facing`; if that is not a same-facing same-half stair, this
   is `outer_left` / `outer_right`.
2. Otherwise look at the back neighbour `pos - facing`; the same reasoning gives
   `inner_left` / `inner_right`.
3. Neither → `straight`.

"Left" means **counter-clockwise from this stair's facing** (`north → west`).

---

## 5. Worldgen reference (1.20.1+)

**Surface formula** (when `project_start_to_heightmap` is set):

```
start_height = Y_jigsaw - Y_ground - 1
```

`Y_ground` is the structure's own natural ground surface (grass/sand/stone top) in
local coordinates; `Y_jigsaw` is the local `Y` of the block named by
`start_jigsaw_name` (use `0` if unset).

Example: ground at local `Y=0`, jigsaw at `Y=3` → `start_height = 2`:

```json
{ "project_start_to_heightmap": "WORLD_SURFACE_WG", "start_height": { "absolute": 2 } }
```

**Never** pin a surface structure to a magic number like `"absolute": 68` without
terrain projection — it floats or buries. `worldgen lint` reports
`structure-hardcoded-start-height` for exactly this.

**Underground and other dimensions** use `"type": "minecraft:uniform"`:

| Situation | Range |
|---|---|
| Overworld underground ruins | `[-32, 10]` |
| Deep dark caverns | `[-48, -18]` |
| Nether cavities | `[34, 90]` |

**`step`, `terrain_adaptation`, `size`:**

| Structure | `step` | `terrain_adaptation` | pool `size` |
|---|---|---|---|
| Surface ruin / tower | `surface_structures` | `beard_thin` | `1` |
| Underground jigsaw dungeon | `underground_structures` | `bury` or `beard_box` | `5..7` |

**`structure_set` distribution:**
- Every `structure_set` needs a **globally unique positive `salt`**. Filling them all
  with `1024` makes structures overwrite each other's placements.
- `random_spread` requires `0 <= separation < spacing`.
- Do not use a large `count` `concentric_rings` for an ordinary structure; use
  `random_spread`.

Audit it:

```bash
voxel-buildkit worldgen lint my_datapack/data/<ns>/worldgen --json
```

MCP: `worldgen_lint`. Codes include `structure-hardcoded-start-height`, `structure-set-salt-duplicate` (cross-file),
`structure-set-separation-order`, `template-pool-element-type-missing`.

> In `template_pool` files the descriptor nests **inside** `element`:
> `elements[i].element.element_type`. Putting `element_type` at the top level of the
> element entry is a real and frequently missed mistake.

---

## 6. Rules you may legitimately switch off

The 26 rules come from the "decorate a map" scenario. Some playstyles deliberately
break them. Switching a rule off is legitimate — but **it always leaves a trace**,
and you must tell the user.

```bash
voxel-buildkit validate build.nbt --skip chest-back-unbacked,leaf-not-persistent
voxel-buildkit validate build.nbt --severity stairs-shape-crack=warn
voxel-buildkit validate build.nbt --no-validate        # exit 0, but marked unvalidated
```

MCP: `skip: ["…"]`, `severity: { "…": "off" }`, `noValidate: true`.

| Situation | Reasonable to turn off |
|---|---|
| Redstone contraptions | `attachment-unsupported` (torches sit in odd places), consider `--preset lenient` |
| Deliberately floating builds (sky islands) | `attachment-unsupported`, `lantern-*-unsupported` |
| Modded wall lights with different orientation semantics | `attachment-front-blocked` |
| Megabuilds | raise `blockentity-budget.options.max` instead of disabling |
| Not a playable structure at all (preview only) | `--no-validate`, and say so |

**When you skip, say so explicitly in your reply.** A user who reads "validated" must
not be looking at a structure that was never checked. If you used `--no-validate`,
state that the structure is unchecked; if you disabled rules, list them.

Do not disable a rule just to make a red report green. Fix the geometry.

---

## 7. Delivery checklist

- [ ] `validate --json` → `ok: true`, and `validated: true`
- [ ] `disabledRules` is empty, or every entry is one you told the user about
- [ ] jigsaw blocks byte-identical to the baseline (if a baseline exists)
- [ ] `blockEntities <= 300`, or the raised limit is stated
- [ ] the three finishers ran (`fix` output shows stair/connector/leaf changes)
- [ ] an isometric preview **and** an orientation table were both reviewed
- [ ] the exported file was re-read after writing and validated clean
- [ ] output named distinctly from the input, original untouched

## 8. What this skill does not do

- It does not write mod registration code.
- It does not draw textures.
- It does not know a mod's custom blockstate semantics; for modded blocks with
  unusual orientation, validate with the relevant rules off and inspect manually.
- It does not support the legacy 1.13-era `blockData` structure format.

When a rule fires and you believe it is a false positive, first check whether the
block is modded or whether the build is intentionally non-standard. If it is a
genuine false positive, mention the rule code and propose turning that specific rule
off for that specific file — do not disable validation wholesale.
