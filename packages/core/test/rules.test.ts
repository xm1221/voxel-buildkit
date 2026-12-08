import { test } from "node:test";
import assert from "node:assert/strict";
import { StructureGrid } from "../dist/grid.js";
import { validateStructure } from "../dist/validate.js";
import { applyFixes } from "../dist/autofix.js";
import { RULES, presetSeverities, type Severity } from "../dist/rules/catalog.js";
import { resolveConfig } from "../dist/rules/config.js";

/** The same broken room the validator tests use: six seeded orientation defects. */
function brokenRoom(): StructureGrid {
  const grid = new StructureGrid(9, 6, 9);
  for (let x = 0; x < 9; x++) for (let z = 0; z < 9; z++) grid.set(x, 0, z, "minecraft:stone_bricks", {});
  for (let y = 1; y <= 3; y++) {
    for (let x = 0; x < 9; x++) {
      grid.set(x, y, 0, "minecraft:stone_bricks", {});
      grid.set(x, y, 8, "minecraft:stone_bricks", {});
    }
    for (let z = 0; z < 9; z++) {
      grid.set(0, y, z, "minecraft:stone_bricks", {});
      grid.set(8, y, z, "minecraft:stone_bricks", {});
    }
  }
  grid.set(2, 1, 1, "minecraft:chest", { facing: "north", type: "single", waterlogged: "false" });
  grid.set(4, 2, 4, "minecraft:wall_torch", { facing: "east" });
  grid.set(6, 3, 6, "minecraft:lantern", { hanging: "true", waterlogged: "false" });
  grid.set(1, 1, 4, "minecraft:oak_door", { facing: "east", half: "lower", hinge: "left", open: "false", powered: "false" });
  grid.set(1, 1, 2, "minecraft:red_bed", { facing: "east", part: "foot", occupied: "false" });
  grid.set(5, 1, 1, "minecraft:oak_stairs", { facing: "north", half: "bottom", shape: "straight", waterlogged: "false" });
  grid.set(5, 1, 2, "minecraft:oak_stairs", { facing: "east", half: "bottom", shape: "straight", waterlogged: "false" });
  return grid;
}

const codes = (report) => report.errors.map((e) => e.code);

test("rule catalogue: every rule is complete and codes are unique", () => {
  assert.ok(RULES.length >= 25, `expected a real catalogue, got ${RULES.length}`);
  const seen = new Set();
  for (const rule of RULES) {
    assert.ok(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(rule.code), `${rule.code} is not kebab-case`);
    assert.ok(!seen.has(rule.code), `${rule.code} is duplicated`);
    seen.add(rule.code);
    assert.ok(rule.title.zh && rule.title.en, `${rule.code} needs both titles`);
    assert.ok(rule.description.zh && rule.description.en, `${rule.code} needs both descriptions`);
    assert.ok(["error", "warn", "off"].includes(rule.defaultSeverity), `${rule.code} has a bad default severity`);
    if (rule.options) {
      for (const [key, spec] of Object.entries(rule.options)) {
        assert.ok(spec.zh && spec.en, `${rule.code}.${key} option needs both labels`);
        assert.notEqual(spec.default, undefined, `${rule.code}.${key} needs a default`);
      }
    }
  }
});

test("presets: strict makes everything an error, lenient downgrades geometry", () => {
  const strict = presetSeverities("strict");
  for (const rule of RULES) assert.equal(strict.get(rule.code), "error", `strict must error ${rule.code}`);

  const recommended = presetSeverities("recommended");
  for (const rule of RULES) assert.equal(recommended.get(rule.code), rule.defaultSeverity);

  const lenient = presetSeverities("lenient");
  assert.equal(lenient.get("stairs-shape-crack"), "warn", "lenient downgrades stair cracks");
  assert.equal(lenient.get("chest-facing-blocked"), "error", "lenient keeps blocking defects");
  assert.equal(lenient.get("door-unpaired"), "error", "lenient keeps unpaired doors");
});

test("reverse control: a skipped rule really stops reporting", () => {
  const grid = brokenRoom();

  // With the rule on, the chest is reported.
  const on = validateStructure(grid, { locale: "en" });
  assert.ok(codes(on).includes("chest-facing-blocked"), "chest defect must be reported with the rule on");

  // With the rule off, the same defect must disappear — but the others stay.
  const off = validateStructure(grid, { locale: "en", skipRules: ["chest-facing-blocked"] });
  assert.ok(!codes(off).includes("chest-facing-blocked"), "disabled rule must not report");
  assert.ok(codes(off).includes("bed-unpaired"), "other rules must keep working");
  assert.equal(off.errors.length, on.errors.length - 1, "exactly one finding should disappear");
  assert.ok(off.disabledRules.includes("chest-facing-blocked"), "disabled rule must be listed");
});

test("reverse control: turning a rule back on restores the finding", () => {
  const grid = brokenRoom();
  const off = validateStructure(grid, { locale: "en", skipRules: ["bed-unpaired"] });
  assert.ok(!codes(off).includes("bed-unpaired"));

  // Same grid, rule back on.
  const back = validateStructure(grid, { locale: "en", severityOverrides: { "bed-unpaired": "error" } });
  assert.ok(codes(back).includes("bed-unpaired"), "re-enabling must bring the finding back");
});

test("severity override: error → warn moves the finding, does not delete it", () => {
  const grid = brokenRoom();
  const report = validateStructure(grid, { locale: "en", severityOverrides: { "door-unpaired": "warn" } });

  assert.ok(!codes(report).includes("door-unpaired"), "warned rule must leave the error list");
  const warned = report.warnings.find((w) => w.code === "door-unpaired");
  assert.ok(warned, "warned rule must appear in warnings");
  assert.equal(warned.severity, "warning");
});

test("preset switching changes the outcome for the same structure", () => {
  const grid = brokenRoom();
  const strict = validateStructure(grid, { locale: "en", config: resolveConfig({ extends: "strict" }, []) });
  const lenient = validateStructure(grid, { locale: "en", config: resolveConfig({ extends: "lenient" }, []) });

  assert.ok(strict.errors.length > 0);
  assert.ok(
    lenient.errors.length < strict.errors.length,
    `lenient (${lenient.errors.length}) should report fewer errors than strict (${strict.errors.length})`,
  );
  // The stair crack is a geometric nicety, so lenient only warns about it.
  assert.ok(lenient.warnings.some((w) => w.code === "stairs-shape-crack"), "lenient must still mention the stair crack, as a warning");
});

test("skipValidation: report is marked unvalidated and never looks clean by accident", () => {
  const grid = brokenRoom();
  const report = validateStructure(grid, { locale: "en", skipValidation: true });

  assert.equal(report.validated, false, "validated must be false");
  assert.equal(report.skipped, true, "skipped must be true");
  assert.deepEqual(report.errors, [], "no findings when skipped");
  // `ok` is true but meaningless here — the flag is what callers must read.
  assert.equal(report.ok, true);
  assert.deepEqual(report.checkedRules, []);
  assert.ok(report.stats.blocks > 0, "stats must still be filled in");
});

test("unknown rule codes are reported as config problems, not crashes", () => {
  const config = resolveConfig({ rules: { "not-a-real-rule": "off" } }, []);
  assert.ok(
    config.problems.some((p) => p.code === "unknown-rule-in-config"),
    "unknown code must surface as a config problem",
  );
  // And validation still runs.
  const report = validateStructure(brokenRoom(), { locale: "en", config });
  assert.ok(report.errors.length > 0, "validation must still produce findings");
});

test("rule options: blockentity-budget max is configurable", () => {
  const grid = new StructureGrid(10, 10, 10);
  for (let i = 0; i < 12; i++) {
    grid.set(i % 10, 1, Math.floor(i / 10), "minecraft:chest", { facing: "south" }, { id: "minecraft:chest" });
  }

  const at10 = validateStructure(grid, { locale: "en", severityOverrides: { "blockentity-budget": "error" }, config: resolveConfig({ rules: { "blockentity-budget": { severity: "error", options: { max: 10 } } } }, []) });
  assert.ok(at10.errors.some((e) => e.code === "blockentity-budget"), "12 > 10 must fire");

  const at20 = validateStructure(grid, { locale: "en", config: resolveConfig({ rules: { "blockentity-budget": { severity: "error", options: { max: 20 } } } }, []) });
  assert.ok(!at20.errors.some((e) => e.code === "blockentity-budget"), "12 < 20 must not fire");
});

test("custom declarative rule: support requirement fires and can be disabled", () => {
  const grid = new StructureGrid(5, 5, 5);
  for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) grid.set(x, 0, z, "minecraft:stone", {});
  // y=2 with air at y=1 below it: genuinely floating.
  grid.set(2, 2, 2, "minecraft:torch", {});

  const withRule = resolveConfig(
    {
      custom: [
        {
          code: "torch-needs-floor",
          title: { zh: "火把必须有底座", en: "Torch needs a floor" },
          severity: "warn",
          when: { block: "minecraft:torch", region: { y: [0, 4] } },
          require: { below: "solid" },
        },
      ],
    },
    [],
  );

  const fired = validateStructure(grid, { locale: "en", config: withRule });
  assert.ok(fired.warnings.some((w) => w.code === "torch-needs-floor"), "the custom rule must fire on a floating torch");

  // Reverse control: switch it off, the finding disappears.
  const disabled = resolveConfig(
    {
      custom: [
        {
          code: "torch-needs-floor",
          title: { zh: "火把必须有底座", en: "Torch needs a floor" },
          severity: "off",
          when: { block: "minecraft:torch" },
          require: { below: "solid" },
        },
      ],
    },
    [],
  );
  const quiet = validateStructure(grid, { locale: "en", config: disabled });
  assert.ok(!quiet.warnings.some((w) => w.code === "torch-needs-floor"), "disabled custom rule must not fire");
});

test("custom declarative rule: forbid and maxCount work", () => {
  const grid = new StructureGrid(6, 4, 6);
  for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) grid.set(x, 0, z, "minecraft:stone", {});
  grid.set(1, 1, 1, "minecraft:tnt", {});
  grid.set(2, 1, 2, "minecraft:tnt", {});
  grid.set(3, 1, 3, "minecraft:tnt", {});

  const config = resolveConfig(
    {
      custom: [
        {
          code: "no-tnt",
          title: { zh: "不许放 TNT", en: "No TNT" },
          severity: "error",
          when: { block: "minecraft:tnt" },
          forbid: true,
        },
        {
          code: "few-torches",
          title: { zh: "TNT 太多", en: "Too much TNT" },
          severity: "warn",
          when: { blockSuffix: "tnt" },
          maxCount: 2,
        },
      ],
    },
    [],
  );

  const report = validateStructure(grid, { locale: "en", config });
  assert.equal(report.errors.filter((e) => e.code === "no-tnt").length, 3, "forbid must fire per matching block");
  assert.ok(report.warnings.some((w) => w.code === "few-torches"), "maxCount must fire above the limit");
});

test("autofix respects disabled rules and leaves them broken", () => {
  const grid = brokenRoom();
  // Turn the chest rule off; the fixer must not touch the chest.
  const config = resolveConfig({ rules: { "chest-facing-blocked": "off" } }, []);
  const fixConfig = {
    ...config,
    severities: new Map([...config.severities.entries()].filter(([, s]) => s === "error")),
  };

  const before = grid.get(2, 1, 1).props.facing;
  const result = applyFixes(grid, { locale: "en", config: fixConfig, skip: config.disabledRules });
  const after = grid.get(2, 1, 1).props.facing;

  assert.equal(after, before, "the chest must not be turned when its rule is off");
  assert.ok(!result.changes.some((c) => c.code === "chest-facing-blocked"), "no change logged for a disabled rule");

  // But an enabled rule still gets repaired.
  assert.ok(result.changes.some((c) => c.code === "door-unpaired"), "enabled rules must still be fixed");
});

test("autofix respects warn-level rules too", () => {
  const grid = brokenRoom();
  const config = resolveConfig({ rules: { "door-unpaired": "warn" } }, []);
  const fixConfig = {
    ...config,
    severities: new Map([...config.severities.entries()].filter(([, s]) => s === "error")),
  };
  const result = applyFixes(grid, { locale: "en", config: fixConfig, skip: config.disabledRules });
  assert.ok(
    !result.changes.some((c) => c.code === "door-unpaired"),
    "a rule downgraded to warn must not be auto-repaired",
  );
});
