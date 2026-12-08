# Block geometry

How the panel turns a block id into the shape you see, and what it does not do.

## Why this exists

The first version of the renderer drew every block as a `BoxGeometry(1, 1, 1)`
with a single texture. That is fine for stone and completely wrong for everything
else: stairs had no steps, doors had no panel, a fence was a solid wall, and a
crafting table showed its front texture on the top face. None of that was a UV
tuning problem — the geometry was never in the texture. It is in the model JSON
that ships inside the client jar.

## The pipeline

```
blockstate (variants | multipart)
  → model reference + x/y rotation
  → parent chain → { elements, textures }
  → element: from/to in 0..16 → cube space −0.5..0.5
  → face: texture, uv rect, cullface, tintindex, rotation
```

`scripts/derive-geometry.mjs` runs this once over the whole registry and writes
`apps/web/public/geometry/blocks-26.3.json`, which the panel fetches lazily at
startup. The table is deliberately **not** in the JS bundle: it is 1.76 MB raw,
0.15 MB gzipped, and most sessions only look at one structure.

Regenerate it with:

```bash
pnpm fetch-assets        # downloads blockstates + models into .cache/vanilla/registry/
pnpm fetch-geometry      # writes apps/web/public/geometry/blocks-26.3.json
node scripts/derive-geometry.mjs --check   # CI: exits 1 on drift
```

## Coverage

Measured by `node scripts/survey-geometry.mjs`, against Minecraft Java 26.3:

```
1288 blocks, 2883 block models
  blocks with resolvable geometry   1192  (92.5%)
  blocks with non-cubic geometry     767
  blocks with >1 texture             248
  6485 elements, 5829 of them not a full cube
  10872 elements with a per-face rotation
  11616 faces with a cullface
     280 faces with a tintindex
```

**The parser has zero failures.** The 96 blocks that come back without geometry
are all cases where there is no JSON geometry to find:

| Category | Count | What happens in the panel |
| --- | --- | --- |
| Does not render at all (air, water, lava, light, barrier, portal) | 11 | skipped by `isInvisible` |
| Rendered by the game engine (banners, shulker boxes, heads, chests, conduit, decorated pot, moving piston) | 85 | solid box in the palette colour |

That fallback is a single coloured cube — deliberately plain, so a missing model
reads as "no geometry" rather than "wrong texture".

## Two format details that bite

**Model references carry a directory.** A blockstate says
`"model": "minecraft:block/stone"` but the file on disk is `models/block/stone.json`.
Keying the model map by bare filename without stripping `block/` makes every lookup
fail with "model-missing" — the first version of the survey reported 0% coverage
for exactly this reason.

**26.3 allows a texture value to be an object.** 163 entries look like:

```json
"textures": { "all": { "sprite": "minecraft:block/glass", "force_translucent": true } }
```

Not unwrapping `sprite` loses every stained-glass pane and block.

## Why a single-variant block resolves to one model

Vanilla stores weighted alternates. `stone.variants[""]` is an array of four
entries: `stone` / `stone_mirrored`, each at 0° and 180°. They are visually
identical and the game picks one at random.

Drawing all four stacked four coincident cubes on top of each other. The result
was not "slightly wrong": z-fighting between identical faces produced a viewport
that looked **empty**, while the triangle counter still reported a draw. The
resolver now takes the first entry, deterministically.

## Faces, UV, and tint

Each element contributes up to six quads. Every quad carries its own texture, so
one block can use several images — a crafting table uses four.

UV coordinates are authored 0..16 with V increasing downward (image top-left
origin). three.js uses V increasing upward, so V is flipped once, in
`buildGeometry`, rather than in a shader.

**Winding** is counter-clockwise as seen from outside, matching three.js front
faces. All six directions are asserted in `apps/web/test/geometry.test.mjs`.

**Tint.** 38 textures are grayscale in the jar; their colour comes from a biome
colormap selected by `tintindex`. Grass, leaves, vines, ferns, and stems all need
it. The renderer multiplies the texture by the colormap colour, keyed by
`texture#tintindex` so the same texture can appear tinted on one face and
untinted on another. Without this, grass renders grey.

### The witness blocks

These are the blocks whose texture layout makes a UV mistake obvious. The showcase
structure (`examples/samples/showcase.nbt`) places all of them in one row:

| Block | What proves it is right |
| --- | --- |
| `grass_block` | green top, dirt sides with a green fringe — needs tint + per-face textures |
| `furnace` | oven mouth on the side it faces, not on all four |
| `crafting_table` | a tool-marked top surface, not the front panel |
| `pumpkin` | carved face on one side only |
| `tnt` | fuse texture on the top face |
| `oak_stairs` | actual steps, four facings |
| `red_bed` | mattress plus legs, two blocks |
| `oak_door` | thin panel, not a full block |
| `oak_fence` / `glass_pane` | posts and connector arms driven by neighbour state |
| `torch` / `lantern` | narrow post and hanging cage, not a cube |

Screenshots: `docs/screenshots/15-showcase-iso.png` through `18-front.png`.

## Performance

`InstancedMesh` batches blocks that share a model and a blockstate rotation into
one draw call, so the geometry table's size does not translate into draw calls.

Hidden-face culling matters more than batching. Model faces carry a `cullface`
direction; when a full solid block sits on that side the face can never be seen,
so it is dropped before it reaches the GPU. The hidden-face mask is part of the
geometry cache key but only the *count* is part of the batch key, which keeps
buckets at a few dozen rather than a few hundred.

Measured on a 14,211-block structure (`ancient_city/barracks` tiled 3×3):

```
96,354 triangles  =  3.39 quads per block  (6 without culling)
70 draw calls
```

That is a 44% reduction in triangles versus drawing every face. The frame rate in
headless Chromium is not representative — CI runs on SwiftShader, a software
rasteriser, where triangle throughput is the whole cost. On real hardware the
same scene is draw-call-bound at 70 calls.

## What this does not do

- **No lighting or ambient occlusion.** Flat directional + ambient. Corners are not
  darkened, so a wall of one material reads flatter than in game.
- **No animated textures.** Water, lava, sea lanterns, fire, and portals use the
  first frame of their animation, held static. The panel is a structure checker,
  not a game client; a still frame is enough to see what a block is.
- **No entity or block-entity rendering.** Chests, banners, heads, and shulker boxes
  have no JSON geometry at all — the game draws them in code. They render as solid
  boxes.
- **No modded blocks.** A block whose model is not in the vanilla registry falls back
  to a coloured cube, silently. Nothing errors.
- **No biome variation.** One fixed colormap sample (plains) for every tinted face.

## Adding geometry for a new version

1. Bump `VANILLA_VERSION` (or set it in the environment).
2. `pnpm fetch-assets && pnpm fetch-geometry`
3. `node scripts/derive-geometry.mjs --check` — commit the regenerated table.
4. `node scripts/survey-geometry.mjs` — the coverage numbers in this file should be
   updated if they moved materially, and any new failure category explained.
