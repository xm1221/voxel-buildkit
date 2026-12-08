#!/usr/bin/env node
/**
 * voxel-buildkit — command line interface.
 *
 * Output style follows the house convention: a human line per fact, machine
 * output only under `--json`, and an exit code you can branch on. Errors go to
 * stderr; a validation failure is exit 1, a bad invocation is exit 2.
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  NotNbtError,
  StructureGrid,
  RULES,
  moduleRules,
  moduleLoadFailure,
  resolveConfig,
  type ResolvedConfig,
  type Severity,
  type Finding,
  TEMPLATES,
  applyFixes,
  encodeNbt,
  lintWorldgen,
  renderIsoSvg,
  renderSliceSvg,
  setKnownBlockList,
  shortName,
  validateStructure,
  VANILLA_BLOCKS,
  classifyWorldgen,
  type WorldgenFile,
} from "@voxel-buildkit/core";
import { findConfig, loadConfigWithChain } from "@voxel-buildkit/core/node";

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;

const useColor = !process.env.NO_COLOR && process.stdout.isTTY;
const c = (text: string, code: string) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = (s: string) => c(s, "2");
const bold = (s: string) => c(s, "1");
const red = (s: string) => c(s, "31");
const yellow = (s: string) => c(s, "33");
const green = (s: string) => c(s, "32");
const cyan = (s: string) => c(s, "36");

const USAGE = `voxel-buildkit — read, validate, fix, and preview Minecraft structure files

Usage:
  voxel-buildkit info      <file.nbt> [--json]
  voxel-buildkit validate  <file.nbt> [--json] [--baseline <file.nbt>]
  voxel-buildkit fix       <in.nbt> -o <out.nbt> [--json] [--no-autofinish]
  voxel-buildkit render    <file.nbt> -o <out.svg> [--cut-y N] [--slice N]
  voxel-buildkit worldgen lint <dir> [--json]
  voxel-buildkit templates [--list] [--out DIR]

Rule options:
  --rules <path>        use this config instead of searching for .voxelbuildkit.json
  --preset <name>       strict | recommended | lenient
  --skip <codes>        comma-separated rule codes to switch off
  --severity <c=level>  repeatable override, e.g. --severity chest-facing-blocked=warn
  --no-validate         skip validation (validate only; fix rejects this — repairs need findings)

Options:
  --json        machine-readable output on stdout
  --baseline    compare jigsaw blocks against another structure
  --cut-y N     render only layers y <= N
  --slice N     render a top-down plan of layer N instead of an isometric view
  -o, --out     output path
  -h, --help    this text
  -v, --version print the version

Exit codes:
  0  success / validation passed
  1  validation found errors, or the file could not be used
  2  bad invocation
`;

interface Args {
  command: string;
  sub: string | null;
  positional: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  const takesValue = new Set([
    "-o",
    "--out",
    "--baseline",
    "--cut-y",
    "--slice",
    "--rules",
    "--preset",
    "--skip",
    "--severity",
  ]);
  const repeatable = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.set("help", true);
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      flags.set("version", true);
      continue;
    }
    if (takesValue.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      if (arg === "--severity") {
        repeatable.set(arg, [...(repeatable.get(arg) ?? []), value]);
      } else {
        flags.set(arg, value);
      }
      i++;
      continue;
    }
    if (arg.startsWith("--")) {
      flags.set(arg, true);
      continue;
    }
    positional.push(arg);
  }
  const command = positional.shift() ?? "";
  let sub: string | null = null;
  if (command === "worldgen" && positional.length && !positional[0].endsWith(".nbt")) {
    sub = positional.shift() ?? null;
  }
  for (const [key, values] of repeatable) flags.set(key, values.join(","));
  return { command, sub, positional, flags };
}

/**
 * Build the effective rule configuration from CLI flags plus the nearest config
 * file. Every skip is recorded so the output can never look clean by accident.
 */
function buildConfig(args: Args): {
  config: ResolvedConfig;
  skipValidation: boolean;
  sources: string[];
} {
  const explicit = args.flags.get("--rules");
  const configPath = typeof explicit === "string" ? explicit : findConfig();
  const loaded = configPath && (typeof explicit === "string" || true) ? loadConfigWithChain(configPath) : null;

  let raw = loaded?.raw ?? null;
  const chain = loaded?.chain ?? [];
  const problems = loaded?.problems ?? [];

  const preset = args.flags.get("--preset");
  if (typeof preset === "string") {
    if (!["strict", "recommended", "lenient"].includes(preset)) {
      fail(`unknown preset "${preset}" (expected strict | recommended | lenient)`);
    }
    raw = { ...(raw ?? {}), extends: preset as "strict" | "recommended" | "lenient" };
  }

  const severities: Record<string, Severity> = {};
  const severityFlag = args.flags.get("--severity");
  if (typeof severityFlag === "string") {
    for (const pair of severityFlag.split(",")) {
      const [code, level] = pair.split("=");
      if (!code || !level) fail(`--severity needs code=level, got "${pair}"`);
      if (!["error", "warn", "off"].includes(level)) fail(`--severity level must be error|warn|off, got "${level}"`);
      severities[code] = level as Severity;
    }
  }

  const skipFlag = args.flags.get("--skip");
  const skip = typeof skipFlag === "string" ? skipFlag.split(",").map((s) => s.trim()).filter(Boolean) : [];

  const config = resolveConfig(raw, chain, { severities, skip });
  config.problems.push(...problems);
  return { config, skipValidation: args.flags.has("--no-validate"), sources: loaded?.sources ?? [] };
}

type GridRule = (grid: StructureGrid) => Array<{
  message?: string;
  pos?: [number, number, number] | null;
  block?: string | null;
}>;

/**
 * Load the `module` escape-hatch rules.
 *
 * Failures are converted into `custom-rule-load-failed` findings rather than
 * thrown: a broken third-party rule must never stop a structure from being
 * validated. Each module runs in a try/catch for the same reason.
 */
async function loadModuleRules(
  config: ResolvedConfig,
  locale: "zh" | "en",
): Promise<{ fns: Map<string, GridRule>; findings: Finding[] }> {
  const fns = new Map<string, GridRule>();
  const findings: Finding[] = [];
  for (const spec of moduleRules(config)) {
    try {
      const mod = await import(new URL(`file://${resolve(spec.module!)}`).href);
      const fn = mod?.default ?? mod?.validate;
      if (typeof fn !== "function") throw new Error("module has no default export function");
      fns.set(spec.code, fn as GridRule);
    } catch (error) {
      findings.push(moduleLoadFailure(spec.code, (error as Error).message, locale));
    }
  }
  return { fns, findings };
}

/** Run loaded module rules, folding their output into a normal report's lists. */
function runModuleRules(
  grid: StructureGrid,
  fns: Map<string, GridRule>,
  config: ResolvedConfig,
  locale: "zh" | "en",
): Finding[] {
  const out: Finding[] = [];
  for (const [code, fn] of fns) {
    const severity = config.severities.get(code) ?? "warn";
    if (severity === "off") continue;
    try {
      const results = fn(grid) ?? [];
      for (const raw of results) {
        out.push({
          code,
          severity: severity === "warn" ? "warning" : "error",
          message: raw.message ?? code,
          pos: raw.pos ?? null,
          block: raw.block ?? null,
          suggestion: locale === "zh" ? "按自定义规则修正" : "Fix per the custom rule",
        });
      }
    } catch (error) {
      out.push(moduleLoadFailure(code, (error as Error).message, locale));
    }
  }
  return out;
}

class UsageError extends Error {}

function fail(message: string, code = EXIT_USAGE): never {
  process.stderr.write(`${red("error")} ${message}\n`);
  process.exit(code);
}

function readGrid(path: string): { grid: StructureGrid; bytes: Uint8Array } {
  if (!existsSync(path)) fail(`no such file: ${path}`, EXIT_FAIL);
  const bytes = new Uint8Array(readFileSync(path));
  try {
    const { grid } = StructureGrid.fromNbtFile(bytes);
    return { grid, bytes };
  } catch (error) {
    if (error instanceof NotNbtError) {
      const hint =
        error.hint === "snbt-or-json-text"
          ? "这个文件是文本（SNBT/JSON），不是二进制 .nbt。用结构方块导出，或先转成二进制 NBT。"
          : error.hint === "gzip-header-but-broken"
            ? "有 gzip 头但压缩流坏了，文件可能被截断。"
            : "确认这是 Minecraft 结构方块导出的 .nbt。";
      fail(`${path}: ${error.message}\n  ${dim(hint)}`, EXIT_FAIL);
    }
    fail(`${path}: ${(error as Error).message}`, EXIT_FAIL);
  }
}

function fmtPos(pos: [number, number, number] | null): string {
  return pos ? `(${pos[0]}, ${pos[1]}, ${pos[2]})` : "—";
}

// ── info ────────────────────────────────────────────────────────────────────

function cmdInfo(args: Args): number {
  const file = args.positional[0];
  if (!file) throw new UsageError("info needs a file");
  const { grid, bytes } = readGrid(file);
  const s = grid.summary();
  const json = args.flags.has("--json");

  if (json) {
    process.stdout.write(
      JSON.stringify(
        {
          file,
          bytes: bytes.length,
          compression: bytes[0] === 0x1f && bytes[1] === 0x8b ? "gzip" : "none",
          size: s.size,
          volume: s.volume,
          dataVersion: s.dataVersion,
          dialect: grid.meta.dialect,
          blocks: s.blocks,
          blockEntities: s.blockEntities,
          jigsaws: s.jigsaws,
          entities: s.entities,
          paletteSize: s.palette,
          blocksByName: Object.fromEntries(s.blockNames),
        },
        null,
        2,
      ) + "\n",
    );
    return EXIT_OK;
  }

  const budgetPct = Math.round((s.blockEntities / 300) * 100);
  const budgetLine =
    s.blockEntities > 300
      ? red(`${s.blockEntities} / 300  (${budgetPct}%, 超预算)`)
      : s.blockEntities > 240
        ? yellow(`${s.blockEntities} / 300  (${budgetPct}%)`)
        : green(`${s.blockEntities} / 300  (${budgetPct}%)`);

  process.stdout.write(`${bold(file)}\n`);
  process.stdout.write(`  size          ${s.size.join(" × ")}   (${s.volume} cells)\n`);
  process.stdout.write(`  DataVersion   ${s.dataVersion}  ${dim(`palette dialect: ${grid.meta.dialect}`)}\n`);
  process.stdout.write(`  blocks        ${s.blocks}\n`);
  process.stdout.write(`  BlockEntities ${budgetLine}\n`);
  if (s.jigsaws) process.stdout.write(`  jigsaw        ${s.jigsaws}\n`);
  if (s.entities) process.stdout.write(`  entities      ${s.entities}\n`);
  process.stdout.write(`  palette       ${s.palette} distinct states\n`);
  process.stdout.write(`\n  ${dim("top blocks:")}\n`);
  for (const [name, count] of s.blockNames.slice(0, 12)) {
    const bar = "▏".repeat(Math.max(1, Math.round((count / s.blockNames[0][1]) * 20)));
    process.stdout.write(`    ${shortName(name).padEnd(30)} ${String(count).padStart(5)}  ${dim(bar)}\n`);
  }
  if (s.blockNames.length > 12) {
    process.stdout.write(`    ${dim(`… ${s.blockNames.length - 12} more`)}\n`);
  }
  return EXIT_OK;
}

// ── validate ────────────────────────────────────────────────────────────────

async function cmdValidate(args: Args): Promise<number> {
  const file = args.positional[0];
  if (!file) throw new UsageError("validate needs a file");
  const { grid } = readGrid(file);

  let baseline: StructureGrid | undefined;
  const baselinePath = args.flags.get("--baseline");
  if (typeof baselinePath === "string") baseline = readGrid(baselinePath).grid;

  const { config, skipValidation } = buildConfig(args);
  const locale: "zh" | "en" = args.flags.has("--lang-en") ? "en" : "zh";
  const { fns, findings: moduleFindings } = await loadModuleRules(config, locale);

  setKnownBlockList(VANILLA_BLOCKS);
  const report = validateStructure(grid, { baseline, config, skipValidation, locale });
  const extra = runModuleRules(grid, fns, config, locale);
  for (const finding of extra) {
    (finding.severity === "error" ? report.errors : report.warnings).push(finding);
  }

  // A module that failed to load is reported as a visible warning, so nobody
  // reads "clean" and assumes the custom rule ran.
  for (const finding of moduleFindings) {
    if (skipValidation) break;
    report.warnings.push(finding);
  }

  report.ok = report.errors.length === 0;

  const json = args.flags.has("--json");

  if (json) {
    process.stdout.write(
      JSON.stringify(
        {
          file,
          ok: report.ok,
          validated: report.validated,
          skipped: report.skipped,
          preset: report.preset,
          disabledRules: report.disabledRules,
          checkedRules: report.checkedRules,
          configProblems: report.configProblems,
          stats: report.stats,
          errors: report.errors.map(findingJson),
          warnings: report.warnings.map(findingJson),
        },
        null,
        2,
      ) + "\n",
    );
    return report.ok ? EXIT_OK : EXIT_FAIL;
  }

  // A skip must be impossible to miss: it is the first line, and it stays.
  if (skipValidation) {
    process.stdout.write(
      `${yellow("⚠ 校验已跳过，本结构未经检查")}  ${dim("(validation skipped — this structure was NOT checked)")}\n`,
    );
  }
  if (report.disabledRules.length) {
    process.stdout.write(
      `${dim(`已关闭 ${report.disabledRules.length} 条规则 / rules off: ${report.disabledRules.join(", ")}`)}\n`,
    );
  }

  process.stdout.write(`${bold(file)}  ${dim(`${report.stats.blocks} blocks, ${report.stats.size.join("×")}`)}\n`);

  if (skipValidation) {
    process.stdout.write(`\n${dim("no rules were run")}\n`);
    return EXIT_OK;
  }

  if (report.errors.length) {
    process.stdout.write(`\n${red(`${report.errors.length} error${report.errors.length > 1 ? "s" : ""}`)}\n`);
    for (const e of report.errors) {
      process.stdout.write(`  ${red("✗")} ${c(e.code, "36")} ${dim(fmtPos(e.pos))}\n`);
      process.stdout.write(`    ${e.message}\n`);
      process.stdout.write(`    ${dim("→ " + e.suggestion)}\n`);
    }
  }
  if (report.warnings.length) {
    process.stdout.write(`\n${yellow(`${report.warnings.length} warning${report.warnings.length > 1 ? "s" : ""}`)}\n`);
    for (const w of report.warnings) {
      process.stdout.write(`  ${yellow("!")} ${c(w.code, "36")} ${dim(fmtPos(w.pos))}\n`);
      process.stdout.write(`    ${w.message}\n`);
    }
  }
  if (report.ok && !report.warnings.length) {
    process.stdout.write(`\n${green("✓ clean")}  ${dim(`no errors, no warnings (${report.checkedRules.length} rules ran)` )}\n`);
  } else if (report.ok) {
    process.stdout.write(`\n${green("✓ no errors")}  ${dim(`${report.warnings.length} warning(s)` )}\n`);
  }
  return report.ok ? EXIT_OK : EXIT_FAIL;
}

function findingJson(e: { code: string; message: string; pos: unknown; block: unknown; suggestion: string }) {
  return { code: e.code, message: e.message, pos: e.pos, block: e.block, suggestion: e.suggestion };
}

// ── fix ─────────────────────────────────────────────────────────────────────

async function cmdFix(args: Args): Promise<number> {
  const input = args.positional[0];
  const out = args.flags.get("-o") ?? args.flags.get("--out");
  if (!input) throw new UsageError("fix needs an input file");
  if (typeof out !== "string") throw new UsageError("fix needs -o <out.nbt>");
  if (args.flags.has("--no-validate")) {
    const message =
      "fix cannot run with --no-validate: repairs are driven by validation findings; run validate --no-validate to copy without fixing";
    if (args.flags.has("--json")) {
      process.stdout.write(
        JSON.stringify(
          { ok: false, error: { code: "fix-needs-validation", message, hint: "Omit --no-validate, or use validate --no-validate instead." } },
          null,
          2,
        ) + "\n",
      );
    } else {
      process.stderr.write(`${red("error")} ${message}\n`);
    }
    return EXIT_USAGE;
  }

  const { grid } = readGrid(input);
  const { config, skipValidation } = buildConfig(args);
  const locale: "zh" | "en" = args.flags.has("--lang-en") ? "en" : "zh";

  setKnownBlockList(VANILLA_BLOCKS);
  const before = validateStructure(grid, { config, locale, skipValidation });

  // autofix must only touch rules that are enabled at `error` level. A rule set to
  // `warn` or `off` is a deliberate choice and the fixer must respect it.
  const fixConfig: ResolvedConfig = {
    ...config,
    severities: new Map(
      [...config.severities.entries()].filter(([, sev]) => sev === "error"),
    ),
  };

  const result = applyFixes(grid, {
    autoFinish: !args.flags.has("--no-autofinish"),
    locale,
    config: fixConfig,
    skip: config.disabledRules,
  });

  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, encodeNbt(grid.toRoot(), { compression: "gzip" }));

  // Re-read what we just wrote: never claim a fix we did not verify.
  const reread = readGrid(out).grid;
  const after = validateStructure(reread, { config, locale, skipValidation });

  if (args.flags.has("--json")) {
    process.stdout.write(
      JSON.stringify(
        {
          input,
          output: out,
          validated: after.validated,
          skipped: after.skipped,
          preset: after.preset,
          disabledRules: after.disabledRules,
          before: { ok: before.ok, errors: before.errors.length, warnings: before.warnings.length },
          after: { ok: after.ok, errors: after.errors.length, warnings: after.warnings.length },
          passes: result.passes,
          changes: result.changes.map((ch) => ({
            code: ch.code,
            pos: ch.pos,
            block: ch.block,
            description: ch.description,
            from: ch.from,
            to: ch.to,
          })),
          remaining: after.errors.map(findingJson),
        },
        null,
        2,
      ) + "\n",
    );
    return after.ok ? EXIT_OK : EXIT_FAIL;
  }

  if (skipValidation) {
    process.stdout.write(`${yellow("⚠ 校验已跳过，未经验证")}\n`);
  }
  process.stdout.write(`${bold(input)} → ${bold(out)}\n\n`);
  if (!result.changes.length) {
    process.stdout.write(`${dim(skipValidation ? "validation skipped; nothing fixed" : "nothing to fix")}\n`);
  } else {
    process.stdout.write(`${result.changes.length} change${result.changes.length > 1 ? "s" : ""}:\n`);
    for (const ch of result.changes) {
      process.stdout.write(`  ${green("•")} ${c(ch.code, "36")} ${dim(fmtPos(ch.pos))}  ${ch.description}\n`);
    }
  }

  process.stdout.write(
    `\nerrors ${before.errors.length} → ${after.errors.length}` +
      `   warnings ${before.warnings.length} → ${after.warnings.length}` +
      `   ${dim(`${result.passes} pass(es)` )}\n`,
  );
  if (after.errors.length) {
    process.stdout.write(`\n${yellow("still needs a human:")}\n`);
    for (const e of after.errors) {
      process.stdout.write(`  ${red("✗")} ${e.code} ${dim(fmtPos(e.pos))}  ${e.message}\n`);
    }
    return EXIT_FAIL;
  }
  process.stdout.write(`\n${green(skipValidation ? "✓ rebuilt (unvalidated)" : "✓ rebuilt and re-read clean")}\n`);
  return EXIT_OK;
}

// ── render ──────────────────────────────────────────────────────────────────

function cmdRender(args: Args): number {
  const file = args.positional[0];
  const out = args.flags.get("-o") ?? args.flags.get("--out");
  if (!file) throw new UsageError("render needs a file");
  if (typeof out !== "string") throw new UsageError("render needs -o <out.svg>");

  const { grid } = readGrid(file);
  const cutRaw = args.flags.get("--cut-y");
  const sliceRaw = args.flags.get("--slice");
  const cutY = typeof cutRaw === "string" ? Number(cutRaw) : undefined;
  const slice = typeof sliceRaw === "string" ? Number(sliceRaw) : undefined;

  const svg =
    slice !== undefined
      ? renderSliceSvg(grid, slice)
      : renderIsoSvg(grid, {
          cutY: cutY !== undefined && Number.isFinite(cutY) ? cutY : undefined,
          label: `${basename(file)}  ${grid.size.join("×")}${cutY !== undefined ? `  y≤${cutY}` : ""}`,
        });

  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, svg);
  process.stdout.write(
    `${green("✓")} ${out}  ${dim(`${svg.length} bytes, ${grid.cells.size} blocks${slice !== undefined ? `, slice y=${slice}` : cutY !== undefined ? `, y≤${cutY}` : ""}`)}\n`,
  );
  return EXIT_OK;
}

// ── worldgen lint ───────────────────────────────────────────────────────────

function walkJson(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walkJson(path, out);
    else if (extname(path) === ".json") out.push(path);
  }
  return out;
}

function cmdWorldgen(args: Args): number {
  if (args.sub !== "lint") throw new UsageError("worldgen only supports `lint <dir>`");
  const dir = args.positional[0];
  if (!dir) throw new UsageError("worldgen lint needs a directory");
  if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`not a directory: ${dir}`, EXIT_FAIL);

  const paths = walkJson(dir);
  if (!paths.length) fail(`no .json files under ${dir}`, EXIT_FAIL);

  const files: WorldgenFile[] = [];
  for (const path of paths) {
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    } catch (error) {
      fail(`${path}: invalid JSON — ${(error as Error).message}`, EXIT_FAIL);
    }
    files.push({ name: path.slice(dir.length + 1) || basename(path), kind: classifyWorldgen(path, json), json });
  }

  const findings = lintWorldgen(files);
  const errors = findings.filter((f) => f.severity === "error");
  const warnings = findings.filter((f) => f.severity === "warning");

  if (args.flags.has("--json")) {
    process.stdout.write(JSON.stringify({ dir, files: files.length, ok: errors.length === 0, findings }, null, 2) + "\n");
    return errors.length ? EXIT_FAIL : EXIT_OK;
  }

  process.stdout.write(`${bold(dir)}  ${dim(`${files.length} json file(s)`)}\n\n`);
  const byKind = new Map<string, number>();
  for (const f of files) byKind.set(f.kind, (byKind.get(f.kind) ?? 0) + 1);
  process.stdout.write(
    `  ${[...byKind].map(([k, n]) => `${k}: ${n}`).join("   ")}\n`,
  );

  if (!findings.length) {
    process.stdout.write(`\n${green("✓ clean")}  ${dim("no worldgen issues")}\n`);
    return EXIT_OK;
  }

  if (errors.length) {
    process.stdout.write(`\n${red(`${errors.length} error${errors.length > 1 ? "s" : ""}`)}\n`);
    for (const f of errors) {
      process.stdout.write(`  ${red("✗")} ${c(f.code, "36")}  ${bold(f.file)}\n    ${f.message}\n    ${dim("→ " + f.suggestion)}\n`);
    }
  }
  if (warnings.length) {
    process.stdout.write(`\n${yellow(`${warnings.length} warning${warnings.length > 1 ? "s" : ""}`)}\n`);
    for (const f of warnings) {
      process.stdout.write(`  ${yellow("!")} ${c(f.code, "36")}  ${bold(f.file)}\n    ${f.message}\n`);
    }
  }
  return errors.length ? EXIT_FAIL : EXIT_OK;
}

// ── templates ───────────────────────────────────────────────────────────────

function cmdTemplates(args: Args): number {
  const out = args.flags.get("--out");
  if (typeof out !== "string") {
    process.stdout.write(`${bold("built-in templates")}\n\n`);
    for (const t of TEMPLATES) {
      const grid = t.build();
      process.stdout.write(`  ${c(t.id.padEnd(9), "36")} ${t.nameZh} / ${t.nameEn}\n`);
      process.stdout.write(`  ${" ".repeat(9)} ${dim(`${grid.size.join("×")}  ${grid.cells.size} blocks`)}\n`);
      process.stdout.write(`  ${" ".repeat(9)} ${t.blurbZh}\n\n`);
    }
    process.stdout.write(`${dim("write them out with: voxel-buildkit templates --out <dir>")}\n`);
    return EXIT_OK;
  }
  mkdirSync(out, { recursive: true });
  for (const t of TEMPLATES) {
    const grid = t.build();
    const path = join(out, `${t.id}.nbt`);
    writeFileSync(path, encodeNbt(grid.toRoot(), { compression: "gzip" }));
    process.stdout.write(`${green("✓")} ${path}  ${dim(`${grid.size.join("×")}, ${grid.cells.size} blocks`)}\n`);
  }
  return EXIT_OK;
}

// ── main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail((error as Error).message);
  }

  // `--version` and `--help` must work without a subcommand, so they are checked
  // before the "no command given" usage branch.
  if (args.flags.has("version")) {
    process.stdout.write("voxel-buildkit 0.1.0\n");
    process.exit(EXIT_OK);
  }
  if (args.flags.has("help") || !args.command) {
    process.stdout.write(USAGE);
    process.exit(args.flags.has("help") ? EXIT_OK : EXIT_USAGE);
  }

  setKnownBlockList(VANILLA_BLOCKS);

  try {
    let code: number;
    switch (args.command) {
      case "info":
        code = cmdInfo(args);
        break;
      case "validate":
        code = await cmdValidate(args);
        break;
      case "fix":
        code = await cmdFix(args);
        break;
      case "render":
        code = cmdRender(args);
        break;
      case "worldgen":
        code = cmdWorldgen(args);
        break;
      case "templates":
        code = cmdTemplates(args);
        break;
      default:
        fail(`unknown command: ${args.command}\n\n${USAGE}`);
    }
    process.exit(code);
  } catch (error) {
    if (error instanceof UsageError) fail(error.message);
    fail((error as Error).stack ?? String(error), EXIT_FAIL);
  }
}

main();
