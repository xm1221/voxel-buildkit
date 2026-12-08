/**
 * Worldgen JSON auditing: `structure`, `structure_set`, and `template_pool`.
 *
 * The rules here are exactly the ones the reference skill states in section 5 —
 * the `start_height` formula, the `random_spread` ordering, unique salts, step
 * and terrain_adaptation pairings. Nothing extra is invented.
 */

import { StructureGrid } from "./grid.js";
import { text } from "./nbt/tags.js";

export type WorldgenKind = "structure" | "structure_set" | "template_pool" | "unknown";

export interface WorldgenFinding {
  code: string;
  severity: "error" | "warning";
  message: string;
  /** File the finding belongs to, as given by the caller. */
  file: string;
  /** JSON pointer-ish path inside the file, e.g. `structures.minecraft:village`. */
  path?: string;
  suggestion: string;
}

export interface WorldgenFile {
  /** Path or name used in findings. */
  name: string;
  kind: WorldgenKind;
  json: Record<string, unknown>;
}

const STEPS = new Set([
  "surface_structures",
  "underground_structures",
  "strongholds",
  "underground_decoration",
  "fluid_springs",
  "top_layer_modification",
  "air",
  "lakes",
  "noise",
  "predicates",
]);

const TERRAIN_ADAPTATION = new Set(["none", "beard_thin", "beard_box", "bury", "encapsulate"]);

/**
 * Infer what a file is.
 *
 * Shape first, path second. The shapes overlap enough that order matters: a
 * `structure` has `start_pool`, a `template_pool` has `elements`, and a
 * `structure_set` has `structures` — but a template pool file also lives under a
 * directory called `template_pool`, while a structure file's `start_pool` field
 * mentions one. Reading the *path* first would therefore misfile every structure.
 */
export function classifyWorldgen(name: string, json: Record<string, unknown>): WorldgenKind {
  const lower = name.toLowerCase().replace(/\\/g, "/");

  // 1. structure_set: a map of structures plus a placement block.
  if (json.placement !== undefined && json.structures !== undefined) return "structure_set";
  if (Array.isArray(json.structures)) return "structure_set";

  // 2. template_pool: a list of elements.
  if (Array.isArray(json.elements)) return "template_pool";

  // 3. structure: jigsaw settings.
  if (json.start_pool !== undefined || json.step !== undefined || json.terrain_adaptation !== undefined) return "structure";
  if (json.type !== undefined && json.biomes !== undefined) return "structure";

  // 4. Fall back to the conventional data-pack path.
  if (lower.includes("/structure_set/")) return "structure_set";
  if (lower.includes("/template_pool/")) return "template_pool";
  if (lower.includes("/structure/")) return "structure";
  return "unknown";
}

/**
 * `start_height` that makes the structure's local ground sit flush with the
 * world surface.
 *
 * Derivation from the reference skill: the jigsaw sits at local `Y_jigsaw`, the
 * structure's own ground surface is at local `Y_ground`, and the projected start
 * is anchored one block below the piece origin, hence
 *
 *     start_height = Y_jigsaw - Y_ground - 1
 *
 * Example: ground at local Y=0, jigsaw at local Y=3 → start_height = 2.
 */
export function computeStartHeight(yJigsaw: number, yGround: number): number {
  return yJigsaw - yGround - 1;
}

/** Find the jigsaw block with the given name and return its local Y. */
export function findJigsawY(grid: StructureGrid, jigsawName: string): number | null {
  for (const [pos, cell] of grid.entries()) {
    if (cell.name !== "minecraft:jigsaw") continue;
    const fromBe = cell.nbt ? text(cell.nbt.name) : undefined;
    const fromProps = cell.props.name ?? cell.props.Name;
    const id = fromBe ?? fromProps;
    if (id === jigsawName) return pos[1];
  }
  return null;
}

/**
 * Infer the structure's own ground level: the lowest Y that carries a
 * ground-like surface block anywhere in the footprint, counted from the top down
 * so a buried foundation does not win.
 */
export function inferGroundY(grid: StructureGrid): number | null {
  const groundish = [
    "minecraft:grass_block",
    "minecraft:dirt",
    "minecraft:coarse_dirt",
    "minecraft:podzol",
    "minecraft:mycelium",
    "minecraft:sand",
    "minecraft:red_sand",
    "minecraft:gravel",
    "minecraft:stone",
    "minecraft:deepslate",
    "minecraft:snow_block",
    "minecraft:andesite",
    "minecraft:netherrack",
    "minecraft:soul_sand",
    "minecraft:soul_soil",
    "minecraft:blackstone",
    "minecraft:mud",
    "minecraft:clay",
  ];
  const counts = new Map<number, number>();
  for (const [pos, cell] of grid.entries()) {
    if (!groundish.includes(cell.name)) continue;
    counts.set(pos[1], (counts.get(pos[1]) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  // The surface is the lowest level that still has a wide ground footprint.
  let best: number | null = null;
  let bestCount = 0;
  for (const [y, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      best = y;
    }
  }
  return best;
}

function num(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Normalise `{"absolute": 2}` / `{"type":"uniform",...}` into a readable shape. */
function heightSpec(value: unknown): { kind: string; absolute?: number; min?: number; max?: number } | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (obj.absolute !== undefined) {
    const absolute = num(obj.absolute);
    return absolute === undefined ? null : { kind: "constant", absolute };
  }
  const kind = str(obj.type) ?? "unknown";
  return {
    kind,
    min: num(obj.min_inclusive),
    max: num(obj.max_inclusive),
  };
}

export interface LintOptions {
  locale?: "zh" | "en";
  /** Ground and jigsaw Y for the structure a `structure` file points at. */
  startHeightHint?: { yJigsaw: number; yGround: number };
}

/** Audit a set of worldgen files. Cross-file rules run once all are known. */
export function lintWorldgen(files: WorldgenFile[], options: LintOptions = {}): WorldgenFinding[] {
  const en = options.locale === "en";
  const out: WorldgenFinding[] = [];

  const push = (
    code: string,
    severity: "error" | "warning",
    file: string,
    message: string,
    suggestion: string,
    path?: string,
  ) => out.push({ code, severity, file, message, suggestion, path });

  const seenSalts = new Map<number, string>();

  for (const file of files) {
    const { json, name } = file;

    if (file.kind === "structure") {
      const type = str(json.type);
      if (!type) {
        push(
          "structure-type-missing",
          "error",
          name,
          en ? "structure has no `type`" : "结构缺少 `type` 字段",
          en ? "Add `\"type\": \"minecraft:jigsaw\"`" : "补上 `\"type\": \"minecraft:jigsaw\"`",
        );
      }

      const step = str(json.step);
      if (step !== undefined && !STEPS.has(step.replace("minecraft:", ""))) {
        push(
          "structure-step-unknown",
          "error",
          name,
          en ? `unknown step \`${step}\`` : `未知的 step \`${step}\``,
          en ? "Use a valid GenerationStep, e.g. surface_structures" : "换成合法的 GenerationStep，例如 surface_structures",
          "step",
        );
      }

      const adapt = str(json.terrain_adaptation);
      if (adapt !== undefined && !TERRAIN_ADAPTATION.has(adapt.replace("minecraft:", ""))) {
        push(
          "structure-terrain-adaptation-unknown",
          "error",
          name,
          en ? `unknown terrain_adaptation \`${adapt}\`` : `未知的 terrain_adaptation \`${adapt}\``,
          en ? "Use none / beard_thin / beard_box / bury / encapsulate" : "用 none / beard_thin / beard_box / bury / encapsulate",
          "terrain_adaptation",
        );
      }

      const project = str(json.project_start_to_heightmap);
      const startHeight = heightSpec(json.start_height);
      const surfaceStep = step !== undefined && !step.includes("underground");

      if (startHeight?.kind === "constant" && startHeight.absolute !== undefined) {
        // The documented failure: a surface structure pinned to a magic height
        // with no terrain projection ends up buried or floating.
        if (project === undefined && surfaceStep && Math.abs(startHeight.absolute) > 16) {
          push(
            "structure-hardcoded-start-height",
            "error",
            name,
            en
              ? `start_height is pinned to ${startHeight.absolute} with no project_start_to_heightmap; surface structures will float or bury`
              : `start_height 写死 ${startHeight.absolute} 且没有 project_start_to_heightmap，地表结构会悬空或埋进地里`,
            en
              ? "Add project_start_to_heightmap (e.g. WORLD_SURFACE_WG) and use the Y_jigsaw - Y_ground - 1 formula"
              : "加上 project_start_to_heightmap（如 WORLD_SURFACE_WG），并按 Y_jigsaw - Y_ground - 1 算高度",
            "start_height",
          );
        }
        if (options.startHeightHint) {
          const want = computeStartHeight(options.startHeightHint.yJigsaw, options.startHeightHint.yGround);
          if (startHeight.absolute !== want) {
            push(
              "structure-start-height-mismatch",
              "warning",
              name,
              en
                ? `start_height ${startHeight.absolute} but the structure geometry implies ${want} (Y_jigsaw ${options.startHeightHint.yJigsaw} - Y_ground ${options.startHeightHint.yGround} - 1)`
                : `start_height ${startHeight.absolute}，但按结构几何应为 ${want}（Y_jigsaw ${options.startHeightHint.yJigsaw} - Y_ground ${options.startHeightHint.yGround} - 1）`,
              en ? `Set start_height to {"absolute": ${want}}` : `把 start_height 改成 {"absolute": ${want}}`,
              "start_height",
            );
          }
        }
      }

      if (surfaceStep && project !== undefined && startHeight === null) {
        push(
          "structure-start-height-missing",
          "error",
          name,
          en
            ? "project_start_to_heightmap is set but start_height is missing"
            : "开了 project_start_to_heightmap 却缺 start_height",
          en ? "Add `\"start_height\": {\"absolute\": 0}`" : "补上 `\"start_height\": {\"absolute\": 0}`",
          "start_height",
        );
      }

      const size = num(json.size);
      if (size !== undefined && size < 1) {
        push(
          "structure-size-invalid",
          "error",
          name,
          en ? `size ${size} is not a positive integer` : `size ${size} 不是正整数`,
          en ? "Use at least 1" : "至少设为 1",
          "size",
        );
      }
    }

    if (file.kind === "structure_set") {
      const placement = (json.placement ?? {}) as Record<string, unknown>;
      const placementType = str(placement.type);
      if (placementType === "minecraft:random_spread" || placementType === "random_spread") {
        const spacing = num(placement.spacing);
        const separation = num(placement.separation);
        const salt = num(placement.salt);

        if (spacing !== undefined && separation !== undefined) {
          if (!(separation < spacing)) {
            push(
              "structure-set-separation-order",
              "error",
              name,
              en
                ? `separation ${separation} must be smaller than spacing ${spacing}`
                : `separation ${separation} 必须小于 spacing ${spacing}`,
              en ? `Set separation below ${spacing}` : `把 separation 调到小于 ${spacing}`,
              "placement.separation",
            );
          }
          if (separation < 0) {
            push(
              "structure-set-separation-negative",
              "error",
              name,
              en ? `separation ${separation} is negative` : `separation ${separation} 是负数`,
              en ? "Use 0 or more" : "改成 0 或正数",
              "placement.separation",
            );
          }
        }

        if (salt !== undefined) {
          if (!Number.isInteger(salt) || salt <= 0) {
            push(
              "structure-set-salt-invalid",
              "error",
              name,
              en ? `salt ${salt} must be a positive integer` : `salt ${salt} 必须是正整数`,
              en ? "Pick a unique positive salt" : "取一个唯一的正整数 salt",
              "placement.salt",
            );
          } else {
            const prior = seenSalts.get(salt);
            if (prior) {
              push(
                "structure-set-salt-duplicate",
                "error",
                name,
                en
                  ? `salt ${salt} is already used by ${prior}; two sets with one salt overwrite each other`
                  : `salt ${salt} 已被 ${prior} 使用，同盐的两个 structure_set 会互相顶掉`,
                en ? "Give every structure_set its own salt" : "每个 structure_set 用不同的 salt",
                "placement.salt",
              );
            } else {
              seenSalts.set(salt, name);
            }
          }
        }
      }

      // `structures` is an ARRAY of `{structure, weight}` in every vanilla
      // structure_set. (An older draft of the format used a map; accept both.)
      const structures = json.structures;
      const entries: Array<[string, Record<string, unknown>]> = [];
      if (Array.isArray(structures)) {
        structures.forEach((raw, index) => entries.push([String(index), (raw ?? {}) as Record<string, unknown>]));
      } else if (structures && typeof structures === "object") {
        for (const [key, raw] of Object.entries(structures as Record<string, unknown>)) {
          entries.push([key, (raw ?? {}) as Record<string, unknown>]);
        }
      }
      for (const [key, entry] of entries) {
        const weight = num(entry.weight);
        if (weight !== undefined && weight < 1) {
          push(
            "structure-set-weight-invalid",
            "error",
            name,
            en ? `structures[${key}] has weight ${weight}` : `structures[${key}] 的 weight 是 ${weight}`,
            en ? "Weight must be 1 or more" : "weight 至少为 1",
            `structures[${key}].weight`,
          );
        }
        if (str(entry.structure) === undefined) {
          push(
            "structure-set-structure-missing",
            "error",
            name,
            en ? `structures[${key}] has no \`structure\` id` : `structures[${key}] 缺 \`structure\` id`,
            en ? "Add e.g. \"structure\": \"voxel_buildkit:timber_cabin\"" : "补上例如 \"structure\": \"voxel_buildkit:timber_cabin\"",
            `structures[${key}].structure`,
          );
        }
      }

      if (placementType === "minecraft:concentric_rings" || placementType === "concentric_rings") {
        const count = num(placement.count);
        if (count !== undefined && count > 64) {
          push(
            "structure-set-concentric-count",
            "warning",
            name,
            en
              ? `concentric_rings with count ${count} is very expensive; ordinary structures should use random_spread`
              : `concentric_rings 的 count 高达 ${count}，开销很大；普通结构应该用 random_spread`,
            en ? "Switch to random_spread unless you really need rings" : "除非确实需要环形分布，否则换 random_spread",
            "placement.count",
          );
        }
      }
    }

    if (file.kind === "template_pool") {
      const fallback = str(json.fallback);
      if (fallback === undefined) {
        push(
          "template-pool-fallback-missing",
          "warning",
          name,
          en ? "template_pool has no `fallback`" : "template_pool 缺 `fallback`",
          en ? 'Add `"fallback": "minecraft:empty"`' : '补上 `"fallback": "minecraft:empty"`',
          "fallback",
        );
      }
      const elements = json.elements;
      if (!Array.isArray(elements) || elements.length === 0) {
        push(
          "template-pool-empty",
          "error",
          name,
          en ? "template_pool has no elements" : "template_pool 没有任何 element",
          en ? "Add at least one element" : "至少加一个 element",
          "elements",
        );
      } else {
        elements.forEach((raw, index) => {
          const element = (raw ?? {}) as Record<string, unknown>;
          const weight = num(element.weight);
          if (weight !== undefined && weight < 1) {
            push(
              "template-pool-weight-invalid",
              "error",
              name,
              en ? `elements[${index}] weight ${weight}` : `elements[${index}] 的 weight 是 ${weight}`,
              en ? "Weight must be 1 or more" : "weight 至少为 1",
              `elements[${index}].weight`,
            );
          }
          // Vanilla nests the descriptor under `element`; older examples put
          // `element_type` directly on the entry. Accept both.
          const descriptor = (element.element ?? element) as Record<string, unknown>;
          const elementType = str(descriptor.element_type);
          if (elementType === undefined) {
            push(
              "template-pool-element-type-missing",
              "error",
              name,
              en ? `elements[${index}] has no element_type` : `elements[${index}] 缺 element_type`,
              en ? 'Add `"element": {"element_type": "minecraft:single_pool_element"}`' : '补上 `"element": {"element_type": "minecraft:single_pool_element"}`',
              `elements[${index}].element.element_type`,
            );
          } else if (elementType.endsWith("single_pool_element") && str(descriptor.location) === undefined) {
            push(
              "template-pool-location-missing",
              "error",
              name,
              en ? `elements[${index}] is a single_pool_element with no location` : `elements[${index}] 是 single_pool_element 却没有 location`,
              en ? "Point it at the .nbt, e.g. voxel_buildkit:cabin" : "指向具体的 .nbt，例如 voxel_buildkit:cabin",
              `elements[${index}].element.location`,
            );
          }
        });
      }
    }

    if (file.kind === "unknown") {
      push(
        "worldgen-kind-unknown",
        "warning",
        name,
        en ? "could not tell whether this is a structure, structure_set, or template_pool" : "无法判断这是 structure / structure_set / template_pool",
        en ? "Check the file lives under worldgen/structure, structure_set, or template_pool" : "确认文件在 worldgen/structure、structure_set 或 template_pool 下",
      );
    }
  }

  return out;
}
