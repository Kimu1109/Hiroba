/**
 * Camera: maps world coordinates to screen.
 *   screen = (world - {x, y}) * zoom      ({x, y} = world point at the top-left)
 * Mutated in place (no React state) so pan/zoom never re-renders components.
 */
import type { Rect } from "./store.ts";

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export class Camera implements CameraState {
  x = 0;
  y = 0;
  zoom = 1;
  viewW = 1;
  viewH = 1;
  private listeners = new Set<() => void>();
  private anim: number | null = null;

  onChange(l: () => void): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  private changed() {
    this.listeners.forEach((l) => l());
  }

  set(s: Partial<CameraState>) {
    if (s.x !== undefined) this.x = s.x;
    if (s.y !== undefined) this.y = s.y;
    if (s.zoom !== undefined) this.zoom = clamp(s.zoom, MIN_ZOOM, MAX_ZOOM);
    this.changed();
  }

  panBy(dxScreen: number, dyScreen: number) {
    this.stopAnimation();
    this.set({ x: this.x - dxScreen / this.zoom, y: this.y - dyScreen / this.zoom });
  }

  /** Zoom keeping the world point under (sx, sy) fixed on screen. */
  zoomAt(sx: number, sy: number, factor: number) {
    this.stopAnimation();
    const z = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const wx = this.x + sx / this.zoom;
    const wy = this.y + sy / this.zoom;
    this.set({ zoom: z, x: wx - sx / z, y: wy - sy / z });
  }

  toWorld(sx: number, sy: number) {
    return { x: this.x + sx / this.zoom, y: this.y + sy / this.zoom };
  }

  viewport(): Rect {
    return { x: this.x, y: this.y, w: this.viewW / this.zoom, h: this.viewH / this.zoom };
  }

  center() {
    return { x: this.x + this.viewW / this.zoom / 2, y: this.y + this.viewH / this.zoom / 2 };
  }

  /** When set (presentation mode: "#slide=3"), the URL shows this instead of the camera position. */
  hashOverride: string | null = null;

  /** Screen area covered by fixed UI (top bar, toolbars); jumps avoid it. */
  insets = { top: 56, right: 0, bottom: 0, left: 0 };

  /** Camera state that shows `r` with padding, inside the uncovered area. */
  fitting(r: Rect, pad = 48, maxZoom = 2): CameraState {
    const i = this.insets;
    const availW = Math.max(1, this.viewW - i.left - i.right - pad * 2);
    const availH = Math.max(1, this.viewH - i.top - i.bottom - pad * 2);
    const zoom = clamp(Math.min(availW / r.w, availH / r.h), MIN_ZOOM, maxZoom);
    // centre of r goes to the centre of the uncovered area
    const sx = i.left + (this.viewW - i.left - i.right) / 2;
    const sy = i.top + (this.viewH - i.top - i.bottom) / 2;
    return { zoom, x: r.x + r.w / 2 - sx / zoom, y: r.y + r.h / 2 - sy / zoom };
  }

  centeredOn(x: number, y: number, zoom = this.zoom): CameraState {
    return { zoom, x: x - this.viewW / zoom / 2, y: y - this.viewH / zoom / 2 };
  }

  /** Smooth jump. Interpolates zoom in log space so it feels even. */
  animateTo(to: CameraState, ms = 450) {
    this.stopAnimation();
    const from = { x: this.x, y: this.y, zoom: this.zoom };
    const fc = { x: from.x + this.viewW / from.zoom / 2, y: from.y + this.viewH / from.zoom / 2 };
    const tc = { x: to.x + this.viewW / to.zoom / 2, y: to.y + this.viewH / to.zoom / 2 };
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const zoom = Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * e);
      const cx = fc.x + (tc.x - fc.x) * e;
      const cy = fc.y + (tc.y - fc.y) * e;
      this.set({ zoom, x: cx - this.viewW / zoom / 2, y: cy - this.viewH / zoom / 2 });
      this.anim = t < 1 ? requestAnimationFrame(step) : null;
    };
    this.anim = requestAnimationFrame(step);
  }

  stopAnimation() {
    if (this.anim !== null) cancelAnimationFrame(this.anim);
    this.anim = null;
  }
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// ---- deep links: #x=..&y=..&z=..  or  #w=<widgetId> ----

export type HashTarget = { kind: "point"; x: number; y: number; zoom: number } | { kind: "widget"; id: string };

export function parseHash(hash: string): HashTarget | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const w = p.get("w");
  if (w) return { kind: "widget", id: w };
  const x = Number(p.get("x"));
  const y = Number(p.get("y"));
  const z = Number(p.get("z") ?? 1);
  if (p.has("x") && p.has("y") && Number.isFinite(x) && Number.isFinite(y) && z > 0) return { kind: "point", x, y, zoom: z };
  return null;
}

/** Hash for the camera centre (stable across screen sizes). */
export function cameraHash(c: Camera): string {
  const { x, y } = c.center();
  return `#x=${Math.round(x)}&y=${Math.round(y)}&z=${+c.zoom.toFixed(3)}`;
}
