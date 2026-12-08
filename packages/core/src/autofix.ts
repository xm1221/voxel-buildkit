/**
 * Automatic repair.
 *
 * Each fix targets one validator code and is applied in a fixed order, because
 * later fixes depend on earlier geometry being settled (you cannot check a
 * torch's support before the wall it hangs on exists). `applyFixes` records one
 * `FixChange` per mutation so the panel can list them and undo the whole batch.
 */

import {
  DIR_VEC,
  HORIZONTAL,
  OPP_DIR,
  StructureGrid,
  isAirName,
  isFullSolidName,
  shortName,
  type Cell,
  type Dir,
  type Pos,
  type Props,
} from "./grid.js";
import { validateStructure, type Finding } from "./validate.js";
import type { ResolvedConfig } from "./rules/config.js";

export interface FixChange {
  /** Validator code this fix addresses, e.g. "chest-facing-blocked". */
  code: string;
  pos: Pos;
  block: string;
  /** One human sentence, already localised. */
  description: string;
  /** Property diff for property-level fixes. */
  from?: Props;
  to?: Props;
}

export interface FixResult {
  changes: FixChange[];
  /** Validation of the fixed grid. */
  report: ReturnType<typeof validateStructure>;
  /** Number of iterations the fixer needed; 1 means it converged immediately. */
  passes: number;
}

interface FixContext {
  grid: StructureGrid;
  locale: "zh" | "en";
  changes: FixChange[];
  /** Log-only rows (skipped fixes) — must not count as `touched` in the fix loop. */
  skipLogs: FixChange[];
  /** Blocks the fixer is not allowed to delete. */
  protect: ReadonlySet<string>;
}

const DEFAULT_PROTECT = new Set(["minecraft:jigsaw", "minecraft:structure_void"]);

function msg(locale: "zh" | "en", zh: string, en: string): string {
  return locale === "en" ? en : zh;
}

/**
 * Pick a horizontal facing whose front cell is air and whose back cell is solid.
 *
 * For chests the cell above must also be clear (otherwise pass 1 would turn the
 * chest to a valid facing and pass 2 would immediately have to turn it again for
 * the lid). Used when a block faces into a wall and just needs turning round.
 */
function bestHorizontalFacing(grid: StructureGrid, pos: Pos, prefer?: string, needLidClear = false): Dir | null {
  const [x, y, z] = pos;
  const candidates: Dir[] = prefer && HORIZONTAL.includes(prefer as Dir)
    ? [prefer as Dir, ...HORIZONTAL.filter((d) => d !== prefer)]
    : [...HORIZONTAL];
  let fallback: Dir | null = null;
  let lidOk: Dir | null = null;
  for (const dir of candidates) {
    const [dx, , dz] = DIR_VEC[dir];
    const front = grid.nameAt(x + dx, y, z + dz);
    if (!isAirName(front)) continue;
    const back = grid.nameAt(x - dx, y, z - dz);
    const lidClear = isAirName(grid.nameAt(x, y + 1, z));
    if (needLidClear && !lidClear) {
      fallback ??= dir;
      continue;
    }
    if (isFullSolidName(back)) return dir;
    lidOk ??= dir;
    fallback ??= dir;
  }
  return lidOk ?? fallback;
}

/** A facing that at least points at air, ignoring what is behind. */
function airFacing(grid: StructureGrid, pos: Pos, prefer?: string): Dir | null {
  const [x, y, z] = pos;
  const candidates: Dir[] = prefer && HORIZONTAL.includes(prefer as Dir)
    ? [prefer as Dir, ...HORIZONTAL.filter((d) => d !== prefer)]
    : [...HORIZONTAL];
  for (const dir of candidates) {
    const [dx, , dz] = DIR_VEC[dir];
    if (isAirName(grid.nameAt(x + dx, y, z + dz))) return dir;
  }
  return null;
}

// ── individual fixes ────────────────────────────────────────────────────────

function fixChestFacingBlocked(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  const current = cell.props.facing;
  const next = bestHorizontalFacing(ctx.grid, pos, current, cell.name !== "minecraft:barrel") ?? airFacing(ctx.grid, pos, current);
  if (!next || next === current) return;
  const from = { ...cell.props };
  ctx.grid.setProps(...pos, { ...cell.props, facing: next });
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    from,
    to: { ...cell.props, facing: next },
    description: msg(ctx.locale, `把 facing 从 ${current} 转到 ${next}，锁扣朝空气`, `turned facing ${current} → ${next} so the latch faces air`),
  });
}

function fixChestFacingInvalid(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  const next = bestHorizontalFacing(ctx.grid, pos) ?? "north";
  const from = { ...cell.props };
  ctx.grid.setProps(...pos, { ...cell.props, facing: next });
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    from,
    to: { ...cell.props, facing: next },
    description: msg(ctx.locale, `补上合法 facing=${next}`, `set a valid facing=${next}`),
  });
}

function fixChestLidBlocked(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const [x, y, z] = finding.pos;
  const above: Pos = [x, y + 1, z];
  const blocker = ctx.grid.get(...above);
  if (blocker.nbt) {
    ctx.skipLogs.push({
      code: finding.code,
      pos: finding.pos,
      block: finding.block ?? "",
      description: msg(
        ctx.locale,
        `箱子上方是带数据的 ${shortName(blocker.name)}，跳过（删掉会丢数据）`,
        `blocked by ${shortName(blocker.name)} above, which carries data — skipped`,
      ),
    });
    return;
  }
  if (ctx.protect.has(blocker.name)) return;
  ctx.grid.delete(...above);
  ctx.changes.push({
    code: finding.code,
    pos: above,
    block: blocker.name,
    description: msg(
      ctx.locale,
      `清掉箱子上方的 ${shortName(blocker.name)}，让盖子能掀开`,
      `cleared ${shortName(blocker.name)} above the chest so the lid can open`,
    ),
  });
}

function fixAttachmentFacingMissing(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  const next = bestHorizontalFacing(ctx.grid, pos) ?? "north";
  const from = { ...cell.props };
  ctx.grid.setProps(...pos, { ...cell.props, facing: next });
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    from,
    to: { ...cell.props, facing: next },
    description: msg(ctx.locale, `补上 facing=${next}`, `set facing=${next}`),
  });
}

/**
 * Torch / ladder / cluster with nothing behind it: turn it onto a wall that does
 * have support. If no wall qualifies, the block cannot exist there — remove it.
 */
function fixAttachmentUnsupported(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  const [x, y, z] = pos;

  const supported = HORIZONTAL.find((dir) => {
    const [dx, , dz] = DIR_VEC[dir];
    return isFullSolidName(ctx.grid.nameAt(x - dx, y, z - dz)) && isAirName(ctx.grid.nameAt(x + dx, y, z + dz));
  });

  if (supported) {
    const from = { ...cell.props };
    ctx.grid.setProps(...pos, { ...cell.props, facing: supported });
    ctx.changes.push({
      code: finding.code,
      pos,
      block: cell.name,
      from,
      to: { ...cell.props, facing: supported },
      description: msg(
        ctx.locale,
        `${shortName(cell.name)} 背后悬空，转到有墙的 ${supported} 面`,
        `${shortName(cell.name)} had no wall behind it; turned it to the ${supported} face`,
      ),
    });
    return;
  }

  // Vertical faces: amethyst clusters and buds may also point up/down.
  if (cell.name.includes("amethyst")) {
    const vertical: Dir[] = ["down", "up"];
    for (const dir of vertical) {
      const [dx, dy, dz] = DIR_VEC[dir];
      if (isFullSolidName(ctx.grid.nameAt(x - dx, y - dy, z - dz)) && isAirName(ctx.grid.nameAt(x + dx, y + dy, z + dz))) {
        const from = { ...cell.props };
        ctx.grid.setProps(...pos, { ...cell.props, facing: dir });
        ctx.changes.push({
          code: finding.code,
          pos,
          block: cell.name,
          from,
          to: { ...cell.props, facing: dir },
          description: msg(
            ctx.locale,
            `${shortName(cell.name)} 改朝 ${dir}，贴到上方/下方实心面`,
            `${shortName(cell.name)} re-oriented ${dir} onto a solid face`,
          ),
        });
        return;
      }
    }
  }

  ctx.grid.delete(...pos);
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    description: msg(
      ctx.locale,
      `四周都没有可依附的墙，删掉悬空的 ${shortName(cell.name)}`,
      `no wall within reach; removed the floating ${shortName(cell.name)}`,
    ),
  });
}

/** A torch pointing into a block: just flip it to a direction that is clear. */
function fixAttachmentFrontBlocked(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  const next = bestHorizontalFacing(ctx.grid, pos, cell.props.facing);
  if (!next || next === cell.props.facing) return;
  const from = { ...cell.props };
  ctx.grid.setProps(...pos, { ...cell.props, facing: next });
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    from,
    to: { ...cell.props, facing: next },
    description: msg(
      ctx.locale,
      `${shortName(cell.name)} 正面被堵，转向 ${next}`,
      `${shortName(cell.name)} front was blocked; turned it to ${next}`,
    ),
  });
}

function fixLanternSupport(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const [x, y, z] = pos;
  const cell = ctx.grid.get(...pos);
  const hanging = cell.props.hanging === "true";

  // Flip the hanging flag if the other orientation is supported.
  if (hanging) {
    if (isFullSolidName(ctx.grid.nameAt(x, y - 1, z))) {
      const from = { ...cell.props };
      const to: Props = { ...cell.props, hanging: "false", waterlogged: "false" };
      ctx.grid.setProps(...pos, to);
      ctx.changes.push({
        code: finding.code,
        pos,
        block: cell.name,
        from,
        to,
        description: msg(ctx.locale, "灯笼改成落地式，下方有实心块", "lantern set to standing; solid block below"),
      });
      return;
    }
  } else if (isFullSolidName(ctx.grid.nameAt(x, y + 1, z)) || ctx.grid.nameAt(x, y + 1, z) === "minecraft:chain") {
    const from = { ...cell.props };
    const to: Props = { ...cell.props, hanging: "true", waterlogged: "false" };
    ctx.grid.setProps(...pos, to);
    ctx.changes.push({
      code: finding.code,
      pos,
      block: cell.name,
      from,
      to,
      description: msg(ctx.locale, "灯笼改成吊挂式，上方有支撑", "lantern set to hanging; support above"),
    });
    return;
  }

  ctx.grid.delete(...pos);
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    description: msg(
      ctx.locale,
      `上下都没有支撑，删掉悬空的 ${shortName(cell.name)}`,
      `no support above or below; removed the floating ${shortName(cell.name)}`,
    ),
  });
}

function fixButtonUnsupported(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  const [x, y, z] = pos;
  const face = cell.props.face ?? "wall";

  if (face === "floor" && isFullSolidName(ctx.grid.nameAt(x, y + 1, z))) {
    const from = { ...cell.props };
    const to = { ...cell.props, face: "ceiling" };
    ctx.grid.setProps(...pos, to);
    ctx.changes.push({
      code: finding.code, pos, block: cell.name, from, to,
      description: msg(ctx.locale, "按钮改挂到天花板", "button moved to the ceiling"),
    });
    return;
  }
  if (face === "ceiling" && isFullSolidName(ctx.grid.nameAt(x, y - 1, z))) {
    const from = { ...cell.props };
    const to = { ...cell.props, face: "floor" };
    ctx.grid.setProps(...pos, to);
    ctx.changes.push({
      code: finding.code, pos, block: cell.name, from, to,
      description: msg(ctx.locale, "按钮改放到地面", "button moved to the floor"),
    });
    return;
  }

  const supported = HORIZONTAL.find((dir) => {
    const [dx, , dz] = DIR_VEC[dir];
    return isFullSolidName(ctx.grid.nameAt(x - dx, y, z - dz));
  });
  if (supported) {
    const from = { ...cell.props };
    const to = { ...cell.props, face: "wall", facing: supported };
    ctx.grid.setProps(...pos, to);
    ctx.changes.push({
      code: finding.code, pos, block: cell.name, from, to,
      description: msg(ctx.locale, `按钮改贴到 ${supported} 面墙`, `button moved onto the ${supported} wall`),
    });
    return;
  }

  ctx.grid.delete(...pos);
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    description: msg(ctx.locale, "四周无墙可贴，删掉按钮", "no wall within reach; removed the button"),
  });
}

function fixDoorUnpaired(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const [x, y, z] = finding.pos;
  const cell = ctx.grid.get(x, y, z);
  const otherY = y + (cell.props.half === "lower" ? 1 : -1);
  if (!ctx.grid.inBounds(x, otherY, z)) {
    ctx.grid.delete(x, y, z);
    ctx.changes.push({
      code: finding.code,
      pos: [x, y, z],
      block: cell.name,
      description: msg(
        ctx.locale,
        "另一半在结构外，删掉这半扇门",
        "the other half would sit outside the structure; removed this orphan half",
      ),
    });
    return;
  }
  const other = ctx.grid.get(x, otherY, z);

  if (!isAirName(other.name)) {
    // Something else occupies the space. Remove this orphan half instead.
    ctx.grid.delete(x, y, z);
    ctx.changes.push({
      code: finding.code,
      pos: [x, y, z],
      block: cell.name,
      description: msg(
        ctx.locale,
        `另一半位置被 ${shortName(other.name)} 占着，删掉这半扇门`,
        `the other half's cell holds ${shortName(other.name)}; removed this orphan half`,
      ),
    });
    return;
  }

  const half = cell.props.half === "lower" ? "upper" : "lower";
  ctx.grid.set(x, otherY, z, cell.name, { ...cell.props, half });
  ctx.changes.push({
    code: finding.code,
    pos: [x, otherY, z],
    block: cell.name,
    description: msg(ctx.locale, `补上门的 ${half} 半`, `added the missing ${half} half of the door`),
  });
}

function fixDoorHalfMismatch(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const [x, y, z] = finding.pos;
  const cell = ctx.grid.get(x, y, z);
  if (cell.props.half === "upper") return; // the lower half drives the pair
  const otherY = y + 1;
  const other = ctx.grid.get(x, otherY, z);
  if (other.name !== cell.name) return;
  const from = { ...other.props };
  const to = { ...other.props, facing: cell.props.facing, hinge: cell.props.hinge, open: cell.props.open, powered: cell.props.powered };
  ctx.grid.set(x, otherY, z, other.name, to);
  ctx.changes.push({
    code: finding.code,
    pos: [x, otherY, z],
    block: other.name,
    from,
    to,
    description: msg(ctx.locale, "把门的上半格对齐到下半格", "aligned the upper door half to the lower half"),
  });
}

function fixBedUnpaired(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const [x, y, z] = finding.pos;
  const cell = ctx.grid.get(x, y, z);
  const facing = cell.props.facing as Dir | undefined;
  if (!facing || !HORIZONTAL.includes(facing)) return;
  const dir = cell.props.part === "foot" ? facing : OPP_DIR[facing];
  const [dx, , dz] = DIR_VEC[dir];
  const target: Pos = [x + dx, y, z + dz];
  if (!ctx.grid.inBounds(...target)) {
    ctx.grid.delete(x, y, z);
    ctx.changes.push({
      code: finding.code,
      pos: [x, y, z],
      block: cell.name,
      description: msg(
        ctx.locale,
        "另一半在结构外，删掉这半张床",
        "the other half would sit outside the structure; removed this orphan half",
      ),
    });
    return;
  }
  const existing = ctx.grid.get(...target);
  const wantedPart = cell.props.part === "foot" ? "head" : "foot";
  if (!isAirName(existing.name)) {
    ctx.grid.delete(x, y, z);
    ctx.changes.push({
      code: finding.code,
      pos: [x, y, z],
      block: cell.name,
      description: msg(
        ctx.locale,
        `另一半位置被 ${shortName(existing.name)} 占着，删掉这半张床`,
        `the other half's cell holds ${shortName(existing.name)}; removed this orphan half`,
      ),
    });
    return;
  }
  ctx.grid.set(...target, cell.name, { ...cell.props, part: wantedPart });
  ctx.changes.push({
    code: finding.code,
    pos: target,
    block: cell.name,
    description: msg(ctx.locale, `补上床的 ${wantedPart} 半`, `added the missing ${wantedPart} half of the bed`),
  });
}

function fixBedHalfMismatch(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const [x, y, z] = finding.pos;
  const cell = ctx.grid.get(x, y, z);
  if (cell.props.part !== "foot") return;
  const facing = cell.props.facing as Dir | undefined;
  if (!facing || !HORIZONTAL.includes(facing)) return;
  const [dx, , dz] = DIR_VEC[facing];
  const other = ctx.grid.get(x + dx, y, z + dz);
  if (other.name !== cell.name) return;
  const from = { ...other.props };
  const to = { ...other.props, facing };
  ctx.grid.set(x + dx, y, z + dz, other.name, to);
  ctx.changes.push({
    code: finding.code,
    pos: [x + dx, y, z + dz],
    block: other.name,
    from,
    to,
    description: msg(ctx.locale, "床头的 facing 对齐到床尾", "aligned the bed head's facing to the foot"),
  });
}

function fixJigsawBlocked(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const [x, y, z] = finding.pos;
  const cell = ctx.grid.get(x, y, z);
  const facing = (cell.props.orientation ?? "").split("_")[0] as Dir | undefined;
  if (!facing) return;
  const [dx, dy, dz] = DIR_VEC[facing];
  const target: Pos = [x + dx, y + dy, z + dz];
  const blocker = ctx.grid.get(...target);
  if (ctx.protect.has(blocker.name) || blocker.nbt) return;
  ctx.grid.delete(...target);
  ctx.changes.push({
    code: finding.code,
    pos: target,
    block: blocker.name,
    description: msg(
      ctx.locale,
      `清掉拼接块正前方的 ${shortName(blocker.name)}`,
      `cleared ${shortName(blocker.name)} in front of the jigsaw`,
    ),
  });
}

/** Derived shapes: stair corners, pane/fence connections, leaf distances. */
function fixDerivedShapes(ctx: FixContext, mayRepair: (code: string) => boolean = () => true) {
  const before = new Map<string, string>();
  for (const [pos, cell] of ctx.grid.entries()) {
    if (cell.name.endsWith("_stairs") && cell.props.shape !== undefined) {
      before.set(`${pos.join(",")}|shape`, cell.props.shape);
    }
  }
  const stairs = mayRepair("stairs-shape-crack") ? ctx.grid.autoStairShapes() : 0;
  if (stairs) {
    for (const [pos, cell] of ctx.grid.entries()) {
      if (!cell.name.endsWith("_stairs")) continue;
      const was = before.get(`${pos.join(",")}|shape`);
      if (was !== undefined && was !== cell.props.shape) {
        ctx.changes.push({
          code: "stairs-shape-crack",
          pos,
          block: cell.name,
          from: { shape: was },
          to: { shape: cell.props.shape ?? "straight" },
          description: msg(
            ctx.locale,
            `楼梯拐角重算：${was} → ${cell.props.shape}`,
            `stair corner recomputed: ${was} → ${cell.props.shape}`,
          ),
        });
      }
    }
  }

  const connectors =
    mayRepair("pane-connection-stale") || mayRepair("fence-connection-stale")
      ? ctx.grid.autoConnectPanesAndFences()
      : 0;
  if (connectors) {
    ctx.changes.push({
      code: "connector-recomputed",
      pos: [0, 0, 0],
      block: "",
      description: msg(
        ctx.locale,
        `重算 ${connectors} 个玻璃板/铁栏杆/栅栏的四向连接`,
        `recomputed connections on ${connectors} pane/bar/fence blocks`,
      ),
    });
  }

  const leaves =
    mayRepair("leaf-distance-range") || mayRepair("leaf-not-persistent") ? ctx.grid.updateLeafDistances() : 0;
  if (leaves) {
    ctx.changes.push({
      code: "leaf-recomputed",
      pos: [0, 0, 0],
      block: "",
      description: msg(
        ctx.locale,
        `按原木重算 ${leaves} 个树叶的 distance 并设 persistent`,
        `recomputed distance on ${leaves} leaves and pinned them persistent`,
      ),
    });
  }
}

function fixLeafDistanceRange(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  const n = Number(cell.props.distance);
  const clamped = Number.isFinite(n) ? String(Math.min(7, Math.max(1, Math.round(n)))) : "1";
  const from = { ...cell.props };
  ctx.grid.setProps(...pos, { ...cell.props, distance: clamped, persistent: "true" });
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    from,
    to: { ...cell.props, distance: clamped, persistent: "true" },
    description: msg(ctx.locale, `distance ${cell.props.distance} → ${clamped}`, `distance ${cell.props.distance} → ${clamped}`),
  });
}

function fixLeafNotPersistent(ctx: FixContext, finding: Finding) {
  if (!finding.pos) return;
  const pos = finding.pos;
  const cell = ctx.grid.get(...pos);
  ctx.grid.setProps(...pos, { ...cell.props, persistent: "true" });
  ctx.changes.push({
    code: finding.code,
    pos,
    block: cell.name,
    from: { persistent: cell.props.persistent ?? "false" },
    to: { persistent: "true" },
    description: msg(ctx.locale, "树叶设 persistent=true", "set leaf persistent=true"),
  });
}

// ── driver ─────────────────────────────────────────────────────────────────

/**
 * Repair order matters.
 *
 * Fixes that *add* cells (a door's missing half, a bed's missing head) run before
 * fixes that *choose a direction based on neighbours* (chest latch, torch mount),
 * because a late-added cell can block an earlier decision and force a second
 * pass. Doing it the other way round still converges — the loop revalidates —
 * but it turns the chest twice and reads as noise in the change log.
 */
const FIX_ORDER = [
  "door-unpaired",
  "door-half-mismatch",
  "bed-unpaired",
  "bed-half-mismatch",
  "chest-facing-invalid",
  "chest-facing-blocked",
  "chest-lid-blocked",
  "attachment-facing-missing",
  "attachment-unsupported",
  "attachment-front-blocked",
  "lantern-hanging-unsupported",
  "lantern-standing-unsupported",
  "button-unsupported",
  "jigsaw-front-blocked",
  "leaf-distance-range",
  "leaf-not-persistent",
] as const;

const HANDLERS: Record<string, (ctx: FixContext, finding: Finding) => void> = {
  "chest-facing-invalid": fixChestFacingInvalid,
  "chest-facing-blocked": fixChestFacingBlocked,
  "chest-lid-blocked": fixChestLidBlocked,
  "attachment-facing-missing": fixAttachmentFacingMissing,
  "attachment-unsupported": fixAttachmentUnsupported,
  "attachment-front-blocked": fixAttachmentFrontBlocked,
  "lantern-hanging-unsupported": fixLanternSupport,
  "lantern-standing-unsupported": fixLanternSupport,
  "button-unsupported": fixButtonUnsupported,
  "door-unpaired": fixDoorUnpaired,
  "door-half-mismatch": fixDoorHalfMismatch,
  "bed-unpaired": fixBedUnpaired,
  "bed-half-mismatch": fixBedHalfMismatch,
  "jigsaw-front-blocked": fixJigsawBlocked,
  "leaf-distance-range": fixLeafDistanceRange,
  "leaf-not-persistent": fixLeafNotPersistent,
};

export interface FixOptions {
  locale?: "zh" | "en";
  /** Also run the three auto-finishers (stairs, connectors, leaves). */
  autoFinish?: boolean;
  /** Blocks the fixer must never delete. */
  protect?: readonly string[];
  /** Safety valve: maximum passes before giving up. */
  maxPasses?: number;
  /**
   * Rule configuration. Only rules enabled at `error` level are repaired —
   * a rule downgraded to `warn` or turned `off` is a deliberate choice and the
   * fixer must not override it.
   */
  config?: ResolvedConfig;
  /** Rule codes the fixer must leave alone. */
  skip?: readonly string[];
}

/**
 * Repair a grid in place. Returns every change plus a fresh validation report.
 *
 * The loop re-validates after each pass because a fix can create a new problem
 * (deleting the block above a chest can strand a torch that sat on it).
 */
export function applyFixes(grid: StructureGrid, options: FixOptions = {}): FixResult {
  const locale = options.locale ?? "zh";
  const ctx: FixContext = {
    grid,
    locale,
    changes: [],
    skipLogs: [],
    protect: new Set([...DEFAULT_PROTECT, ...(options.protect ?? [])]),
  };
  const maxPasses = options.maxPasses ?? 6;
  const skipped = new Set(options.skip ?? []);
  const validateOpts = { locale, config: options.config };
  let passes = 0;
  let report = validateStructure(grid, validateOpts);

  /** A rule may be repaired only when it is enabled at error level. */
  const mayRepair = (code: string): boolean => {
    if (skipped.has(code)) return false;
    if (!options.config) return true;
    return options.config.severities.get(code) === "error";
  };

  while (passes < maxPasses) {
    passes++;
    let touched = false;
    for (const code of FIX_ORDER) {
      if (!mayRepair(code)) continue;
      const handler = HANDLERS[code];
      const findings = report.errors.filter((f) => f.code === code);
      if (!findings.length) continue;
      for (const finding of findings) {
        const before = ctx.changes.length;
        handler(ctx, finding);
        if (ctx.changes.length > before) touched = true;
      }
    }
    if (options.autoFinish !== false) {
      const derived = ctx.changes.length;
      fixDerivedShapes(ctx, mayRepair);
      if (ctx.changes.length > derived) touched = true;
    }
    report = validateStructure(grid, validateOpts);
    if (!touched) break;
    const repairable = report.errors.some((f) => f.code in HANDLERS);
    if (!repairable) break;
  }

  return { changes: [...ctx.changes, ...ctx.skipLogs], report, passes };
}

/** Codes `applyFixes` knows how to repair. Everything else needs a human. */
export function repairableCodes(): string[] {
  return [...FIX_ORDER];
}
