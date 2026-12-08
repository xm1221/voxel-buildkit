import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * Rule-state logic for the panel.
 *
 * These exercise the same functions the drawer calls, so the preset buttons, the
 * per-rule toggles, and the export/import round-trip are covered without a browser.
 * The UI itself is covered by `scripts/shoot-panel.mjs`, which drives real clicks.
 */

// The panel modules import from the core package and touch localStorage; provide a
// minimal stand-in so they can be imported in Node.
const store = new Map();
globalThis.localStorage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
  clear: () => store.clear(),
};

const {
  DEFAULT_OVERRIDES,
  countDisabled,
  effectiveOption,
  effectiveSeverity,
  ensureVanillaBlockCatalog,
  exportConfig,
  groupRules,
  importConfig,
  readOverrides,
  toRawConfig,
  toResolvedConfig,
  writeOverrides,
} = await import("../dist-test/rules-state.js");

const { RULES, StructureGrid, VANILLA_BLOCKS, setKnownBlockList, validateStructure } = await import(
  "@voxel-buildkit/core",
);

test("#11 ensureVanillaBlockCatalog enables block-unknown with reverse control", () => {
  const grid = new StructureGrid(2, 2, 2);
  grid.set(0, 0, 0, "minecraft:faux_stone_xyz");
  const withoutCatalog = validateStructure(grid, { locale: "en", config: toResolvedConfig(DEFAULT_OVERRIDES) });
  assert.equal(
    withoutCatalog.warnings.some((f) => f.code === "block-unknown"),
    false,
    "reverse: without the catalogue block-unknown is skipped",
  );

  ensureVanillaBlockCatalog();
  const withCatalog = validateStructure(grid, { locale: "en", config: toResolvedConfig(DEFAULT_OVERRIDES) });
  assert.ok(
    withCatalog.warnings.some((f) => f.code === "block-unknown" && f.block === "minecraft:faux_stone_xyz"),
    "unknown minecraft ids must warn once the catalogue is registered",
  );

  const off = {
    ...DEFAULT_OVERRIDES,
    severities: { "block-unknown": "off" },
  };
  const muted = validateStructure(grid, { locale: "en", config: toResolvedConfig(off) });
  assert.equal(
    muted.warnings.some((f) => f.code === "block-unknown"),
    false,
    "turning the rule off must silence the finding",
  );

  assert.ok(VANILLA_BLOCKS.has("minecraft:stone"), "sanity: catalogue includes real vanilla blocks");
  const narrowed = [...VANILLA_BLOCKS].filter((id) => id !== "minecraft:stone");
  setKnownBlockList(narrowed);
  const stoneGrid = new StructureGrid(1, 1, 1);
  stoneGrid.set(0, 0, 0, "minecraft:stone");
  const missingStone = validateStructure(stoneGrid, { locale: "en", config: toResolvedConfig(DEFAULT_OVERRIDES) });
  assert.ok(
    missingStone.warnings.some((f) => f.code === "block-unknown"),
    "a block dropped from the list should warn again",
  );
  setKnownBlockList(VANILLA_BLOCKS);
});

test("default overrides follow the recommended preset", () => {
  for (const rule of RULES) {
    assert.equal(
      effectiveSeverity(DEFAULT_OVERRIDES, rule.code),
      rule.defaultSeverity,
      `${rule.code} should default to ${rule.defaultSeverity}`,
    );
  }
  assert.equal(countDisabled(DEFAULT_OVERRIDES), 0);
});

test("switching preset changes every effective severity", () => {
  const strict = { ...DEFAULT_OVERRIDES, preset: "strict" };
  for (const rule of RULES) assert.equal(effectiveSeverity(strict, rule.code), "error");

  const lenient = { ...DEFAULT_OVERRIDES, preset: "lenient" };
  assert.equal(effectiveSeverity(lenient, "stairs-shape-crack"), "warn");
  assert.equal(effectiveSeverity(lenient, "chest-facing-blocked"), "error");
});

test("a per-rule pin overrides the preset, and survives a preset switch in state", () => {
  const pinned = { ...DEFAULT_OVERRIDES, severities: { "chest-facing-blocked": "off" } };
  assert.equal(effectiveSeverity(pinned, "chest-facing-blocked"), "off");
  assert.equal(countDisabled(pinned), 1);

  // Changing the preset keeps explicit pins: the user meant them.
  const withStrict = { ...pinned, preset: "strict" };
  assert.equal(effectiveSeverity(withStrict, "chest-facing-blocked"), "off");
});

test("blockentity-budget max is editable and defaults to 300", () => {
  assert.equal(effectiveOption(DEFAULT_OVERRIDES, "blockentity-budget", "max"), 300);

  const raised = { ...DEFAULT_OVERRIDES, options: { "blockentity-budget.max": 800 } };
  assert.equal(effectiveOption(raised, "blockentity-budget", "max"), 800);
});

test("export produces a config the core resolver reads back identically", () => {
  const overrides = {
    preset: "recommended",
    severities: { "lantern-hanging-unsupported": "off", "chest-facing-blocked": "error" },
    options: { "blockentity-budget.max": 640 },
  };

  const text = exportConfig(overrides);
  const parsed = JSON.parse(text);
  assert.equal(parsed.extends, "recommended");
  assert.equal(parsed.rules["lantern-hanging-unsupported"].severity, "off");
  assert.equal(parsed.rules["blockentity-budget"].options.max, 640);

  // The engine resolves it to the same effective severities the panel shows.
  const resolved = toResolvedConfig(overrides);
  for (const rule of RULES) {
    assert.equal(
      resolved.severities.get(rule.code),
      effectiveSeverity(overrides, rule.code),
      `${rule.code} must resolve to the same severity in the engine and the panel`,
    );
  }
  assert.equal(resolved.severities.get("lantern-hanging-unsupported"), "off");
});

test("import round-trips an exported config", () => {
  const overrides = {
    preset: "lenient",
    // Under lenient, door-unpaired is already an error, so this pin is a no-op and
    // the exported file legitimately omits it. Assert on the *effective* severity,
    // which is what actually governs validation, not on the raw pin dict.
    severities: { "door-unpaired": "error", "leaf-not-persistent": "error" },
    options: { "blockentity-budget.max": 512 },
  };
  const { overrides: back, error } = importConfig(exportConfig(overrides));
  assert.equal(error, undefined);
  assert.equal(back.preset, "lenient");
  assert.equal(back.options["blockentity-budget.max"], 512);

  // Every rule must resolve to the same effective severity before and after.
  for (const rule of RULES) {
    assert.equal(
      effectiveSeverity(back, rule.code),
      effectiveSeverity(overrides, rule.code),
      `${rule.code} changed effective severity through the round-trip`,
    );
  }
  // And the pin that differs from the preset survived explicitly.
  assert.equal(effectiveSeverity(back, "leaf-not-persistent"), "error");
});

test("import rejects garbage with a message instead of throwing", () => {
  const result = importConfig("{not json");
  assert.ok(result.error, "a parse failure must be reported");
  assert.deepEqual(result.overrides, { ...DEFAULT_OVERRIDES });
});

test("import ignores unknown rule codes rather than corrupting state", () => {
  const { overrides } = importConfig(
    JSON.stringify({ extends: "recommended", rules: { "not-a-rule": "off", "chest-facing-blocked": "warn" } }),
  );
  assert.equal(overrides.severities["not-a-rule"], undefined);
  assert.equal(overrides.severities["chest-facing-blocked"], "warn");
});

test("overrides persist through localStorage", () => {
  store.clear();
  const overrides = { preset: "strict", severities: { "leaf-not-persistent": "off" }, options: {} };
  writeOverrides(overrides);
  const read = readOverrides();
  assert.equal(read.preset, "strict");
  assert.equal(read.severities["leaf-not-persistent"], "off");
});

test("readOverrides tolerates an empty or corrupt store", () => {
  store.clear();
  assert.deepEqual(readOverrides(), { ...DEFAULT_OVERRIDES });
  store.set("voxel-buildkit.rules", "garbage");
  assert.deepEqual(readOverrides(), { ...DEFAULT_OVERRIDES });
});

test("drawer grouping puts every rule in exactly one section", () => {
  const groups = groupRules(DEFAULT_OVERRIDES, "en");
  const total = groups.error.length + groups.warn.length + groups.off.length;
  assert.equal(total, RULES.length, "every rule must appear once");

  const codes = new Set();
  for (const list of Object.values(groups)) {
    for (const item of list) {
      assert.ok(!codes.has(item.code), `${item.code} appears twice`);
      codes.add(item.code);
      assert.ok(item.title.length > 0, `${item.code} needs a title`);
      assert.ok(item.description.length > 0, `${item.code} needs a description`);
    }
  }
});

test("toRawConfig only emits rules that differ from the preset", () => {
  const raw = toRawConfig(DEFAULT_OVERRIDES);
  assert.equal(raw.extends, "recommended");
  // Nothing differs from the recommended baseline.
  assert.deepEqual(raw.rules, {});

  const changed = toRawConfig({ ...DEFAULT_OVERRIDES, severities: { "chest-facing-blocked": "off" } });
  assert.deepEqual(Object.keys(changed.rules), ["chest-facing-blocked"]);
  assert.equal(changed.rules["chest-facing-blocked"].severity, "off");
});
