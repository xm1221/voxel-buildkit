/**
 * Voxel renderer with real block geometry.
 *
 * Blocks are batched by (model, blockstate rotation) into one shared
 * `BufferGeometry` with a material group per face texture, then drawn with
 * `InstancedMesh`, so a 3000-block build stays a handful of draw calls while a
 * crafting table still gets four different textures.
 *
 * Interaction lives here too: raycast picking, hover highlight, camera presets,
 * keyboard pan, and the cut plane.
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { blockColor, isInvisible, type StructureGrid } from "@voxel-buildkit/core";
import {
  buildGeometry,
  hiddenFaces,
  materialsFor,
  needsFallbackBox,
  requestTexture,
  resolveModels,
  setTextureLoader,
  type GeometryTable,
} from "./geometry";
import { isFullSolidName } from "@voxel-buildkit/core";

export type CameraPreset = "iso" | "top" | "front";

export interface PickedBlock {
  pos: [number, number, number];
  block: string;
  props: Record<string, string>;
}

export interface RendererStats {
  drawn: number;
  drawCalls: number;
  triangles: number;
  fps: number;
}

export interface RendererHandle {
  dispose: () => void;
  focus: (pos: [number, number, number] | null) => void;
  setCutY: (y: number | null) => void;
  setSliceOnly: (y: number | null) => void;
  setGrid: (grid: StructureGrid) => void;
  resetCamera: () => void;
  setCamera: (preset: CameraPreset) => void;
  setWireframe: (on: boolean) => void;
  setGeometryTable: (table: GeometryTable | null) => void;
  stats: () => RendererStats;
  panBy: (dx: number, dy: number, step?: number) => void;
  adjustCut: (delta: number) => number | null;
}

export interface RendererOptions {
  textureBase: string | null;
  onPick?: (picked: PickedBlock | null) => void;
  onHover?: (picked: PickedBlock | null) => void;
  /** Called when the keyboard changes the cut plane. */
  onCutChange?: (y: number | null) => void;
}

export function createRenderer(canvas: HTMLCanvasElement, grid: StructureGrid, options: RendererOptions): RendererHandle {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x16181e, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.minDistance = 3;
  controls.maxDistance = 800;
  // Left drag orbits, middle zooms, right drags to pan. Explicit, because the
  // default hides panning behind a modifier nobody discovers.
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  // One finger orbits; two fingers zoom and pan — this is what makes it usable on
  // a phone.
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
  keyLight.position.set(0.6, 1.2, 0.9);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xbccaff, 0.5);
  fillLight.position.set(-0.8, 0.5, -0.7);
  scene.add(fillLight);

  const root = new THREE.Group();
  scene.add(root);
  const outlineGroup = new THREE.Group();
  scene.add(outlineGroup);

  const loader = new THREE.TextureLoader();
  setTextureLoader(loader);

  let geometryTable: GeometryTable | null = null;
  let currentGrid = grid;
  let cutY: number | null = null;
  let sliceOnly: number | null = null;
  let wireframe = false;
  let meshes: THREE.InstancedMesh[] = [];
  let drawn = 0;
  let triangleCount = 0;
  let selected: [number, number, number] | null = null;
  let hovered: [number, number, number] | null = null;

  /** InstancedMesh name → the block position behind each instance. */
  const instanceLookup = new Map<string, Array<[number, number, number]>>();

  /** Shared geometry, keyed by model + rotation. Never disposed on rebuild. */
  const geometryCache = new Map<string, { geometry: THREE.BufferGeometry; groupTextures: string[] }>();
  let rebuildQueued = false;

  function queueRebuild() {
    if (rebuildQueued) return;
    rebuildQueued = true;
    // Textures arrive one at a time; batch the rebuilds into one frame.
    requestAnimationFrame(() => {
      rebuildQueued = false;
      rebuild();
    });
  }

  function disposeInstanceMeshes() {
    for (const mesh of meshes) {
      root.remove(mesh);
      mesh.dispose();
      // materialsFor() builds a fresh material set on every rebuild, and every
      // texture arrival triggers a rebuild, so skipping this leaked one full set of
      // materials per texture. The `map` inside them is the shared, cached texture
      // and must NOT be disposed here.
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of mats) material.dispose();
    }
    meshes = [];
    instanceLookup.clear();
  }

  function isVisibleY(y: number): boolean {
    if (sliceOnly !== null) return y === sliceOnly;
    if (cutY !== null) return y <= cutY;
    return true;
  }

  // ── build ─────────────────────────────────────────────────────────────────

  /** Ask for every texture once. New arrivals trigger a batched rebuild. */
  function warmTextures() {
    if (!options.textureBase || !geometryTable) return;
    for (const name of geometryTable.textures) requestTexture(options.textureBase, name, queueRebuild);
  }

  function rebuild() {
    disposeInstanceMeshes();
    drawn = 0;
    triangleCount = 0;
    warmTextures();

    const buckets = new Map<
      string,
      { geometry: THREE.BufferGeometry; groupTextures: string[]; matrices: THREE.Matrix4[]; positions: Array<[number, number, number]> }
    >();
    const matrix = new THREE.Matrix4();


    for (const [pos, cell] of currentGrid.entries()) {
      if (isInvisible(cell.name)) continue;
      if (!isVisibleY(pos[1])) continue;

      let key: string | null = null;
      let entry: { geometry: THREE.BufferGeometry; groupTextures: string[] } | null = null;

      if (geometryTable && !needsFallbackBox(geometryTable, cell.name)) {
        const models = resolveModels(geometryTable, cell.name, cell.props);
        if (models.length) {
          // Skip faces buried against a solid neighbour. The mask becomes part of
          // the batch key, so blocks sharing a model but differing in exposure
          // still batch together (at most 64 masks per model).
          // A neighbour that the cut plane has hidden is air as far as the visible
          // scene is concerned. Without this the faces on the cut surface were culled
          // against blocks nobody could see, and the slice rendered hollow.
          const hidden = hiddenFaces((dx, dy, dz) => {
            const ny = pos[1] + dy;
            if (!isVisibleY(ny)) return false;
            const neighbour = currentGrid.nameAt(pos[0] + dx, ny, pos[2] + dz);
            return isFullSolidName(neighbour);
          });
          const maskKey = [...hidden].sort((a, b) => a - b).join("");
          const parts: Array<{ geometry: THREE.BufferGeometry; groupTextures: string[] }> = [];
          for (const model of models) {
            const cacheKey = `${model.m}|${model.x ?? 0}|${model.y ?? 0}|${model.u ?? 0}|${maskKey}`;
            let built = geometryCache.get(cacheKey);
            if (!built) {
              built = buildGeometry(geometryTable, model.m, model.x ?? 0, model.y ?? 0, Boolean(model.u), hidden);
              // An interior block can have every face hidden; nothing to draw.
              if (built.geometry.getAttribute("position").count === 0) continue;
              geometryCache.set(cacheKey, built);
            }
            parts.push(built);
          }
          if (parts.length) {
            // The batch key must be the exact hidden-face mask, not a count of it.
            //
            // Two blocks with the same model and the same NUMBER of hidden faces but
            // in different DIRECTIONS were merged into one bucket here, and every
            // instance then drew the first block's geometry. A plank with its
            // eastern neighbour solid and a plank with its western neighbour solid
            // both hid one face, so they shared a bucket and one of them lost a face
            // that was actually exposed. The mask has at most 64 values per model,
            // which is a fine bucket count.
            key = `g:${models.map((m) => `${m.m}|${m.x ?? 0}|${m.y ?? 0}`).join("+")}|h${maskKey}`;
            entry = parts.length === 1 ? parts[0] : mergeParts(parts, key);
          }
        }
      }

      if (!entry || !key) {
        // Fallback: one solid coloured box, for engine-rendered blocks (chests,
        // banners, heads) and anything whose geometry we could not resolve.
        key = `box:${cell.name}`;
        let built = geometryCache.get(key);
        if (!built) {
          built = buildFallbackBox(cell.name);
          geometryCache.set(key, built);
        }
        entry = built;
      }

      if (!buckets.has(key)) {
        buckets.set(key, { geometry: entry.geometry, groupTextures: entry.groupTextures, matrices: [], positions: [] });
      }
      matrix.makeTranslation(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
      buckets.get(key)!.matrices.push(matrix.clone());
      buckets.get(key)!.positions.push(pos);
    }

    for (const [name, bucket] of buckets) {
      const materials = materialsFor(bucket.groupTextures).map((material) => {
        (material as THREE.MeshLambertMaterial).wireframe = wireframe;
        return material;
      });
      const mesh = new THREE.InstancedMesh(bucket.geometry, materials, bucket.matrices.length);
      bucket.matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.name = name;
      // InstancedMesh derives its bounding volume from the *geometry*, which is
      // centred on the origin, not from where the instances actually sit. A
      // structure whose blocks are all away from the origin would therefore be
      // frustum-culled and render as an empty viewport (with the triangle counter
      // still reporting the draw). The instance counts here are small, so simply
      // skipping the cull is the correct fix.
      mesh.frustumCulled = false;
      mesh.computeBoundingSphere();
      root.add(mesh);
      meshes.push(mesh);
      instanceLookup.set(name, bucket.positions);
      drawn += bucket.matrices.length;
      triangleCount += ((bucket.geometry.index?.count ?? 0) / 3) * bucket.matrices.length;
    }

    refreshOutlines();
    if (drawn > 0 && !cameraFramed) {
      cameraFramed = true;
      frameCamera();
    }
  }

  /**
   * Merge multipart model parts into one geometry, so one block stays one instance.
   *
   * The material groups are not optional. `InstancedMesh` is given an ARRAY of
   * materials here, and three.js only draws a geometry whose group list is non-empty
   * when the material is an array — with no groups it silently renders nothing.
   * That is exactly why fences, walls, glass panes, iron bars and redstone used to
   * be invisible while single-part blocks were fine: only a block that matched two
   * or more multipart branches ends up on this path.
   *
   * Each source part contributes one contiguous index range per texture group, and
   * `groupTextures` is laid out in the same order, so material index N lines up with
   * the Nth texture.
   */
  function mergeParts(parts: Array<{ geometry: THREE.BufferGeometry; groupTextures: string[] }>, key: string) {
    const cached = geometryCache.get(key);
    if (cached) return cached;

    const positions: number[] = [];
    const uvs: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const groupTextures: string[] = [];
    const groups: Array<{ start: number; count: number; materialIndex: number }> = [];
    let vertexOffset = 0;
    let indexOffset = 0;
    let materialIndex = 0;

    for (const part of parts) {
      const position = part.geometry.getAttribute("position");
      const uv = part.geometry.getAttribute("uv");
      const normal = part.geometry.getAttribute("normal");
      const index = part.geometry.index!;
      for (let i = 0; i < position.count; i++) {
        positions.push(position.getX(i), position.getY(i), position.getZ(i));
        uvs.push(uv.getX(i), uv.getY(i));
        normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      }
      for (let i = 0; i < index.count; i++) indices.push(index.getX(i) + vertexOffset);

      // Mirror the source geometry's own group layout; fall back to one group for
      // the whole part if it had none.
      const sourceGroups = part.geometry.groups;
      if (sourceGroups.length) {
        for (const group of sourceGroups) {
          groups.push({ start: indexOffset + group.start, count: group.count, materialIndex });
          materialIndex++;
        }
      } else {
        groups.push({ start: indexOffset, count: index.count, materialIndex });
        materialIndex++;
      }

      indexOffset += index.count;
      vertexOffset += position.count;
      groupTextures.push(...part.groupTextures);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geometry.setIndex(indices);
    for (const group of groups) geometry.addGroup(group.start, group.count, group.materialIndex);

    const merged = { geometry, groupTextures };
    geometryCache.set(key, merged);
    return merged;
  }

  function buildFallbackBox(name: string) {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    // groupTextures empty → materialsFor would return nothing, so give the box a
    // single material directly through a sentinel texture name that cannot exist.
    return { geometry, groupTextures: [`__solid__:${name}`] };
  }

  // ── outlines ──────────────────────────────────────────────────────────────

  const HOVER_COLOR = 0x7fb0ff;
  const SELECT_COLOR = 0xff6b57;

  function clearOutline(color: number) {
    for (let i = outlineGroup.children.length - 1; i >= 0; i--) {
      const child = outlineGroup.children[i];
      if (child.userData.color !== color) continue;
      outlineGroup.remove(child);
      (child as THREE.Mesh).geometry.dispose();
      ((child as THREE.Mesh).material as THREE.Material).dispose();
    }
  }

  function drawOutline(pos: [number, number, number], color: number, opacity: number) {
    clearOutline(color);
    const shell = new THREE.Mesh(
      new THREE.BoxGeometry(1.06, 1.06, 1.06),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
    );
    shell.position.set(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
    shell.userData.color = color;
    outlineGroup.add(shell);

    const line = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.04, 1.04, 1.04)),
      new THREE.LineBasicMaterial({ color }),
    );
    line.position.copy(shell.position);
    line.userData.color = color;
    outlineGroup.add(line);
  }

  function refreshOutlines() {
    clearOutline(HOVER_COLOR);
    clearOutline(SELECT_COLOR);
    if (hovered && !samePos(hovered, selected)) drawOutline(hovered, HOVER_COLOR, 0.14);
    if (selected) drawOutline(selected, SELECT_COLOR, 0.22);
  }

  function samePos(a: [number, number, number] | null, b: [number, number, number] | null): boolean {
    return !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  }

  // ── picking ───────────────────────────────────────────────────────────────

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function pickAt(clientX: number, clientY: number): PickedBlock | null {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    const hits = raycaster.intersectObjects(meshes, false);
    for (const hit of hits) {
      const mesh = hit.object as THREE.InstancedMesh;
      if (hit.instanceId === undefined) continue;
      const record = instanceLookup.get(mesh.name)?.[hit.instanceId];
      if (!record) continue;
      const cell = currentGrid.get(...record);
      return { pos: record, block: cell.name, props: { ...cell.props } };
    }
    return null;
  }

  // ── pointer handling ──────────────────────────────────────────────────────

  let downAt: { x: number; y: number } | null = null;
  let dragging = false;

  const onPointerDown = (event: PointerEvent) => {
    downAt = { x: event.clientX, y: event.clientY };
    dragging = false;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (downAt && Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 4) dragging = true;
    if (dragging) {
      if (hovered) {
        hovered = null;
        refreshOutlines();
        options.onHover?.(null);
      }
      return;
    }
    const picked = pickAt(event.clientX, event.clientY);
    const next = picked?.pos ?? null;
    if (!samePos(next, hovered)) {
      hovered = next;
      refreshOutlines();
      options.onHover?.(picked);
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    const wasDragging = dragging;
    downAt = null;
    dragging = false;
    if (wasDragging || event.button !== 0) return;
    options.onPick?.(pickAt(event.clientX, event.clientY));
  };

  const onPointerLeave = () => {
    if (!hovered) return;
    hovered = null;
    refreshOutlines();
    options.onHover?.(null);
  };

  // Right-drag pans, so the browser context menu has to go.
  const onContextMenu = (event: Event) => event.preventDefault();

  // ── keyboard ──────────────────────────────────────────────────────────────

  function isTypingTarget(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null;
    if (!element) return false;
    return (
      element.tagName === "INPUT" ||
      element.tagName === "TEXTAREA" ||
      element.tagName === "SELECT" ||
      element.isContentEditable === true
    );
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // Never steal keys from a focused input; typing a number must not pan.
    if (isTypingTarget(event.target)) return;

    const step = controls.target.distanceTo(camera.position) * 0.12;
    switch (event.key) {
      case "w":
      case "W":
      case "ArrowUp":
        panBy(0, 1, step);
        break;
      case "s":
      case "S":
      case "ArrowDown":
        panBy(0, -1, step);
        break;
      case "a":
      case "A":
      case "ArrowLeft":
        panBy(-1, 0, step);
        break;
      case "d":
      case "D":
      case "ArrowRight":
        panBy(1, 0, step);
        break;
      case "q":
      case "Q":
      case "PageDown":
        options.onCutChange?.(adjustCut(-1));
        break;
      case "e":
      case "E":
      case "PageUp":
        options.onCutChange?.(adjustCut(1));
        break;
      case "r":
      case "R":
        frameCamera();
        break;
      case "Escape":
        selected = null;
        refreshOutlines();
        options.onPick?.(null);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("keydown", onKeyDown);

  // ── camera ────────────────────────────────────────────────────────────────

  let cameraFramed = false;

  /**
   * Bounds of what is actually drawn, not of the declared size.
   *
   * A structure can be 21x8x17 with content only in one corner; framing the
   * declared size then centres the camera on empty space. Using the drawn cells
   * also keeps a flat 3x1x3 patch from being framed as if it were 3 metres tall.
   */
  function sceneBounds() {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const [pos, cell] of currentGrid.entries()) {
      if (isInvisible(cell.name)) continue;
      if (!isVisibleY(pos[1])) continue;
      minX = Math.min(minX, pos[0]); maxX = Math.max(maxX, pos[0] + 1);
      minY = Math.min(minY, pos[1]); maxY = Math.max(maxY, pos[1] + 1);
      minZ = Math.min(minZ, pos[2]); maxZ = Math.max(maxZ, pos[2] + 1);
    }
    if (!Number.isFinite(minX)) {
      const [sx, sy, sz] = currentGrid.size;
      return { center: new THREE.Vector3(sx / 2, sy / 2, sz / 2), radius: Math.max(sx, sy, sz, 4) };
    }
    const center = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
    const radius = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 3);
    return { center, radius };
  }

  function frameCamera() {
    const { center, radius } = sceneBounds();
    const distance = radius * 1.75 + 8;
    camera.up.set(0, 1, 0);
    camera.position.set(center.x + distance * 0.7, center.y + distance * 0.68, center.z + distance * 0.7);
    controls.target.copy(center);
    controls.update();
  }

  function setCamera(preset: CameraPreset) {
    const { center, radius } = sceneBounds();
    const distance = radius * 1.75 + 8;
    if (preset === "top") {
      camera.up.set(0, 0, -1);
      camera.position.set(center.x, center.y + distance, center.z);
    } else if (preset === "front") {
      camera.up.set(0, 1, 0);
      camera.position.set(center.x, center.y, center.z + distance);
    } else {
      camera.up.set(0, 1, 0);
      camera.position.set(center.x + distance * 0.7, center.y + distance * 0.68, center.z + distance * 0.7);
    }
    controls.target.copy(center);
    controls.update();
  }

  function panBy(x: number, y: number, step?: number) {
    const amount = step ?? controls.target.distanceTo(camera.position) * 0.12;
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    const forward = new THREE.Vector3();
    camera.matrixWorld.extractBasis(right, up, forward);
    const delta = new THREE.Vector3().addScaledVector(right, x * amount).addScaledVector(up, y * amount);
    controls.target.add(delta);
    camera.position.add(delta);
    controls.update();
  }

  function adjustCut(delta: number): number | null {
    const max = currentGrid.sy - 1;
    const base = cutY ?? max;
    const next = Math.max(0, Math.min(max, base + delta));
    cutY = next >= max ? null : next;
    rebuild();
    return cutY;
  }

  function focus(pos: [number, number, number] | null) {
    selected = pos;
    refreshOutlines();
    if (!pos) return;
    const target = new THREE.Vector3(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
    const offset = camera.position.clone().sub(controls.target);
    const floor = Math.max(9, Math.min(currentGrid.sy * 2.2, 26));
    if (offset.length() < floor) offset.setLength(floor);
    controls.target.copy(target);
    camera.position.copy(target.clone().add(offset));
    controls.update();
  }

  // ── resize + loop ─────────────────────────────────────────────────────────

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

  let running = true;
  let frames = 0;
  let fps = 0;
  let lastFpsAt = performance.now();

  const animate = () => {
    if (!running) return;
    requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
    frames++;
    const now = performance.now();
    if (now - lastFpsAt >= 500) {
      fps = Math.round((frames * 1000) / (now - lastFpsAt));
      frames = 0;
      lastFpsAt = now;
    }
  };
  animate();
  rebuild();

  /**
   * Test affordance: place the camera exactly.
   *
   * The renderer tests and the documentation screenshots need a specific viewpoint.
   * Driving that with synthetic pointer drags is not reproducible — damping and the
   * orbit radius mean two runs never land on the same frame.
   */
  (window as unknown as Record<string, unknown>).__voxelSetCamera = (spec: {
    position: [number, number, number];
    target: [number, number, number];
  }) => {
    camera.position.set(...spec.position);
    controls.target.set(...spec.target);
    camera.up.set(0, 1, 0);
    controls.update();
  };

  /**
   * Test hook: the renderer's real state.
   *
   * `renderer.info` is the authoritative source for draw calls and GPU memory —
   * `meshes.length` undercounts calls (three.js issues one per material group) and
   * says nothing about leaked materials. Harmless in production: a plain function
   * on window.
   */
  (window as unknown as Record<string, unknown>).__voxelDebug = () => ({
    camera: camera.position.toArray().map((v) => +v.toFixed(2)),
    target: controls.target.toArray().map((v) => +v.toFixed(2)),
    aspect: +camera.aspect.toFixed(3),
    fov: camera.fov,
    near: camera.near,
    far: camera.far,
    meshes: meshes.map((m) => ({
      name: m.name,
      count: m.count,
      visible: m.visible,
      frustumCulled: m.frustumCulled,
      bbox: (() => {
        const g = m.geometry;
        g.computeBoundingBox();
        const b = g.boundingBox;
        return b ? [b.min.toArray().map(v=>+v.toFixed(2)), b.max.toArray().map(v=>+v.toFixed(2))] : null;
      })(),
    })),
    drawn,
    drawCalls: renderer.info.render.calls,
    renderTriangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    programs: renderer.info.programs?.length ?? 0,
  });

  return {
    dispose() {
      running = false;
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
      controls.dispose();
      disposeInstanceMeshes();
      for (const cached of geometryCache.values()) cached.geometry.dispose();
      geometryCache.clear();
      renderer.dispose();
    },
    focus,
    setCutY(y) {
      cutY = y;
      sliceOnly = null;
      rebuild();
    },
    setSliceOnly(y) {
      sliceOnly = y;
      rebuild();
    },
    setGrid(next) {
      currentGrid = next;
      cameraFramed = false;
      // Drop cached geometry from the previous structure before measuring bounds,
      // otherwise the camera frames the old extent.
      rebuild();
      frameCamera();
    },
    resetCamera: frameCamera,
    setCamera,
    setWireframe(on) {
      wireframe = on;
      rebuild();
    },
    setGeometryTable(table) {
      geometryTable = table;
      rebuild();
    },
    stats: () => ({
      drawn,
      // Read the real counter: one draw call per material group, not per mesh.
      drawCalls: renderer.info.render.calls,
      triangles: Math.round(triangleCount),
      fps,
    }),
    panBy,
    adjustCut,
  };
}

