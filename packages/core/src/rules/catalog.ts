/**
 * The rule catalogue: every validation rule as *data*.
 *
 * The code in `validate.ts` still implements each rule — that is logic — but
 * whether a rule runs, and at what severity, comes from here and from user
 * configuration. Adding or disabling a rule must never require touching the
 * implementation.
 *
 * `code` is a contract: agents branch on it, config files reference it, and it
 * must never be renamed. Titles and descriptions exist for humans in both
 * languages.
 */

export type Severity = "error" | "warn" | "off";

export interface RuleOptionSpec {
  type: "number" | "string" | "boolean";
  /** Default when the caller does not supply one. */
  default: number | string | boolean;
  min?: number;
  max?: number;
  zh: string;
  en: string;
}

export interface RuleDefinition {
  code: string;
  title: { zh: string; en: string };
  description: { zh: string; en: string };
  defaultSeverity: Severity;
  /** Tunable parameters, keyed by name. */
  options?: Record<string, RuleOptionSpec>;
  /** Anchor into docs/rules.md. */
  docs?: string;
  /** True when `autofix` knows how to repair findings from this rule. */
  fixable: boolean;
}

/**
 * The catalogue. Order is the order the CLI and panel present rules in:
 * orientation and pairing first, then derived geometry, then structural sanity.
 */
export const RULES: readonly RuleDefinition[] = [
  // ── chests ─────────────────────────────────────────────────────────────────
  {
    code: "chest-facing-blocked",
    title: { zh: "箱子锁扣朝向被堵", en: "Chest latch faces a wall" },
    description: {
      zh: "箱子的锁扣必须朝向空气，否则打不开，视觉上也像嵌进了墙里。",
      en: "A chest's latch must face air. Otherwise it cannot open and reads as sunk into the wall.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#chest-facing-blocked",
    fixable: true,
  },
  {
    code: "chest-facing-invalid",
    title: { zh: "箱子的 facing 不合法", en: "Chest facing is invalid" },
    description: {
      zh: "facing 只能是 north / south / west / east。",
      en: "facing must be one of north, south, west, east.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#chest-facing-invalid",
    fixable: true,
  },
  {
    code: "chest-lid-blocked",
    title: { zh: "箱子上方被压住", en: "Something sits on the chest lid" },
    description: {
      zh: "箱子上方必须是空气，否则盖子掀不开。桶（barrel）不适用。",
      en: "The cell above a chest must be air or the lid cannot open. Barrels are exempt.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#chest-lid-blocked",
    fixable: true,
  },
  {
    code: "chest-back-unbacked",
    title: { zh: "箱子背部没贴实心块", en: "Chest back is not against a full block" },
    description: {
      zh: "箱子背部最好贴着完整方块或台基，悬空摆放会显得突兀。这是建议不是硬错。",
      en: "A chest reads better backed by a full block or plinth. Advisory, not a hard error.",
    },
    defaultSeverity: "warn",
    docs: "docs/rules.md#chest-back-unbacked",
    fixable: false,
  },

  // ── wall-mounted blocks ────────────────────────────────────────────────────
  {
    code: "attachment-unsupported",
    title: { zh: "火把/梯子/晶簇背后悬空", en: "Torch, ladder, or cluster has no wall behind it" },
    description: {
      zh: "墙火把、梯子、紫水晶簇与芽必须背靠完整实心整格；台阶、楼梯、玻璃板、栅栏不算。",
      en: "Wall torches, ladders, and amethyst clusters/buds need a full solid block behind them; stairs, slabs, panes, and fences do not count.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#attachment-unsupported",
    fixable: true,
  },
  {
    code: "attachment-facing-missing",
    title: { zh: "依附方块缺 facing", en: "Attached block has no facing" },
    description: {
      zh: "依附型方块必须有合法 facing，否则游戏里会渲染成掉落态或直接消失。",
      en: "An attached block needs a valid facing, or the game drops it or renders it wrong.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#attachment-facing-missing",
    fixable: true,
  },
  {
    code: "attachment-front-blocked",
    title: { zh: "依附方块正面被堵", en: "Attached block front is blocked" },
    description: {
      zh: "墙火把、梯子朝外那一格必须是空气，否则会顶进对面墙体。",
      en: "The cell a wall torch or ladder faces must be air, or it juts into the opposite wall.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#attachment-front-blocked",
    fixable: true,
  },

  // ── lanterns ───────────────────────────────────────────────────────────────
  {
    code: "lantern-hanging-unsupported",
    title: { zh: "吊灯上方没支撑", en: "Hanging lantern has no support above" },
    description: {
      zh: "hanging=true 的灯笼上方必须是铁链或完整实心块。",
      en: "A lantern with hanging=true needs chain or a full solid block above it.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#lantern-hanging-unsupported",
    fixable: true,
  },
  {
    code: "lantern-standing-unsupported",
    title: { zh: "灯笼下方没支撑", en: "Standing lantern has no support below" },
    description: {
      zh: "hanging=false 的灯笼下方必须是完整实心块。",
      en: "A lantern with hanging=false needs a full solid block below it.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#lantern-standing-unsupported",
    fixable: true,
  },

  // ── buttons ────────────────────────────────────────────────────────────────
  {
    code: "button-unsupported",
    title: { zh: "按钮没有贴面", en: "Button is not attached" },
    description: {
      zh: "按 face 判断：floor 看下方、ceiling 看上方、wall 看 facing 的背面，都必须是完整实心块。",
      en: "Depends on face: floor checks below, ceiling checks above, wall checks behind the facing direction. All need a full solid block.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#button-unsupported",
    fixable: true,
  },

  // ── doors and beds ─────────────────────────────────────────────────────────
  {
    code: "door-unpaired",
    title: { zh: "门缺配对的一半", en: "Door is missing its other half" },
    description: {
      zh: "门必须上下两格成对，half 分别为 lower 与 upper，且是同一种门。",
      en: "Doors come in pairs: lower and upper halves of the same door block.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#door-unpaired",
    fixable: true,
  },
  {
    code: "door-half-mismatch",
    title: { zh: "门的两半属性不一致", en: "Door halves disagree" },
    description: {
      zh: "上下两格的 facing / hinge / open / powered 必须一致。",
      en: "Both halves need identical facing, hinge, open, and powered.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#door-half-mismatch",
    fixable: true,
  },
  {
    code: "bed-unpaired",
    title: { zh: "床缺配对的一半", en: "Bed is missing its other half" },
    description: {
      zh: "床必须有 head 和 foot，且 facing 相同。",
      en: "Beds need both head and foot with the same facing.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#bed-unpaired",
    fixable: true,
  },
  {
    code: "bed-half-mismatch",
    title: { zh: "床的两半不一致", en: "Bed halves disagree" },
    description: {
      zh: "head 与 foot 的 facing 与材质必须一致。",
      en: "Head and foot must share facing and colour.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#bed-half-mismatch",
    fixable: true,
  },
  {
    code: "bed-facing-invalid",
    title: { zh: "床的 facing 不合法", en: "Bed facing is invalid" },
    description: {
      zh: "床的 facing 必须是水平四向之一。",
      en: "A bed's facing must be one of the four horizontal directions.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#bed-facing-invalid",
    fixable: true,
  },

  // ── derived geometry ───────────────────────────────────────────────────────
  {
    code: "stairs-shape-crack",
    title: { zh: "楼梯拐角有三角形裂缝", en: "Stairs leave a corner gap" },
    description: {
      zh: "相邻楼梯的 shape 必须按 StairBlock.getStairsShape 计算，写死 straight 会露出三角缝。",
      en: "Neighbouring stairs need shape recomputed the way StairBlock.getStairsShape does; a hardcoded straight leaves a triangular gap.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#stairs-shape-crack",
    fixable: true,
  },
  {
    code: "pane-connection-stale",
    title: { zh: "玻璃板/铁栏杆连接过期", en: "Pane or bar connection is stale" },
    description: {
      zh: "north/south/east/west 连接位必须与邻居一致。",
      en: "The north/south/east/west connection flags must agree with neighbours.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#pane-connection-stale",
    fixable: true,
  },
  {
    code: "fence-connection-stale",
    title: { zh: "栅栏连接过期", en: "Fence connection is stale" },
    description: {
      zh: "栅栏四向连接位必须与邻居一致。",
      en: "Fence connection flags must agree with neighbours.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#fence-connection-stale",
    fixable: true,
  },
  {
    code: "leaf-distance-range",
    title: { zh: "树叶 distance 越界", en: "Leaf distance is out of range" },
    description: {
      zh: "树叶的 distance 必须在 1..7，否则会异常脱落。",
      en: "Leaf distance must be 1..7, or leaves decay unexpectedly.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#leaf-distance-range",
    fixable: true,
  },
  {
    code: "leaf-not-persistent",
    title: { zh: "树叶没设 persistent", en: "Leaf is not persistent" },
    description: {
      zh: "结构里的树叶通常应设 persistent=true，否则加载后会自然消失。",
      en: "Leaves inside a structure usually want persistent=true, or they decay after loading.",
    },
    defaultSeverity: "warn",
    docs: "docs/rules.md#leaf-not-persistent",
    fixable: true,
  },

  // ── jigsaw ─────────────────────────────────────────────────────────────────
  {
    code: "jigsaw-mismatch",
    title: { zh: "拼接块与基线不一致", en: "Jigsaw blocks differ from baseline" },
    description: {
      zh: "给了基线时，jigsaw 的 pos / Properties / nbt 必须逐字一致，否则拼图接不上。",
      en: "With a baseline given, jigsaw position, Properties, and nbt must match exactly or pieces will not connect.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#jigsaw-mismatch",
    fixable: false,
  },
  {
    code: "jigsaw-front-blocked",
    title: { zh: "拼接块前方被堵", en: "Jigsaw front is blocked" },
    description: {
      zh: "拼接方向正前方必须是空气，否则拼接失败。",
      en: "The jigsaw's facing cell must be air, or the piece cannot connect.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#jigsaw-front-blocked",
    fixable: true,
  },

  // ── structural sanity ──────────────────────────────────────────────────────
  {
    code: "blockentity-budget",
    title: { zh: "方块实体超预算", en: "Too many block entities" },
    description: {
      zh: "单个结构里方块实体过多会拖慢区块加载与网络发包。中大型建筑建议 ≤ 300。",
      en: "Too many block entities in one structure slows chunk loading and network traffic. 300 is a sensible ceiling for a medium-to-large build.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#blockentity-budget",
    fixable: false,
    options: {
      max: {
        type: "number",
        default: 300,
        min: 1,
        max: 100000,
        zh: "允许的方块实体上限",
        en: "Maximum allowed block entities",
      },
    },
  },
  {
    code: "block-banned",
    title: { zh: "用了禁止的方块", en: "Banned block used" },
    description: {
      zh: "命中调用方给出的禁用方块列表。仅在显式传入 bannedBlocks 时触发。",
      en: "A block from the caller's banned list. Only fires when bannedBlocks is supplied.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#block-banned",
    fixable: false,
  },
  {
    code: "block-unknown",
    title: { zh: "方块 ID 不在原版清单里", en: "Block id is not in the vanilla list" },
    description: {
      zh: "可能是拼写错误，也可能是模组方块。模组方块合法，所以这是建议级。",
      en: "Either a typo or a modded block. Modded blocks are legitimate, so this is advisory.",
    },
    defaultSeverity: "warn",
    docs: "docs/rules.md#block-unknown",
    fixable: false,
  },
  {
    code: "structure-empty",
    title: { zh: "结构是空的", en: "The structure is empty" },
    description: {
      zh: "没有任何方块的结构粘贴进游戏什么都不显示，通常是导出弄错了。",
      en: "A structure with no blocks pastes as nothing; usually a bad export.",
    },
    defaultSeverity: "error",
    docs: "docs/rules.md#structure-empty",
    fixable: false,
  },
];

export const RULE_BY_CODE: ReadonlyMap<string, RuleDefinition> = new Map(RULES.map((r) => [r.code, r]));

/** Preset name → per-rule severity overrides. */
export type PresetName = "strict" | "recommended" | "lenient";

export const PRESETS: readonly PresetName[] = ["strict", "recommended", "lenient"];

/** Rules that survive `lenient`: only the ones whose defect actually breaks the game. */
const LENIENT_DOWNGRADES = new Set([
  "chest-back-unbacked",
  "stairs-shape-crack",
  "pane-connection-stale",
  "fence-connection-stale",
  "leaf-not-persistent",
  "leaf-distance-range",
  "block-unknown",
  "blockentity-budget",
  "jigsaw-front-blocked",
]);

/** Build the severity map a preset implies, keyed by rule code. */
export function presetSeverities(preset: PresetName): Map<string, Severity> {
  const out = new Map<string, Severity>();
  for (const rule of RULES) {
    if (preset === "strict") out.set(rule.code, "error");
    else if (preset === "recommended") out.set(rule.code, rule.defaultSeverity);
    else out.set(rule.code, LENIENT_DOWNGRADES.has(rule.code) ? "warn" : rule.defaultSeverity === "off" ? "off" : rule.defaultSeverity);
  }
  return out;
}

/** Every rule code, for validation of config files. */
export function allRuleCodes(): string[] {
  return RULES.map((r) => r.code);
}
