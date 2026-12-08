/**
 * Node-side config file loading.
 *
 * Kept separate from `rules/config.ts` so the core package stays isomorphic: the
 * browser imports the resolver, Node imports this file only when it needs disk.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { ChainLink, ConfigProblem, RawConfig } from "./rules/config.js";
import { CONFIG_FILENAME } from "./rules/config.js";
import { PRESETS, type PresetName } from "./rules/catalog.js";

function isPreset(value: string): value is PresetName {
  return (PRESETS as readonly string[]).includes(value);
}

/** Walk up from `start` looking for `.voxelbuildkit.json`. */
export function findConfig(start = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    const candidate = resolve(dir, CONFIG_FILENAME);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export interface LoadedConfig {
  raw: RawConfig | null;
  chain: ChainLink[];
  problems: ConfigProblem[];
  /** Files that were read, in order. */
  sources: string[];
}

/**
 * Load a config file and everything it `extends`.
 *
 * Missing or malformed files become `problems`, never exceptions: a broken config
 * must not stop a structure from being validated.
 */
export function loadConfigWithChain(path: string): LoadedConfig {
  const problems: ConfigProblem[] = [];
  const sources: string[] = [];

  if (!existsSync(path)) {
    return { raw: null, chain: [], problems: [{ code: "config-missing", message: `no config at ${path}` }], sources };
  }

  let raw: RawConfig;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as RawConfig;
  } catch (error) {
    return {
      raw: null,
      chain: [],
      problems: [{ code: "config-parse-failed", message: `${path}: ${(error as Error).message}` }],
      sources,
    };
  }
  sources.push(path);

  const chain = raw.extends ? loadChain(raw.extends, dirname(path), problems, 0, sources) : [];
  return { raw, chain, problems, sources };
}

function loadChain(
  target: string,
  baseDir: string,
  problems: ConfigProblem[],
  depth: number,
  sources: string[],
): ChainLink[] {
  if (isPreset(target)) return [];
  if (depth > 8) {
    problems.push({ code: "config-extends-too-deep", message: `extends chain deeper than 8 at "${target}"` });
    return [];
  }

  const found = isAbsolute(target) ? target : resolve(baseDir, target);
  if (!existsSync(found)) {
    problems.push({
      code: "config-extends-missing",
      message: `extends target "${target}" not found`,
      detail: `looked for ${found}`,
    });
    return [];
  }

  let config: RawConfig;
  try {
    config = JSON.parse(readFileSync(found, "utf8")) as RawConfig;
  } catch (error) {
    problems.push({ code: "config-parse-failed", message: `could not parse ${found}: ${(error as Error).message}` });
    return [];
  }
  sources.push(found);

  const nested = config.extends ? loadChain(config.extends, dirname(found), problems, depth + 1, sources) : [];
  return [...nested, { source: found, config }];
}
