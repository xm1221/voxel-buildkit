/**
 * Structure validation.
 *
 * Every rule from the reference skill's section 4 / `validate_structure` is here,
 * but each finding carries a **stable kebab-case code** so an agent can branch on
 * it (`errors.some(e => e.code === "chest-facing-blocked")`) instead of matching
 * prose. The Chinese/English message is for humans; the code is the contract.
 *
 * Nothing is invented here. If a rule is not in the reference, it is not in this
 * file — see `docs/rules.md` for the mapping table.
 */

import {
  HORIZONTAL,
  OPP_DIR,
  StructureGrid,
  cellKey,
  isAirName,
  isFullSolidName,
  type Cell,
  type Dir,
  type Pos,
} from "./grid.js";
import { nbtStringify } from "./nbt/tags.js";

import {
  resolveConfig,
  runDeclarativeRules,
  isEnabled,
  severityOf,
  numberOption,
  type ResolvedConfig,
  type RawConfig,
  type ConfigProblem,
} from "./rules/config.js";
import type { RuleDefinition } from "./rules/catalog.js";
import { RULES, RULE_BY_CODE } from "./rules/catalog.js";

/**
 * Severity as reported in a finding.
 *
 * The config vocabulary is `error | warn | off` (see `rules/catalog.ts`); once a
 * finding exists it is either blocking or advisory, hence `error | warning`.
 */
export type FindingSeverity = "error" | "warning";

export interface Finding {
  /** Stable kebab-case id. Safe to branch on; never localised. */
  code: string;
  severity: FindingSeverity;
  /** Human sentence (Chinese by default, English when `locale: "en"`). */
  message: string;
  pos: Pos | null;
  block: string | null;
  /** What to do about it, in the same language as `message`. */
  suggestion: string;
}

export interface ValidateOptions {
  /** Read-only baseline. When given, jigsaw blocks must match it exactly. */
  baseline?: StructureGrid;
  /** Block ids that must never appear (mod allow-lists turn into this). */
  bannedBlocks?: readonly string[];
  /** Overrides the `blockentity-budget` rule's `max` option. */
  maxBlockEntities?: number;
  locale?: "zh" | "en";
  /**
   * Fully resolved rule configuration. When omitted, the `recommended` preset is
   * used with catalogue defaults, which reproduces the historical behaviour.
   */
  config?: ResolvedConfig;
  /** Temporary severity overrides, merged over `config`. */
  severityOverrides?: Record<string, "error" | "warn" | "off">;
  /** Rule codes to switch off entirely. */
  skipRules?: readonly string[];
  /** Skip validation altogether. Findings are empty and `validated` is false. */
  skipValidation?: boolean;
}

export interface ValidationReport {
  ok: boolean;
  errors: Finding[];
  warnings: Finding[];
  /** False when validation was explicitly skipped. Never assume `ok` means clean. */
  validated: boolean;
  skipped: boolean;
  /** Rules switched off for this run, whether by config, preset, or CLI. */
  disabledRules: string[];
  /** Rules that actually ran. */
  checkedRules: string[];
  /** Problems loading configuration (not structure problems). */
  configProblems: ConfigProblem[];
  /** Preset that was in effect, for the panel and for logs. */
  preset: string;
  stats: {
    size: Pos;
    blocks: number;
    blockEntities: number;
    jigsaws: number;
    entities: number;
  };
}

/** The catalogue, re-exported so callers can build rule UIs from one import. */
export const RULE_CATALOGUE: readonly RuleDefinition[] = RULES;

const BE_BUDGET = 300;

const DIRS: ReadonlySet<string> = new Set(["north", "south", "west", "east", "up", "down"]);

function isHorizontal(dir: string | undefined): dir is Dir {
  return !!dir && HORIZONTAL.includes(dir as Dir);
}

function isDir(dir: string | undefined): dir is Dir {
  return !!dir && DIRS.has(dir);
}

const CHEST_NAMES = new Set([
  "minecraft:chest",
  "minecraft:trapped_chest",
  "minecraft:barrel",
]);

const ATTACHED_NAMES = new Set([
  "minecraft:wall_torch",
  "minecraft:soul_wall_torch",
  "minecraft:redstone_wall_torch",
  "minecraft:amethyst_cluster",
  "minecraft:large_amethyst_bud",
  "minecraft:medium_amethyst_bud",
  "minecraft:small_amethyst_bud",
  "minecraft:ladder",
]);

const LANTERN_NAMES = new Set(["minecraft:lantern", "minecraft:soul_lantern"]);

interface Messages {
  chestBadFacing: (pos: Pos, facing: string) => string;
  chestBadFacingFix: string;
  chestBlockedFront: (name: string) => string;
  chestBlockedFrontFix: string;
  chestBlockedAbove: (name: string) => string;
  chestBlockedAboveFix: string;
  chestNoBacking: (name: string) => string;
  chestNoBackingFix: string;
  attachBadFacing: (pos: Pos) => string;
  attachBadFacingFix: string;
  attachNoSupport: (facing: string, support: string) => string;
  attachNoSupportFix: string;
  attachBlockedFront: (facing: string, front: string) => string;
  attachBlockedFrontFix: string;
  lanternHangingUnsupported: (above: string) => string;
  lanternHangingUnsupportedFix: string;
  lanternStandingUnsupported: (below: string) => string;
  lanternStandingUnsupportedFix: string;
  buttonFloor: string;
  buttonCeiling: string;
  buttonWall: string;
  buttonFix: string;
  doorBroken: string;
  doorBrokenFix: string;
  doorSideMismatch: (a: string, b: string) => string;
  doorSideMismatchFix: string;
  bedBroken: string;
  bedBrokenFix: string;
  bedSideMismatch: (a: string, b: string) => string;
  bedSideMismatchFix: string;
  stairCrack: (shape: string) => string;
  stairCrackFix: string;
  paneStale: (dir: string, actual: string, expected: string) => string;
  paneStaleFix: string;
  leafDistance: (distance: string) => string;
  leafDistanceFix: string;
  leafPersistent: string;
  leafPersistentFix: string;
  jigsawMismatch: (added: number, removed: number, changed: number) => string;
  jigsawMismatchFix: string;
  jigsawBlocked: (facing: string, front: string) => string;
  jigsawBlockedFix: string;
  beBudget: (count: number, max: number) => string;
  beBudgetFix: string;
  banned: (name: string) => string;
  bannedFix: string;
  unknownBlock: (name: string) => string;
  unknownBlockFix: string;
  emptyStructure: string;
  emptyStructureFix: string;
  unknownFacing: (prop: string, value: string) => string;
  unknownFacingFix: string;
}

const ZH: Messages = {
  chestBadFacing: (pos, facing) => `箱子 ${fmt(pos)} 的 facing=${facing || "(空)"}，不是合法的水平朝向`,
  chestBadFacingFix: "把 facing 改成 north / south / west / east 其中一个",
  chestBlockedFront: (name) => `锁扣朝向被 ${name} 堵死，箱子打不开也没法看`,
  chestBlockedFrontFix: "把锁扣朝向那格清空，让箱子正面朝空气",
  chestBlockedAbove: (name) => `箱子上方被 ${name} 压住，盖子掀不开`,
  chestBlockedAboveFix: "清掉箱子上方那格，箱子上方必须是空气",
  chestNoBacking: (name) => `箱子背部靠的是 ${name}，不是完整实心块`,
  chestNoBackingFix: "让箱子背部贴着完整方块或台基，会更像摆进墙里",
  attachBadFacing: (pos) => `${fmt(pos)} 缺少合法的 facing`,
  attachBadFacingFix: "补上一个合法的 facing",
  attachNoSupport: (facing, support) => `依附支撑缺失：facing=${facing} 应贴实心块，实际背后是 ${support}`,
  attachNoSupportFix: "背后换成完整实心块，或把方块挪到贴墙的位置",
  attachBlockedFront: (facing, front) => `正面净空被占：facing=${facing} 前方是 ${front}`,
  attachBlockedFrontFix: "清掉正面那一格，或把方块旋转 180 度贴到另一面墙",
  lanternHangingUnsupported: (above) => `吊灯上方是 ${above}，既不是铁链也不是实心块`,
  lanternHangingUnsupportedFix: "上方换成 minecraft:chain 或完整实心块，或把 hanging 改成 false",
  lanternStandingUnsupported: (below) => `灯笼下方是 ${below}，不是实心块`,
  lanternStandingUnsupportedFix: "下方换成完整实心块，或把 hanging 改成 true 挂在上方",
  buttonFloor: "地面上按钮下方不是完整实心块",
  buttonCeiling: "天花板按钮上方不是完整实心块",
  buttonWall: "壁挂按钮背后不是完整实心块",
  buttonFix: "按钮贴面换成完整方块，或把 face 改成 floor / ceiling",
  doorBroken: "门少了配对的另一半（上下格）",
  doorBrokenFix: "补齐上下两格，half 分别为 lower 与 upper，且必须是同一种门",
  doorSideMismatch: (a, b) => `门的两半不一致：本格 ${a}，另一格 ${b}`,
  doorSideMismatchFix: "让上下格的 facing / hinge / open / powered 完全一致",
  bedBroken: "床少了配对的另一半（head / foot）",
  bedBrokenFix: "补齐 head 或 foot，并保证两格 facing 相同",
  bedSideMismatch: (a, b) => `床的两半不一致：本格 ${a}，另一格 ${b}`,
  bedSideMismatchFix: "让 head 与 foot 的 facing、床的材质完全一致",
  stairCrack: (shape) => `楼梯 shape=${shape} 与相邻楼梯的拐角关系不符，会露出三角形裂缝`,
  stairCrackFix: "跑一次自动收尾器重算 shape（把相邻楼梯都算进去）",
  paneStale: (dir, actual, expected) => `连接状态 stale：${dir}=${actual}，按邻居应为 ${expected}`,
  paneStaleFix: "跑一次自动连接器重算四向连接",
  leafDistance: (distance) => `树叶 distance=${distance} 超出 1..7`,
  leafDistanceFix: "把 distance 收进 1..7（可用自动收尾器按原木重新 BFS）",
  leafPersistent: "树叶没有 persistent=true，离原木远了会自然消失",
  leafPersistentFix: "设 persistent=true 固定住树叶",
  jigsawMismatch: (added, removed, changed) =>
    `拼接块与基线不一致：新增 ${added}、缺失 ${removed}、被改写 ${changed}`,
  jigsawMismatchFix: "把拼接块整块还原成基线的样子（位置、Properties、nbt 都不能动）",
  jigsawBlocked: (facing, front) => `拼接块朝向 ${facing} 的正前方被 ${front} 堵住`,
  jigsawBlockedFix: "清空拼接块正前方，拼接时那里要能连通",
  beBudget: (count, max) => `方块实体 ${count} 个，超过预算 ${max}`,
  beBudgetFix: "把装饰性方块实体换成普通方块，只在真正存东西的地方留功能块",
  banned: (name) => `出现了禁止使用的方块 ${name}`,
  bannedFix: "换成允许列表里的方块",
  unknownBlock: (name) => `方块 ID ${name} 不在内置原版清单里`,
  unknownBlockFix: "确认拼写，或确认这是模组方块并已加进白名单",
  emptyStructure: "结构里没有任何方块",
  emptyStructureFix: "至少放一层地基，否则粘贴进游戏什么都看不到",
  unknownFacing: (prop, value) => `属性 ${prop}=${value} 不是合法朝向`,
  unknownFacingFix: "改成 north / south / west / east / up / down 之一",
};

const EN: Messages = {
  chestBadFacing: (pos, facing) => `chest at ${fmt(pos)} has facing=${facing || "(empty)"}, not a horizontal direction`,
  chestBadFacingFix: "Set facing to one of north / south / west / east",
  chestBlockedFront: (name) => `latch side blocked by ${name}; the chest cannot open`,
  chestBlockedFrontFix: "Clear the cell the latch faces so the chest faces air",
  chestBlockedAbove: (name) => `lid blocked above by ${name}`,
  chestBlockedAboveFix: "Clear the cell above the chest; it must be air",
  chestNoBacking: (name) => `chest back rests on ${name}, which is not a full solid block`,
  chestNoBackingFix: "Put the chest back against a full block or a plinth",
  attachBadFacing: (pos) => `${fmt(pos)} is missing a valid facing`,
  attachBadFacingFix: "Add a valid facing",
  attachNoSupport: (facing, support) => `no support: facing=${facing} needs a full block behind it, found ${support}`,
  attachNoSupportFix: "Use a full solid block behind, or move the block onto a wall",
  attachBlockedFront: (facing, front) => `front blocked: facing=${facing} looks into ${front}`,
  attachBlockedFrontFix: "Clear the cell in front, or rotate 180° onto the opposite wall",
  lanternHangingUnsupported: (above) => `hanging lantern has ${above} above, not chain or a solid block`,
  lanternHangingUnsupportedFix: "Use minecraft:chain or a full solid block above, or set hanging=false",
  lanternStandingUnsupported: (below) => `standing lantern has ${below} below, not a solid block`,
  lanternStandingUnsupportedFix: "Use a full solid block below, or set hanging=true",
  buttonFloor: "floor button has no solid block below",
  buttonCeiling: "ceiling button has no solid block above",
  buttonWall: "wall button has no solid block behind",
  buttonFix: "Mount the button on a full block, or change face to floor / ceiling",
  doorBroken: "door is missing its other half",
  doorBrokenFix: "Add both halves; `half` is lower and upper, and both must be the same block",
  doorSideMismatch: (a, b) => `door halves disagree: this half ${a}, other half ${b}`,
  doorSideMismatchFix: "Make facing / hinge / open / powered identical on both halves",
  bedBroken: "bed is missing its head or foot",
  bedBrokenFix: "Add the missing head or foot with the same facing",
  bedSideMismatch: (a, b) => `bed halves disagree: this half ${a}, other half ${b}`,
  bedSideMismatchFix: "Make facing and the bed colour identical on head and foot",
  stairCrack: (shape) => `stairs shape=${shape} disagrees with the neighbouring stair; leaves a triangular gap`,
  stairCrackFix: "Re-run the stair shape finisher so corners are recomputed",
  paneStale: (dir, actual, expected) => `stale connection: ${dir}=${actual}, neighbours imply ${expected}`,
  paneStaleFix: "Re-run the pane/fence connector",
  leafDistance: (distance) => `leaf distance=${distance} is outside 1..7`,
  leafDistanceFix: "Clamp distance to 1..7 (or re-run the leaf BFS from logs)",
  leafPersistent: "leaf is not persistent=true, so it will decay away from logs",
  leafPersistentFix: "Set persistent=true to pin the leaves",
  jigsawMismatch: (added, removed, changed) =>
    `jigsaw blocks differ from baseline: +${added} added, -${removed} missing, ${changed} rewritten`,
  jigsawMismatchFix: "Restore the jigsaw blocks exactly (position, Properties, and nbt)",
  jigsawBlocked: (facing, front) => `jigsaw facing ${facing} is blocked by ${front}`,
  jigsawBlockedFix: "Clear the jigsaw front so pieces can connect",
  beBudget: (count, max) => `${count} block entities, over the budget of ${max}`,
  beBudgetFix: "Swap decorative block entities for plain blocks; keep functional blocks where they matter",
  banned: (name) => `banned block ${name}`,
  bannedFix: "Use a block from the allow-list",
  unknownBlock: (name) => `block id ${name} is not in the built-in vanilla list`,
  unknownBlockFix: "Check the spelling, or add the modded namespace to the allow-list",
  emptyStructure: "the structure has no blocks",
  emptyStructureFix: "Add at least a floor; an empty structure pastes as nothing",
  unknownFacing: (prop, value) => `property ${prop}=${value} is not a valid direction`,
  unknownFacingFix: "Use one of north / south / west / east / up / down",
};

function fmt(pos: Pos): string {
  return `(${pos[0]}, ${pos[1]}, ${pos[2]})`;
}

/** Validate a grid. Returns findings grouped by severity, plus summary stats. */
export function validateStructure(grid: StructureGrid, options: ValidateOptions = {}): ValidationReport {
  const locale = options.locale ?? "zh";
  const t = locale === "en" ? EN : ZH;

  // Resolve the rule table. There is deliberately no hardcoded enable/disable
  // logic below this point: every finding passes through `emit`, which asks the
  // catalogue-backed config whether that rule runs and at what level.
  const config: ResolvedConfig =
    options.config ??
    resolveConfig(null, [], {
      severities: options.severityOverrides,
      skip: options.skipRules,
    });
  const skipValidation = options.skipValidation ?? false;

  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const banned = new Set(options.bannedBlocks ?? []);
  const checked = new Set<string>();

  const maxBe =
    options.maxBlockEntities ??
    numberOption(config, "blockentity-budget", "max", BE_BUDGET);

  let beCount = 0;
  let jigsaws = 0;

  if (skipValidation) {
    // Scanning still happens so the stats strip stays truthful, but nothing is
    // reported. Callers must check `validated`, not `ok`.
    for (const [, cell] of grid.entries()) {
      if (cell.nbt) beCount++;
      if (cell.name === "minecraft:jigsaw") jigsaws++;
    }
    return {
      ok: true,
      errors: [],
      warnings: [],
      validated: false,
      skipped: true,
      disabledRules: config.disabledRules,
      checkedRules: [],
      configProblems: config.problems,
      preset: config.preset,
      stats: {
        size: grid.size,
        blocks: grid.cells.size,
        blockEntities: beCount,
        jigsaws,
        entities: grid.meta.entities.length,
      },
    };
  }

  /**
   * Route a finding through the rule table. `off` means it never surfaces.
   *
   * Only rules that actually reach an `emit` call are marked as checked, so a
   * clean structure reports the rules that were evaluated rather than an empty
   * list — "0 rules ran" on a clean file would be a lie.
   */
  const emit = (finding: Omit<Finding, "severity">) => {
    checked.add(finding.code);
    const severity = severityOf(config, finding.code);
    if (severity === "off") return;
    const resolved: FindingSeverity = severity === "warn" ? "warning" : "error";
    (resolved === "error" ? errors : warnings).push({ ...finding, severity: resolved });
  };


  for (const [pos, cell] of grid.sortedEntries()) {
    const [x, y, z] = pos;
    const name = cell.name;
    const props = cell.props;
    if (cell.nbt) beCount++;

    if (banned.has(name)) {
      emit({ code: "block-banned", message: t.banned(name), pos, block: name, suggestion: t.bannedFix });
    }

    if (CHEST_NAMES.has(name)) {
      const facing = props.facing;
      if (!isHorizontal(facing)) {
        emit({
          code: "chest-facing-invalid",
          message: t.chestBadFacing(pos, facing ?? ""),
          pos,
          block: name,
          suggestion: t.chestBadFacingFix,
        });
      } else {
        const [dx, , dz] = DIR_VEC_LOCAL(facing);
        const front = grid.nameAt(x + dx, y, z + dz);
        if (!isAirNameLocal(front)) {
          emit({
            code: "chest-facing-blocked",
            message: t.chestBlockedFront(front),
            pos,
            block: name,
            suggestion: t.chestBlockedFrontFix,
          });
        }
        const back = grid.nameAt(x - dx, y, z - dz);
        if (!isFullSolidName(back) && !isAirNameLocal(back)) {
          emit({
            code: "chest-back-unbacked",
            message: t.chestNoBacking(back),
            pos,
            block: name,
            suggestion: t.chestNoBackingFix,
          });
        }
        // Barrels open from the top, not the latch side; only chests need lid clearance.
        if (name !== "minecraft:barrel") {
          const above = grid.nameAt(x, y + 1, z);
          if (!isAirNameLocal(above)) {
            emit({
              code: "chest-lid-blocked",
              message: t.chestBlockedAbove(above),
              pos,
              block: name,
              suggestion: t.chestBlockedAboveFix,
            });
          }
        }
      }
      continue;
    }

    if (ATTACHED_NAMES.has(name)) {
      const facing = props.facing;
      if (!isDir(facing)) {
        emit({
          code: "attachment-facing-missing",
          message: t.attachBadFacing(pos),
          pos,
          block: name,
          suggestion: t.attachBadFacingFix,
        });
      } else {
        const [bx, by, bz] = DIR_VEC_LOCAL(OPP_DIR[facing]);
        const support = grid.nameAt(x + bx, y + by, z + bz);
        if (!isFullSolidName(support)) {
          emit({
            code: "attachment-unsupported",
            message: t.attachNoSupport(facing, support),
            pos,
            block: name,
            suggestion: t.attachNoSupportFix,
          });
        }
        const [fx, fy, fz] = DIR_VEC_LOCAL(facing);
        const front = grid.nameAt(x + fx, y + fy, z + fz);
        if (!isAirNameLocal(front) && !(name === "minecraft:ladder" && front.endsWith("_trapdoor"))) {
          emit({
            code: "attachment-front-blocked",
            message: t.attachBlockedFront(facing, front),
            pos,
            block: name,
            suggestion: t.attachBlockedFrontFix,
          });
        }
      }
      continue;
    }

    if (LANTERN_NAMES.has(name)) {
      if (props.hanging === "true") {
        const above = grid.nameAt(x, y + 1, z);
        if (above !== "minecraft:chain" && !isFullSolidName(above)) {
          emit({
            code: "lantern-hanging-unsupported",
            message: t.lanternHangingUnsupported(above),
            pos,
            block: name,
            suggestion: t.lanternHangingUnsupportedFix,
          });
        }
      } else {
        const below = grid.nameAt(x, y - 1, z);
        if (!isFullSolidName(below)) {
          emit({
            code: "lantern-standing-unsupported",
            message: t.lanternStandingUnsupported(below),
            pos,
            block: name,
            suggestion: t.lanternStandingUnsupportedFix,
          });
        }
      }
      continue;
    }

    if (name.endsWith("_button")) {
      const face = props.face ?? "wall";
      if (face === "floor") {
        if (!isFullSolidName(grid.nameAt(x, y - 1, z))) {
          emit({
            code: "button-unsupported",
            message: t.buttonFloor,
            pos,
            block: name,
            suggestion: t.buttonFix,
          });
        }
      } else if (face === "ceiling") {
        if (!isFullSolidName(grid.nameAt(x, y + 1, z))) {
          emit({
            code: "button-unsupported",
            message: t.buttonCeiling,
            pos,
            block: name,
            suggestion: t.buttonFix,
          });
        }
      } else {
        const facing = props.facing;
        if (isOptionalHorizontal(facing)) {
          const [bx, , bz] = DIR_VEC_LOCAL(OPP_DIR[facing]);
          if (!isFullSolidName(grid.nameAt(x + bx, y, z + bz))) {
            emit({
              code: "button-unsupported",
              message: t.buttonWall,
              pos,
              block: name,
              suggestion: t.buttonFix,
            });
          }
        }
      }
      continue;
    }

    if (name.endsWith("_door") && props.half !== undefined) {
      const otherY = y + (props.half === "lower" ? 1 : -1);
      const other = grid.get(x, otherY, z);
      if (other.name !== name) {
        emit({
          code: "door-unpaired",
          message: t.doorBroken,
          pos,
          block: name,
          suggestion: t.doorBrokenFix,
        });
      } else {
        const keys = ["facing", "hinge", "open", "powered"] as const;
        const diff = keys.filter((k) => (props[k] ?? "") !== (other.props[k] ?? ""));
        if (diff.length) {
          const describe = (cell: Cell) => keys.map((k) => `${k}=${cell.props[k] ?? "?"}`).join(" ");
          emit({
            code: "door-half-mismatch",
            message: t.doorSideMismatch(describe(cell), describe(other)),
            pos,
            block: name,
            suggestion: t.doorSideMismatchFix,
          });
        }
      }
      continue;
    }

    if (name.endsWith("_bed") && props.part !== undefined) {
      const facing = props.facing;
      if (!isHorizontal(facing)) {
        emit({
          code: "bed-facing-invalid",
          message: t.unknownFacing("facing", facing ?? ""),
          pos,
          block: name,
          suggestion: t.unknownFacingFix,
        });
      } else {
        const dir = props.part === "foot" ? facing : (OPP_DIR[facing] as Dir);
        const [dx, , dz] = DIR_VEC_LOCAL(dir);
        const other = grid.get(x + dx, y, z + dz);
        if (other.name !== name) {
          emit({
            code: "bed-unpaired",
            message: t.bedBroken,
            pos,
            block: name,
            suggestion: t.bedBrokenFix,
          });
        } else if ((other.props.part ?? "") === (props.part ?? "")) {
          emit({
            code: "bed-half-mismatch",
            message: t.bedSideMismatch(`part=${props.part}`, `part=${other.props.part}`),
            pos,
            block: name,
            suggestion: t.bedSideMismatchFix,
          });
        } else if ((other.props.facing ?? "") !== facing) {
          emit({
            code: "bed-half-mismatch",
            message: t.bedSideMismatch(`facing=${facing}`, `facing=${other.props.facing}`),
            pos,
            block: name,
            suggestion: t.bedSideMismatchFix,
          });
        }
      }
      continue;
    }

    if (name === "minecraft:jigsaw") {
      jigsaws++;
      const orientation = props.orientation;
      const facing = typeof orientation === "string" ? orientation.split("_")[0] : undefined;
      if (isDir(facing)) {
        const [fx, fy, fz] = DIR_VEC_LOCAL(facing);
        const front = grid.nameAt(x + fx, y + fy, z + fz);
        if (!isAirNameLocal(front) && !front.endsWith("_slab")) {
          emit({
            code: "jigsaw-front-blocked",
            message: t.jigsawBlocked(facing, front),
            pos,
            block: name,
            suggestion: t.jigsawBlockedFix,
          });
        }
      }
      continue;
    }
  }

  // ── derived-shape rules (need neighbours, so they run outside the main loop) ──

  for (const crack of checkStairShapes(grid)) {
    emit({
      code: "stairs-shape-crack",
      message: t.stairCrack(crack.actual),
      pos: crack.pos,
      block: crack.block,
      suggestion: t.stairCrackFix,
    });
  }

  for (const stale of checkConnections(grid)) {
    emit({
      code: stale.code,
      message: t.paneStale(stale.dir, stale.actual, stale.expected),
      pos: stale.pos,
      block: stale.block,
      suggestion: t.paneStaleFix,
    });
  }

  for (const [pos, cell] of grid.entries()) {
    if (!cell.name.endsWith("_leaves")) continue;
    const distance = cell.props.distance;
    if (distance !== undefined) {
      const n = Number(distance);
      if (!Number.isFinite(n) || n < 1 || n > 7) {
        emit({
          code: "leaf-distance-range",
          message: t.leafDistance(distance),
          pos,
          block: cell.name,
          suggestion: t.leafDistanceFix,
        });
      }
    }
    if (cell.props.persistent !== "true") {
      emit({
        code: "leaf-not-persistent",
        message: t.leafPersistent,
        pos,
        block: cell.name,
        suggestion: t.leafPersistentFix,
      });
    }
  }

  // ── baseline comparison ────────────────────────────────────────────────────

  if (options.baseline) {
    const before = new Map<string, Cell>();
    for (const [pos, cell] of options.baseline.entries()) {
      if (cell.name === "minecraft:jigsaw") before.set(cellKey(...pos), cell);
    }
    const after = new Map<string, Cell>();
    for (const [pos, cell] of grid.entries()) {
      if (cell.name === "minecraft:jigsaw") after.set(cellKey(...pos), cell);
    }
    let added = 0;
    let removed = 0;
    let changed = 0;
    for (const [key, cell] of after) {
      const original = before.get(key);
      if (!original) added++;
      else if (blockIdentity(original) !== blockIdentity(cell)) changed++;
    }
    for (const key of before.keys()) if (!after.has(key)) removed++;
    if (added || removed || changed) {
      emit({
        code: "jigsaw-mismatch",
        message: t.jigsawMismatch(added, removed, changed),
        pos: null,
        block: "minecraft:jigsaw",
        suggestion: t.jigsawMismatchFix,
      });
    }
  }

  // ── budget + sanity ────────────────────────────────────────────────────────

  if (beCount > maxBe) {
    emit({
      code: "blockentity-budget",
      message: t.beBudget(beCount, maxBe),
      pos: null,
      block: null,
      suggestion: t.beBudgetFix,
    });
  }

  if (grid.cells.size === 0) {
    emit({
      code: "structure-empty",
      message: t.emptyStructure,
      pos: null,
      block: null,
      suggestion: t.emptyStructureFix,
    });
  }

  const unknownBlocks = checkKnownBlocks(grid);
  for (const name of unknownBlocks) {
    emit({
      code: "block-unknown",
      message: t.unknownBlock(name),
      pos: null,
      block: name,
      suggestion: t.unknownBlockFix,
    });
  }

  const sorted = (list: Finding[]) =>
    list.sort((a, b) => {
      const pa = a.pos ?? [-1, -1, -1];
      const pb = b.pos ?? [-1, -1, -1];
      return pa[1] - pb[1] || pa[2] - pb[2] || pa[0] - pb[0] || a.code.localeCompare(b.code);
    });

  // Declarative custom rules from the config run last, through the same gate.
  for (const finding of runDeclarativeRules(grid, config, locale)) {
    const severity = severityOf(config, finding.code);
    if (severity === "off") continue;
    checked.add(finding.code);
    const resolved: FindingSeverity = severity === "warn" ? "warning" : "error";
    (resolved === "error" ? errors : warnings).push({ ...finding, severity: resolved });
  }

  // `checkedRules` means "rules that were evaluated", not "rules that fired". Two
  // rules are conditional on caller input, so they are excluded when that input is
  // absent rather than being counted as having run.
  const notApplicable = new Set<string>();
  if (!options.baseline) notApplicable.add("jigsaw-mismatch");
  if (banned.size === 0) notApplicable.add("block-banned");
  if (!KNOWN_BLOCK_CACHE) notApplicable.add("block-unknown");

  const ran = new Set<string>(checked);
  for (const rule of RULES) {
    if (severityOf(config, rule.code) === "off") continue;
    if (notApplicable.has(rule.code)) continue;
    if (config.custom.some((c) => c.code === rule.code)) continue;
    ran.add(rule.code);
  }

  return {
    ok: errors.length === 0,
    errors: sorted(errors),
    warnings: sorted(warnings),
    validated: true,
    skipped: false,
    disabledRules: config.disabledRules,
    checkedRules: [...ran].sort(),
    configProblems: config.problems,
    preset: config.preset,
    stats: {
      size: grid.size,
      blocks: grid.cells.size,
      blockEntities: beCount,
      jigsaws,
      entities: grid.meta.entities.length,
    },
  };
}

function blockIdentity(cell: Cell): string {
  return `${cell.name}|${JSON.stringify(Object.entries(cell.props).sort())}|${nbtStringify(cell.nbt ?? null)}`;
}

function DIR_VEC_LOCAL(dir: Dir): Pos {
  switch (dir) {
    case "north":
      return [0, 0, -1];
    case "south":
      return [0, 0, 1];
    case "west":
      return [-1, 0, 0];
    case "east":
      return [1, 0, 0];
    case "up":
      return [0, 1, 0];
    case "down":
      return [0, -1, 0];
  }
}

function isAirNameLocal(name: string): boolean {
  return isAirName(name);
}

function isOptionalHorizontal(dir: string | undefined): dir is Dir {
  return !!dir && HORIZONTAL.includes(dir as Dir);
}

/**
 * Recompute stair shapes on a scratch copy and report every stair whose stored
 * `shape` disagrees with what `StairBlock.getStairsShape` would produce.
 */
interface StairCrack {
  pos: Pos;
  block: string;
  actual: string;
  expected: string;
}

function checkStairShapes(grid: StructureGrid): StairCrack[] {
  const scratch = grid.clone();
  scratch.autoStairShapes();
  const out: StairCrack[] = [];
  for (const [pos, cell] of grid.entries()) {
    if (!cell.name.endsWith("_stairs")) continue;
    const expected = scratch.get(...pos).props.shape ?? "straight";
    const actual = cell.props.shape ?? "straight";
    if (expected !== actual) out.push({ pos, block: cell.name, actual, expected });
  }
  return out;
}

/** Report panes/fences whose horizontal connection flags disagree with the grid. */
interface StaleConnection {
  code: "pane-connection-stale" | "fence-connection-stale";
  pos: Pos;
  block: string;
  dir: string;
  actual: string;
  expected: string;
}

function checkConnections(grid: StructureGrid): StaleConnection[] {
  const scratch = grid.clone();
  scratch.autoConnectPanesAndFences();
  const out: StaleConnection[] = [];
  for (const [pos, cell] of grid.entries()) {
    const isPane = cell.name.endsWith("glass_pane") || cell.name === "minecraft:iron_bars";
    const isFence = cell.name.endsWith("_fence");
    if (!isPane && !isFence) continue;
    const expectedProps = scratch.get(...pos).props;
    for (const dir of HORIZONTAL) {
      const actual = cell.props[dir];
      const want = expectedProps[dir];
      if (actual === undefined) continue; // absent means "unset", not stale
      if (actual !== want) {
        out.push({
          code: isPane ? "pane-connection-stale" : "fence-connection-stale",
          pos,
          block: cell.name,
          dir,
          actual,
          expected: want,
        });
        break;
      }
    }
  }
  return out;
}

/**
 * Block ids outside the built-in vanilla catalogue.
 *
 * This is a warning, never an error: modded namespaces are legitimate. The list
 * is intentionally generous — a false "unknown" is noise, a false "known" hides
 * a typo, so the catalogue comes from the real 26.3 block registry.
 */
let KNOWN_BLOCK_CACHE: Set<string> | null = null;

export function setKnownBlockList(names: Iterable<string>): void {
  KNOWN_BLOCK_CACHE = new Set(names);
}

function checkKnownBlocks(grid: StructureGrid): string[] {
  if (!KNOWN_BLOCK_CACHE) return [];
  const unknown = new Set<string>();
  for (const [, cell] of grid.entries()) {
    if (!cell.name.startsWith("minecraft:")) continue;
    if (isAirNameLocal(cell.name)) continue;
    if (!KNOWN_BLOCK_CACHE.has(cell.name)) unknown.add(cell.name);
  }
  return [...unknown].sort();
}
