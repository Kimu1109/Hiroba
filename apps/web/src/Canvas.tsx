/**
 * BoardCanvas: the infinite canvas.
 *
 * Rendering (hybrid, see docs/M0-REPORT.md):
 *  - zoom >= lodZoom: widgets are DOM elements inside one "world" element
 *    whose CSS transform is the camera. Only widgets inside the viewport
 *    (+ margin) are mounted (R-tree query). The mounted set is recomputed only
 *    when the camera leaves the rendered area or the zoom changes a lot.
 *  - zoom <  lodZoom: the DOM layer is emptied and every widget in view is
 *    drawn as a coloured rectangle on a <canvas>.
 *
 * The camera lives outside React; pan/zoom touches one style attribute.
 */
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Awareness } from "y-protocols/awareness";
import type { JumpTarget, WidgetData, WidgetType } from "@hiroba/shared";
import { Camera, cameraHash, parseHash } from "./camera.ts";
import type { BoardStore, Rect } from "./store.ts";
import { inkPath, lodColor, WidgetView } from "./widgets.tsx";
import { StoreContext } from "./richtext.tsx";
import { ConnectorLayer } from "./connectors.tsx";
import { bendFor, connectorBox, connectorGeometry, connectorPoints, endsBetween, pointAlong, type Pt } from "@hiroba/shared";
import type { ConnectorEnd } from "@hiroba/shared";
import { FONT_STACKS, insideShape, isHttpUrl } from "@hiroba/shared";
import { brokenLink, openBoardLink } from "./board-links.ts";
import { gridCss, isDarkBackground, parseBoardHref, snapTo } from "@hiroba/shared";
import { useTheme } from "./theme.ts";
import { copyFormat, pasteFormat } from "./format-painter.ts";

export type Tool = "select" | "hand" | "pen" | WidgetType;

export interface CanvasApi {
  camera: Camera;
  runAction(a: JumpTarget): void;
  fitAll(): void;
  fitSelection(): void;
}

interface Props {
  store: BoardStore;
  camera: Camera;
  canEdit: boolean;
  viewMode: boolean;
  tool: Tool;
  setTool(t: Tool): void;
  selection: Set<string>;
  setSelection(s: Set<string>): void;
  pickTarget: boolean;
  onPickTarget(id: string): void;
  awareness: Awareness | null;
  lodZoom: number;
  /** Prefix for /assets/ image URLs (ASSETS_URL, D12); "" = same origin. */
  assetsUrl: string;
  /** Image files dropped or pasted onto the canvas, with the world point to place them. */
  onFiles?(files: File[], at: { x: number; y: number }): void;
  apiRef: React.MutableRefObject<CanvasApi | null>;
  onStats(s: { rendered: number; mode: "dom" | "canvas" }): void;
  /** the first copy of the board from the server has arrived (true at once for local boards) */
  loaded?: boolean;
  /** this board's id: text links to it (D69) jump instead of opening it again */
  boardId?: string;
  /** align moves, resizes and new widgets to the board's grid (D71); Alt held: not */
  snap?: boolean;
  /** delete widgets (replies with replies go through the server, M11) */
  onRemove?(ids: string[]): void;
  /** "R": start a reply to the selected widget (M11); false: R picks the shape tool */
  onReplyKey?(): boolean;
}

type Gesture =
  | { kind: "pan"; lx: number; ly: number }
  | { kind: "pinch"; cx: number; cy: number; dist: number }
  | {
      kind: "drag";
      sx: number;
      sy: number;
      origin: Map<string, { x: number; y: number }>;
      /** selected connectors: where their free (unattached) ends started */
      ends: Map<string, { from: ConnectorEnd; to: ConnectorEnd }>;
      moved: boolean;
      widgetId: string;
      ctrl: boolean;
      /** a link in the text where the press began */
      link?: string;
    }
  | { kind: "marquee"; sx: number; sy: number; add: boolean }
  | { kind: "ink"; pts: number[] }
  | { kind: "connect"; from: ConnectorEnd; start: Pt }
  /** dragging one end of a selected connector to another widget or point */
  | { kind: "reconnect"; id: string; end: "from" | "to" }
  /** dragging the bend of an elbow or curved connector */
  | { kind: "bend"; id: string }
  | { kind: "resize"; id: string; sx: number; sy: number; ow: number; oh: number };

/** The address of a link in a widget's text under the pointer (D69). */
const linkAt = (t: EventTarget | null): string | undefined => (t instanceof Element ? (t.closest("a[data-href]")?.getAttribute("data-href") ?? undefined) : undefined);

const CREATE_DEFAULTS: Partial<Record<WidgetType, Partial<WidgetData>>> = {
  sticky: { w: 160, h: 160, style: { fill: "#fde68a" }, text: "" },
  chat: { w: 340, h: 420, props: { title: "チャット" } },
  calendar: { w: 580, h: 480, props: { title: "カレンダー", view: "month" } },
  embed: { w: 480, h: 310, props: { url: "", mode: "card" } },
  // M9 (D63〜D65)
  todo: { w: 360, h: 320, props: { title: "チェックリスト" }, items: {} },
  vote: {
    w: 360,
    h: 300,
    props: { question: "", options: [{ id: "o1", label: "選択肢 1" }, { id: "o2", label: "選択肢 2" }], maxChoices: 1, anonymous: false, showResults: "always", closed: false },
  },
  timer: { w: 260, h: 260, props: { mode: "countdown", durationMs: 5 * 60_000, state: "idle", elapsedMs: 0 } },
  text: { w: 280, h: 120, style: { fontSize: 18 }, rich: "" },
  shape: { w: 160, h: 110, style: { fill: "#bfdbfe", stroke: "#334155" }, props: { shape: "rect" }, text: "" },
  frame: { w: 800, h: 500, props: { title: "新しいフレーム", showInToc: true }, style: {} },
  button: { w: 160, h: 48, props: { label: "ジャンプ", action: { kind: "jumpToPoint", x: 0, y: 0, zoom: 1 } } },
};

const TEXT_TYPES = new Set<WidgetType>(["sticky", "text", "shape"]);

/** Frames draw their title above their box; include it when fitting. */
const withLabel = (w: WidgetData): Rect => (w.type === "frame" ? { x: w.x, y: w.y - 34, w: w.w, h: w.h + 34 } : w);

export function BoardCanvas(p: Props) {
  const { store, camera } = p;
  const viewportRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef<SVGPathElement>(null);
  const connectRef = useRef<SVGPathElement>(null);
  const [visible, setVisible] = useState<WidgetData[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  /** while drawing or re-attaching an arrow: the widget it would attach to */
  const [hover, setHover] = useState<string | null>(null);
  const [cursors, setCursors] = useState<{ id: number; x: number; y: number; name: string; color: string }[]>([]);
  const [, forceRender] = useState(0);
  // power-of-two zoom bucket: lets images pick a resolution without re-rendering every frame
  const [zoomBucket, setZoomBucket] = useState(1);

  // mutable interaction state (no re-render)
  const s = useRef({
    pointers: new Map<number, { x: number; y: number }>(),
    gesture: null as Gesture | null,
    renderedRect: null as Rect | null,
    renderedZoom: 0,
    mode: "dom" as "dom" | "canvas",
    raf: 0,
    pendingMove: null as [string, Partial<WidgetData>][] | null,
    lastTap: { id: "", t: 0 },
    space: false,
    movingTimer: 0,
    lastCursorSent: 0,
  }).current;

  // latest props for handlers registered once
  const pr = useRef(p);
  pr.current = p;

  // ---------- rendering pipeline ----------

  const recomputeVisible = useCallback(
    (force: boolean) => {
      const vp = camera.viewport();
      const z = camera.zoom;
      const r = s.renderedRect;
      const inside = r && vp.x >= r.x && vp.y >= r.y && vp.x + vp.w <= r.x + r.w && vp.y + vp.h <= r.y + r.h;
      const zoomJump = s.renderedZoom === 0 || z / s.renderedZoom > 1.6 || s.renderedZoom / z > 1.6;
      if (!force && inside && !zoomJump) return;
      const mx = vp.w * 0.25;
      const my = vp.h * 0.25;
      s.renderedRect = { x: vp.x - mx, y: vp.y - my, w: vp.w + mx * 2, h: vp.h + my * 2 };
      s.renderedZoom = z;
      const next = store.query(s.renderedRect);
      // Mounting newly visible widgets is interruptible: the camera transform
      // keeps moving every frame while React renders in the background.
      if (force) setVisible(next);
      else startTransition(() => setVisible(next));
    },
    [camera, store],
  );

  const drawLod = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d")!;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, camera.viewW, camera.viewH);
    if (s.mode !== "canvas") return;
    const z = camera.zoom;
    const items = store.query(camera.viewport());
    ctx.strokeStyle = "rgba(51,65,85,0.6)";
    ctx.lineWidth = 1;
    for (const id of store.connectorIds) {
      const c = store.widgets.get(id);
      if (!c) continue;
      const pts = connectorGeometry(c, store.widgets).points;
      ctx.beginPath();
      pts.forEach((q, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, (q.x - camera.x) * z, (q.y - camera.y) * z));
      ctx.stroke();
    }
    for (const w of items) {
      if (w.type === "connector") continue;
      const x = (w.x - camera.x) * z;
      const y = (w.y - camera.y) * z;
      ctx.fillStyle = lodColor(w);
      ctx.fillRect(x, y, Math.max(1, w.w * z), Math.max(1, w.h * z));
      if (w.type === "frame") {
        ctx.strokeStyle = "rgba(71,85,105,0.5)";
        ctx.strokeRect(x, y, w.w * z, w.h * z);
        if (w.w * z > 60) {
          ctx.fillStyle = "#475569";
          ctx.font = "11px system-ui, sans-serif";
          ctx.fillText(String(w.props.title ?? ""), x + 2, y - 3);
        }
      }
      if (pr.current.selection.has(w.id)) {
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w.w * z, w.h * z);
        ctx.lineWidth = 1;
      }
    }
  }, [camera, store]);

  // ---- the board's background and grid (D71) ----
  const bg = store.meta.background;
  const { theme } = useTheme();
  const darkCanvas = bg.color ? isDarkBackground(bg) : theme === "dark";
  const look = useRef({ bg, theme });
  look.current = { bg, theme };
  /** The grid moves and scales with the board (it is drawn by the viewport's CSS background). */
  const paintGrid = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const z = camera.zoom;
    const { bg, theme } = look.current;
    const g = gridCss(bg, z, theme === "dark");
    vp.style.backgroundColor = bg.color ?? "";
    vp.style.backgroundImage = g.backgroundImage ?? "none";
    vp.style.backgroundSize = g.backgroundSize ?? "";
    if (g.backgroundSize) {
      const step = parseFloat(g.backgroundSize);
      // dots sit in the middle of their tile: shift them onto the grid's crossings
      const half = bg.pattern === "dots" ? step / 2 : 0;
      const m = (v: number) => ((v % step) + step) % step;
      vp.style.backgroundPosition = `${m(-camera.x * z - half)}px ${m(-camera.y * z - half)}px`;
    }
  }, [camera]);
  useEffect(paintGrid, [paintGrid, bg.color, bg.pattern, bg.gridSize, theme]);
  /** a value on the grid, when snapping is on and Alt is not held */
  const snapped = (v: number, alt = false) => (pr.current.snap && !alt ? snapTo(v, look.current.bg.gridSize) : Math.round(v));

  const applyCamera = useCallback(() => {
    s.raf = 0;
    const world = worldRef.current;
    if (!world) return;
    const z = camera.zoom;
    world.style.transform = `translate(${-camera.x * z}px, ${-camera.y * z}px) scale(${z})`;
    world.style.setProperty("--iz", String(1 / z));
    paintGrid();
    const bucket = 2 ** Math.ceil(Math.log2(z));
    setZoomBucket((b) => (b === bucket ? b : bucket));
    // mid zoom: cheaper painting (no shadows) while text is still readable
    world.classList.toggle("far", z < pr.current.lodZoom * 1.6);
    const wantCanvas = pr.current.lodZoom > 0 && z < pr.current.lodZoom;
    if (wantCanvas !== (s.mode === "canvas")) {
      s.mode = wantCanvas ? "canvas" : "dom";
      s.renderedRect = null;
      if (wantCanvas) setVisible([]);
      world.style.display = wantCanvas ? "none" : "";
      pr.current.onStats({ rendered: 0, mode: s.mode });
    }
    if (s.mode === "canvas") drawLod();
    else {
      if (s.renderedRect === null) drawLod(); // clear once
      recomputeVisible(false);
    }
    // promote the layer while moving; drop it when idle so text re-rasterises sharply
    world.classList.add("moving");
    clearTimeout(s.movingTimer);
    s.movingTimer = window.setTimeout(() => world.classList.remove("moving"), 160);
  }, [camera, drawLod, recomputeVisible, s]);

  const scheduleCamera = useCallback(() => {
    if (!s.raf) s.raf = requestAnimationFrame(applyCamera);
  }, [applyCamera, s]);

  // viewport size
  useLayoutEffect(() => {
    const el = viewportRef.current!;
    const resize = () => {
      const r = el.getBoundingClientRect();
      camera.viewW = r.width;
      camera.viewH = r.height;
      const phone = r.width < 768;
      camera.insets = { top: 56, left: phone ? 0 : 64, right: 0, bottom: phone ? 72 : 0 };
      const c = canvasRef.current!;
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      s.renderedRect = null;
      applyCamera();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    return () => ro.disconnect();
  }, [camera, applyCamera, s]);

  useEffect(() => camera.onChange(scheduleCamera), [camera, scheduleCamera]);

  // store changes: refresh the mounted set / canvas
  useEffect(
    () =>
      store.subscribe(() => {
        if (s.mode === "canvas") drawLod();
        else recomputeVisible(true);
        forceRender((n) => n + 1);
      }),
    [store, drawLod, recomputeVisible, s],
  );

  useEffect(() => {
    pr.current.onStats({ rendered: visible.length, mode: s.mode });
  }, [visible, s]);

  useEffect(() => {
    if (s.mode === "canvas") drawLod();
  }, [p.selection, drawLod, s]);

  // ---------- jumps & deep links ----------

  const runAction = useCallback(
    (a: JumpTarget) => {
      if (a.kind === "openUrl") {
        window.open(a.url, "_blank", "noopener,noreferrer");
        return;
      }
      if (a.kind === "openBoard") {
        void openBoardLink(a).then((ok) => ok || brokenLink());
        return;
      }
      history.pushState(null, "", cameraHash(camera)); // so Back returns here
      if (a.kind === "jumpToPoint") {
        camera.animateTo(camera.centeredOn(a.x, a.y, a.zoom ?? camera.zoom));
        history.replaceState(null, "", `#x=${Math.round(a.x)}&y=${Math.round(a.y)}&z=${a.zoom ?? +camera.zoom.toFixed(3)}`);
      } else {
        const w = store.widgets.get(a.widgetId);
        if (!w) return;
        camera.animateTo(camera.fitting(withLabel(w)));
        history.replaceState(null, "", `#w=${a.widgetId}`);
      }
    },
    [camera, store],
  );

  const fitRect = useCallback((r: Rect | null) => r && camera.animateTo(camera.fitting(r, 48, 1)), [camera]);

  useEffect(() => {
    p.apiRef.current = {
      camera,
      runAction,
      fitAll: () => fitRect(store.bounds()),
      fitSelection: () => {
        const ws = [...pr.current.selection].map((id) => store.widgets.get(id)).filter(Boolean) as WidgetData[];
        if (!ws.length) return;
        const x = Math.min(...ws.map((w) => w.x));
        const y = Math.min(...ws.map((w) => w.y));
        fitRect({ x, y, w: Math.max(...ws.map((w) => w.x + w.w)) - x, h: Math.max(...ws.map((w) => w.y + w.h)) - y });
      },
    };
  });

  /**
   * Opening view: the whole board if it fits at half size or more; otherwise half size from its
   * top-left corner (smaller would switch to the simplified low-zoom drawing, where text is not editable).
   */
  const openingView = useCallback(
    (b: Rect) => {
      const fit = camera.fitting(b, 48, 1);
      if (fit.zoom >= 0.5) return fit;
      const z = 0.5;
      return { zoom: z, x: b.x - (camera.insets.left + 24) / z, y: b.y - (camera.insets.top + 24) / z };
    },
    [camera],
  );
  // initial view: URL hash > board initialView > the whole board. Decided once, when the
  // board's content is there (at once for a board already in memory, else when the server's
  // copy has arrived: a "#w=<id>" link needs that widget, initialView lives in the board).
  const decided = useRef(false);
  const goHash = useCallback(
    (animate: boolean) => {
      const h = parseHash(location.hash);
      if (!h) return false;
      let to;
      if (h.kind === "point") to = camera.centeredOn(h.x, h.y, h.zoom);
      else {
        const w = store.widgets.get(h.id);
        if (!w) return false;
        to = camera.fitting(withLabel(w));
      }
      if (animate) camera.animateTo(to);
      else camera.set(to);
      return true;
    },
    [camera, store],
  );
  useEffect(() => {
    if (decided.current || (!p.loaded && !store.bounds())) return;
    decided.current = true;
    if (goHash(false)) return;
    const iv = store.meta.initialView;
    if (iv) return camera.set(camera.centeredOn(iv.x, iv.y, iv.zoom));
    const b = store.bounds();
    if (b) camera.set(openingView(b));
  }, [p.loaded, camera, store, goHash, openingView]);

  useEffect(() => {
    const onPop = () => goHash(true);
    window.addEventListener("popstate", onPop);
    // keep the URL in sync with the camera (replaceState, debounced)
    let t = 0;
    const off = camera.onChange(() => {
      if (!decided.current) return; // keep a "#w=..." link until it has been followed
      clearTimeout(t);
      t = window.setTimeout(() => history.replaceState(null, "", camera.hashOverride ?? cameraHash(camera)), 400);
    });
    return () => {
      window.removeEventListener("popstate", onPop);
      off();
      clearTimeout(t);
    };
  }, [camera, store]);

  // ---------- presence ----------

  useEffect(() => {
    const aw = p.awareness;
    if (!aw) return;
    const update = () => {
      const out: typeof cursors = [];
      aw.getStates().forEach((st, id) => {
        if (id === aw.clientID || !st.cursor || !st.user) return;
        out.push({ id, x: st.cursor.x, y: st.cursor.y, name: st.user.name, color: st.user.color });
      });
      setCursors(out);
    };
    aw.on("change", update);
    return () => aw.off("change", update);
  }, [p.awareness]);

  // ---------- input ----------

  const local = (e: { clientX: number; clientY: number }) => {
    const r = viewportRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** The path an arrow with these props would have now (the preview is computed exactly like the result). */
  const previewPath = (props: Record<string, unknown>) =>
    connectorGeometry({ id: "preview", type: "connector", x: 0, y: 0, w: 1, h: 1, rotation: 0, z: "", locked: false, style: {}, props, v: 1, createdBy: "", createdAt: 0, updatedBy: "", updatedAt: 0 }, store.widgets).d;

  const flushMove = useCallback(() => {
    if (s.pendingMove) {
      store.updateMany(s.pendingMove);
      s.pendingMove = null;
    }
  }, [store, s]);

  const createAt = (type: WidgetType, wx: number, wy: number) => {
    const d = CREATE_DEFAULTS[type] ?? {};
    const w = d.w ?? 160;
    const h = d.h ?? 160;
    const id = store.create({ type, x: snapped(wx - w / 2), y: snapped(wy - h / 2), w, h, ...d } as WidgetData);
    p.setSelection(new Set([id]));
    p.setTool("select");
    if (TEXT_TYPES.has(type)) {
      // text is not editable in the low-zoom canvas view: zoom in on the new widget first
      if (camera.zoom < Math.max(pr.current.lodZoom, 0.6)) {
        camera.stopAnimation();
        camera.set(camera.centeredOn(wx, wy, 1));
      }
      setEditing(id);
    }
  };

  /** The topmost widget at a world point (frames last: they sit behind everything). */
  const topWidgetAt = (x: number, y: number) => {
    const hits = store
      .query({ x, y, w: 1, h: 1 })
      .filter(
        (w) =>
          w.type !== "connector" &&
          x >= w.x &&
          y >= w.y &&
          x <= w.x + w.w &&
          y <= w.y + w.h &&
          // a shape is hit inside its outline only, as it is drawn
          (w.type !== "shape" || insideShape(String(w.props.shape ?? "rect"), w.w, w.h, x - w.x, y - w.y, w.props.tail as string | undefined)),
      );
    return hits.filter((w) => w.type !== "frame").at(-1) ?? hits.at(-1);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // React bubbles events from portals (e.g. a widget's dialog) through the
    // component tree: ignore anything that is not actually inside the canvas
    if (!viewportRef.current!.contains(e.target as Node)) return;
    // editors and live widget areas (chat, calendar) handle their own input
    if ((e.target as HTMLElement).closest(".text-edit, .rich-edit, .w-live")) return;
    // stop the compat mousedown from moving focus (it would blur a text box we open below)
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
    viewportRef.current!.setPointerCapture(e.pointerId);
    const pt = local(e);
    s.pointers.set(e.pointerId, pt);
    // share where we are on press too: touch input sends no hover moves
    pr.current.awareness?.setLocalStateField("cursor", camera.toWorld(pt.x, pt.y));
    camera.stopAnimation();

    if (s.pointers.size === 2) {
      // second finger: switch whatever we were doing to pinch
      if (s.gesture?.kind === "drag") flushMove();
      const [a, b] = [...s.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      s.gesture = { kind: "pinch", cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
      return;
    }
    if (s.pointers.size > 2) return;

    const { tool, canEdit, viewMode } = pr.current;
    const world = camera.toWorld(pt.x, pt.y);
    if (editing) setEditing(null);

    if (e.button === 1 || tool === "hand" || s.space) {
      s.gesture = { kind: "pan", lx: pt.x, ly: pt.y };
      return;
    }
    if (tool === "pen" && canEdit && !viewMode) {
      s.gesture = { kind: "ink", pts: [world.x, world.y] };
      inkRef.current?.setAttribute("d", "");
      return;
    }
    const target = e.target as HTMLElement;
    const wid = target.closest<HTMLElement>("[data-wid]")?.dataset.wid;
    const bendHandle = target.closest<HTMLElement>("[data-conn-bend]");
    if (bendHandle && canEdit && !viewMode) {
      s.gesture = { kind: "bend", id: bendHandle.dataset.connBend! };
      return;
    }
    const endHandle = target.closest<HTMLElement>("[data-conn-end]");
    if (endHandle && canEdit && !viewMode) {
      s.gesture = { kind: "reconnect", id: endHandle.dataset.connId!, end: endHandle.dataset.connEnd as "from" | "to" };
      return;
    }
    const handle = target.closest<HTMLElement>("[data-handle]");
    if (handle && canEdit) {
      const w = store.widgets.get(handle.dataset.handle!);
      if (w) s.gesture = { kind: "resize", id: w.id, sx: pt.x, sy: pt.y, ow: w.w, oh: w.h };
      return;
    }
    if (tool === "connector" && canEdit && !viewMode) {
      const hit = wid ? store.widgets.get(wid) : topWidgetAt(world.x, world.y);
      const from: ConnectorEnd = hit && hit.type !== "connector" ? { id: hit.id, x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 } : { x: world.x, y: world.y };
      s.gesture = { kind: "connect", from, start: { x: from.x, y: from.y } };
      return;
    }
    if (tool !== "select" && tool !== "pen" && canEdit && !viewMode) {
      createAt(tool, world.x, world.y);
      return;
    }
    if (wid) {
      if (pr.current.pickTarget) {
        pr.current.onPickTarget(wid);
        return;
      }
      const sel = new Set(pr.current.selection);
      if (e.shiftKey) sel.has(wid) ? sel.delete(wid) : sel.add(wid);
      else if (!sel.has(wid)) {
        sel.clear();
        sel.add(wid);
      }
      if (!viewMode) p.setSelection(sel);
      const origin = new Map<string, { x: number; y: number }>();
      const ends = new Map<string, { from: ConnectorEnd; to: ConnectorEnd }>();
      if (canEdit && !viewMode)
        for (const id of sel) {
          const w = store.widgets.get(id);
          if (!w || w.locked) continue;
          if (w.type !== "connector") origin.set(id, { x: w.x, y: w.y });
          else {
            const from = w.props.from as ConnectorEnd;
            const to = w.props.to as ConnectorEnd;
            // an end attached to a widget follows that widget; a free end moves with the drag
            if (!from.id || !to.id) ends.set(id, { from, to });
          }
        }
      s.gesture = { kind: "drag", sx: pt.x, sy: pt.y, origin, ends, moved: false, widgetId: wid, ctrl: e.ctrlKey || e.metaKey, link: linkAt(e.target) };
      return;
    }
    // empty space
    if (e.pointerType === "touch" || viewMode) s.gesture = { kind: "pan", lx: pt.x, ly: pt.y };
    else {
      s.gesture = { kind: "marquee", sx: pt.x, sy: pt.y, add: e.shiftKey };
      if (!e.shiftKey) p.setSelection(new Set());
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const pt = local(e);
    if (s.pointers.has(e.pointerId)) s.pointers.set(e.pointerId, pt);
    const aw = pr.current.awareness;
    if (aw && performance.now() - s.lastCursorSent > 40) {
      s.lastCursorSent = performance.now();
      aw.setLocalStateField("cursor", camera.toWorld(pt.x, pt.y));
    }
    const g = s.gesture;
    if (!g) return;
    switch (g.kind) {
      case "pan":
        camera.panBy(pt.x - g.lx, pt.y - g.ly);
        g.lx = pt.x;
        g.ly = pt.y;
        break;
      case "pinch": {
        const ps = [...s.pointers.values()];
        if (ps.length < 2) return;
        const [a, b] = ps as [{ x: number; y: number }, { x: number; y: number }];
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        camera.zoomAt(cx, cy, dist / (g.dist || dist));
        camera.panBy(cx - g.cx, cy - g.cy);
        Object.assign(g, { cx, cy, dist });
        break;
      }
      case "drag": {
        const dx = (pt.x - g.sx) / camera.zoom;
        const dy = (pt.y - g.sy) / camera.zoom;
        if (!g.moved && Math.hypot(pt.x - g.sx, pt.y - g.sy) < 4) return;
        g.moved = true;
        if (g.origin.size === 0 && g.ends.size === 0) return;
        // snapping (D71): the widget under the pointer lands on the grid, the others keep their places around it
        const lead = g.origin.get(g.widgetId) ?? [...g.origin.values()][0];
        const sdx = lead && pr.current.snap && !e.altKey ? snapped(lead.x + dx) - lead.x : dx;
        const sdy = lead && pr.current.snap && !e.altKey ? snapped(lead.y + dy) - lead.y : dy;
        const shift = (e: ConnectorEnd): ConnectorEnd => (e.id ? e : { x: Math.round(e.x + sdx), y: Math.round(e.y + sdy) });
        s.pendingMove = [
          ...[...g.origin].map(([id, o]): [string, Partial<WidgetData>] => [id, { x: Math.round(o.x + sdx), y: Math.round(o.y + sdy) }]),
          ...[...g.ends].map(([id, e]): [string, Partial<WidgetData>] => [id, { props: { ...store.widgets.get(id)!.props, from: shift(e.from), to: shift(e.to) } }]),
        ];
        requestAnimationFrame(flushMove); // at most one Yjs transaction per frame
        break;
      }
      case "marquee":
        setMarquee({ x: Math.min(g.sx, pt.x), y: Math.min(g.sy, pt.y), w: Math.abs(pt.x - g.sx), h: Math.abs(pt.y - g.sy) });
        break;
      case "ink": {
        const w = camera.toWorld(pt.x, pt.y);
        const lx = g.pts[g.pts.length - 2]!;
        const ly = g.pts[g.pts.length - 1]!;
        if (Math.hypot(w.x - lx, w.y - ly) * camera.zoom < 2) return;
        g.pts.push(w.x, w.y);
        inkRef.current?.setAttribute("d", inkPath(g.pts));
        break;
      }
      case "connect": {
        // preview the very arrow that letting go here makes (same ends, same target)
        const w = camera.toWorld(pt.x, pt.y);
        const hit = topWidgetAt(w.x, w.y);
        const tw = hit && hit.id !== g.from.id ? hit : undefined;
        const to: ConnectorEnd = tw ? { id: tw.id, x: tw.x + tw.w / 2, y: tw.y + tw.h / 2 } : { x: w.x, y: w.y };
        connectRef.current?.setAttribute("d", previewPath({ from: g.from, to }));
        setHover(tw?.id ?? null);
        break;
      }
      case "bend": {
        const c = store.widgets.get(g.id);
        if (!c) break;
        const b = bendFor(connectorGeometry(c, store.widgets), camera.toWorld(pt.x, pt.y));
        if (b !== null && b !== c.props.bend) {
          s.pendingMove = [[c.id, { props: { ...c.props, bend: b } }]];
          requestAnimationFrame(flushMove);
        }
        break;
      }
      case "reconnect": {
        const c = store.widgets.get(g.id);
        if (!c) break;
        const w = camera.toWorld(pt.x, pt.y);
        const hit = topWidgetAt(w.x, w.y);
        const other = c.props[g.end === "from" ? "to" : "from"] as ConnectorEnd;
        const tw = hit && hit.id !== other.id ? hit : undefined;
        const end: ConnectorEnd = tw ? { id: tw.id, x: tw.x + tw.w / 2, y: tw.y + tw.h / 2 } : { x: w.x, y: w.y };
        connectRef.current?.setAttribute("d", previewPath({ ...c.props, [g.end]: end }));
        setHover(tw?.id ?? null);
        break;
      }
      case "resize": {
        let nw = Math.max(20, Math.round(g.ow + (pt.x - g.sx) / camera.zoom));
        let nh = Math.max(20, Math.round(g.oh + (pt.y - g.sy) / camera.zoom));
        const cur = store.widgets.get(g.id);
        if (cur && pr.current.snap && !e.altKey) {
          // the right and bottom edges on the grid
          const grid = look.current.bg.gridSize;
          nw = Math.max(grid, snapped(cur.x + nw) - cur.x);
          nh = Math.max(grid, snapped(cur.y + nh) - cur.y);
        }
        s.pendingMove = null;
        store.update(g.id, { w: nw, h: nh });
        break;
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    s.pointers.delete(e.pointerId);
    const g = s.gesture;
    if (g?.kind === "pinch") {
      // lift one finger: continue panning with the other
      const rest = [...s.pointers.values()][0];
      s.gesture = rest ? { kind: "pan", lx: rest.x, ly: rest.y } : null;
      return;
    }
    s.gesture = null;
    if (!g) return;
    const pt = local(e);
    switch (g.kind) {
      case "drag": {
        flushMove();
        if (g.moved) break;
        const w = store.widgets.get(g.widgetId);
        if (!w) break;
        // buttons fire in view mode, for viewers, or with Ctrl/Cmd+click while editing
        if (w.type === "button" && (pr.current.viewMode || !pr.current.canEdit || g.ctrl)) {
          runAction(w.props.action as JumpTarget);
          break;
        }
        // so do links in text (D69): web addresses open in a new tab, board links like a button's
        if (g.link && (pr.current.viewMode || !pr.current.canEdit || g.ctrl)) {
          const b = parseBoardHref(g.link);
          if (!b) runAction({ kind: "openUrl", url: g.link });
          else if (b.boardId === pr.current.boardId) b.widgetId && runAction({ kind: "jumpToWidget", widgetId: b.widgetId });
          else runAction({ kind: "openBoard", ...b });
          break;
        }
        // double tap / double click to edit text
        const now = performance.now();
        if (s.lastTap.id === w.id && now - s.lastTap.t < 350 && TEXT_TYPES.has(w.type) && pr.current.canEdit && !pr.current.viewMode && !w.locked) {
          setEditing(w.id);
          s.lastTap = { id: "", t: 0 };
        } else s.lastTap = { id: w.id, t: now };
        break;
      }
      case "marquee": {
        setMarquee(null);
        const a = camera.toWorld(Math.min(g.sx, pt.x), Math.min(g.sy, pt.y));
        const b = camera.toWorld(Math.max(g.sx, pt.x), Math.max(g.sy, pt.y));
        if (b.x - a.x < 1 && b.y - a.y < 1) break;
        const sel = new Set(g.add ? pr.current.selection : []);
        for (const w of store.query({ x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y })) {
          const inside = w.x >= a.x && w.y >= a.y && w.x + w.w <= b.x && w.y + w.h <= b.y;
          if ((w.type !== "frame" && w.type !== "connector") || inside) sel.add(w.id);
        }
        p.setSelection(sel);
        break;
      }
      case "bend":
        flushMove();
        break;
      case "reconnect": {
        connectRef.current?.setAttribute("d", "");
        setHover(null);
        const c = store.widgets.get(g.id);
        if (!c) break;
        const w = camera.toWorld(pt.x, pt.y);
        const hit = topWidgetAt(w.x, w.y);
        const other = c.props[g.end === "from" ? "to" : "from"] as ConnectorEnd;
        const end: ConnectorEnd = hit && hit.id !== other.id && hit.id !== c.id ? { id: hit.id, x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 } : { x: Math.round(w.x), y: Math.round(w.y) };
        store.update(c.id, { props: { ...c.props, [g.end]: end } });
        break;
      }
      case "connect": {
        connectRef.current?.setAttribute("d", "");
        setHover(null);
        const w = camera.toWorld(pt.x, pt.y);
        const hit = topWidgetAt(w.x, w.y);
        const to: ConnectorEnd = hit && hit.id !== g.from.id ? { id: hit.id, x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 } : { x: w.x, y: w.y };
        // a click without a drag (and without a second widget) creates nothing
        if (!to.id && Math.hypot(w.x - g.start.x, w.y - g.start.y) * camera.zoom < 12) break;
        const fw = g.from.id ? store.widgets.get(g.from.id) : undefined;
        const id = store.create({
          type: "connector",
          ...connectorBox(...endsBetween(fw, g.from, to.id ? hit : undefined, to)),
          props: { from: g.from, to, startCap: "none", endCap: "arrow", color: "#334155", width: 2 },
        });
        p.setSelection(new Set([id]));
        p.setTool("select");
        break;
      }
      case "ink": {
        inkRef.current?.setAttribute("d", "");
        if (g.pts.length < 4) break;
        const xs = g.pts.filter((_, i) => i % 2 === 0);
        const ys = g.pts.filter((_, i) => i % 2 === 1);
        const pad = 4;
        const x0 = Math.floor(Math.min(...xs) - pad);
        const y0 = Math.floor(Math.max(Math.min(...ys) - pad, -1e7));
        const pts = g.pts.map((v, i) => Math.round((v - (i % 2 === 0 ? x0 : y0)) * 10) / 10);
        store.create({
          type: "ink",
          x: x0,
          y: y0,
          w: Math.ceil(Math.max(...xs) - x0 + pad),
          h: Math.ceil(Math.max(...ys) - y0 + pad),
          props: { points: pts, color: "#1e293b", width: 3 },
        });
        break;
      }
      case "pan":
        // tap on empty space with touch clears the selection
        if (e.pointerType === "touch" && Math.hypot(pt.x - g.lx, pt.y - g.ly) < 4 && !pr.current.viewMode) p.setSelection(new Set());
        break;
    }
  };

  // wheel: pan, or zoom with Ctrl (also what trackpad pinch sends)
  useEffect(() => {
    const el = viewportRef.current!;
    const onWheel = (e: WheelEvent) => {
      // scroll inside chat / calendar instead of panning, unless zooming
      if ((e.target as HTMLElement).closest(".text-edit, .rich-edit") || ((e.target as HTMLElement).closest(".w-scroll") && !e.ctrlKey && !e.metaKey)) return;
      e.preventDefault();
      const pt = local(e);
      if (e.ctrlKey || e.metaKey) camera.zoomAt(pt.x, pt.y, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)));
      else camera.panBy(-(e.shiftKey ? e.deltaY : e.deltaX), -(e.shiftKey ? 0 : e.deltaY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [camera]);

  // images: drag & drop onto the canvas, or paste
  useEffect(() => {
    const el = viewportRef.current!;
    const images = (list: FileList | null | undefined) => [...(list ?? [])].filter((f) => f.type.startsWith("image/"));
    const onDragOver = (e: DragEvent) => {
      if (!pr.current.onFiles || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    };
    const onDrop = (e: DragEvent) => {
      const files = images(e.dataTransfer?.files);
      if (!files.length || !pr.current.onFiles) return;
      e.preventDefault();
      pr.current.onFiles(files, camera.toWorld(local(e).x, local(e).y));
    };
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea, [contenteditable]")) return;
      const files = images(e.clipboardData?.files);
      if (!files.length) {
        // a pasted link becomes an embed widget (an iframe for YouTube etc., otherwise a link card)
        const text = e.clipboardData?.getData("text/plain").trim() ?? "";
        if (!pr.current.canEdit || pr.current.viewMode || !isHttpUrl(text) || /\s/.test(text) || text.length > 2048) return;
        e.preventDefault();
        const d = CREATE_DEFAULTS.embed!;
        const c = camera.center();
        const id = pr.current.store.create({ ...d, type: "embed", x: Math.round(c.x - d.w! / 2), y: Math.round(c.y - d.h! / 2), props: { url: text, mode: "frame" } } as WidgetData);
        pr.current.setSelection(new Set([id]));
        return;
      }
      if (!pr.current.onFiles) return;
      e.preventDefault();
      pr.current.onFiles(files, camera.center());
    };
    el.addEventListener("dragover", onDragOver);
    el.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      el.removeEventListener("dragover", onDragOver);
      el.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
    };
  }, [camera]);

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      const P = pr.current;
      const mod = e.ctrlKey || e.metaKey;
      const sel = [...P.selection];
      if (e.key === " ") {
        s.space = true;
        viewportRef.current!.classList.add("grab");
        e.preventDefault();
        return;
      }
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? store.undo.redo() : store.undo.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === "y") return void (e.preventDefault(), store.undo.redo());
      if (mod && e.key.toLowerCase() === "a") return void (e.preventDefault(), P.setSelection(new Set(store.widgets.keys())));
      if (e.key === "Escape") return void (P.setSelection(new Set()), P.setTool("select"));
      if (e.key === "0" && !mod) return camera.animateTo(camera.centeredOn(camera.center().x, camera.center().y, 1));
      if (e.key === "1" && !mod) return p.apiRef.current?.fitAll();
      if (e.key === "2" && !mod) return p.apiRef.current?.fitSelection();
      if (e.key === "+" || e.key === "=") return camera.zoomAt(camera.viewW / 2, camera.viewH / 2, 1.25);
      if (e.key === "-") return camera.zoomAt(camera.viewW / 2, camera.viewH / 2, 0.8);

      const editable = P.canEdit && !P.viewMode;
      // format painter (M8): Ctrl+Alt+C copies the look, Ctrl+Alt+V pastes it
      if (mod && e.altKey && e.code === "KeyC" && sel.length === 1) {
        e.preventDefault();
        const w = store.widgets.get(sel[0]!);
        if (w) copyFormat(w);
        return;
      }
      if (mod && e.altKey && e.code === "KeyV" && sel.length && editable) {
        e.preventDefault();
        pasteFormat(store, sel);
        return;
      }
      if (sel.length && editable) {
        if (e.key === "Delete" || e.key === "Backspace") {
          const ids = sel.filter((id) => !store.widgets.get(id)?.locked);
          if (P.onRemove) P.onRemove(ids);
          else store.remove(ids);
          P.setSelection(new Set());
          return;
        }
        const step = e.shiftKey ? 10 : 1;
        const arrows: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (arrows[e.key]) {
          e.preventDefault();
          const [dx, dy] = arrows[e.key]!;
          store.updateMany(sel.flatMap((id) => {
            const w = store.widgets.get(id);
            return w && !w.locked ? [[id, { x: w.x + dx, y: w.y + dy }] as [string, { x: number; y: number }]] : [];
          }));
          return;
        }
        if (mod && e.key.toLowerCase() === "d") {
          e.preventDefault();
          const ids = sel.map((id) => {
            const w = store.widgets.get(id)!;
            const { id: _i, z: _z, createdAt: _c, createdBy: _b, updatedAt: _u, updatedBy: _ub, locked: _l, reply: _r, ...rest } = w;
            // a reply copied on its own becomes a plain sticky with its text (D74)
            if (w.type === "reply")
              return store.create({ type: "sticky", x: w.x + 24, y: w.y + 24, w: 200, h: 200, text: String(w.props.text ?? ""), style: { fill: lodColor(w) }, props: {} });
            return store.create({ ...rest, x: w.x + 24, y: w.y + 24 });
          });
          P.setSelection(new Set(ids));
          return;
        }
        if (mod && e.key === "]") return store.bringToFront(sel);
        if (mod && e.key === "[") return store.sendToBack(sel);
        if (mod && e.shiftKey && e.key.toLowerCase() === "l") {
          e.preventDefault();
          const lock = !sel.every((id) => store.widgets.get(id)?.locked);
          return store.updateMany(sel.map((id) => [id, { locked: lock }]));
        }
        if (e.key === "Enter" && sel.length === 1 && TEXT_TYPES.has(store.widgets.get(sel[0]!)!.type)) {
          e.preventDefault();
          return setEditing(sel[0]!);
        }
      }
      if (mod || e.altKey) return;
      if (e.key.toLowerCase() === "r" && P.onReplyKey?.()) return void e.preventDefault();
      const tools: Record<string, Tool> = { v: "select", h: "hand", p: "pen", n: "sticky", t: "text", r: "shape", b: "button", f: "frame", m: "chat", c: "calendar", l: "connector", e: "embed", k: "todo", o: "vote", w: "timer" };
      const tool = tools[e.key.toLowerCase()];
      if (tool) P.setTool(tool);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " ") {
        s.space = false;
        viewportRef.current?.classList.remove("grab");
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [camera, store, s, p.apiRef]);

  const onTextChange = useCallback((id: string, text: string) => store.setText(id, text), [store]);
  const onEditEnd = useCallback(() => setEditing(null), []);

  const single = p.selection.size === 1 ? store.widgets.get([...p.selection][0]!) : undefined;

  return (
    <div
      ref={viewportRef}
      className={`viewport tool-${p.tool}${p.pickTarget ? " picking" : ""}${p.viewMode ? " view-mode" : ""}${darkCanvas ? " dark-canvas" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas ref={canvasRef} className="lod" />
      <StoreContext.Provider value={store}>
      <div ref={worldRef} className="world" style={store.meta.defaultFont ? { fontFamily: FONT_STACKS[store.meta.defaultFont] } : undefined}>
        {visible.map((w) => w.type === "connector" ? null : (
          <WidgetView
            key={w.id}
            w={store.widgets.get(w.id) ?? w}
            selected={p.selection.has(w.id)}
            editing={editing === w.id}
            onTextChange={onTextChange}
            onEditEnd={onEditEnd}
            imageScale={zoomBucket * (window.devicePixelRatio || 1)}
            assetsUrl={p.assetsUrl}
          />
        ))}
        <ConnectorLayer store={store} version={store.version} selection={p.selection} />
        {/* handles above the arrows, whose hit areas would otherwise cover them */}
        {single && single.type !== "connector" && single.type !== "reply" && p.canEdit && !p.viewMode && !single.locked && (
          <div className="handle" data-handle={single.id} style={{ transform: `translate(${single.x + single.w}px, ${single.y + single.h}px) scale(var(--iz))` }} />
        )}
        {single?.type === "connector" &&
          p.canEdit &&
          !p.viewMode &&
          !single.locked &&
          connectorPoints(single, store.widgets).map((pt, i) => (
            <div
              key={i}
              className="handle conn-end"
              data-conn-id={single.id}
              data-conn-end={i === 0 ? "from" : "to"}
              title="ドラッグしてつなぎ先を変える"
              style={{ transform: `translate(${pt.x}px, ${pt.y}px) scale(var(--iz))` }}
            />
          ))}
        {single?.type === "connector" &&
          p.canEdit &&
          !p.viewMode &&
          !single.locked &&
          (single.props.route === "elbow" || single.props.route === "curve") &&
          (() => {
            const g = connectorGeometry(single, store.widgets);
            const at = single.props.route === "elbow" && g.points.length === 4 ? { x: (g.points[1]!.x + g.points[2]!.x) / 2, y: (g.points[1]!.y + g.points[2]!.y) / 2 } : pointAlong(g.points, 0.5);
            return <div className="handle conn-bend" data-conn-bend={single.id} title="ドラッグして曲がり方を変える" style={{ transform: `translate(${at.x}px, ${at.y}px) scale(var(--iz))` }} />;
          })()}
        {hover && store.widgets.get(hover) && <HoverOutline w={store.widgets.get(hover)!} />}
        <svg className="ink-preview">
          <path ref={connectRef} fill="none" stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" />
        </svg>
        <svg className="ink-preview">
          <path ref={inkRef} fill="none" stroke="#1e293b" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {cursors.map((c) => (
          <div key={c.id} className="cursor" style={{ transform: `translate(${c.x}px, ${c.y}px) scale(var(--iz))`, color: c.color }}>
            <svg width="16" height="20" viewBox="0 0 16 20">
              <path d="M0 0 L0 16 L4.5 12 L7.5 19 L10 18 L7 11 L13 11 Z" fill="currentColor" stroke="white" strokeWidth="1.2" />
            </svg>
            <span style={{ background: c.color }}>{c.name}</span>
          </div>
        ))}
      </div>
      </StoreContext.Provider>
      {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
    </div>
  );
}

/** Outline of the widget an arrow being drawn would attach to. */
function HoverOutline({ w }: { w: WidgetData }) {
  return <div className="attach-target" style={{ transform: `translate(${w.x}px, ${w.y}px)`, width: w.w, height: w.h }} />;
}
