import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const CLI = resolve(repo, "packages/cli/dist/main.js");
const BROKEN = resolve(repo, "examples/samples/broken_room.nbt");
const CLEAN = resolve(repo, "examples/samples/clean_tower.nbt");

/**
 * Run the real CLI binary. Exit codes are captured directly from the child
 * process — never through a pipe, which would swallow them.
 */
function run(args, options = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    });
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      code: error.status ?? -1,
      stdout: error.stdout?.toString() ?? "",
      stderr: error.stderr?.toString() ?? "",
    };
  }
}

function runJson(args) {
  const result = run([...args, "--json"]);
  return { ...result, json: result.stdout ? JSON.parse(result.stdout) : null };
}

test("CLI: broken structure exits 1, clean exits 0", () => {
  assert.equal(run(["validate", BROKEN]).code, 1, "broken must exit 1");
  assert.equal(run(["validate", CLEAN]).code, 0, "clean must exit 0");
});

test("CLI: --no-validate exits 0 and marks the output unvalidated", () => {
  const plain = run(["validate", BROKEN, "--no-validate"]);
  assert.equal(plain.code, 0, "--no-validate must exit 0");

  // The warning must be the first line, so it cannot be scrolled past.
  const firstLine = plain.stdout.split("\n")[0];
  assert.match(firstLine, /校验已跳过/, `first line must warn about the skip, got: ${firstLine}`);
  assert.match(firstLine, /NOT checked|校验已跳过/);

  const { json } = runJson(["validate", BROKEN, "--no-validate"]);
  assert.equal(json.validated, false, "json must say validated:false");
  assert.equal(json.skipped, true, "json must say skipped:true");
  assert.deepEqual(json.errors, [], "no findings when skipped");
});

test("CLI: --skip disables only the named rule", () => {
  const base = runJson(["validate", BROKEN]);
  assert.ok(base.json.errors.some((e) => e.code === "chest-facing-blocked"), "baseline must report the chest");

  const skipped = runJson(["validate", BROKEN, "--skip", "chest-facing-blocked"]);
  assert.ok(!skipped.json.errors.some((e) => e.code === "chest-facing-blocked"), "skipped rule must not report");
  assert.ok(skipped.json.errors.some((e) => e.code === "bed-unpaired"), "other rules must still report");
  assert.ok(skipped.json.disabledRules.includes("chest-facing-blocked"), "disabledRules must list it");
  assert.equal(
    skipped.json.errors.length,
    base.json.errors.length - 1,
    "exactly one finding must disappear",
  );
});

test("CLI: --skip with several codes, and a bad code is refused", () => {
  const many = runJson(["validate", BROKEN, "--skip", "chest-facing-blocked,lantern-hanging-unsupported"]);
  assert.ok(!many.json.errors.some((e) => e.code === "chest-facing-blocked"));
  assert.ok(!many.json.errors.some((e) => e.code === "lantern-hanging-unsupported"));
  assert.equal(many.json.disabledRules.length >= 2, true);

  const bogus = runJson(["validate", BROKEN, "--skip", "not-a-rule"]);
  assert.ok(
    bogus.json.configProblems.some((p) => p.code === "unknown-rule-skip"),
    "an unknown skipped code must be reported",
  );
});

test("CLI: --severity moves a rule to warn without deleting it", () => {
  const result = runJson(["validate", BROKEN, "--severity", "chest-facing-blocked=warn"]);
  assert.ok(!result.json.errors.some((e) => e.code === "chest-facing-blocked"), "must leave the error list");
  assert.ok(result.json.warnings.some((e) => e.code === "chest-facing-blocked"), "must appear in warnings");
});

test("CLI: --severity off is equivalent to --skip", () => {
  const a = runJson(["validate", BROKEN, "--severity", "bed-unpaired=off"]);
  const b = runJson(["validate", BROKEN, "--skip", "bed-unpaired"]);
  assert.deepEqual(
    a.json.errors.map((e) => e.code).sort(),
    b.json.errors.map((e) => e.code).sort(),
    "off and skip must behave the same",
  );
});

test("CLI: --preset switches the whole rule table", () => {
  const strict = runJson(["validate", BROKEN, "--preset", "strict"]);
  const lenient = runJson(["validate", BROKEN, "--preset", "lenient"]);

  assert.equal(strict.json.preset, "strict");
  assert.equal(lenient.json.preset, "lenient");
  assert.ok(
    lenient.json.warnings.length > strict.json.warnings.length,
    `lenient should carry more warnings (${lenient.json.warnings.length}) than strict (${strict.json.warnings.length})`,
  );
  // The stair crack is a warning under lenient but an error under strict.
  assert.ok(strict.json.errors.some((e) => e.code === "stairs-shape-crack"));
  assert.ok(!lenient.json.errors.some((e) => e.code === "stairs-shape-crack"));
  assert.ok(lenient.json.warnings.some((e) => e.code === "stairs-shape-crack"));
});

test("CLI: a config file's rules and options are honoured", () => {
  const dir = mkdtempSync(join(tmpdir(), "vb-config-"));
  const path = join(dir, ".voxelbuildkit.json");
  writeFileSync(
    path,
    JSON.stringify({
      extends: "recommended",
      rules: {
        "lantern-hanging-unsupported": "off",
        "blockentity-budget": { severity: "warn", options: { max: 800 } },
      },
    }),
  );
  const { json } = runJson(["validate", BROKEN, "--rules", path]);
  assert.ok(!json.errors.some((e) => e.code === "lantern-hanging-unsupported"), "config must disable the rule");
  assert.ok(json.disabledRules.includes("lantern-hanging-unsupported"));
});

test("CLI: a broken module escape hatch does not stop validation", () => {
  const dir = mkdtempSync(join(tmpdir(), "vb-mod-"));
  const path = join(dir, "cfg.json");
  writeFileSync(
    path,
    JSON.stringify({
      extends: "recommended",
      custom: [
        {
          code: "ghost",
          title: { zh: "幽灵", en: "Ghost" },
          severity: "warn",
          module: join(dir, "missing.mjs"),
          when: {},
        },
      ],
    }),
  );
  const result = run(["validate", CLEAN, "--rules", path, "--json"]);
  // Validation still completed and reported the failure.
  const json = JSON.parse(result.stdout);
  assert.equal(json.validated, true, "validation must still run");
  assert.equal(result.code, 0, "a broken custom rule must not fail a clean structure");
  assert.ok(
    json.warnings.some((w) => w.code === "custom-rule-load-failed"),
    `expected a custom-rule-load-failed warning, got ${JSON.stringify(json.warnings)}`,
  );
});

test("CLI: a working module rule fires", () => {
  const dir = mkdtempSync(join(tmpdir(), "vb-mod-ok-"));
  const mod = join(dir, "rule.mjs");
  writeFileSync(mod, "export default (grid) => grid.sx > 8 ? [{ message: 'too wide', pos: [0,0,0] }] : [];\n");
  const path = join(dir, "cfg.json");
  writeFileSync(
    path,
    JSON.stringify({
      extends: "recommended",
      custom: [{ code: "max-width", title: { zh: "宽度", en: "Width" }, severity: "warn", module: mod, when: {} }],
    }),
  );
  const result = run(["validate", BROKEN, "--rules", path, "--json"]);
  const json = JSON.parse(result.stdout);
  assert.ok(json.warnings.some((w) => w.code === "max-width"), "the module rule must produce a warning");
});

test("CLI: fix refuses to repair disabled rules and reports what it did", () => {
  const dir = mkdtempSync(join(tmpdir(), "vb-fix-"));
  const path = join(dir, "cfg.json");
  writeFileSync(path, JSON.stringify({ extends: "recommended", rules: { "chest-facing-blocked": "off" } }));
  const out = join(dir, "fixed.nbt");

  const result = run(["fix", BROKEN, "-o", out, "--rules", path, "--json"]);
  const json = JSON.parse(result.stdout);
  assert.ok(
    !json.changes.some((c) => c.code === "chest-facing-blocked"),
    "a disabled rule must not be auto-repaired",
  );
  assert.ok(json.changes.some((c) => c.code === "door-unpaired"), "enabled rules must still be repaired");
});

test("CLI: fix rejects --no-validate with exit 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "vb-fix-noval-"));
  const out = join(dir, "out.nbt");
  const plain = run(["fix", BROKEN, "-o", out, "--no-validate"]);
  assert.equal(plain.code, 2, "fix --no-validate must exit 2 (usage error)");
  assert.match(plain.stderr, /fix cannot run with --no-validate/);

  const { json, code } = runJson(["fix", BROKEN, "-o", out, "--no-validate"]);
  assert.equal(code, 2);
  assert.equal(json.ok, false);
  assert.equal(json.error.code, "fix-needs-validation");
});
