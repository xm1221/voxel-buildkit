# Working on Voxel Buildkit

Project map for coding agents. How to run it, how the code is arranged, and what
to touch when you add a validation rule.

## Commands

Node 22+. pnpm workspace.

```bash
pnpm install
pnpm fetch-assets      # vanilla block textures → apps/web/public/vanilla/ (git-ignored)
pnpm fetch-fixtures    # vanilla structures → .cache/fixtures/ (git-ignored, for tests)
pnpm -r build          # tsc across packages, then vite build for the panel
pnpm -r test           # core (node:test), cli, mcp
pnpm fetch-palette     # regenerate packages/core/src/palette.ts from the textures
```

Behind the GFW, prefix any fetch with a mirror:

```bash
VANILLA_MIRROR=bmclapi pnpm fetch-assets
VANILLA_MIRROR=bmclapi pnpm fetch-fixtures
```

Run the panel locally:

```bash
pnpm --filter @voxel-buildkit/web dev            # http://127.0.0.1:5173
pnpm --filter @voxel-buildkit/web build
node scripts/serve-dist.mjs 4599 apps/web/dist   # serves at / and /voxel-buildkit/
```

Templates are generated into both `examples/templates/` and
`apps/web/public/templates/` by `scripts/make-samples.mjs` — one generator, two
outputs, never a hand-copied second set.

Screenshots (needs the preview server running):

```bash
node scripts/shoot-panel.mjs
```

## Layout

```
packages/core/        pure TS, isomorphic (browser + Node). No node: imports in index.ts.
  src/nbt/tags.ts     NBT tag model. Typed wrappers preserve tag ids for byte-exact round-trip.
  src/nbt/codec.ts    encode/decode. fflate for gzip/zlib — never node:zlib.
  src/grid.ts         StructureGrid + autoStairShapes / autoConnectPanesAndFences / updateLeafDistances
  src/rules/catalog.ts  26 rules as DATA (code, titles, default severity, options, fixable)
  src/rules/config.ts   presets, config resolution, declarative custom rules (isomorphic)
  src/config-file.ts    Node-only: upward search for .voxelbuildkit.json, extends chains
  src/validate.ts       the rule implementations; every finding goes through the rule table
  src/autofix.ts        repairs; respects severity (only "error" level rules are touched)
  src/palette.ts        GENERATED data table + hand-written tail
  src/render-svg.ts     isometric / slice / legend SVG, pure strings
  src/worldgen.ts       structure / structure_set / template_pool lint
  src/templates.ts      4 built-in starter structures
packages/cli/         bin voxel-buildkit
packages/mcp/         stdio MCP server, 7 tools
apps/web/             Vite + React + three.js static site
scripts/              fetch-assets, fetch-fixtures, derive-palette, shoot-panel
```

### The isomorphic rule

`packages/core/src/index.ts` must not pull in anything Node-only. Filesystem work
lives in `config-file.ts` and is exported from the separate `@voxel-buildkit/core/node`
entry point. If you add an `import { readFileSync } from "node:fs"` to a file reachable
from `index.ts`, the browser bundle breaks. The build will tell you; do not ship it.

## Adding a validation rule

Five files, in this order.

1. **`packages/core/src/rules/catalog.ts`** — add a `RuleDefinition`:
   ```ts
   {
     code: "my-new-rule",              // kebab-case, a contract, never renamed
     title: { zh: "…", en: "…" },
     description: { zh: "…", en: "…" },
     defaultSeverity: "error",          // error | warn | off
     options: { max: { type: "number", default: 10, zh: "…", en: "…" } },  // optional
     docs: "docs/rules.md#my-new-rule",
     fixable: false,
   }
   ```
   `strict` becomes error, `recommended` uses `defaultSeverity`, `lenient` downgrades
   anything in `LENIENT_DOWNGRADES`.

2. **`packages/core/src/validate.ts`** — implement the check and call `emit({...})`.
   Do **not** add your own enable/disable logic: `emit` asks the rule table. If the
   rule needs neighbours, write a `checkX(grid): Finding[]` helper and loop it in,
   the way `checkStairShapes` does — that keeps the main pass readable.

3. **`packages/core/src/autofix.ts`** (only if `fixable: true`) — add a handler to
   `HANDLERS` and its code to `FIX_ORDER`. Order matters: fixes that *add* cells run
   before fixes that *choose a direction from neighbours*, or the report shows the
   same block being turned twice.

4. **`packages/core/test/rules.test.ts`** — a positive case, a reverse control
   (turn the rule off, the finding must disappear; turn it on, it must come back),
   and a severity-override case.

5. **`docs/rules.md`** — add the table row, a "what it prevents" section, and
   ideally a "when to turn it off" note.

Then: `pnpm -r build && pnpm -r test`.

## Adding a worldgen lint check

`packages/core/src/worldgen.ts` — add the branch inside `lintWorldgen`, push with a
new code, add the code to the table in `docs/worldgen.md`. Add a deliberately broken
fixture under a temp dir in the test rather than committing bad JSON.

## Generated vs hand-written

`packages/core/src/palette.ts` is generated: `scripts/derive-palette.mjs` writes the
`BLOCK_COLORS` / `VANILLA_BLOCKS` tables and appends `scripts/palette-tail.ts`
verbatim. Never hand-edit the generated half — edit the tail, then regenerate. CI
runs `node scripts/derive-palette.mjs --check`, which exits 1 on drift.

## Assets are never committed

`apps/web/public/vanilla/` (except `SOURCE.md`), `.cache/`, and `*.jar` are git-ignored.
Textures and fixtures are Mojang's. If you need a new asset, add it to a fetch script
and read the source from an environment variable — do not `git add` a PNG.

## Testing philosophy in this repo

Every claim carries a reverse control. A validator that only passes good input proves
nothing; the tests deliberately build a broken structure and assert it fails with the
right codes, then assert the *same* structure passes once the rule is off. Follow that
pattern — a test that only shows the happy path will be rejected in review.

Also: never claim "pushed" or "deployed" without reading `git log origin/main` or the
CI status. Never trust an exit code that went through a pipe.

## Gotchas

- Minecraft 26.3 renamed palette keys to `id` / `properties` and added plural
  `palettes`. `grid.ts` detects the dialect per file and writes it back the same way.
  Classic `Name` / `Properties` still decodes.
- gzip output is **not** byte-identical to Mojang's files (Java `Deflater` ≠ zlib). The
  round-trip test asserts payload-level identity, and a separate test asserts the
  container limitation so it stays documented rather than assumed.
- A static host with SPA fallback returns 200 + `text/html` for a missing PNG. Any
  "is this asset there" check must look at content-type, not just status.
- Sprite-model blocks (torch, lantern, bars, panes) must render as flat palette colour;
  painting their PNG on a cube shows the transparent pixels as black.
