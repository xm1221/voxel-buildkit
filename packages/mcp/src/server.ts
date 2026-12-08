#!/usr/bin/env node
/**
 * MCP server (stdio) for Minecraft structure files.
 *
 * Design rule: every tool returns *structured* JSON, never prose. An agent must
 * be able to branch on `errors[0].code` instead of pattern-matching a sentence,
 * so each finding carries a stable kebab-case code plus a coordinate. Descriptions
 * are bilingual because they double as human documentation in MCP clients.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import {
  NotNbtError,
  StructureGrid,
  TEMPLATES,
  VANILLA_BLOCKS,
  applyFixes,
  classifyWorldgen,
  encodeNbt,
  lintWorldgen,
  renderIsoSvg,
  renderSliceSvg,
  setKnownBlockList,
  validateStructure,
  resolveConfig,
  RULES,
  type WorldgenFile,
  type ResolvedConfig,
  type Severity,
} from "@voxel-buildkit/core";
import { findConfig, loadConfigWithChain } from "@voxel-buildkit/core/node";

setKnownBlockList(VANILLA_BLOCKS);

const VERSION = "0.1.0";

/** Load a grid from disk, turning every failure into a machine-readable payload. */
function loadGrid(path: string): { grid: StructureGrid } | { error: { code: string; message: string; hint: string } } {
  const absolute = resolve(path);
  if (!existsSync(absolute)) {
    return {
      error: { code: "file-not-found", message: `no such file: ${absolute}`, hint: "Pass an absolute path or a path relative to the server's cwd." },
    };
  }
  try {
    const bytes = new Uint8Array(readFileSync(absolute));
    const { grid } = StructureGrid.fromNbtFile(bytes);
    return { grid };
  } catch (error) {
    if (error instanceof NotNbtError) {
      return {
        error: {
          code: error.hint,
          message: error.message,
          hint:
            error.hint === "snbt-or-json-text"
              ? "This is text (SNBT/JSON), not binary NBT. Re-export from a structure block."
              : "Confirm this is a .nbt exported by a Minecraft structure block.",
        },
      };
    }
    return { error: { code: "decode-failed", message: (error as Error).message, hint: "The file could not be parsed as NBT." } };
  }
}

/**
 * Build a resolved rule config from tool arguments plus the nearest config file.
 *
 * `skip` wins over `severity`, matching the CLI. Everything the caller switched
 * off is echoed back in the response so an agent cannot mistake a structure with
 * rules disabled for a clean one.
 */
function buildToolConfig(opts: {
  rules?: string;
  preset?: "strict" | "recommended" | "lenient";
  skip?: string[];
  severity?: Record<string, Severity>;
}): { config: ResolvedConfig; configPath: string | null } {
  const configPath = opts.rules ?? findConfig();
  const loaded = configPath ? loadConfigWithChain(configPath) : null;
  let raw = loaded?.raw ?? null;
  if (opts.preset) raw = { ...(raw ?? {}), extends: opts.preset };
  const config = resolveConfig(raw, loaded?.chain ?? [], {
    severities: opts.severity,
    skip: opts.skip,
  });
  config.problems.push(...(loaded?.problems ?? []));
  return { config, configPath };
}

const json = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const errorResult = (error: { code: string; message: string; hint: string }) => ({
  isError: true,
  content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error }, null, 2) }],
});

const server = new McpServer({ name: "voxel-buildkit", version: VERSION });

// ── nbt_info ────────────────────────────────────────────────────────────────

server.registerTool(
  "nbt_info",
  {
    title: "Structure info",
    description:
      "读取 .nbt 结构的尺寸、DataVersion、方块数、BlockEntity 数、jigsaw 数与方块分布。" +
      "Read a Minecraft structure file and report its size, DataVersion, block count, " +
      "block-entity budget usage, jigsaw count, and the block palette.",
    inputSchema: {
      path: z.string().describe("Path to the .nbt file / .nbt 文件路径"),
    },
  },
  async ({ path }) => {
    const absolute = resolve(path);
    if (!existsSync(absolute)) {
      return errorResult({ code: "file-not-found", message: `no such file: ${absolute}`, hint: "Pass an absolute path or a path relative to the server's cwd." });
    }
    let grid: StructureGrid;
    let compression: string;
    try {
      const bytes = new Uint8Array(readFileSync(absolute));
      const parsed = StructureGrid.fromNbtFile(bytes);
      grid = parsed.grid;
      compression = parsed.file.compression;
    } catch (error) {
      if (error instanceof NotNbtError) {
        return errorResult({
          code: error.hint,
          message: error.message,
          hint:
            error.hint === "snbt-or-json-text"
              ? "This is text (SNBT/JSON), not binary NBT. Re-export from a structure block."
              : "Confirm this is a .nbt exported by a Minecraft structure block.",
        });
      }
      return errorResult({ code: "decode-failed", message: (error as Error).message, hint: "The file could not be parsed as NBT." });
    }
    const s = grid.summary();
    return json({
      ok: true,
      path: absolute,
      compression,
      size: s.size,
      volume: s.volume,
      dataVersion: s.dataVersion,
      paletteDialect: grid.meta.dialect,
      blocks: s.blocks,
      blockEntities: s.blockEntities,
      blockEntityBudget: { used: s.blockEntities, limit: 300, overBudget: s.blockEntities > 300 },
      jigsaws: s.jigsaws,
      entities: s.entities,
      distinctStates: s.palette,
      blocksByName: Object.fromEntries(s.blockNames),
    });
  },
);

// ── nbt_validate ────────────────────────────────────────────────────────────

server.registerTool(
  "nbt_validate",
  {
    title: "Validate structure",
    description:
      "校验结构朝向与配对规则（箱子锁扣、火把依附、灯笼支撑、门床配对、楼梯拐角、连接、树叶）。" +
      "返回结构化 JSON：errors/warnings 每条含稳定 code、坐标、建议。错误存在时 ok=false。" +
      "Validate block orientation and pairing rules. Returns structured JSON where every " +
      "finding has a stable kebab-case `code`, a `pos`, and a `suggestion` so you can branch " +
      "on the code rather than parsing prose.",
    inputSchema: {
      path: z.string().describe("Path to the .nbt file / .nbt 文件路径"),
      baseline: z
        .string()
        .optional()
        .describe(
          "可选：基线结构路径，给定后 jigsaw 必须与基线逐字一致。" +
            "Optional baseline .nbt; when given, jigsaw blocks must match it exactly.",
        ),
      locale: z.enum(["zh", "en"]).optional().describe("Message language / 消息语言"),
      maxBlockEntities: z.number().int().min(1).optional().describe("BlockEntity budget, default 300 / BlockEntity 预算，默认 300"),
      rules: z.string().optional().describe("Path to a .voxelbuildkit.json config / 规则配置文件路径"),
      preset: z.enum(["strict", "recommended", "lenient"]).optional().describe("Rule preset / 规则预设"),
      skip: z.array(z.string()).optional().describe("Rule codes to switch off / 要关闭的规则 code"),
      severity: z
        .record(z.string(), z.enum(["error", "warn", "off"]))
        .optional()
        .describe("Per-rule severity overrides / 逐条规则级别覆盖"),
      noValidate: z
        .boolean()
        .optional()
        .describe("Skip validation entirely; response has validated:false / 完全跳过校验"),
    },
  },
  async ({ path, baseline, locale, maxBlockEntities, rules, preset, skip, severity, noValidate }) => {
    const loaded = loadGrid(path);
    if ("error" in loaded) return errorResult(loaded.error);

    let baseGrid: StructureGrid | undefined;
    if (baseline) {
      const baseLoaded = loadGrid(baseline);
      if ("error" in baseLoaded) return errorResult(baseLoaded.error);
      baseGrid = baseLoaded.grid;
    }

    const { config, configPath } = buildToolConfig({ rules, preset, skip, severity });
    const report = validateStructure(loaded.grid, {
      baseline: baseGrid,
      locale: locale ?? "zh",
      maxBlockEntities,
      config,
      skipValidation: noValidate,
    });

    return json({
      ok: report.ok,
      // Explicit, because `ok` alone is ambiguous once validation can be skipped.
      validated: report.validated,
      skipped: report.skipped,
      path: resolve(path),
      configPath: configPath ? resolve(configPath) : null,
      preset: report.preset,
      disabledRules: report.disabledRules,
      checkedRules: report.checkedRules,
      configProblems: report.configProblems,
      stats: report.stats,
      errors: report.errors.map((e) => ({
        code: e.code,
        message: e.message,
        pos: e.pos,
        block: e.block,
        suggestion: e.suggestion,
      })),
      warnings: report.warnings.map((e) => ({
        code: e.code,
        message: e.message,
        pos: e.pos,
        block: e.block,
        suggestion: e.suggestion,
      })),
    });
  },
);

// ── nbt_fix ─────────────────────────────────────────────────────────────────

server.registerTool(
  "nbt_fix",
  {
    title: "Fix structure",
    description:
      "自动修复可修的朝向/配对问题并写出新文件，返回改动清单与修复后的校验结果。" +
      "修复后必定回读新文件再校验，不会报告未经验证的\"已修好\"。" +
      "Auto-repair orientation and pairing defects, write a new .nbt, and return the " +
      "change list plus a fresh validation of the file that was actually written.",
    inputSchema: {
      input: z.string().describe("Input .nbt path / 输入 .nbt 路径"),
      output: z.string().describe("Output .nbt path / 输出 .nbt 路径"),
      locale: z.enum(["zh", "en"]).optional().describe("Message language / 消息语言"),
      autoFinish: z
        .boolean()
        .optional()
        .describe("Also recompute stairs/connections/leaves, default true / 是否同时重算楼梯与连接，默认 true"),
      rules: z.string().optional().describe("Path to a .voxelbuildkit.json config / 规则配置文件路径"),
      preset: z.enum(["strict", "recommended", "lenient"]).optional().describe("Rule preset / 规则预设"),
      skip: z.array(z.string()).optional().describe("Rule codes to leave alone / 不要修的规则 code"),
      noValidate: z.boolean().optional().describe("Skip validation entirely / 完全跳过校验"),
    },
  },
  async ({ input, output, locale, autoFinish, rules, preset, skip, noValidate }) => {
    if (noValidate) {
      return errorResult({
        code: "fix-needs-validation",
        message:
          "nbt_fix cannot skip validation: repairs are driven by validation findings; use nbt_validate with noValidate to inspect without fixing",
        hint: "Omit noValidate on nbt_fix.",
      });
    }

    const loaded = loadGrid(input);
    if ("error" in loaded) return errorResult(loaded.error);

    const { config } = buildToolConfig({ rules, preset, skip });
    const before = validateStructure(loaded.grid, { locale: locale ?? "zh", config, skipValidation: noValidate });

    // Only rules left enabled at `error` level may be repaired.
    const fixConfig: ResolvedConfig = {
      ...config,
      severities: new Map([...config.severities.entries()].filter(([, sev]) => sev === "error")),
    };
    const result = applyFixes(loaded.grid, {
      locale: locale ?? "zh",
      autoFinish: autoFinish ?? true,
      config: fixConfig,
      skip: config.disabledRules,
    });

    const outPath = resolve(output);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, encodeNbt(loaded.grid.toRoot(), { compression: "gzip" }));

    // Read back what we wrote; never report a fix we did not verify.
    const reread = loadGrid(output);
    if ("error" in reread) return errorResult(reread.error);
    const after = validateStructure(reread.grid, { locale: locale ?? "zh", config, skipValidation: noValidate });

    return json({
      ok: after.ok,
      validated: after.validated,
      skipped: after.skipped,
      preset: after.preset,
      disabledRules: after.disabledRules,
      input: resolve(input),
      output: outPath,
      before: { ok: before.ok, errors: before.errors.length, warnings: before.warnings.length },
      after: { ok: after.ok, errors: after.errors.length, warnings: after.warnings.length },
      passes: result.passes,
      changes: result.changes.map((c) => ({
        code: c.code,
        pos: c.pos,
        block: c.block,
        description: c.description,
        from: c.from,
        to: c.to,
      })),
      remaining: after.errors.map((e) => ({ code: e.code, pos: e.pos, message: e.message, suggestion: e.suggestion })),
    });
  },
);

// ── nbt_render_svg ──────────────────────────────────────────────────────────

server.registerTool(
  "nbt_render_svg",
  {
    title: "Render preview",
    description:
      "把结构渲染成 SVG 预览（等轴测图或某层俯视图），可直接嵌入 README 或网页。" +
      "Render an isometric preview or a top-down slice plan to SVG.",
    inputSchema: {
      path: z.string().describe("Path to the .nbt file / .nbt 文件路径"),
      output: z.string().optional().describe("Write the SVG here / 写到这个路径；省略则只返回 SVG 文本"),
      cutY: z.number().int().min(0).optional().describe("Only draw layers y <= cutY / 只画 y ≤ N 的层"),
      slice: z.number().int().min(0).optional().describe("Draw a top-down plan of this Y layer instead / 改画该层俯视图"),
      tile: z.number().min(2).max(80).optional().describe("Tile half-width in px, default 14 / 瓦片半宽"),
      highlight: z
        .array(z.tuple([z.number(), z.number(), z.number()]))
        .optional()
        .describe("Cells to outline in red / 用红框标出的坐标"),
    },
  },
  async ({ path, output, cutY, slice, tile, highlight }) => {
    const loaded = loadGrid(path);
    if ("error" in loaded) return errorResult(loaded.error);
    const grid = loaded.grid;

    const svg =
      slice !== undefined
        ? renderSliceSvg(grid, slice)
        : renderIsoSvg(grid, {
            cutY,
            tile,
            highlight: highlight as Array<[number, number, number]> | undefined,
            label: `${basename(path)}  ${grid.size.join("×")}${cutY !== undefined ? `  y≤${cutY}` : ""}`,
          });

    let written: string | null = null;
    if (output) {
      written = resolve(output);
      mkdirSync(dirname(written), { recursive: true });
      writeFileSync(written, svg);
    }

    return json({
      ok: true,
      path: resolve(path),
      output: written,
      bytes: svg.length,
      mode: slice !== undefined ? `slice:${slice}` : cutY !== undefined ? `iso:y<=${cutY}` : "iso",
      blocks: grid.cells.size,
      svg: written ? undefined : svg,
    });
  },
);

// ── worldgen_lint ───────────────────────────────────────────────────────────

server.registerTool(
  "worldgen_lint",
  {
    title: "Lint worldgen JSON",
    description:
      "审计数据包的 worldgen/structure、structure_set、template_pool：起始高度、step、salt 冲突、" +
      "separation/spacing 顺序、template_pool 的 element 完整性。" +
      "Audit structure / structure_set / template_pool JSON: start_height, step, salt clashes, " +
      "separation vs spacing, and template pool completeness.",
    inputSchema: {
      dir: z.string().describe("Directory containing the JSON files / 包含 JSON 的目录"),
      locale: z.enum(["zh", "en"]).optional().describe("Message language / 消息语言"),
    },
  },
  async ({ dir, locale }) => {
    const root = resolve(dir);
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      return errorResult({ code: "not-a-directory", message: `not a directory: ${root}`, hint: "Pass the folder holding worldgen/structure." });
    }
    const paths: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (extname(p) === ".json") paths.push(p);
      }
    };
    walk(root);
    if (!paths.length) {
      return errorResult({ code: "no-json", message: `no .json under ${root}`, hint: "Point at a data-pack worldgen folder." });
    }

    const files: WorldgenFile[] = [];
    for (const p of paths) {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
      } catch (error) {
        const rel = relative(root, p) || basename(p);
        return errorResult({
          code: "json-parse-failed",
          message: `invalid JSON in ${rel}: ${(error as Error).message}`,
          hint: "Fix the file or remove it from the worldgen directory before linting.",
        });
      }
      files.push({ name: relative(root, p) || basename(p), kind: classifyWorldgen(p, data), json: data });
    }

    const findings = lintWorldgen(files, { locale: locale ?? "zh" });
    const errors = findings.filter((f) => f.severity === "error");
    return json({
      ok: errors.length === 0,
      dir: root,
      files: files.length,
      kinds: files.reduce<Record<string, number>>((acc, f) => {
        acc[f.kind] = (acc[f.kind] ?? 0) + 1;
        return acc;
      }, {}),
      errors,
      warnings: findings.filter((f) => f.severity === "warning"),
    });
  },
);

// ── nbt_list_dir ────────────────────────────────────────────────────────────

server.registerTool(
  "nbt_list_dir",
  {
    title: "List structures",
    description:
      "列出一个目录里的 .nbt 结构（含尺寸与方块数），方便先看清有什么再决定动哪个。" +
      "List the .nbt files in a directory with their size and block count, so you can see " +
      "what is available before touching anything.",
    inputSchema: {
      dir: z.string().describe("Directory to scan / 要扫描的目录"),
      recursive: z.boolean().optional().describe("Walk subdirectories, default false / 是否递归，默认 false"),
      limit: z.number().int().min(1).max(500).optional().describe("Max entries, default 100 / 最多返回多少条"),
    },
  },
  async ({ dir, recursive, limit }) => {
    const root = resolve(dir);
    if (!existsSync(root) || !statSync(root).isDirectory()) {
      return errorResult({ code: "not-a-directory", message: `not a directory: ${root}`, hint: "Pass a folder containing .nbt files." });
    }
    const max = limit ?? 100;
    const found: string[] = [];
    const walk = (d: string) => {
      if (found.length >= max) return;
      for (const name of readdirSync(d)) {
        if (found.length >= max) return;
        const p = join(d, name);
        if (statSync(p).isDirectory()) {
          if (recursive) walk(p);
        } else if (extname(p) === ".nbt") {
          found.push(p);
        }
      }
    };
    walk(root);

    const entries = found.map((p) => {
      const loaded = loadGrid(p);
      if ("error" in loaded) {
        return { path: relative(root, p), ok: false, error: loaded.error.code };
      }
      const s = loaded.grid.summary();
      return {
        path: relative(root, p),
        ok: true,
        size: s.size,
        blocks: s.blocks,
        blockEntities: s.blockEntities,
        dataVersion: s.dataVersion,
      };
    });

    return json({ ok: true, dir: root, count: entries.length, truncated: found.length >= max, entries });
  },
);

// ── nbt_templates ───────────────────────────────────────────────────────────

server.registerTool(
  "nbt_templates",
  {
    title: "Starter templates",
    description:
      "列出或写出内置的可直接用结构模板（小木屋/塔楼/地下地牢/贴地废墟），全部由本工具程序化生成。" +
      "List or materialise the built-in starter structures (cabin, tower, dungeon, ruin), all " +
      "generated procedurally by this toolkit.",
    inputSchema: {
      outputDir: z.string().optional().describe("Write the templates here as .nbt / 写到这个目录；省略则只列出"),
    },
  },
  async ({ outputDir }) => {
    if (!outputDir) {
      return json({
        ok: true,
        templates: TEMPLATES.map((t) => {
          const grid = t.build();
          return {
            id: t.id,
            name: t.nameEn,
            nameZh: t.nameZh,
            size: grid.size,
            blocks: grid.cells.size,
            blurb: t.blurbEn,
            blurbZh: t.blurbZh,
          };
        }),
      });
    }
    const out = resolve(outputDir);
    mkdirSync(out, { recursive: true });
    const written: Array<{ id: string; path: string; size: number[]; blocks: number }> = [];
    for (const t of TEMPLATES) {
      const grid = t.build();
      const p = join(out, `${t.id}.nbt`);
      writeFileSync(p, encodeNbt(grid.toRoot(), { compression: "gzip" }));
      written.push({ id: t.id, path: p, size: grid.size, blocks: grid.cells.size });
    }
    return json({ ok: true, outputDir: out, written });
  },
);

// ── nbt_rules ───────────────────────────────────────────────────────────────

server.registerTool(
  "nbt_rules",
  {
    title: "List validation rules",
    description:
      "列出全部校验规则（code / 标题 / 描述 / 默认级别 / 可调参数 / 是否可自动修），" +
      "agent 可据此决定要 skip 哪些 code。" +
      "List every validation rule with its code, titles, default severity, options, and " +
      "whether autofix can repair it, so you can decide which codes to skip.",
    inputSchema: {
      locale: z.enum(["zh", "en"]).optional().describe("Title language / 标题语言"),
    },
  },
  async ({ locale }) => {
    const lang = locale ?? "zh";
    return json({
      ok: true,
      count: RULES.length,
      presets: ["strict", "recommended", "lenient"],
      rules: RULES.map((r) => ({
        code: r.code,
        title: r.title[lang],
        description: r.description[lang],
        defaultSeverity: r.defaultSeverity,
        options: r.options
          ? Object.fromEntries(
              Object.entries(r.options).map(([key, spec]) => [
                key,
                { type: spec.type, default: spec.default, min: spec.min, max: spec.max, title: spec[lang] },
              ]),
            )
          : undefined,
        fixable: r.fixable,
        docs: r.docs,
      })),
    });
  },
);

// ── boot ────────────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr only: stdout is the MCP wire.
  process.stderr.write(`voxel-buildkit MCP ${VERSION} ready on stdio\n`);
}

main().catch((error) => {
  process.stderr.write(`fatal: ${(error as Error).stack ?? error}\n`);
  process.exit(1);
});
