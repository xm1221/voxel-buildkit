import { useEffect, useMemo, useRef, useState } from "react";
import {
  NotNbtError,
  RULES,
  StructureGrid,
  TEMPLATES,
  applyFixes,
  decodeNbt,
  encodeNbt,
  isInvisible,
  validateStructure,
  type Finding,
} from "@voxel-buildkit/core";
import {
  createRenderer,
  defaultSliceLayerY,
  type CameraPreset,
  type PickedBlock,
  type RendererHandle,
} from "./renderer";
import type { GeometryTable } from "./geometry";
import { chooseLocale, htmlLang, LOCALE_STORAGE_KEY, prettyBlock, ruleLabel, t, type Locale } from "./i18n";
import {
  countDisabled,
  effectiveOption,
  effectiveSeverity,
  exportConfig,
  groupRules,
  importConfig,
  ensureVanillaBlockCatalog,
  readOverrides,
  toResolvedConfig,
  writeOverrides,
  type RuleOverrides,
} from "./rules-state";
import "./styles.css";

/** Newest DataVersion this build has been tested against. */
const MAX_DATA_VERSION = 5023;

/** localStorage flag for the first-run controls overlay. */
const TOUR_KEY = "voxel-buildkit.tour.seen";

interface LoadedStructure {
  name: string;
  grid: StructureGrid;
  bytes: Uint8Array;
}

interface FixEntry {
  code: string;
  pos: [number, number, number];
  description: string;
}

export function App() {
  const [locale, setLocale] = useState<Locale>("zh");
  const [loaded, setLoaded] = useState<LoadedStructure | null>(null);
  const [error, setError] = useState<{ message: string; hint: string } | null>(null);
  const [textureBase, setTextureBase] = useState<string | null>(null);
  const [textureState, setTextureState] = useState<"loading" | "ready" | "missing">("loading");
  const [overrides, setOverrides] = useState<RuleOverrides>({ preset: "recommended", severities: {}, options: {} });
  const [rulesOpen, setRulesOpen] = useState(false);
  const [cutY, setCutY] = useState<number | null>(null);
  const [selected, setSelected] = useState<[number, number, number] | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [fixLog, setFixLog] = useState<FixEntry[] | null>(null);
  const [undoStack, setUndoStack] = useState<StructureGrid[]>([]);
  const [panelOpen, setPanelOpen] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedBlock | null>(null);
  const [hovered, setHovered] = useState<PickedBlock | null>(null);
  const [sliceOnly, setSliceOnly] = useState(false);
  const [geometry, setGeometry] = useState<GeometryTable | null>(null);
  const [geometryState, setGeometryState] = useState<"loading" | "ready" | "missing">("loading");
  const [perf, setPerf] = useState({ drawn: 0, drawCalls: 0, triangles: 0, fps: 0 });
  const [tourOpen, setTourOpen] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<RendererHandle | null>(null);
  const perfTimerRef = useRef<number | null>(null);
  const lastTextureBaseRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const configInputRef = useRef<HTMLInputElement>(null);

  const applyViewportToRenderer = (handle: RendererHandle) => {
    handle.setWireframe(wireframe);
    if (!loaded) return;
    if (sliceOnly) {
      handle.setSliceOnly(cutY ?? defaultSliceLayerY(loaded.grid));
    } else {
      handle.setCutY(cutY);
    }
  };

  // ── boot: locale + rules + texture probe ──────────────────────────────────
  useEffect(() => {
    setLocale(chooseLocale(localStorage.getItem(LOCALE_STORAGE_KEY), navigator.language));
  }, []);

  useEffect(() => {
    document.documentElement.lang = htmlLang(locale);
    document.title = t(locale, "metaTitle");
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      /* private mode */
    }
  }, [locale]);

  useEffect(() => {
    setOverrides(readOverrides());
  }, []);

  useEffect(() => {
    writeOverrides(overrides);
  }, [overrides]);

  // Probe for fetched textures. A missing asset tree is expected on a fresh
  // clone, so this must not be an error — the panel degrades to palette colours.
  //
  // Important: a static host with an SPA fallback answers 200 for a *missing*
  // PNG by serving index.html. Checking `response.ok` alone would then report
  // "textures ready" and every block would render as a broken image. So the
  // content type decides.
  useEffect(() => {
    const base = `${import.meta.env.BASE_URL}vanilla/26.3`;
    let cancelled = false;
    fetch(`${base}/block/stone.png`, { method: "HEAD" })
      .then((response) => {
        if (cancelled) return;
        const type = response.headers.get("content-type") ?? "";
        if (response.ok && type.startsWith("image/")) {
          setTextureBase(base);
          setTextureState("ready");
        } else {
          setTextureBase(null);
          setTextureState("missing");
        }
      })
      .catch(() => {
        if (cancelled) return;
        setTextureBase(null);
        setTextureState("missing");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load the generated block geometry table. It is ~150 KB gzipped and fetched
  // separately from the JS bundle, so the panel still starts instantly.
  useEffect(() => {
    let cancelled = false;
    fetch(`${import.meta.env.BASE_URL}geometry/blocks-26.3.json`)
      .then((response) => {
        const type = response.headers.get("content-type") ?? "";
        if (!response.ok || !type.includes("json")) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((table: GeometryTable) => {
        if (cancelled) return;
        setGeometry(table);
        setGeometryState("ready");
      })
      .catch(() => {
        if (cancelled) return;
        setGeometry(null);
        setGeometryState("missing");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // First-run controls overlay, remembered in localStorage.
  useEffect(() => {
    try {
      if (!localStorage.getItem(TOUR_KEY)) setTourOpen(true);
    } catch {
      /* private mode: show nothing extra */
    }
  }, []);

  // ── renderer lifecycle ────────────────────────────────────────────────────
  useEffect(() => {
    if (!loaded || !canvasRef.current) {
      if (perfTimerRef.current !== null) {
        window.clearInterval(perfTimerRef.current);
        perfTimerRef.current = null;
      }
      rendererRef.current?.dispose();
      rendererRef.current = null;
      lastTextureBaseRef.current = null;
      return;
    }

    const textureChanged = rendererRef.current !== null && lastTextureBaseRef.current !== textureBase;
    if (rendererRef.current && !textureChanged) {
      rendererRef.current.setGrid(loaded.grid);
      applyViewportToRenderer(rendererRef.current);
      rendererRef.current.setGeometryTable(geometry);
      return;
    }

    if (rendererRef.current) {
      if (perfTimerRef.current !== null) {
        window.clearInterval(perfTimerRef.current);
        perfTimerRef.current = null;
      }
      rendererRef.current.dispose();
      rendererRef.current = null;
    }

    const handle = createRenderer(canvasRef.current, loaded.grid, {
      textureBase,
      onPick: (block) => setPicked(block),
      onHover: (block) => setHovered(block),
      onCutChange: (y) => setCutY(y),
    });
    rendererRef.current = handle;
    lastTextureBaseRef.current = textureBase;
    handle.setGeometryTable(geometry);
    applyViewportToRenderer(handle);
    perfTimerRef.current = window.setInterval(() => setPerf(handle.stats()), 600);

    return () => {
      if (perfTimerRef.current !== null) {
        window.clearInterval(perfTimerRef.current);
        perfTimerRef.current = null;
      }
      handle.dispose();
      rendererRef.current = null;
    };
  }, [loaded, textureBase]);

  // Hand the geometry table over once it has loaded (and on every new structure).
  useEffect(() => {
    rendererRef.current?.setGeometryTable(geometry);
  }, [geometry, loaded]);

  useEffect(() => {
    if (!rendererRef.current || !loaded) return;
    applyViewportToRenderer(rendererRef.current);
  }, [cutY, sliceOnly, wireframe, loaded]);


  // Selecting an issue moves the camera AND opens the inspector for that block,
  // so clicking "door is missing its other half" tells you which door, with its
  // blockstate, in the same gesture.
  useEffect(() => {
    rendererRef.current?.focus(selected);
    if (!selected || !loaded) {
      setPicked(null);
      return;
    }
    const cell = loaded.grid.get(...selected);
    if (!cell || isInvisible(cell.name)) {
      setPicked(null);
      return;
    }
    setPicked({ pos: selected, block: cell.name, props: { ...cell.props } });
  }, [selected, loaded]);

  // ── validation ────────────────────────────────────────────────────────────
  const config = useMemo(() => toResolvedConfig(overrides), [overrides]);
  const report = useMemo(() => {
    if (!loaded) return null;
    ensureVanillaBlockCatalog();
    return validateStructure(loaded.grid, { locale, config });
  }, [loaded, locale, config]);

  const stats = loaded?.grid.summary();
  const disabledCount = countDisabled(overrides);

  // ── file handling ─────────────────────────────────────────────────────────
  async function acceptFile(file: File) {
    setError(null);
    setFixLog(null);
    setUndoStack([]);
    setSelected(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeNbt(bytes);
      const grid = StructureGrid.fromRoot(decoded.root);
      if (grid.meta.dataVersion > MAX_DATA_VERSION) {
        // A warning, not a hard failure: the file still opens.
        setToast(
          t(locale, "errTooNew", { max: MAX_DATA_VERSION, got: grid.meta.dataVersion }) +
            " " +
            t(locale, "errTooNewHint"),
        );
      }
      setCutY(null);
      setLoaded({ name: file.name, grid, bytes });
    } catch (caught) {
      if (caught instanceof NotNbtError) {
        const key =
          caught.hint === "snbt-or-json-text"
            ? "errSnbt"
            : caught.hint === "gzip-header-but-broken" || caught.hint === "corrupt-payload"
              ? "errCorrupt"
              : "errNotNbt";
        const hintKey =
          caught.hint === "snbt-or-json-text" ? "errSnbtHint" : caught.hint === "corrupt-payload" ? "errCorruptHint" : "errNotNbtHint";
        setError({ message: t(locale, key), hint: t(locale, hintKey) });
      } else {
        setError({ message: t(locale, "errUnknown", { message: (caught as Error).message }), hint: "" });
      }
    }
  }

  function useTemplate(id: string) {
    const template = TEMPLATES.find((item) => item.id === id);
    if (!template) return;
    const grid = template.build();
    setError(null);
    setFixLog(null);
    setUndoStack([]);
    setSelected(null);
    setCutY(null);
    setLoaded({ name: `${template.id}.nbt`, grid, bytes: encodeNbt(grid.toRoot(), { compression: "gzip" }) });
  }

  function runFix() {
    if (!loaded) return;
    const snapshot = loaded.grid.clone();
    const result = applyFixes(loaded.grid, {
      locale,
      config: {
        ...config,
        severities: new Map([...config.severities.entries()].filter(([, sev]) => sev === "error")),
      },
      skip: config.disabledRules,
    });
    setUndoStack((stack) => [...stack, snapshot]);
    setFixLog(result.changes.map((c) => ({ code: c.code, pos: c.pos, description: c.description })));
    setLoaded({ ...loaded });
    rendererRef.current?.setGrid(loaded.grid);
    setSelected(null);
  }

  function undo() {
    if (!loaded || !undoStack.length) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    setFixLog(null);
    setLoaded({ ...loaded, grid: previous });
    rendererRef.current?.setGrid(previous);
    setSelected(null);
  }

  function exportNbt() {
    if (!loaded) return;
    const bytes = encodeNbt(loaded.grid.toRoot(), { compression: "gzip" });
    const base = loaded.name.replace(/\.nbt$/i, "");
    const modified = fixLog?.length ? ".fixed" : "";
    download(`${base}${modified}.nbt`, bytes, "application/octet-stream");
    setToast(t(locale, "exported", { name: `${base}${modified}.nbt` }));
  }

  function exportRules() {
    download(".voxelbuildkit.json", exportConfig(overrides), "application/json");
  }

  async function importRules(file: File) {
    const text = await file.text();
    const result = importConfig(text);
    if (result.error) {
      setToast(result.error);
      return;
    }
    setOverrides(result.overrides);
    setToast(`OK · ${result.overrides.preset}`);
  }

  function dismissTour() {
    setTourOpen(false);
    try {
      localStorage.setItem(TOUR_KEY, "1");
    } catch {
      /* private mode */
    }
  }

  const dropHandlers = {
    onDragOver: (event: React.DragEvent) => {
      event.preventDefault();
      event.currentTarget.classList.add("dragging");
    },
    onDragLeave: (event: React.DragEvent) => {
      event.currentTarget.classList.remove("dragging");
    },
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      event.currentTarget.classList.remove("dragging");
      const file = event.dataTransfer.files?.[0];
      if (file) void acceptFile(file);
    },
  };

  const groups = groupRules(overrides, locale);
  const errors = report?.errors ?? [];
  const warnings = report?.warnings ?? [];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="mark" aria-hidden="true" />
          <span className="name">Voxel Buildkit</span>
          <span className="tag">{t(locale, "tagline")}</span>
        </div>
        <div className="topbar-actions">
          <button className="ghost" onClick={() => setRulesOpen((open) => !open)} aria-expanded={rulesOpen}>
            {locale === "zh" ? `支持 ${RULES.length} 条校验规则` : `${RULES.length} validation rules`}
            {disabledCount > 0 && <span className="badge">{disabledCount} off</span>}
          </button>
          <div className="lang" role="group" aria-label={t(locale, "lang")}>
            <button className={locale === "zh" ? "on" : ""} onClick={() => setLocale("zh")}>
              中
            </button>
            <button className={locale === "en" ? "on" : ""} onClick={() => setLocale("en")}>
              EN
            </button>
          </div>
          <button className="icon" onClick={() => setPanelOpen((o) => !o)} aria-label={t(locale, "panel")}>
            ☰
          </button>
        </div>
      </header>

      {textureState === "missing" && (
        <div className="notice" role="status">
          <strong>{locale === "zh" ? "贴图未加载" : "Textures not loaded"}</strong>
          <span>
            {locale === "zh"
              ? "方块按调色板纯色显示，校验与修复不受影响。想用贴图请运行 pnpm fetch-assets 后重建。"
              : "Blocks use flat palette colours; validation and fixing are unaffected. Run pnpm fetch-assets and rebuild for textures."}
          </span>
        </div>
      )}

      {disabledCount > 0 && (
        <div className="notice warn" role="status">
          <strong>{locale === "zh" ? `当前已关闭 ${disabledCount} 条规则` : `${disabledCount} rule(s) turned off`}</strong>
          <span>{locale === "zh" ? "这些问题不会被报出来。" : "Those problems will not be reported."}</span>
        </div>
      )}

      <main className={panelOpen ? "layout" : "layout panel-collapsed"}>
        <section className="stage">
          {!loaded ? (
            <div className="empty">
              <div className="drop" {...dropHandlers} onClick={() => fileInputRef.current?.click()}>
                <div className="drop-inner">
                  <div className="cube" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                  <h1>{t(locale, "dropTitle")}</h1>
                  <p>{t(locale, "dropHint")}</p>
                  <p className="muted">{t(locale, "dropEmptyHint")}</p>
                </div>
              </div>

              <div className="templates">
                {TEMPLATES.map((template) => (
                  <button key={template.id} className="template" onClick={() => useTemplate(template.id)}>
                    <strong>{locale === "zh" ? template.nameZh : template.nameEn}</strong>
                    <span>{locale === "zh" ? template.blurbZh : template.blurbEn}</span>
                    <em>{t(locale, "useTemplate")}</em>
                  </button>
                ))}
              </div>
              <p className="footnote">
                {t(locale, "offline")} {t(locale, "noAccount")}
              </p>
            </div>
          ) : (
            <div className="viewport-wrap">
              <canvas ref={canvasRef} className="viewport" />
              <div className="viewport-hud">
                <span>{t(locale, "orbitHint")}</span>
                <span className="drawn">{loaded.grid.cells.size} blocks</span>
                {hovered && !picked && (
                  <span className="hover-readout">
                    {prettyBlock(hovered.block)} [{hovered.pos.join(", ")}]
                  </span>
                )}
              </div>
              <div className="viewport-tools">
                <div className="view-presets" role="group">
                  {(["iso", "top", "front"] as CameraPreset[]).map((preset) => (
                    <button
                      key={preset}
                      className="ghost small"
                      data-view={preset}
                      onClick={() => rendererRef.current?.setCamera(preset)}
                    >
                      {preset === "iso" ? t(locale, "viewIso") : preset === "top" ? t(locale, "viewTop") : t(locale, "viewFront")}
                    </button>
                  ))}
                </div>
                <label className="cut">
                  <span>{t(locale, "cutY")}</span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, loaded.grid.sy - 1)}
                    value={cutY ?? loaded.grid.sy - 1}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      setCutY(value >= loaded.grid.sy - 1 ? null : value);
                    }}
                  />
                  <b>{cutY === null ? t(locale, "cutAll") : `y ≤ ${cutY}`}</b>
                </label>
                <label className="slice-toggle" title={t(locale, "sliceHint")}>
                  <input
                    type="checkbox"
                    checked={sliceOnly}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      if (checked && cutY === null && loaded) {
                        setCutY(defaultSliceLayerY(loaded.grid));
                      }
                      setSliceOnly(checked);
                    }}
                  />
                  <span>{t(locale, "sliceMode")}</span>
                </label>
                <button className="ghost small" onClick={() => rendererRef.current?.resetCamera()}>
                  {t(locale, "resetView")}
                </button>
                <button className={`ghost small ${wireframe ? "on" : ""}`} onClick={() => setWireframe((w) => !w)}>
                  {t(locale, "wireframe")}
                </button>
              </div>
              <div className="viewport-perf">
                {t(locale, "perf", { fps: perf.fps, calls: perf.drawCalls, tris: perf.triangles.toLocaleString() })}
                {geometryState === "missing" && <span className="warn-chip">geometry</span>}
              </div>
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".nbt,application/octet-stream"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void acceptFile(file);
              event.target.value = "";
            }}
          />
        </section>

        <aside className="side" aria-hidden={!loaded && !error}>
          {error && (
            <div className="card error">
              <strong>{error.message}</strong>
              {error.hint && <p>{error.hint}</p>}
            </div>
          )}

          {!loaded && !error && (
            <div className="card side-empty">
              <strong>{locale === "zh" ? "还没有结构" : "No structure yet"}</strong>
              <p>
                {locale === "zh"
                  ? "拖一个 .nbt 进来，或者从左边的模板挑一个。"
                  : "Drop a .nbt in, or pick a template on the left."}
              </p>
              <ul>
                <li>{locale === "zh" ? "箱子锁扣、火把依附、门床配对" : "Chest latches, torch mounts, door and bed pairs"}</li>
                <li>{locale === "zh" ? "楼梯拐角、玻璃板连接、树叶 decay" : "Stair corners, pane connections, leaf decay"}</li>
                <li>{locale === "zh" ? "方块实体预算与拼接块一致性" : "Block-entity budget and jigsaw consistency"}</li>
              </ul>
            </div>
          )}

          {loaded && stats && (
            <>
              <div className="card meta">
                <div className="meta-head">
                  <strong title={loaded.name}>{loaded.name}</strong>
                  <button className="ghost tiny" onClick={() => fileInputRef.current?.click()}>
                    {t(locale, "dropReplace")}
                  </button>
                </div>
                <dl className="facts">
                  <div>
                    <dt>{t(locale, "size")}</dt>
                    <dd>{stats.size.join(" × ")}</dd>
                  </div>
                  <div>
                    <dt>{t(locale, "dataVersion")}</dt>
                    <dd>{stats.dataVersion}</dd>
                  </div>
                  <div>
                    <dt>{t(locale, "blocks")}</dt>
                    <dd>{stats.blocks}</dd>
                  </div>
                  <div>
                    <dt>{t(locale, "states")}</dt>
                    <dd>{stats.palette}</dd>
                  </div>
                </dl>
                <div className="budget">
                  <div className="budget-head">
                    <span>{t(locale, "budget")}</span>
                    <span className={stats.blockEntities > effectiveOption(overrides, "blockentity-budget", "max") ? "over" : ""}>
                      {stats.blockEntities} / {effectiveOption(overrides, "blockentity-budget", "max")}
                    </span>
                  </div>
                  <div className="bar">
                    <i
                      style={{
                        width: `${Math.min(100, (stats.blockEntities / Math.max(1, effectiveOption(overrides, "blockentity-budget", "max"))) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              </div>

              {(picked || geometryState === "missing") && (
                <div className="card inspector">
                  {picked ? (
                    <>
                      <div className="inspector-head">
                        <strong>{prettyBlock(picked.block)}</strong>
                        <span className="pos">[{picked.pos.join(", ")}]</span>
                        <button className="ghost tiny" onClick={() => { setPicked(null); rendererRef.current?.focus(null); }}>
                          {t(locale, "clearSelection")}
                        </button>
                      </div>
                      <code className="blockid">{picked.block}</code>
                      <div className="props">
                        <span className="props-label">{t(locale, "properties")}</span>
                        {Object.keys(picked.props).length === 0 ? (
                          <span className="muted">{t(locale, "noProperties")}</span>
                        ) : (
                          <div className="prop-list">
                            {Object.entries(picked.props)
                              .sort(([a], [b]) => a.localeCompare(b))
                              .map(([key, value]) => (
                                <span className="prop" key={key}>
                                  <em>{key}</em>
                                  <b>{value}</b>
                                </span>
                              ))}
                          </div>
                        )}
                      </div>
                      {(() => {
                        const at = (report?.errors ?? []).concat(report?.warnings ?? []).filter(
                          (f) => f.pos && f.pos.every((v, i) => v === picked.pos[i]),
                        );
                        if (!at.length) return null;
                        return (
                          <div className="props">
                            <span className="props-label">{t(locale, "issuesForBlock")}</span>
                            <div className="prop-list">
                              {at.map((finding, index) => (
                                <span className="prop issue" key={index}>
                                  <em>{finding.code}</em>
                                  <b>{ruleLabel(locale, finding.code)}</b>
                                </span>
                              ))}
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  ) : (
                    <>
                      <strong>{t(locale, "geometryMissing")}</strong>
                      <p className="muted">{t(locale, "geometryMissingHint")}</p>
                    </>
                  )}
                </div>
              )}

              <div className="card issues">
                <div className="issues-head">
                  <strong>{t(locale, "issues")}</strong>
                  <span className="muted">{t(locale, "clickToLocate")}</span>
                </div>

                {errors.length === 0 && warnings.length === 0 && (
                  <div className="clean">
                    <strong>{fixLog?.length ? t(locale, "cleanAfterFix") : t(locale, "noIssues")}</strong>
                    <span>{t(locale, "noIssuesHint")}</span>
                  </div>
                )}

                <FindingGroup
                  title={t(locale, "blocking")}
                  tone="error"
                  findings={errors}
                  locale={locale}
                  selected={selected}
                  onSelect={setSelected}
                />
                <FindingGroup
                  title={t(locale, "advisory")}
                  tone="warn"
                  findings={warnings}
                  locale={locale}
                  selected={selected}
                  onSelect={setSelected}
                />
              </div>

              {fixLog && (
                <div className="card changes">
                  <div className="issues-head">
                    <strong>
                      {t(locale, "changes")} · {fixLog.length}
                    </strong>
                    <button className="ghost tiny" onClick={undo} disabled={!undoStack.length}>
                      {t(locale, "undo")}
                    </button>
                  </div>
                  <ul>
                    {fixLog.slice(0, 40).map((change, index) => (
                      <li key={index} onClick={() => setSelected(change.pos)}>
                        <code>{change.code}</code>
                        <span className="desc">{change.description}</span>
                        <em>[{change.pos.join(", ")}]</em>
                      </li>
                    ))}
                  </ul>
                  {fixLog.length > 40 && <p className="muted">+{fixLog.length - 40}…</p>}
                </div>
              )}

              <div className="actions">
                <button className="primary" onClick={runFix} disabled={errors.length === 0}>
                  {t(locale, "fix")}
                </button>
                <button className="secondary" onClick={exportNbt}>
                  {t(locale, "export")}
                </button>
              </div>
              <p className="footnote small">{t(locale, "exportHint")}</p>
            </>
          )}
        </aside>
      </main>

      {rulesOpen && (
        <RuleDrawer
          locale={locale}
          overrides={overrides}
          groups={groups}
          onChange={setOverrides}
          onClose={() => setRulesOpen(false)}
          onExport={exportRules}
          onImportClick={() => configInputRef.current?.click()}
        />
      )}
      <input
        ref={configInputRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void importRules(file);
          event.target.value = "";
        }}
      />

      {tourOpen && (
        <div className="tour-backdrop" onClick={() => dismissTour()}>
          <div className="tour" onClick={(event) => event.stopPropagation()}>
            <strong>{t(locale, "tourTitle")}</strong>
            <ul>
              <li><kbd>drag</kbd> {t(locale, "tourOrbit")}</li>
              <li><kbd>scroll</kbd> {t(locale, "tourZoom")}</li>
              <li><kbd>click</kbd> {t(locale, "tourClick")}</li>
              <li><kbd>right</kbd> {t(locale, "tourPan")}</li>
            </ul>
            <p className="muted">{t(locale, "tourKeys")}</p>
            <button className="primary" onClick={() => dismissTour()}>
              {t(locale, "tourGot")}
            </button>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}
    </div>
  );
}

function FindingGroup({
  title,
  tone,
  findings,
  locale,
  selected,
  onSelect,
}: {
  title: string;
  tone: "error" | "warn";
  findings: Finding[];
  locale: Locale;
  selected: [number, number, number] | null;
  onSelect: (pos: [number, number, number] | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!findings.length) return null;
  const shown = expanded ? findings : findings.slice(0, 6);

  return (
    <div className={`group ${tone}`}>
      <div className="group-head">
        <span className="dot" />
        <strong>{title}</strong>
        <span className="count">{findings.length}</span>
      </div>
      <ul>
        {shown.map((finding, index) => {
          const active = finding.pos && selected && finding.pos.every((v, i) => v === selected[i]);
          return (
            <li
              key={`${finding.code}-${index}`}
              className={active ? "active" : ""}
              onClick={() => onSelect(finding.pos)}
              title={finding.suggestion}
            >
              <div className="line">
                <span className="label">{ruleLabel(locale, finding.code)}</span>
                {finding.pos && <span className="pos">[{finding.pos.join(", ")}]</span>}
              </div>
              <p>{finding.message}</p>
              <code>{finding.code}</code>
            </li>
          );
        })}
      </ul>
      {findings.length > 6 && (
        <button className="ghost tiny more" onClick={() => setExpanded((e) => !e)}>
          {expanded ? locale === "zh" ? "收起" : "Show less" : `${locale === "zh" ? "全部展开" : "Show all"} (${findings.length})`}
        </button>
      )}
    </div>
  );
}

function RuleDrawer({
  locale,
  overrides,
  groups,
  onChange,
  onClose,
  onExport,
  onImportClick,
}: {
  locale: Locale;
  overrides: RuleOverrides;
  groups: ReturnType<typeof groupRules>;
  onChange: (next: RuleOverrides) => void;
  onClose: () => void;
  onExport: () => void;
  onImportClick: () => void;
}) {
  const [openCode, setOpenCode] = useState<string | null>(null);
  const disabled = countDisabled(overrides);

  const setSeverity = (code: string, severity: "error" | "warn" | "off") => {
    onChange({ ...overrides, severities: { ...overrides.severities, [code]: severity } });
  };

  const sections: Array<{ key: "error" | "warn" | "off"; title: string }> = [
    { key: "error", title: locale === "zh" ? "阻断" : "Blocking" },
    { key: "warn", title: locale === "zh" ? "建议" : "Advisory" },
    { key: "off", title: locale === "zh" ? "已关闭" : "Off" },
  ];

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={(event) => event.stopPropagation()}>
        <header className="drawer-head">
          <strong>{locale === "zh" ? "校验规则" : "Validation rules"}</strong>
          <button className="icon" onClick={onClose} aria-label={t(locale, "closePanel")}>
            ✕
          </button>
        </header>

        <div className="presets">
          {(["strict", "recommended", "lenient"] as const).map((preset) => (
            <button
              key={preset}
              className={overrides.preset === preset ? "on" : ""}
              onClick={() => onChange({ ...overrides, preset, severities: {} })}
            >
              {locale === "zh"
                ? { strict: "严格", recommended: "推荐", lenient: "宽松" }[preset]
                : { strict: "Strict", recommended: "Recommended", lenient: "Lenient" }[preset]}
            </button>
          ))}
        </div>

        <div className="drawer-note">
          {disabled > 0
            ? locale === "zh"
              ? `当前已关闭 ${disabled} 条规则，这些问题不会被报出来。`
              : `${disabled} rule(s) are off and will not be reported.`
            : locale === "zh"
              ? "全部规则已启用。"
              : "All rules are enabled."}
        </div>

        <div className="drawer-body">
          {sections.map((section) => (
            <section key={section.key}>
              <h4>{section.title}</h4>
              {groups[section.key].length === 0 && <p className="muted">—</p>}
              {groups[section.key].map((item) => {
                const budgetOption = item.rule.options?.max;
                return (
                  <div className={`rule-row sev-${section.key}`} key={item.code}>
                    <button className="rule-toggle" onClick={() => setOpenCode(openCode === item.code ? null : item.code)}>
                      <span className="rule-title">{item.title}</span>
                      <code>{item.code}</code>
                    </button>
                    <div className="rule-controls">
                      <select
                        value={effectiveSeverity(overrides, item.code)}
                        onChange={(event) => setSeverity(item.code, event.target.value as "error" | "warn" | "off")}
                        aria-label={item.title}
                      >
                        <option value="error">{locale === "zh" ? "阻断" : "error"}</option>
                        <option value="warn">{locale === "zh" ? "建议" : "warn"}</option>
                        <option value="off">{locale === "zh" ? "关闭" : "off"}</option>
                      </select>
                    </div>
                    {openCode === item.code && (
                      <div className="rule-detail">
                        <p>{item.description}</p>
                        {budgetOption && (
                          <label className="option">
                            <span>{budgetOption[locale]}</span>
                            <input
                              type="number"
                              min={Number(budgetOption.min ?? 1)}
                              max={Number(budgetOption.max ?? 100000)}
                              value={effectiveOption(overrides, item.code, "max")}
                              onChange={(event) =>
                                onChange({
                                  ...overrides,
                                  options: {
                                    ...overrides.options,
                                    [`${item.code}.max`]: Number(event.target.value),
                                  },
                                })
                              }
                            />
                          </label>
                        )}
                        {item.docs && (
                          <a href={`https://github.com/xm1221/voxel-buildkit/blob/main/${item.docs}`} target="_blank" rel="noreferrer">
                            {locale === "zh" ? "查看文档" : "Read the docs"} →
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>

        <footer className="drawer-foot">
          <button className="secondary" onClick={onExport}>
            {locale === "zh" ? "导出配置 JSON" : "Export config JSON"}
          </button>
          <button className="ghost" onClick={onImportClick}>
            {locale === "zh" ? "导入配置" : "Import config"}
          </button>
        </footer>
      </div>
    </div>
  );
}

function download(name: string, body: Uint8Array | string, type: string) {
  const blob = new Blob([body as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

void prettyBlock;
