/**
 * Minimap: the whole board in a corner, with the current view as a rectangle.
 * Click or drag to move the view. Widgets are drawn to an offscreen canvas
 * only when the board changes; camera moves just redraw the rectangle.
 */
import { useEffect, useRef } from "react";
import type { Camera } from "../camera.ts";
import type { BoardStore, Rect } from "../store.ts";
import { lodColor } from "../widgets.tsx";

const W = 200;
const H = 130;

export function Minimap({ store, camera }: { store: BoardStore; camera: Camera }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLCanvasElement | null>(null);
  const map = useRef<{ bounds: Rect; k: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    const dpr = window.devicePixelRatio || 1;
    const c = ref.current!;
    c.width = W * dpr;
    c.height = H * dpr;
    let raf = 0;
    let timer = 0;

    const renderLayer = () => {
      const b = store.bounds() ?? { x: -500, y: -300, w: 1000, h: 600 };
      const pad = Math.max(b.w, b.h) * 0.08 + 100;
      const bounds = { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
      const k = Math.min(W / bounds.w, H / bounds.h);
      const ox = (W - bounds.w * k) / 2;
      const oy = (H - bounds.h * k) / 2;
      map.current = { bounds, k, ox, oy };
      const off = (layer.current ??= document.createElement("canvas"));
      off.width = W * dpr;
      off.height = H * dpr;
      const ctx = off.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      for (const w of store.widgets.values()) {
        if (w.type === "connector") continue;
        const x = ox + (w.x - bounds.x) * k;
        const y = oy + (w.y - bounds.y) * k;
        if (w.type === "frame") {
          ctx.strokeStyle = "rgba(71,85,105,.6)";
          ctx.strokeRect(x, y, w.w * k, w.h * k);
        } else {
          ctx.fillStyle = lodColor(w);
          ctx.fillRect(x, y, Math.max(1, w.w * k), Math.max(1, w.h * k));
        }
      }
      draw();
    };

    const draw = () => {
      raf = 0;
      const m = map.current;
      if (!m || !layer.current) return;
      const ctx = c.getContext("2d")!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(layer.current, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const v = camera.viewport();
      const x = m.ox + (v.x - m.bounds.x) * m.k;
      const y = m.oy + (v.y - m.bounds.y) * m.k;
      ctx.fillStyle = "rgba(37,99,235,.08)";
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, y, v.w * m.k, v.h * m.k);
      ctx.strokeRect(x, y, v.w * m.k, v.h * m.k);
    };

    renderLayer();
    const offStore = store.subscribe(() => {
      clearTimeout(timer);
      timer = window.setTimeout(renderLayer, 250); // coalesce bursts of edits
    });
    const offCam = camera.onChange(() => {
      if (!raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      offStore();
      offCam();
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [store, camera]);

  const moveTo = (e: React.PointerEvent) => {
    const m = map.current;
    if (!m) return;
    const r = ref.current!.getBoundingClientRect();
    const wx = m.bounds.x + (e.clientX - r.left - m.ox) / m.k;
    const wy = m.bounds.y + (e.clientY - r.top - m.oy) / m.k;
    camera.stopAnimation();
    camera.set(camera.centeredOn(wx, wy));
  };

  return (
    <canvas
      ref={ref}
      className="minimap"
      style={{ width: W, height: H }}
      aria-label="ミニマップ"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        moveTo(e);
      }}
      onPointerMove={(e) => e.buttons && moveTo(e)}
    />
  );
}
