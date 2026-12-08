/**
 * Hand-written chest geometry.
 *
 * Chests are the one block shape this project has to author by hand. In Java
 * edition a chest has no `elements` in any model JSON — the client builds it in
 * code — so `derive-geometry.mjs` cannot find it, and the renderer falls back to a
 * flat coloured cube.
 *
 * That fallback defeats the most important chest rule. `chest-facing-blocked` is
 * about which way the *latch* points; highlighting a featureless cube tells a
 * beginner nothing. So the shape is reconstructed here, from the same box layout
 * the vanilla entity model uses.
 *
 * ## Source of truth
 *
 * The vanilla chest model is three boxes, each unwrapped with the standard
 * Minecraft box-UV rule for a box of size (w, h, d) at texture offset (u, v):
 *
 *   up    (u+d,       v    )  size (w, d)
 *   down  (u+d+w,     v    )  size (w, d)
 *   north (u+d,       v+d  )  size (w, h)
 *   south (u+d+w+d,   v+d  )  size (w, h)
 *   west  (u,         v+d  )  size (d, h)
 *   east  (u+d+w,     v+d  )  size (d, h)
 *
 * with:
 *
 *   body  offset (0, 19)  size (14, 10, 14)
 *   lid   offset (0,  0)  size (14,  5, 14)
 *   knob  explicit, see `LATCH_UV` — the latch is not a box unwrap
 *
 * Checked against `assets/minecraft/textures/entity/chest/normal.png` (64×64):
 * the opaque regions in that sheet are exactly x 14..41 / y 0..13 (lid up+down),
 * x 0..55 / y 14..18 (lid sides), x 14..41 / y 19..32 (body up+down), x 0..55 /
 * y 33..42 (body sides) and a 6×5 patch at the origin for the knob. The numbers
 * below are derived from those rectangles, not guessed.
 *
 * ## Coordinates
 *
 * Geometry is authored in 16ths of a block, the same space as a model JSON
 * `from` / `to`, and converted to cube space by the generator. The chest body
 * spans 1..15 rather than 0..16 so two chests side by side still show a seam.
 *
 * ## Limitations
 *
 * Only `type=single` is modelled. Double chests use the `_left` / `_right` sheets
 * with a 15-wide lid, and are drawn here as two single chests; the seam between
 * them is visible where vanilla would have none. Documented in docs/geometry.md.
 */

/** Convert a pixel coordinate on the 64×64 sheet to the 0..16 UV space. */
const PX = (n) => n / 4;

/**
 * UV rect of the latch art, in pixels.
 *
 * The chest sheet's top-left 6×5 patch is a standalone greyscale drawing of the
 * latch; it is not part of any box unwrap, so it cannot come out of `boxUV`. Using
 * the lid's UV here instead (the obvious mistake) paints a scrap of plank texture
 * and the latch stops reading as a latch at all.
 *
 * Verified against normal.png: (0,0)..(5,4) is greyscale (r=g=b, 0..205), while
 * every neighbouring region is brown plank.
 */
const LATCH_UV = { u: 0, v: 0, w: 6, h: 5 };

/**
 * Build the six face UV rects for one vanilla box.
 *
 * @param {number} u texture offset x, in pixels
 * @param {number} v texture offset y, in pixels
 * @param {number} w box width
 * @param {number} h box height
 * @param {number} d box depth
 */
function boxUV(u, v, w, h, d) {
  return {
    up: [PX(u + d), PX(v), PX(u + d + w), PX(v + d)],
    down: [PX(u + d + w), PX(v), PX(u + d + w + w), PX(v + d)],
    north: [PX(u + d), PX(v + d), PX(u + d + w), PX(v + d + h)],
    south: [PX(u + d + w + d), PX(v + d), PX(u + d + w + d + w), PX(v + d + h)],
    west: [PX(u), PX(v + d), PX(u + d), PX(v + d + h)],
    east: [PX(u + d + w), PX(v + d), PX(u + d + w + d), PX(v + d + h)],
  };
}

/**
 * Attach a texture name to every face of a UV block.
 *
 * @param {Record<string, number[]>} uv
 * @param {string} texture
 */
function paint(uv, texture) {
  return Object.fromEntries(Object.entries(uv).map(([face, rect]) => [face, [texture, ...rect]]));
}

/**
 * The chest, in its canonical orientation: latch on the north (−Z) face.
 *
 * The four `facing` values are handled by rotating this model, which is what the
 * `y` value on each blockstate variant does in the generated table.
 */
export function chestModel(name, sheet) {
  const body = paint(boxUV(0, 19, 14, 10, 14), sheet);
  const lid = paint(boxUV(0, 0, 14, 5, 14), sheet);

  // The latch face gets the whole latch patch. The other five faces get a slice of
  // the same patch's rim so the protrusion does not read as a floating white card.
  const latchRect = [PX(LATCH_UV.u), PX(LATCH_UV.v), PX(LATCH_UV.u + LATCH_UV.w), PX(LATCH_UV.v + LATCH_UV.h)];
  const rimRect = [PX(0), PX(0), PX(1), PX(LATCH_UV.h)];
  const knob = {
    north: [sheet, ...latchRect],
    south: [sheet, ...rimRect],
    up: [sheet, ...rimRect],
    down: [sheet, ...rimRect],
    east: [sheet, ...rimRect],
    west: [sheet, ...rimRect],
  };

  return {
    name,
    elements: [
      // Body: 1..15 so neighbours keep a visible seam, and 0..10 tall.
      { from: [1, 0, 1], to: [15, 10, 15], faces: body },
      // Lid: overlaps the body by one unit at y=9 so no gap shows when closed.
      { from: [1, 9, 1], to: [15, 14, 15], faces: lid },
      // Latch: 2 wide, 4 tall, centred on x, sticking 0.5 past the body's north
      // face at z=1. Protruding is the whole point — the shadow line is what makes
      // a latch readable at this scale.
      { from: [7, 7, 0.5], to: [9, 11, 1], faces: knob },
    ],
  };
}

/**
 * Rotation that puts the latch on the requested side.
 *
 * The canonical model faces north; these are the vanilla clockwise y rotations
 * that carry −Z onto each direction (x' = x·cos − z·sin, z' = x·sin + z·cos):
 * y=90 turns north into east (+X), y=270 turns north into west (−X).
 */
export const FACING_ROTATION = { north: 0, east: 90, south: 180, west: 270 };

/**
 * Every chest-family block, and which sheet it paints with.
 *
 * The copper variants are the same three boxes with a different sheet, so they
 * cost nothing beyond this table.
 */
export const CHEST_BLOCKS = [
  { block: "minecraft:chest", sheet: "entity/chest/normal" },
  { block: "minecraft:trapped_chest", sheet: "entity/chest/trapped" },
  { block: "minecraft:ender_chest", sheet: "entity/chest/ender" },
  { block: "minecraft:copper_chest", sheet: "entity/chest/copper" },
  { block: "minecraft:exposed_copper_chest", sheet: "entity/chest/copper_exposed" },
  { block: "minecraft:weathered_copper_chest", sheet: "entity/chest/copper_weathered" },
  { block: "minecraft:oxidized_copper_chest", sheet: "entity/chest/copper_oxidized" },
  { block: "minecraft:waxed_copper_chest", sheet: "entity/chest/copper" },
  { block: "minecraft:waxed_exposed_copper_chest", sheet: "entity/chest/copper_exposed" },
  { block: "minecraft:waxed_weathered_copper_chest", sheet: "entity/chest/copper_weathered" },
  { block: "minecraft:waxed_oxidized_copper_chest", sheet: "entity/chest/copper_oxidized" },
];

/** Model names, one per distinct sheet. */
export function chestModels() {
  const sheets = new Map();
  for (const { block, sheet } of CHEST_BLOCKS) {
    if (!sheets.has(sheet)) sheets.set(sheet, `hand/chest_${block.replace("minecraft:", "")}`);
  }
  return [...sheets.entries()].map(([sheet, name]) => ({ sheet, ...chestModel(name, sheet) }));
}

/**
 * Blockstate entries for the chest family.
 *
 * Keyed by `facing` only — deliberately not by `facing` *and* `type` — so a chest
 * with `type=left` still resolves to the single model instead of falling through
 * to no geometry. An empty key covers a chest whose state is missing entirely.
 *
 * @param {(sheet: string) => number} modelIdFor resolves a sheet to a model index
 */
export function chestBlockStates(modelIdFor) {
  const states = {};
  for (const { block, sheet } of CHEST_BLOCKS) {
    const model = modelIdFor(sheet);
    const variants = { "": [{ m: model }] };
    for (const [facing, y] of Object.entries(FACING_ROTATION)) {
      variants[`facing=${facing}`] = [y === 0 ? { m: model } : { m: model, y }];
    }
    states[block] = { v: variants };
  }
  return states;
}
