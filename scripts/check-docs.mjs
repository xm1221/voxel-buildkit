#!/usr/bin/env node
/**
 * Guard against documentation that promises something the packages cannot do.
 *
 * Two failure modes this catches, both of which shipped once:
 *   1. a README advertising `npx <pkg>` for a package that is not on npm;
 *   2. a package name in the docs that does not match its package.json.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

// ── 1. every package name referenced in docs must exist in the workspace ──
const packages = new Map();
for (const dir of ["packages/core", "packages/cli", "packages/mcp", "apps/web"]) {
  const manifest = join(repo, dir, "package.json");
  if (!existsSync(manifest)) continue;
  const json = JSON.parse(readFileSync(manifest, "utf8"));
  packages.set(json.name, { dir, private: json.private === true, bin: json.bin });
}

const docs = ["README.md", "AGENTS.md", "skills/minecraft-building/SKILL.md", "docs/rules.md", "docs/blocks.md", "docs/worldgen.md"]
  .filter((f) => existsSync(join(repo, f)));

// ── 2. no `npx <package>` for an unpublished package ──
for (const file of docs) {
  const text = readFileSync(join(repo, file), "utf8");
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    // `npx` followed by a package-looking token.
    for (const match of line.matchAll(/npx\s+(?:-y\s+)?(@?[\w./-]+)/g)) {
      const pkg = match[1];
      // vite/other third-party tools are fine: they are genuinely on npm.
      if (pkg === "vite") continue;
      const known = packages.get(pkg);
      // A workspace package that is private must never be advertised via npx.
      if (known?.private) {
        // The warning line is allowed to name the command it is warning about.
        if (/尚未发布|Not published|404/.test(line)) continue;
        problems.push(`${file}:${index + 1}: advertises \`npx ${pkg}\`, but that package is private (not on npm)`);
      }
    }
  });
}

// ── 3. any @voxel-buildkit/* name mentioned in docs must be a real package ──
for (const file of docs) {
  const text = readFileSync(join(repo, file), "utf8");
  text.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(/@voxel-buildkit\/[a-z-]+/g)) {
      if (!packages.has(match[0])) {
        problems.push(`${file}:${index + 1}: references \`${match[0]}\`, which is not a package in this workspace`);
      }
    }
  });
}

// ── 4. template download links must point at files that exist ──
const readme = existsSync(join(repo, "README.md")) ? readFileSync(join(repo, "README.md"), "utf8") : "";
for (const match of readme.matchAll(/(?:github\.io\/voxel-buildkit|:8448)\/templates\/([\w.-]+\.nbt)/g)) {
  const served = join(repo, "apps/web/public/templates", match[1]);
  if (!existsSync(served)) {
    problems.push(`README.md: links to /templates/${match[1]}, but apps/web/public/templates/${match[1]} does not exist`);
  }
}

if (problems.length) {
  console.error("check-docs: failing\n");
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  console.error("\nFix the docs, not this script.");
  process.exit(1);
}

process.stdout.write(`check-docs: ok (${packages.size} packages, ${docs.length} docs)\n`);
