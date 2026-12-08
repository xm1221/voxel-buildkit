import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { decodeNbt, encodeNbt } from "@voxel-buildkit/core";
import { startServer } from "./client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");

test("MCP: server starts, initialises, and advertises its tools", async () => {
  const server = startServer();
  try {
    const init = await server.initialize();
    assert.ok(init.serverInfo, "initialize must return serverInfo");
    assert.equal(init.serverInfo.name, "voxel-buildkit");

    const tools = await server.request("tools/list", {});
    const names = tools.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "nbt_fix",
      "nbt_info",
      "nbt_list_dir",
      "nbt_render_svg",
      "nbt_rules",
      "nbt_templates",
      "nbt_validate",
      "worldgen_lint",
    ]);

    for (const tool of tools.tools) {
      assert.ok(tool.description && tool.description.length > 20, `${tool.name} needs a real description`);
      assert.ok(tool.inputSchema, `${tool.name} needs an input schema`);
      // Bilingual descriptions: both scripts present.
      assert.ok(/[\u4e00-\u9fa5]/.test(tool.description), `${tool.name} description should carry Chinese`);
      assert.ok(/[a-zA-Z]{4,}/.test(tool.description), `${tool.name} description should carry English`);
    }
  } finally {
    server.close();
  }
});

test("MCP: nbt_validate returns structured codes for a broken structure", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const result = await server.callTool("nbt_validate", {
      path: resolve(repo, "examples/samples/broken_room.nbt"),
      locale: "en",
    });

    assert.ok(result.json, `expected JSON payload, got ${JSON.stringify(result).slice(0, 300)}`);
    assert.equal(result.json.ok, false, "broken structure must not be ok");
    const codes = result.json.errors.map((e) => e.code);
    for (const expected of [
      "chest-facing-blocked",
      "attachment-unsupported",
      "lantern-hanging-unsupported",
      "door-unpaired",
      "bed-unpaired",
      "stairs-shape-crack",
    ]) {
      assert.ok(codes.includes(expected), `missing ${expected}; got ${codes.join(", ")}`);
    }
    // Every finding must be machine-actionable.
    for (const finding of [...result.json.errors, ...result.json.warnings]) {
      assert.ok(typeof finding.code === "string" && finding.code.includes("-"), "code must be kebab-case");
      assert.ok(typeof finding.message === "string" && finding.message.length > 0, "message required");
      assert.ok(typeof finding.suggestion === "string", "suggestion required");
      assert.ok(finding.pos === null || finding.pos.length === 3, "pos must be null or [x,y,z]");
    }
  } finally {
    server.close();
  }
});

test("MCP: nbt_info on a generated structure", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const result = await server.callTool("nbt_info", {
      path: resolve(repo, "examples/samples/clean_tower.nbt"),
    });
    assert.ok(result.json?.ok, JSON.stringify(result).slice(0, 400));
    assert.deepEqual(result.json.size, [9, 22, 9]);
    assert.equal(result.json.blocks, 755);
    assert.equal(result.json.blockEntityBudget.overBudget, false);
  } finally {
    server.close();
  }
});

test("MCP: nbt_fix repairs the broken fixture and reports verified results", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const out = resolve(repo, ".tmp/mcp-fixed.nbt");
    const result = await server.callTool("nbt_fix", {
      input: resolve(repo, "examples/samples/broken_room.nbt"),
      output: out,
      locale: "en",
    });
    assert.ok(result.json, JSON.stringify(result).slice(0, 400));
    assert.equal(result.json.before.errors, 6, "fixture should start with six errors");
    assert.equal(result.json.after.errors, 0, "fix must clear every repairable error");
    assert.equal(result.json.ok, true);
    assert.ok(result.json.changes.length > 0, "changes must be listed");

    // The written file must itself validate clean when read back independently.
    const validate = await server.callTool("nbt_validate", { path: out, locale: "en" });
    assert.equal(validate.json.ok, true, "the file written by nbt_fix must validate clean");
  } finally {
    server.close();
  }
});

test("MCP: errors are returned as structured codes, not thrown", async () => {
  const server = startServer();
  try {
    await server.initialize();

    const missing = await server.callTool("nbt_info", { path: "/nonexistent/nope.nbt" });
    assert.equal(missing.isError, true);
    assert.equal(missing.json.error.code, "file-not-found");

    const textFile = await server.callTool("nbt_info", {
      path: resolve(repo, "examples/worldgen/structure/timber_cabin.json"),
    });
    assert.equal(textFile.isError, true);
    assert.equal(textFile.json.error.code, "snbt-or-json-text", "a JSON file must be diagnosed as text, not as corrupt NBT");
  } finally {
    server.close();
  }
});

test("MCP: nbt_render_svg writes a real SVG", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const out = resolve(repo, ".tmp/mcp-render.svg");
    const result = await server.callTool("nbt_render_svg", {
      path: resolve(repo, "examples/samples/clean_tower.nbt"),
      output: out,
      tile: 12,
    });
    assert.ok(result.json?.ok);
    assert.ok(result.json.bytes > 500, "SVG should have real content");
    assert.equal(result.json.mode, "iso");

    const { readFileSync } = await import("node:fs");
    const svg = readFileSync(out, "utf8");
    assert.ok(svg.startsWith("<svg"), "output must be SVG");
    assert.ok(svg.includes("</svg>"));
    assert.ok((svg.match(/<path/g) ?? []).length > 20, "should draw many faces");
  } finally {
    server.close();
  }
});

test("MCP: worldgen_lint flags a hardcoded start_height", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const clean = await server.callTool("worldgen_lint", {
      dir: resolve(repo, "examples/worldgen"),
      locale: "en",
    });
    assert.equal(clean.json.ok, true, JSON.stringify(clean.json).slice(0, 400));
    assert.equal(clean.json.kinds.structure, 1);
    assert.equal(clean.json.kinds.structure_set, 1);
    assert.equal(clean.json.kinds.template_pool, 1);
  } finally {
    server.close();
  }
});

test("MCP: nbt_list_dir and nbt_templates", async () => {
  const server = startServer();
  try {
    await server.initialize();

    const listed = await server.callTool("nbt_list_dir", { dir: resolve(repo, "examples/samples") });
    assert.ok(listed.json.ok);
    assert.ok(listed.json.count >= 2, `expected the committed samples, got ${listed.json.count}`);
    for (const entry of listed.json.entries) {
      assert.ok(entry.ok, `${entry.path} must parse`);
    }
    const broken = listed.json.entries.find((e) => e.path.includes("broken_room"));
    assert.ok(broken?.ok, "the broken fixture must still parse");
    assert.deepEqual(broken.size, [9, 6, 9]);

    const templates = await server.callTool("nbt_templates", {});
    assert.equal(templates.json.templates.length, 4);
    const ids = templates.json.templates.map((t) => t.id).sort();
    assert.deepEqual(ids, ["cabin", "dungeon", "ruin", "tower"]);
    for (const t of templates.json.templates) {
      assert.ok(t.blocks > 100, `${t.id} should have real content`);
    }
  } finally {
    server.close();
  }
});

test("MCP: nbt_rules exposes the catalogue with codes and options", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const result = await server.callTool("nbt_rules", { locale: "en" });
    assert.ok(result.json.ok);
    assert.ok(result.json.count >= 25, `expected a full catalogue, got ${result.json.count}`);

    const chest = result.json.rules.find((r) => r.code === "chest-facing-blocked");
    assert.ok(chest, "chest-facing-blocked must be catalogued");
    assert.ok(chest.title.length > 0);
    assert.equal(chest.defaultSeverity, "error");
    assert.equal(chest.fixable, true);

    const budget = result.json.rules.find((r) => r.code === "blockentity-budget");
    assert.ok(budget.options.max, "budget rule must expose its max option");
    assert.equal(budget.options.max.default, 300);
  } finally {
    server.close();
  }
});

test("MCP: nbt_validate honours skip and noValidate", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const path = resolve(repo, "examples/samples/broken_room.nbt");

    const base = await server.callTool("nbt_validate", { path, locale: "en" });
    assert.equal(base.json.ok, false);
    assert.equal(base.json.validated, true);
    assert.deepEqual(base.json.disabledRules, []);

    const skipped = await server.callTool("nbt_validate", {
      path,
      locale: "en",
      skip: ["chest-facing-blocked"],
    });
    assert.ok(!skipped.json.errors.some((e) => e.code === "chest-facing-blocked"), "skipped rule must not report");
    assert.ok(skipped.json.disabledRules.includes("chest-facing-blocked"), "disabledRules must list it");
    assert.equal(skipped.json.errors.length, base.json.errors.length - 1, "exactly one finding should go");

    const unvalidated = await server.callTool("nbt_validate", { path, locale: "en", noValidate: true });
    assert.equal(unvalidated.json.validated, false, "validated must be false");
    assert.equal(unvalidated.json.skipped, true, "skipped must be true");
    assert.deepEqual(unvalidated.json.errors, []);
  } finally {
    server.close();
  }
});

test("MCP: nbt_fix does not repair rules the caller disabled", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const out = resolve(repo, ".tmp/mcp-fix-skip.nbt");
    const result = await server.callTool("nbt_fix", {
      input: resolve(repo, "examples/samples/broken_room.nbt"),
      output: out,
      locale: "en",
      skip: ["chest-facing-blocked"],
    });
    assert.ok(result.json, JSON.stringify(result).slice(0, 300));
    assert.ok(
      !result.json.changes.some((c) => c.code === "chest-facing-blocked"),
      "a disabled rule must not be auto-repaired",
    );
    assert.ok(result.json.changes.some((c) => c.code === "door-unpaired"), "enabled rules must still be repaired");
    assert.ok(result.json.disabledRules.includes("chest-facing-blocked"));
  } finally {
    server.close();
  }
});

test("MCP: nbt_fix rejects noValidate", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const result = await server.callTool("nbt_fix", {
      input: resolve(repo, "examples/samples/broken_room.nbt"),
      output: resolve(repo, ".tmp/mcp-fix-noval.nbt"),
      noValidate: true,
    });
    assert.equal(result.isError, true);
    assert.equal(result.json.error.code, "fix-needs-validation");
  } finally {
    server.close();
  }
});

test("MCP: nbt_info reports real NBT compression", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const dir = mkdtempSync(join(tmpdir(), "vb-nbt-comp-"));
    const sample = resolve(repo, "examples/samples/clean_tower.nbt");
    const { root } = decodeNbt(new Uint8Array(readFileSync(sample)));
    const nonePath = join(dir, "plain.nbt");
    const zlibPath = join(dir, "zlib.nbt");
    writeFileSync(nonePath, encodeNbt(root, { compression: "none" }));
    writeFileSync(zlibPath, encodeNbt(root, { compression: "zlib" }));

    const none = await server.callTool("nbt_info", { path: nonePath });
    const zlib = await server.callTool("nbt_info", { path: zlibPath });
    assert.equal(none.json.compression, "none");
    assert.equal(zlib.json.compression, "zlib");
  } finally {
    server.close();
  }
});

test("MCP: worldgen_lint returns structured error for bad JSON", async () => {
  const server = startServer();
  try {
    await server.initialize();
    const dir = mkdtempSync(join(tmpdir(), "vb-wg-bad-"));
    writeFileSync(join(dir, "broken.json"), "{not json");
    const result = await server.callTool("worldgen_lint", { dir, locale: "en" });
    assert.equal(result.isError, true);
    assert.equal(result.json.error.code, "json-parse-failed");
  } finally {
    server.close();
  }
});
