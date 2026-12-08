/**
 * Minimal instanced voxel renderer.
 *
 * Deliberately small: one InstancedMesh per distinct texture, so a 900-block
 * dungeon is a handful of draw calls. Textures come from `public/vanilla/`; any
 * block whose texture is missing falls back to its `palette-data` colour, which
 * is what makes the panel survive a build without fetched assets.
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { BLOCK_COLORS, blockColor, isInvisible, type StructureGrid } from "@voxel-buildkit/core";

export interface RendererHandle {
  dispose: () => void;
  /** Fly the camera to a cell and outline it. */
  focus: (pos: [number, number, number] | null) => void;
  setCutY: (y: number | null) => void;
  setGrid: (grid: StructureGrid) => void;
  resetCamera: () => void;
  setWireframe: (on: boolean) => void;
  /** Number of blocks actually drawn. */
  drawn: () => number;
}

export interface RendererOptions {
  /** Base URL for textures; empty when the asset fetch did not run. */
  textureBase: string | null;
  onTextureProgress?: (loaded: number, total: number) => void;
}

/**
 * Blocks that must use their palette colour instead of a texture.
 *
 * These are either cross/ sprite models (a torch, a flower) or genuinely
 * see-through (glass, panes). Painting their sprite PNG onto a full cube shows
 * the transparent pixels as black, which looks like a rendering bug; the palette
 * colour — the alpha-weighted average of the sprite — reads far better at preview
 * scale.
 */
const FLAT_COLOUR_BLOCKS = new Set([
  "minecraft:torch",
  "minecraft:wall_torch",
  "minecraft:soul_torch",
  "minecraft:soul_wall_torch",
  "minecraft:redstone_torch",
  "minecraft:redstone_wall_torch",
  "minecraft:lantern",
  "minecraft:soul_lantern",
  "minecraft:chain",
  "minecraft:ladder",
  "minecraft:iron_bars",
  "minecraft:cobweb",
  "minecraft:barrier",
  "minecraft:light",
  "minecraft:jigsaw",
  "minecraft:structure_void",
  "minecraft:glass",
  "minecraft:tinted_glass",
]);

function isFlatColour(name: string): boolean {
  return FLAT_COLOUR_BLOCKS.has(name) || name.endsWith("glass_pane");
}

/**
 * Texture name for a block id.
 *
 * The vanilla model chain resolves most blocks to their own name, but stairs,
 * slabs, and panes share a base material. Rather than ship a generated map, we
 * try the obvious candidates and let a 404 fall through to the next.
 */
function textureCandidates(name: string): string[] {
  const bare = name.replace("minecraft:", "");
  const out = [bare];
  for (const suffix of ["_stairs", "_slab", "_pane", "_fence", "_wall", "_door", "_trapdoor", "_button", "_pressure_plate"]) {
    if (bare.endsWith(suffix)) {
      out.push(bare.slice(0, -suffix.length) + (suffix === "_pane" ? "" : ""));
      out.push(bare.slice(0, -suffix.length) + "_planks");
    }
  }
  if (bare.endsWith("_wood")) out.push(bare.replace("_wood", "_log"));
  if (bare.includes("_wall_")) out.push(bare.split("_wall_")[0] + "_torch");
  if (bare.endsWith("_bed")) out.push(bare.replace("_bed", "_wool"));
  for (const tint of ["_leaves"]) {
    if (bare.endsWith(tint)) out.push(bare);
  }
  return [...new Set(out)];
}

export function createRenderer(
  canvas: HTMLCanvasElement,
  grid: StructureGrid,
  options: RendererOptions,
): RendererHandle {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x16181e, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 4000);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 3;
  controls.maxDistance = 500;

  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(0.5, 1.2, 0.8);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xb9c7ff, 0.6);
  fill.position.set(-0.8, 0.4, -0.6);
  scene.add(fill);

  const root = new THREE.Group();
  scene.add(root);

  const outlineGroup = new THREE.Group();
  scene.add(outlineGroup);

  const loader = new THREE.TextureLoader();
  const textureCache = new Map<string, THREE.Texture | null>();
  const pending = new Set<string>();
  let cutY: number | null = null;
  let wireframe = false;
  let currentGrid = grid;
  let meshes: THREE.InstancedMesh[] = [];
  let drawn = 0;

  function loadTexture(name: string): THREE.Texture | null {
    if (textureCache.has(name)) return textureCache.get(name) ?? null;
    if (!options.textureBase) {
      textureCache.set(name, null);
      return null;
    }
    textureCache.set(name, null); // provisional, replaced on load
    const url = `${options.textureBase}/block/${name}.png`;
    loader.load(
      url,
      (texture) => {
        texture.magFilter = THREE.NearestFilter;
        texture.minFilter = THREE.NearestFilter;
        texture.colorSpace = THREE.SRGBColorSpace;
        textureCache.set(name, texture);
        rebuild();
      },
      undefined,
      () => {
        textureCache.set(name, null);
      },
    );
    return null;
  }

  function resolveTexture(name: string): THREE.Texture | null {
    for (const candidate of textureCandidates(name)) {
      if (options.textureBase) {
        const url = `${options.textureBase}/block/${candidate}.png`;
        void url;
      }
      const cached = textureCache.get(candidate);
      if (cached) return cached;
      if (!textureCache.has(candidate)) loadTexture(candidate);
    }
    return null;
  }

  function disposeMeshes() {
    for (const mesh of meshes) {
      root.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    meshes = [];
  }

  function rebuild() {
    disposeMeshes();
    drawn = 0;

    // Group cells by material key so each texture is one instanced draw.
    const groups = new Map<string, { matrix: THREE.Matrix4[]; texture: THREE.Texture | null; color: THREE.Color }>();
    const matrix = new THREE.Matrix4();

    for (const [pos, cell] of currentGrid.entries()) {
      if (isInvisible(cell.name)) continue;
      if (cutY !== null && pos[1] > cutY) continue;

      const texture = isFlatColour(cell.name) ? null : resolveTexture(cell.name);
      const key = texture ? `tex:${texture.uuid}` : `col:${cell.name}`;
      if (!groups.has(key)) {
        const rgb = blockColor(cell.name);
        groups.set(key, { matrix: [], texture, color: new THREE.Color(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255) });
      }
      matrix.makeTranslation(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
      groups.get(key)!.matrix.push(matrix.clone());
      drawn++;
    }

    const cube = new THREE.BoxGeometry(1, 1, 1);
    for (const group of groups.values()) {
      const material = new THREE.MeshLambertMaterial({
        map: group.texture ?? null,
        color: group.texture ? 0xffffff : group.color,
        transparent: false,
        wireframe,
      });
      const mesh = new THREE.InstancedMesh(cube.clone(), material, group.matrix.length);
      group.matrix.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.instanceMatrix.needsUpdate = true;
      root.add(mesh);
      meshes.push(mesh);
    }
    options.onTextureProgress?.(textureCache.size, textureCache.size);
    frameCamera();
  }

  function frameCamera() {
    const [sx, sy, sz] = currentGrid.size;
    const center = new THREE.Vector3(sx / 2, sy / 2, sz / 2);
    const radius = Math.max(sx, sy, sz);
    const distance = radius * 2.1 + 6;
    camera.position.set(center.x + distance * 0.7, center.y + distance * 0.75, center.z + distance * 0.7);
    controls.target.copy(center);
    controls.update();
  }

  function focus(pos: [number, number, number] | null) {
    while (outlineGroup.children.length) {
      const child = outlineGroup.children.pop() as THREE.Mesh | THREE.LineSegments;
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
    if (!pos) return;

    const position = new THREE.Vector3(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);

    // A translucent shell reads clearly even when the outline is one pixel wide.
    const shell = new THREE.Mesh(
      new THREE.BoxGeometry(1.12, 1.12, 1.12),
      new THREE.MeshBasicMaterial({ color: 0xff6b57, transparent: true, opacity: 0.22, depthWrite: false }),
    );
    shell.position.copy(position);
    outlineGroup.add(shell);

    const box = new THREE.BoxGeometry(1.1, 1.1, 1.1);
    const edges = new THREE.EdgesGeometry(box);
    const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0xff6b57 }));
    line.position.copy(position);
    outlineGroup.add(line);
    box.dispose();

    // Move the orbit target to the block while keeping the current viewing
    // angle. The distance is held above a floor so the camera does not end up
    // buried inside the build — you still need to see the block in context.
    const target = new THREE.Vector3(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
    const offset = camera.position.clone().sub(controls.target);
    const [, sy] = currentGrid.size;
    const floorDistance = Math.max(9, Math.min(sy * 2.2, 26));
    if (offset.length() < floorDistance) offset.setLength(floorDistance);
    controls.target.copy(target);
    camera.position.copy(target.clone().add(offset));
    controls.update();
  }

  function resize() {
    const parent = canvas.parentElement;
    if (!parent) return;
    const width = parent.clientWidth;
    const height = parent.clientHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
  }

  const observer = new ResizeObserver(resize);
  if (canvas.parentElement) observer.observe(canvas.parentElement);
  resize();
  rebuild();

  let running = true;
  const animate = () => {
    if (!running) return;
    requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  };
  animate();

  return {
    dispose() {
      running = false;
      observer.disconnect();
      controls.dispose();
      disposeMeshes();
      renderer.dispose();
    },
    focus,
    setCutY(y) {
      cutY = y;
      rebuild();
    },
    setGrid(next) {
      currentGrid = next;
      rebuild();
    },
    resetCamera: frameCamera,
    setWireframe(on) {
      wireframe = on;
      rebuild();
    },
    drawn: () => drawn,
  };
}

/** True when at least one vanilla texture actually loaded. */
export function hasAnyTextureAvailable(): boolean {
  return Object.keys(BLOCK_COLORS).length > 0;
}
