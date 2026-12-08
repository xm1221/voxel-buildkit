/**
 * Bilingual copy.
 *
 * Follows the voxel-studio / Pixelstage convention: a flat key → string map per
 * locale, `{name}` interpolation, and a stored choice that wins over the browser
 * language. Chinese locales default to Chinese, everything else to English.
 */

export type Locale = "zh" | "en";

export const LOCALE_STORAGE_KEY = "voxel-buildkit.lang";

const zh = {
  metaTitle: "Voxel Buildkit — Minecraft 结构检查台",
  tagline: "结构检查台",
  subtitle: "拖一个 .nbt 进来，立刻看清哪里放反了。",

  lang: "界面语言",
  panel: "面板",
  closePanel: "关闭面板",
  openPanel: "打开面板",

  // drop zone
  dropTitle: "把 .nbt 拖到这里",
  dropHint: "也支持点选文件。结构方块导出、数据包里的都行。",
  dropBrowse: "选择文件",
  dropReplace: "换一个文件",
  dropEmptyHint: "或者从下面模板里挑一个直接开始",
  reading: "正在读取…",

  // errors from parsing
  errNotNbt: "这不是 gzip 压缩的 NBT。",
  errNotNbtHint: "确认这是结构方块或数据包导出的 .nbt 文件，不是文本或截图。",
  errSnbt: "这是文本格式（SNBT / JSON），不是二进制 NBT。",
  errSnbtHint: "用结构方块重新导出，或者先用工具把它转成二进制 NBT。",
  errCorrupt: "NBT 数据损坏，读到一半就断了。",
  errCorruptHint: "文件可能被截断或改坏了。",
  errTooNew: "DataVersion 太新，本工具认得的上限是 {max}（这是 {got}）。",
  errTooNewHint: "结构能打开，但新版方块可能显示成占位色。升级工具后再试更稳。",
  errEmpty: "文件是空的。",
  errUnknown: "读不出来：{message}",

  // info strip
  size: "尺寸",
  dataVersion: "DataVersion",
  blocks: "方块",
  blockEntities: "方块实体",
  budget: "BE 预算",
  overBudget: "超预算",
  jigsaws: "拼接块",
  entities: "实体",
  states: "状态数",

  // issues
  issues: "问题",
  blocking: "阻断",
  advisory: "建议",
  noIssues: "没有发现问题",
  noIssuesHint: "这个结构可以放心用。",
  cleanAfterFix: "已修干净",
  clickToLocate: "点一条跳到那个方块",
  at: "位置",
  fixSuggestion: "建议",
  showAll: "全部展开",
  showLess: "收起",

  // 3d
  preview: "预览",
  noPreview: "还没有结构",
  grid: "网格",
  cutY: "剖面",
  cutAll: "全部",
  cutHint: "拖到某层，只看这层及以下",
  resetView: "重置视角",
  wireframe: "线框",
  textures: "贴图",
  loadingTextures: "正在加载贴图…",
  orbitHint: "拖拽旋转 · 滚轮缩放",

  // fixes
  fix: "一键修复",
  fixing: "正在修…",
  fixApplied: "修复完成",
  fixNothing: "没有可自动修的问题",
  changes: "改动",
  undo: "撤销",
  redo: "重做",
  fixedClean: "已修好，可以导出了",
  stillBroken: "还有 {count} 个问题需要手动处理",

  // templates
  templates: "模板库",
  templatesHint: "这些是本工具程序化生成的，不是抄来的。选一个就有东西可看。",
  useTemplate: "用这个",

  // export
  export: "导出 .nbt",
  exportHint: "gzip 压缩，直接丢进数据包或结构方块",
  exported: "已导出 {name}",

  // interaction
  viewIso: "等轴测",
  viewTop: "顶视",
  viewFront: "前视",
  sliceMode: "只看这一层",
  sliceHint: "当前层单独显示，上下层隐藏",
  selectedBlock: "选中方块",
  hoveredBlock: "悬停方块",
  clickBlockHint: "点任意方块查看它的坐标、方块 ID 和全部状态",
  properties: "方块状态",
  noProperties: "没有额外状态",
  clearSelection: "取消选中",
  tourTitle: "怎么用",
  tourOrbit: "拖拽旋转",
  tourZoom: "滚轮缩放",
  tourClick: "点击方块查看",
  tourPan: "右键拖动平移",
  tourKeys: "WASD 平移 · Q/E 调剖面 · R 重置视角",
  tourGot: "知道了",
  geometryMissing: "方块几何未加载，暂用整立方渲染",
  geometryMissingHint: "运行 pnpm fetch-geometry 后重建，楼梯和门就会显示真实形状。",
  perf: "{fps} FPS · {calls} draw call · {tris} 三角面",
  issuesForBlock: "这个方块上的问题",

  // footer
  rules: "支持 {count} 条校验规则",
  offline: "全部在你的浏览器里跑完，文件不会上传。",
  noAccount: "不需要账号，没有水印。",
  viewSource: "源码",

  // template copy
  tplCabin: "小木屋",
  tplTower: "塔楼",
  tplDungeon: "地下地牢房间",
  tplRuin: "贴地废墟",
  tplCabinBlurb: "石基 + 云杉骨架 + 深色橡木屋顶，有门有床有箱子。",
  tplTowerBlurb: "石砖塔身，顶部挑檐，内部螺旋楼梯。",
  tplDungeonBlurb: "深板岩房间，铁栏牢房，魂灯吊链。",
  tplRuinBlurb: "倒塌的环墙和残留角柱，刻意保持低矮。",

  // rule names (short, human)
  ruleChestFacing: "箱子锁扣朝墙",
  ruleChestLid: "箱子上方被压住",
  ruleChestBack: "箱子背部没贴实心块",
  ruleAttachUnsupported: "火把/梯子背后悬空",
  ruleAttachFront: "火把/梯子正面被堵",
  ruleLanternHang: "吊灯上方没支撑",
  ruleLanternStand: "灯笼下方没支撑",
  ruleButton: "按钮没贴面",
  ruleDoor: "门缺配对的一半",
  ruleBed: "床缺配对的一半",
  ruleStairs: "楼梯拐角有缝",
  rulePane: "玻璃板/栅栏连接过期",
  ruleLeaf: "树叶 distance 不合法",
  ruleJigsaw: "拼接块被改动",
  ruleJigsawFront: "拼接块前方被堵",
  ruleBudget: "方块实体超预算",
  ruleBanned: "用了禁止的方块",
  ruleUnknown: "方块 ID 不认识",
  ruleEmpty: "结构是空的",
} as const;

const en: Record<keyof typeof zh, string> = {
  metaTitle: "Voxel Buildkit — Minecraft structure checker",
  tagline: "Structure checker",
  subtitle: "Drop a .nbt in and see exactly what is facing the wrong way.",

  lang: "Language",
  panel: "Panel",
  closePanel: "Close panel",
  openPanel: "Open panel",

  dropTitle: "Drop a .nbt here",
  dropHint: "Click to pick a file too. Structure block exports and data pack files both work.",
  dropBrowse: "Choose a file",
  dropReplace: "Replace file",
  dropEmptyHint: "Or start from one of the templates below",
  reading: "Reading…",

  errNotNbt: "That is not gzip-compressed NBT.",
  errNotNbtHint: "Make sure this is a .nbt from a structure block or a data pack, not text or a screenshot.",
  errSnbt: "That is text (SNBT / JSON), not binary NBT.",
  errSnbtHint: "Re-export from a structure block, or convert it to binary NBT first.",
  errCorrupt: "The NBT data is corrupt and stops part way through.",
  errCorruptHint: "The file may be truncated or edited badly.",
  errTooNew: "DataVersion {got} is newer than this tool knows ({max}).",
  errTooNewHint: "It opens, but newer blocks may show as placeholder colours. Upgrading the tool is safer.",
  errEmpty: "The file is empty.",
  errUnknown: "Could not read it: {message}",

  size: "Size",
  dataVersion: "DataVersion",
  blocks: "Blocks",
  blockEntities: "Block entities",
  budget: "BE budget",
  overBudget: "over budget",
  jigsaws: "Jigsaws",
  entities: "Entities",
  states: "States",

  issues: "Issues",
  blocking: "Blocking",
  advisory: "Advisory",
  noIssues: "No problems found",
  noIssuesHint: "This structure is safe to use.",
  cleanAfterFix: "Fixed clean",
  clickToLocate: "Click an item to fly to that block",
  at: "at",
  fixSuggestion: "Suggestion",
  showAll: "Show all",
  showLess: "Show less",

  preview: "Preview",
  noPreview: "No structure yet",
  grid: "Grid",
  cutY: "Cut",
  cutAll: "All",
  cutHint: "Drag to show only that layer and below",
  resetView: "Reset view",
  wireframe: "Wireframe",
  textures: "Textures",
  loadingTextures: "Loading textures…",
  orbitHint: "Drag to orbit · scroll to zoom",

  fix: "Auto-fix",
  fixing: "Fixing…",
  fixApplied: "Fix applied",
  fixNothing: "Nothing to auto-fix",
  changes: "Changes",
  undo: "Undo",
  redo: "Redo",
  fixedClean: "Fixed — ready to export",
  stillBroken: "{count} issue(s) still need a human",

  templates: "Templates",
  templatesHint: "All generated procedurally by this tool, not copied. Pick one to have something to look at.",
  useTemplate: "Use this",

  export: "Export .nbt",
  exportHint: "gzip compressed, ready for a data pack or a structure block",
  exported: "Exported {name}",

  viewIso: "Isometric",
  viewTop: "Top",
  viewFront: "Front",
  sliceMode: "This layer only",
  sliceHint: "Show the cut layer alone, hide the rest",
  selectedBlock: "Selected block",
  hoveredBlock: "Hovered block",
  clickBlockHint: "Click any block to see its position, id, and every blockstate property",
  properties: "Blockstate",
  noProperties: "No extra state",
  clearSelection: "Clear selection",
  tourTitle: "How to look around",
  tourOrbit: "Drag to orbit",
  tourZoom: "Scroll to zoom",
  tourClick: "Click a block to inspect",
  tourPan: "Right-drag to pan",
  tourKeys: "WASD pan · Q/E cut plane · R reset view",
  tourGot: "Got it",
  geometryMissing: "Block geometry not loaded; drawing plain cubes",
  geometryMissingHint: "Run pnpm fetch-geometry and rebuild to get real stairs and doors.",
  perf: "{fps} FPS · {calls} draw calls · {tris} tris",
  issuesForBlock: "Problems on this block",

  rules: "{count} validation rules",
  offline: "Everything runs in your browser; files are never uploaded.",
  noAccount: "No account, no watermark.",
  viewSource: "Source",

  tplCabin: "Timber cabin",
  tplTower: "Stone tower",
  tplDungeon: "Dungeon room",
  tplRuin: "Ground ruin",
  tplCabinBlurb: "Stone footing, spruce frame, dark oak roof. Door, bed, chest.",
  tplTowerBlurb: "Stone brick shaft, corbelled lip, interior spiral stair.",
  tplDungeonBlurb: "Deepslate room, barred cells, chained soul lanterns.",
  tplRuinBlurb: "Collapsed ring wall and one surviving post, deliberately low.",

  ruleChestFacing: "Chest latch faces a wall",
  ruleChestLid: "Something sits on the chest lid",
  ruleChestBack: "Chest back is not against a full block",
  ruleAttachUnsupported: "Torch or ladder has no wall behind it",
  ruleAttachFront: "Torch or ladder front is blocked",
  ruleLanternHang: "Hanging lantern has no support above",
  ruleLanternStand: "Standing lantern has no support below",
  ruleButton: "Button is not attached",
  ruleDoor: "Door is missing its other half",
  ruleBed: "Bed is missing its other half",
  ruleStairs: "Stairs leave a corner gap",
  rulePane: "Pane or fence connection is stale",
  ruleLeaf: "Leaf distance is out of range",
  ruleJigsaw: "Jigsaw blocks were changed",
  ruleJigsawFront: "Jigsaw front is blocked",
  ruleBudget: "Too many block entities",
  ruleBanned: "Banned block used",
  ruleUnknown: "Unknown block id",
  ruleEmpty: "The structure is empty",
};

export type MessageKey = keyof typeof zh;

const messages: Record<Locale, Record<MessageKey, string>> = { zh, en };

export function t(locale: Locale, key: MessageKey, vars?: Record<string, string | number>): string {
  const template = messages[locale][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ""));
}

/** Short human label for a validator code, so the list reads in plain language. */
const RULE_KEYS: Record<string, MessageKey> = {
  "chest-facing-blocked": "ruleChestFacing",
  "chest-facing-invalid": "ruleChestFacing",
  "chest-lid-blocked": "ruleChestLid",
  "chest-back-unbacked": "ruleChestBack",
  "attachment-unsupported": "ruleAttachUnsupported",
  "attachment-facing-missing": "ruleAttachUnsupported",
  "attachment-front-blocked": "ruleAttachFront",
  "lantern-hanging-unsupported": "ruleLanternHang",
  "lantern-standing-unsupported": "ruleLanternStand",
  "button-unsupported": "ruleButton",
  "door-unpaired": "ruleDoor",
  "door-half-mismatch": "ruleDoor",
  "bed-unpaired": "ruleBed",
  "bed-half-mismatch": "ruleBed",
  "bed-facing-invalid": "ruleBed",
  "stairs-shape-crack": "ruleStairs",
  "pane-connection-stale": "rulePane",
  "fence-connection-stale": "rulePane",
  "leaf-distance-range": "ruleLeaf",
  "leaf-not-persistent": "ruleLeaf",
  "jigsaw-mismatch": "ruleJigsaw",
  "jigsaw-front-blocked": "ruleJigsawFront",
  "blockentity-budget": "ruleBudget",
  "block-banned": "ruleBanned",
  "block-unknown": "ruleUnknown",
  "structure-empty": "ruleEmpty",
};

export function ruleLabel(locale: Locale, code: string): string {
  const key = RULE_KEYS[code];
  return key ? t(locale, key) : code;
}

export function localeFromLanguage(language: string | null | undefined): Locale {
  return language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function chooseLocale(stored: string | null | undefined, language: string | null | undefined): Locale {
  if (stored === "zh" || stored === "en") return stored;
  return localeFromLanguage(language);
}

export function readLocale(): Locale {
  if (typeof window === "undefined") return "zh";
  try {
    return chooseLocale(localStorage.getItem(LOCALE_STORAGE_KEY), navigator.language);
  } catch {
    return localeFromLanguage(navigator.language);
  }
}

export function htmlLang(locale: Locale): string {
  return locale === "zh" ? "zh-CN" : "en";
}

/** Human-readable block name for UI chips: namespace stripped, underscores spaced. */
export function prettyBlock(name: string): string {
  return name.replace(/^minecraft:/, "").replace(/_/g, " ");
}
