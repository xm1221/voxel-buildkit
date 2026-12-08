/**
 * Configuration: presets, per-rule overrides, custom declarative rules, and the
 * sandboxed JS escape hatch.
 *
 * A resolved config answers three questions the validator asks:
 *   1. which rules run,
 *   2. at what severity,
 *   3. with what options.
 */

import {
  RULES,
  RULE_BY_CODE,
  presetSeverities,
  type PresetName,
  type Severity,
} from "./catalog.js";
import type { Finding } from "../validate.js";
import { StructureGrid, isAirName, isFullSolidName } from "../grid.js";

export const CONFIG_FILENAME = ".voxelbuildkit.json";

export interface RuleSetting {
  severity?: Severity;
  options?: Record<string, number | string | boolean>;
}

/** Declarative custom rule, evaluated without loading any code. */
export interface CustomRuleSpec {
  code: string;
  title: { zh: string; en: string };
  severity?: Severity;
  /** Which blocks the rule applies to. */
  when: {
    block?: string | string[];
    /** Match by suffix, e.g. "_stairs". */
    blockSuffix?: string;
    region?: {
      x?: [number, number];
      y?: [number, number];
      z?: [number, number];
    };
  };
  /** Exactly one requirement per rule. */
  require?: {
    /** Cell below must be solid / air / a specific block. */
    below?: "solid" | "air" | string;
    above?: "solid" | "air" | string;
    /** Every listed direction must be solid/air/a block. */
    neighbours?: Partial<Record<"north" | "south" | "east" | "west" | "up" | "down", "solid" | "air" | string>>;
    /** At least one of these blocks must be orthogonally adjacent. */
    adjacentTo?: string[];
  };
  /** Reject the matched block outright. */
  forbid?: true;
  /** Cap how many matching blocks may exist. */
  maxCount?: number;
  /** JS escape hatch: a module exporting `(grid) => Finding[]`. */
  module?: string;
  description?: { zh: string; en: string };
  docs?: string;
}

export interface RawConfig {
  extends?: PresetName | string;
  rules?: Record<string, Severity | RuleSetting>;
  custom?: CustomRuleSpec[];
}

export interface ResolvedConfig {
  /** Effective severity per rule code. */
  severities: Map<string, Severity>;
  /** Effective options per rule code. */
  options: Map<string, Record<string, number | string | boolean>>;
  /** Enabled custom rules, with their module path made absolute. */
  custom: CustomRuleSpec[];
  /** Codes explicitly turned off, for reporting. */
  disabledRules: string[];
  /** Where the config came from, for `--json` output. */
  sources: string[];
  /** Load problems, surfaced as findings rather than thrown. */
  problems: ConfigProblem[];
  /** Preset actually applied (for the panel). */
  preset: PresetName;
}

export interface ConfigProblem {
  code: string;
  message: string;
  detail?: string;
}

function isSeverity(value: unknown): value is Severity {
  return value === "error" || value === "warn" || value === "off";
}

/** Normalise `"off"` / `{severity, options}` into a RuleSetting. */
function asSetting(value: Severity | RuleSetting): RuleSetting {
  if (typeof value === "string") return isSeverity(value) ? { severity: value } : {};
  return value ?? {};
}

/**
 * Resolve a config (plus any CLI overrides) into effective severities.
 *
 * Precedence, lowest to highest:
 *   preset default → `extends` target → own `rules` → CLI `--severity` → `--skip`
 */
export function resolveConfig(
  raw: RawConfig | null,
  chain: ChainLink[] = [],
  overrides: { severities?: Record<string, Severity>; skip?: readonly string[] } = {},
): ResolvedConfig {
  const problems: ConfigProblem[] = [];

  // Base preset: the deepest `extends` first, then each file in the chain.
  let severities = presetSeverities("recommended");
  const options = new Map<string, Record<string, number | string | boolean>>();
  let preset: PresetName = "recommended";
  const sources: string[] = [];

  for (const rule of RULES) {
    if (rule.options) {
      options.set(
        rule.code,
        Object.fromEntries(Object.entries(rule.options).map(([key, spec]) => [key, spec.default])),
      );
    }
  }

  const applyRules = (rules: RawConfig["rules"], from: string) => {
    if (!rules) return;
    for (const [code, value] of Object.entries(rules)) {
      if (!RULE_BY_CODE.has(code)) {
        problems.push({
          code: "unknown-rule-in-config",
          message: `unknown rule code "${code}" in ${from}`,
          detail: "rule codes are a contract; check docs/rules.md for the list",
        });
        continue;
      }
      const setting = asSetting(value);
      if (setting.severity) severities.set(code, setting.severity);
      if (setting.options) {
        options.set(code, { ...(options.get(code) ?? {}), ...setting.options });
      }
    }
  };

  for (const link of chain) {
    sources.push(link.source);
    if (link.config.extends && typeof link.config.extends === "string" && isPreset(link.config.extends)) {
      // An explicit preset inside the chain re-bases everything below it.
      severities = presetSeverities(link.config.extends);
      preset = link.config.extends;
    }
    applyRules(link.config.rules, link.source);
  }

  if (raw?.extends && isPreset(raw.extends)) {
    severities = presetSeverities(raw.extends);
    preset = raw.extends;
  }
  if (raw) {
    applyRules(raw.rules, "inline config");
  }

  // CLI overrides win over everything in the files.
  for (const [code, severity] of Object.entries(overrides.severities ?? {})) {
    if (!RULE_BY_CODE.has(code)) {
      problems.push({ code: "unknown-rule-override", message: `unknown rule code "${code}" in --severity` });
      continue;
    }
    severities.set(code, severity);
  }
  for (const code of overrides.skip ?? []) {
    if (!RULE_BY_CODE.has(code)) {
      problems.push({ code: "unknown-rule-skip", message: `unknown rule code "${code}" in --skip` });
      continue;
    }
    severities.set(code, "off");
  }

  const custom = [...(raw?.custom ?? [])];
  const seen = new Set<string>();
  const validCustom: CustomRuleSpec[] = [];
  for (const spec of custom) {
    if (!spec?.code || typeof spec.code !== "string") {
      problems.push({ code: "custom-rule-invalid", message: "a custom rule is missing its `code`" });
      continue;
    }
    if (seen.has(spec.code)) {
      problems.push({ code: "custom-rule-duplicate", message: `duplicate custom rule code "${spec.code}"` });
      continue;
    }
    seen.add(spec.code);
    validCustom.push(spec);
    if (spec.severity) severities.set(spec.code, spec.severity);
  }

  const disabledRules = [...severities.entries()].filter(([, s]) => s === "off").map(([code]) => code).sort();

  return { severities, options, custom: validCustom, disabledRules, sources, problems, preset };
}

function isPreset(value: string): value is PresetName {
  return value === "strict" || value === "recommended" || value === "lenient";
}

/** One already-loaded config file in an `extends` chain. */
export interface ChainLink {
  source: string;
  config: RawConfig;
}

/** True when a rule should run at all. */
export function isEnabled(config: ResolvedConfig, code: string): boolean {
  return (config.severities.get(code) ?? "off") !== "off";
}

/** Effective severity, or "off". */
export function severityOf(config: ResolvedConfig, code: string): Severity {
  return config.severities.get(code) ?? "off";
}

/** Effective numeric option with the catalogue default as a fallback. */
export function numberOption(config: ResolvedConfig, code: string, key: string, fallback: number): number {
  const value = config.options.get(code)?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

// ── declarative custom rules ────────────────────────────────────────────────

const VEC: Record<string, [number, number, number]> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  west: [-1, 0, 0],
  east: [1, 0, 0],
  up: [0, 1, 0],
  down: [0, -1, 0],
};

function matchesBlock(name: string, spec: CustomRuleSpec["when"]): boolean {
  if (spec.blockSuffix && !name.endsWith(spec.blockSuffix)) return false;
  if (spec.block) {
    const wanted = Array.isArray(spec.block) ? spec.block : [spec.block];
    if (!wanted.includes(name)) return false;
  }
  return true;
}

function inRegion(pos: [number, number, number], region: NonNullable<CustomRuleSpec["when"]["region"]>): boolean {
  const check = (value: number, range?: [number, number]) => !range || (value >= range[0] && value <= range[1]);
  return check(pos[0], region.x) && check(pos[1], region.y) && check(pos[2], region.z);
}

function satisfies(grid: StructureGrid, pos: [number, number, number], requirement: "solid" | "air" | string): boolean {
  const name = grid.nameAt(pos[0], pos[1], pos[2]);
  if (requirement === "solid") return isFullSolidName(name);
  if (requirement === "air") return isAirName(name);
  return name === requirement;
}

/**
 * Evaluate declarative custom rules.
 *
 * These are deliberately limited: support / forbidden / adjacency / count. That
 * covers the shapes people actually want without giving a JSON file the ability
 * to run arbitrary code — anything more complex belongs in `module`.
 */
export function runDeclarativeRules(grid: StructureGrid, config: ResolvedConfig, locale: "zh" | "en"): Finding[] {
  const out: Finding[] = [];
  const lang = locale;

  for (const spec of config.custom) {
    if (spec.module) continue; // handled by the host, which can do async import
    const severity = config.severities.get(spec.code) ?? spec.severity ?? "warn";
    if (severity === "off") continue;

    const title = spec.title?.[lang] ?? spec.title?.en ?? spec.code;
    const matched: Array<[number, number, number]> = [];
    for (const [pos, cell] of grid.entries()) {
      if (!matchesBlock(cell.name, spec.when ?? {})) continue;
      if (spec.when?.region && !inRegion(pos, spec.when.region)) continue;
      matched.push(pos);
    }

    if (spec.forbid) {
      for (const pos of matched) {
        out.push({
          code: spec.code,
          severity: severity === "warn" ? "warning" : "error",
          message: lang === "zh" ? `${title}：(${pos.join(", ")}) 出现了禁止的方块` : `${title}: banned block at (${pos.join(", ")})`,
          pos,
          block: grid.nameAt(...pos),
          suggestion: lang === "zh" ? "换掉或删掉这个方块" : "Replace or remove this block",
        });
      }
      continue;
    }

    if (spec.maxCount !== undefined && matched.length > spec.maxCount) {
      out.push({
        code: spec.code,
        severity: severity === "warn" ? "warning" : "error",
        message:
          lang === "zh"
            ? `${title}：匹配到 ${matched.length} 个，超过上限 ${spec.maxCount}`
            : `${title}: ${matched.length} matches, over the limit of ${spec.maxCount}`,
        pos: null,
        block: null,
        suggestion: lang === "zh" ? "减少这类方块的数量" : "Use fewer of these blocks",
      });
    }

    if (spec.require) {
      for (const pos of matched) {
        const [x, y, z] = pos;
        const fail = (whatZh: string, whatEn: string, at: [number, number, number]) => {
          out.push({
            code: spec.code,
            severity: severity === "warn" ? "warning" : "error",
            message: lang === "zh" ? `${title}：${whatZh}` : `${title}: ${whatEn}`,
            pos,
            block: grid.nameAt(x, y, z),
            suggestion:
              lang === "zh"
                ? `修正 (${at.join(", ")}) 处，或调整这条规则`
                : `Fix the cell at (${at.join(", ")}) or relax this rule`,
          });
        };

        if (spec.require.below && !satisfies(grid, [x, y - 1, z], spec.require.below)) {
          fail(`下方不是「${spec.require.below}」`, `nothing matching "${spec.require.below}" below`, [x, y - 1, z]);
        }
        if (spec.require.above && !satisfies(grid, [x, y + 1, z], spec.require.above)) {
          fail(`上方不是「${spec.require.above}」`, `nothing matching "${spec.require.above}" above`, [x, y + 1, z]);
        }
        if (spec.require.neighbours) {
          for (const [dir, want] of Object.entries(spec.require.neighbours)) {
            const vec = VEC[dir];
            if (!vec || !want) continue;
            if (!satisfies(grid, [x + vec[0], y + vec[1], z + vec[2]], want)) {
              fail(`${dir} 方向不是「${want}」`, `nothing matching "${want}" to the ${dir}`, [x + vec[0], y + vec[1], z + vec[2]]);
            }
          }
        }
        if (spec.require.adjacentTo?.length) {
          const ok = Object.values(VEC).some(([dx, dy, dz]) =>
            spec.require!.adjacentTo!.includes(grid.nameAt(x + dx, y + dy, z + dz)),
          );
          if (!ok) {
            fail(
              `周围没有 ${spec.require.adjacentTo.join(" / ")}`,
              `no ${spec.require.adjacentTo.join(" / ")} adjacent`,
              [x, y, z],
            );
          }
        }
      }
    }
  }

  return out;
}

/** Custom rules that need a JS module, so the host can load them. */
export function moduleRules(config: ResolvedConfig): CustomRuleSpec[] {
  return config.custom.filter((spec) => !!spec.module && (config.severities.get(spec.code) ?? spec.severity ?? "warn") !== "off");
}

/** A finding emitted when a module rule cannot be loaded. */
export function moduleLoadFailure(code: string, message: string, locale: "zh" | "en"): Finding {
  return {
    code: "custom-rule-load-failed",
    severity: "warning",
    message:
      locale === "zh"
        ? `自定义规则 ${code} 加载失败，已跳过：${message}`
        : `Custom rule ${code} failed to load and was skipped: ${message}`,
    pos: null,
    block: null,
    suggestion:
      locale === "zh"
        ? "检查 module 路径与默认导出签名 (grid) => Finding[]"
        : "Check the module path and that it default-exports (grid) => Finding[]",
  };
}
