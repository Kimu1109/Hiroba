/**
 * The board's background and grid (M10, D71): the "snap to grid" switch (each person's own,
 * kept on the device) and, for editors, the board's colour, pattern and grid spacing.
 */
import { useEffect, useRef, useState } from "react";
import { IconGridDots, IconPalette } from "@tabler/icons-react";
import { BACKGROUND_COLORS, BACKGROUND_PATTERNS, GRID_MAX, GRID_MIN, type BoardBackground, type BackgroundPattern } from "@hiroba/shared";
import type { BoardStore } from "../store.ts";
import { Ico } from "../icons.tsx";

const SNAP_KEY = "hiroba:snap";
const PATTERN_LABEL: Record<BackgroundPattern, string> = { dots: "点", lines: "線", none: "なし" };

/** "Snap to grid", remembered on this device (off at first). */
export function useSnap(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(SNAP_KEY) === "1";
    } catch {
      return false;
    }
  });
  const set = (v: boolean) => {
    setOn(v);
    try {
      if (v) localStorage.setItem(SNAP_KEY, "1");
      else localStorage.removeItem(SNAP_KEY);
    } catch {
      /* private mode */
    }
  };
  return [on, set];
}

export function BackgroundControls({ store, canChange, snap, setSnap }: { store: BoardStore; canChange: boolean; snap: boolean; setSnap(on: boolean): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const bg = store.meta.background;
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  const set = (patch: Partial<BoardBackground>) => {
    const next: BoardBackground = { ...bg, ...patch };
    if (next.color === undefined) delete next.color;
    store.setMeta("background", next);
  };
  return (
    <div className="zoombar-wrap" ref={ref}>
      <button
        className={snap ? "on" : ""}
        onClick={() => setSnap(!snap)}
        aria-pressed={snap}
        aria-label="グリッドに合わせる"
        title={`グリッドに合わせる (${bg.gridSize}px)${snap ? " ・ Alt を押している間は合わせない" : ""}`}
      >
        <Ico icon={IconGridDots} />
      </button>
      {canChange && (
        <button className={open ? "on" : ""} onClick={() => setOpen((o) => !o)} aria-label="背景とグリッド" title="背景とグリッド" aria-expanded={open}>
          <Ico icon={IconPalette} />
        </button>
      )}
      {open && (
        <div className="bg-pop" role="dialog" aria-label="背景とグリッド">
          <h4>背景の色</h4>
          <div className="bg-swatches">
            <button className={`none${!bg.color ? " on" : ""}`} onClick={() => set({ color: undefined })} aria-label="既定 (画面の色に合わせる)" title="既定 (画面の色に合わせる)" />
            {BACKGROUND_COLORS.map((c) => (
              <button key={c.color} className={bg.color === c.color ? "on" : ""} style={{ background: c.color }} onClick={() => set({ color: c.color })} aria-label={c.name} title={c.name} />
            ))}
          </div>
          <h4>模様</h4>
          <div className="row">
            {BACKGROUND_PATTERNS.map((p) => (
              <button key={p} className={bg.pattern === p ? "on" : ""} onClick={() => set({ pattern: p })}>
                {PATTERN_LABEL[p]}
              </button>
            ))}
          </div>
          <label className="row">
            グリッドの間隔
            <input
              type="number"
              min={GRID_MIN}
              max={GRID_MAX}
              step={4}
              value={bg.gridSize}
              style={{ width: 72 }}
              onChange={(e) => {
                const n = Math.round(Number(e.target.value));
                if (n >= GRID_MIN && n <= GRID_MAX) set({ gridSize: n });
              }}
            />
            px
          </label>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            背景は全員に同じに見えます。「グリッドに合わせる」は人ごとの設定です。
          </p>
        </div>
      )}
    </div>
  );
}
