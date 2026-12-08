/**
 * Hand-written half of `packages/core/src/palette.ts`.
 *
 * `scripts/derive-palette.mjs` emits the generated data tables (`BLOCK_COLORS`,
 * `VANILLA_BLOCKS`) and appends this file verbatim. Everything here is behaviour
 * and curated colour choices, so it lives in source control and is never
 * regenerated.
 */

/**
 * Colours for blocks that are deliberately not in `BLOCK_COLORS`, either because
 * they have no model texture (air) or because their look comes from a renderer.
 */
export const SPECIAL_COLORS: Readonly<Record<string, Rgb>> = {
  "minecraft:air": [0, 0, 0],
  "minecraft:cave_air": [0, 0, 0],
  "minecraft:void_air": [0, 0, 0],
  "minecraft:structure_void": [0, 0, 0],
  "minecraft:barrier": [200, 60, 60],
  "minecraft:light": [255, 240, 160],
  "minecraft:jigsaw": [120, 90, 200],
};

/**
 * Blocks drawn as a full cube in previews but whose texture is a sprite or has
 * large transparent areas. Their texture average is dominated by the dark frame,
 * so they get a hand-picked representative colour instead — a torch averaged to
 * one pixel is a muddy brown, which is not what a torch looks like.
 */
export const SPRITE_COLORS: Readonly<Record<string, Rgb>> = {
  "minecraft:torch": [255, 200, 96],
  "minecraft:wall_torch": [255, 200, 96],
  "minecraft:soul_torch": [120, 220, 230],
  "minecraft:soul_wall_torch": [120, 220, 230],
  "minecraft:redstone_torch": [210, 70, 60],
  "minecraft:redstone_wall_torch": [210, 70, 60],
  "minecraft:lantern": [255, 196, 84],
  "minecraft:soul_lantern": [110, 226, 232],
  "minecraft:chain": [90, 96, 108],
  "minecraft:iron_bars": [150, 152, 158],
  "minecraft:ladder": [150, 118, 70],
  "minecraft:cobweb": [220, 226, 234],
  "minecraft:glass": [188, 214, 222],
  "minecraft:glass_pane": [188, 214, 222],
  "minecraft:amethyst_cluster": [186, 148, 232],
  "minecraft:large_amethyst_bud": [176, 138, 224],
  "minecraft:medium_amethyst_bud": [166, 130, 214],
  "minecraft:small_amethyst_bud": [156, 122, 204],
};

/**
 * Blocks the game tints with a biome colormap. The stored texture is grayscale;
 * a preview has to multiply it by a representative biome colour to look right.
 * Values read from `colormap/grass.png` and `colormap/foliage.png` at
 * temperature 0.8 / humidity 0.4, which is the plains sample.
 */
export const GRASS_TINT: Rgb = [118, 194, 81];
export const FOLIAGE_TINT: Rgb = [85, 178, 37];

/** Names that get the grass colormap applied. */
const TINTED_GRASS = new Set([
  "minecraft:short_grass",
  "minecraft:grass",
  "minecraft:tall_grass",
  "minecraft:fern",
  "minecraft:large_fern",
  "minecraft:potted_fern",
]);

/** Names that get the foliage colormap applied. */
const TINTED_FOLIAGE_PREFIXES = [
  "minecraft:oak_leaves",
  "minecraft:jungle_leaves",
  "minecraft:acacia_leaves",
  "minecraft:dark_oak_leaves",
  "minecraft:mangrove_leaves",
  "minecraft:vine",
];

/**
 * Per-face overrides. A grass block is green on top and brown on the sides; a
 * single averaged colour would misrepresent it, so the isometric renderer asks
 * for the face it is drawing.
 */
const TOP_COLORS: Readonly<Record<string, Rgb>> = {
  "minecraft:grass_block": [109, 168, 74],
  "minecraft:podzol": [122, 96, 52],
  "minecraft:mycelium": [143, 127, 143],
  "minecraft:dirt_path": [148, 122, 65],
  "minecraft:farmland": [88, 62, 40],
};

/** Colour of a block's top face. Falls back to the block colour. */
export function blockTopColor(name: string): Rgb {
  return TOP_COLORS[name] ?? blockColor(name);
}

/** Colour for a block id, falling back to a stable hash colour for modded ids. */
export function blockColor(name: string): Rgb {
  // Sprite blocks and markers win over the texture average.
  const direct = SPRITE_COLORS[name] ?? SPECIAL_COLORS[name] ?? BLOCK_COLORS[name];

  let rgb: Rgb;
  if (direct) {
    rgb = direct;
  } else {
    // Deterministic, so the same modded block keeps the same colour everywhere.
    let h = 2166136261;
    for (let i = 0; i < name.length; i++) {
      h ^= name.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    rgb = [60 + (h & 0x7f), 60 + ((h >>> 8) & 0x7f), 60 + ((h >>> 16) & 0x7f)];
  }

  if (TINTED_GRASS.has(name)) return tint(rgb, GRASS_TINT);
  if (TINTED_FOLIAGE_PREFIXES.some((p) => name === p || name.startsWith(p + "_"))) return tint(rgb, FOLIAGE_TINT);
  return rgb;
}

function tint(base: Rgb, mask: Rgb): Rgb {
  return [
    Math.min(255, Math.round((base[0] * mask[0]) / 255)),
    Math.min(255, Math.round((base[1] * mask[1]) / 255)),
    Math.min(255, Math.round((base[2] * mask[2]) / 255)),
  ];
}

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

/** Shade a colour by a multiplier, clamped to 0-255. */
export function shade([r, g, b]: Rgb, factor: number): Rgb {
  return [
    Math.max(0, Math.min(255, Math.round(r * factor))),
    Math.max(0, Math.min(255, Math.round(g * factor))),
    Math.max(0, Math.min(255, Math.round(b * factor))),
  ];
}

/** True when the block should not be drawn at all. */
export function isInvisible(name: string): boolean {
  return (
    name === "minecraft:air" ||
    name === "minecraft:cave_air" ||
    name === "minecraft:void_air" ||
    name === "minecraft:structure_void"
  );
}
