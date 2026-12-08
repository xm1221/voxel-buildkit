/**
 * Rule state for the panel.
 *
 * The panel mirrors the core rule engine: a preset seeds every severity, the user
 * can override individual rules and the budget number, and the whole thing is
 * persisted in localStorage. It can also export a `.voxelbuildkit.json` that the
 * CLI and MCP server read directly.
 */

import {
  RULES,
  presetSeverities,
  setKnownBlockList,
  VANILLA_BLOCKS,
  resolveConfig,
  type PresetName,
  type RawConfig,
  type ResolvedConfig,
  type Severity,
} from "@voxel-buildkit/core";

export const RULES_STORAGE_KEY = "voxel-buildkit.rules";

let vanillaCatalogReady = false;

/** Register the vanilla block catalogue so `block-unknown` can run in the panel. */
export function ensureVanillaBlockCatalog(): void {
  if (vanillaCatalogReady) return;
  setKnownBlockList(VANILLA_BLOCKS);
  vanillaCatalogReady = true;
}

/** Deferred import so the first paint does not wait on the full block-id table. */
export async function ensureVanillaBlockCatalogLazy(): Promise<void> {
  if (vanillaCatalogReady) return;
  const core = await import("@voxel-buildkit/core");
  core.setKnownBlockList(core.VANILLA_BLOCKS);
  vanillaCatalogReady = true;
}

export interface RuleOverrides {
  preset: PresetName;
  /** Per-rule severity the user pinned. Rules not listed follow the preset. */
  severities: Record<string, Severity>;
  /** Numeric options keyed `code.option`. */
  options: Record<string, number>;
}

export const DEFAULT_OVERRIDES: RuleOverrides = { preset: "recommended", severities: {}, options: {} };

export function readOverrides(): RuleOverrides {
  try {
    const raw = localStorage.getItem(RULES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_OVERRIDES };
    const parsed = JSON.parse(raw) as Partial<RuleOverrides>;
    return {
      preset: parsed.preset === "strict" || parsed.preset === "lenient" ? parsed.preset : "recommended",
      severities: parsed.severities ?? {},
      options: parsed.options ?? {},
    };
  } catch {
    return { ...DEFAULT_OVERRIDES };
  }
}

export function writeOverrides(overrides: RuleOverrides): void {
  try {
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Private mode / quota: the panel still works, it just forgets.
  }
}

/** Effective severity for one rule given the preset plus user pins. */
export function effectiveSeverity(overrides: RuleOverrides, code: string): Severity {
  const pinned = overrides.severities[code];
  if (pinned) return pinned;
  return presetSeverities(overrides.preset).get(code) ?? "off";
}

/** Effective numeric option, falling back to the catalogue default. */
export function effectiveOption(overrides: RuleOverrides, code: string, option: string): number {
  const key = `${code}.${option}`;
  if (overrides.options[key] !== undefined) return overrides.options[key];
  const spec = RULES.find((r) => r.code === code)?.options?.[option];
  return typeof spec?.default === "number" ? spec.default : 0;
}

/** Build the RawConfig the core resolver understands. */
export function toRawConfig(overrides: RuleOverrides): RawConfig {
  const rules: RawConfig["rules"] = {};
  for (const rule of RULES) {
    const severity = effectiveSeverity(overrides, rule.code);
    const opts: Record<string, number> = {};
    if (rule.options) {
      for (const key of Object.keys(rule.options)) {
        const value = effectiveOption(overrides, rule.code, key);
        const def = rule.options[key].default;
        if (value !== def) opts[key] = value;
      }
    }
    // Only emit what differs from the preset, so the file stays readable.
    const presetValue = presetSeverities(overrides.preset).get(rule.code) ?? "off";
    if (severity !== presetValue || Object.keys(opts).length) {
      rules[rule.code] = {
        ...(severity !== presetValue ? { severity } : {}),
        ...(Object.keys(opts).length ? { options: opts } : {}),
      };
    }
  }
  return { extends: overrides.preset, rules };
}

/** Resolve to the engine's own config type, so the panel and CLI agree exactly. */
export function toResolvedConfig(overrides: RuleOverrides): ResolvedConfig {
  return resolveConfig(toRawConfig(overrides), []);
}

/** How many rules are currently off — always shown, so nobody forgets. */
export function countDisabled(overrides: RuleOverrides): number {
  return RULES.filter((r) => effectiveSeverity(overrides, r.code) === "off").length;
}

/** The exportable config file body. */
export function exportConfig(overrides: RuleOverrides): string {
  return JSON.stringify(toRawConfig(overrides), null, 2) + "\n";
}

/**
 * Read an imported config back into overrides.
 *
 * Only the parts this panel models are taken: `extends` and per-rule severity /
 * options. Custom declarative rules are preserved verbatim so a round-trip
 * through the panel does not silently drop them.
 */
export function importConfig(text: string): { overrides: RuleOverrides; custom: unknown[]; error?: string } {
  let raw: RawConfig;
  try {
    raw = JSON.parse(text) as RawConfig;
  } catch (error) {
    return { overrides: { ...DEFAULT_OVERRIDES }, custom: [], error: (error as Error).message };
  }

  const preset: PresetName =
    raw.extends === "strict" || raw.extends === "lenient" || raw.extends === "recommended" ? raw.extends : "recommended";

  const severities: Record<string, Severity> = {};
  const options: Record<string, number> = {};

  for (const [code, value] of Object.entries(raw.rules ?? {})) {
    if (!RULES.some((r) => r.code === code)) continue;
    if (typeof value === "string") {
      if (value === "error" || value === "warn" || value === "off") severities[code] = value;
      continue;
    }
    if (value?.severity) severities[code] = value.severity;
    for (const [key, v] of Object.entries(value?.options ?? {})) {
      if (typeof v === "number") options[`${code}.${key}`] = v;
    }
  }

  return { overrides: { preset, severities, options }, custom: raw.custom ?? [] };
}

/** Group rules for the drawer: blocking, advisory, off. */
export function groupRules(overrides: RuleOverrides, locale: "zh" | "en") {
  const groups: Record<Severity, Array<{ code: string; title: string; description: string; docs?: string; rule: (typeof RULES)[number] }>> = {
    error: [],
    warn: [],
    off: [],
  };
  for (const rule of RULES) {
    const severity = effectiveSeverity(overrides, rule.code);
    groups[severity].push({
      code: rule.code,
      title: rule.title[locale],
      description: rule.description[locale],
      docs: rule.docs,
      rule,
    });
  }
  return groups;
}
