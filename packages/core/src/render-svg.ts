/**
 * Isometric and cross-section rendering to SVG.
 *
 * Pure string building: no DOM, no canvas, no image library. The same function
 * runs in Node (CLI, tests) and in the browser, and its output is a single
 * self-contained `<svg>` you can drop into a README.
 *
 * Projection: standard 2:1 isometric. A cell at (x, y, z) draws to
 * `px = (x - z) * TILE`, `py = (x + z) * TILE/2 - y * HEIGHT`, painted back to
 * front so nearer cubes overlap farther ones.
 */

import { StructureGrid, type Pos } from "./grid.js";
import { blockColor, blockTopColor, isInvisible, rgbToHex, shade, type Rgb } from "./palette.js";

export interface RenderOptions {
  /** Draw only layers y <= cutY. */
  cutY?: number;
  /** Lateral tile half-width in px; the cube is 2× this wide. Default 14. */
  tile?: number;
  /** Vertical rise per block in px. Default 16. */
  height?: number;
  /** Background fill. Default #16181e. */
  background?: string;
  /** Draw a 1px outline on each visible face. Helps read small details. */
  outline?: boolean;
  /** Highlight these cells with an accent stroke. */
  highlight?: ReadonlyArray<Pos>;
  /** Shrink the output to this many CSS px wide. Omit for natural size. */
  maxWidth?: number;
  /** Title drawn into the corner. */
  label?: string;
}

interface Cube {
  pos: Pos;
  key: string;
  cell: ReturnType<StructureGrid["get"]>;
  /** Depth sort key: farther cells (smaller x+z, larger y) paint first. */
  order: number;
}

const ACCENT = "#4f8cff";
const ACCENT_WARN = "#ff6b57";

/**
 * Render an isometric preview.
 *
 * Only *visible* faces are emitted: a face whose neighbour is a solid block is
 * skipped, which roughly halves the path count on a filled build and removes
 * the seams that make dense structures look mushy.
 */
export function renderIsoSvg(grid: StructureGrid, options: RenderOptions = {}): string {
  const tile = options.tile ?? 14;
  const height = options.height ?? 16;
  const background = options.background ?? "#16181e";
  const outline = options.outline ?? true;
  const cutY = options.cutY;
  const yLimit = cutY === undefined ? grid.sy - 1 : Math.min(grid.sy - 1, cutY);

  const cubes: Cube[] = [];
  for (const [pos, cell] of grid.entries()) {
    const [x, y, z] = pos;
    if (y > yLimit) continue;
    if (isInvisible(cell.name)) continue;
    // Painting order: farther first. Larger y is drawn first so higher blocks
    // land on top of the ones behind them.
    cubes.push({ pos, key: pos.join(","), cell, order: x + z - y * 0.001 });
  }
  cubes.sort((a, b) => a.order - b.order);

  const highlight = new Set((options.highlight ?? []).map((p) => p.join(",")));

  // Project every cube first so the canvas can be sized to the real bounds.
  const projected = cubes.map((cube) => {
    const [x, y, z] = cube.pos;
    return {
      cube,
      px: (x - z) * tile,
      py: (x + z) * tile * 0.5 - y * height,
    };
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const pad = tile * 2;
  for (const { px, py } of projected) {
    minX = Math.min(minX, px - tile);
    maxX = Math.max(maxX, px + tile);
    minY = Math.min(minY, py - height);
    maxY = Math.max(maxY, py + tile + height);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 2 * tile;
    minY = 0;
    maxY = 2 * height;
  }
  const width = Math.ceil(maxX - minX + pad * 2);
  const heightPx = Math.ceil(maxY - minY + pad * 2);
  const offsetX = -minX + pad;
  const offsetY = -minY + pad;

  const body: string[] = [];

  for (const { cube, px, py } of projected) {
    const [x, y, z] = cube.pos;
    const name = cube.cell.name;
    const top = blockTopColor(name);
    const side = blockColor(name);
    const cx = px + offsetX;
    const cy = py + offsetY;

    const isHighlighted = highlight.has(cube.key);
    const strokeColor = isHighlighted ? ACCENT_WARN : outline ? "rgba(0,0,0,0.32)" : "none";
    const strokeWidth = isHighlighted ? 2.5 : outline ? 0.6 : 0;

    // Cube geometry, with (cx, cy) at the top corner of the top face.
    //   top   : (cx,cy) (cx+t,cy+t/2) (cx,cy+t) (cx-t,cy+t/2)
    //   left  : west face, dropped by `height`
    //   right : south face, dropped by `height`
    const t = tile;
    const h = height;
    const half = t * 0.5;

    // Top face. Skipped when a full solid block sits directly above, unless this
    // is the top layer of the current cut (then it is the visible surface).
    const above = grid.nameAt(x, y + 1, z);
    const topHidden = y + 1 <= yLimit && !isInvisible(above);
    if (!topHidden) {
      body.push(
        path(
          [
            [cx, cy],
            [cx + t, cy + half],
            [cx, cy + t],
            [cx - t, cy + half],
          ],
          rgbToHex(top),
          strokeColor,
          strokeWidth,
        ),
      );
    }

    // Left (west) face.
    const west = grid.nameAt(x - 1, y, z);
    if (isInvisible(west)) {
      body.push(
        path(
          [
            [cx - t, cy + half],
            [cx, cy + t],
            [cx, cy + t + h],
            [cx - t, cy + half + h],
          ],
          rgbToHex(shade(side, 0.72)),
          strokeColor,
          strokeWidth,
        ),
      );
    }

    // Right (south) face.
    const south = grid.nameAt(x, y, z + 1);
    if (isInvisible(south)) {
      body.push(
        path(
          [
            [cx, cy + t],
            [cx + t, cy + half],
            [cx + t, cy + half + h],
            [cx, cy + t + h],
          ],
          rgbToHex(shade(side, 0.88)),
          strokeColor,
          strokeWidth,
        ),
      );
    }
  }

  const label = options.label
    ? `<text x="${pad}" y="${pad + 4}" fill="#8b93a7" font-family="ui-sans-serif,system-ui,sans-serif" font-size="12">${escapeXml(options.label)}</text>`
    : "";
  const sizing = options.maxWidth ? ` style="max-width:${options.maxWidth}px;width:100%;height:auto"` : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${heightPx}" width="${width}" height="${heightPx}"${sizing} shape-rendering="geometricPrecision">`,
    `<rect width="${width}" height="${heightPx}" fill="${background}"/>`,
    label,
    ...body,
    `</svg>`,
  ].join("\n");
}

function path(points: Array<[number, number]>, fill: string, stroke: string, strokeWidth: number): string {
  const d = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${round(x)},${round(y)}`).join(" ") + " Z";
  return `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`;
}

function round(n: number): string {
  return (Math.round(n * 100) / 100).toString();
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] as string);
}

/**
 * A top-down plan of one Y level, as SVG. Useful for spotting gaps in a floor
 * plan or reading a dungeon layout at a glance.
 */
export function renderSliceSvg(grid: StructureGrid, y: number, options: { cell?: number; background?: string } = {}): string {
  const cell = options.cell ?? 14;
  const background = options.background ?? "#16181e";
  const width = grid.sx * cell + 20;
  const height = grid.sz * cell + 20;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" shape-rendering="crispEdges">`,
    `<rect width="${width}" height="${height}" fill="${background}"/>`,
  ];
  for (let z = 0; z < grid.sz; z++) {
    for (let x = 0; x < grid.sx; x++) {
      const block = grid.get(x, y, z);
      if (isInvisible(block.name)) continue;
      out.push(
        `<rect x="${10 + x * cell}" y="${10 + z * cell}" width="${cell}" height="${cell}" fill="${rgbToHex(blockColor(block.name))}" stroke="rgba(0,0,0,0.35)" stroke-width="0.5"/>`,
      );
    }
  }
  out.push("</svg>");
  return out.join("\n");
}

/** Colour legend for the blocks used in a structure, as SVG swatches. */
export function renderLegendSvg(counts: Array<[string, number]>, options: { columns?: number } = {}): string {
  const columns = options.columns ?? 3;
  const rowHeight = 22;
  const colWidth = 190;
  const rows = Math.ceil(counts.length / columns);
  const width = columns * colWidth + 20;
  const height = rows * rowHeight + 20;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<rect width="${width}" height="${height}" fill="#16181e"/>`,
  ];
  counts.forEach(([name, count], i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = 12 + col * colWidth;
    const y = 18 + row * rowHeight;
    const color: Rgb = blockColor(name);
    out.push(`<rect x="${x}" y="${y - 10}" width="14" height="14" rx="2" fill="${rgbToHex(color)}"/>`);
    out.push(
      `<text x="${x + 22}" y="${y + 1}" fill="#c9d1e0" font-family="ui-monospace,monospace" font-size="11">${escapeXml(name.replace("minecraft:", ""))} ×${count}</text>`,
    );
  });
  out.push("</svg>");
  return out.join("\n");
}
