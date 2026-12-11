/**
 * Presentation mode (M4): the board's frames, in table-of-contents order, one
 * per screen. Arrow keys / Space / PageUp-Down / Home-End or a swipe move
 * between slides, Esc ends. The camera does the work: each slide fits its
 * frame to the whole window, so widgets stay live (buttons, chat, players).
 */
import { useCallback, useEffect, useRef } from "react";
import type { WidgetData } from "@hiroba/shared";
import type { Camera } from "../camera.ts";
import { Ico } from "../icons.tsx";
import { IconChevronLeft, IconChevronRight, IconNotes, IconX } from "@tabler/icons-react";

/** Camera state that fills the window with `f` (ignoring the editor's toolbars). */
export function slideView(camera: Camera, f: WidgetData) {
  const saved = camera.insets;
  camera.insets = { top: 0, right: 0, bottom: 0, left: 0 };
  // frames draw their title above the box: include it
  const pad = Math.min(32, camera.viewW * 0.03);
  const s = camera.fitting({ x: f.x, y: f.y - 34, w: f.w, h: f.h + 34 }, pad, 8);
  camera.insets = saved;
  return s;
}

export function Presenter({
  slides,
  index,
  camera,
  onIndex,
  onExit,
  following = null,
  onPresenterWindow,
}: {
  slides: WidgetData[];
  index: number;
  camera: Camera;
  onIndex(i: number): void;
  onExit(): void;
  /** watching someone else's presentation: their name (our own controls are off) */
  following?: string | null;
  /** open the presenter window (notes, next slide, timer) */
  onPresenterWindow?(): void;
}) {
  const slide = slides[index];
  const go = useCallback((i: number) => onIndex(Math.max(0, Math.min(slides.length - 1, i))), [onIndex, slides.length]);

  // move the camera to the slide (and again when the window changes size or the frame moves)
  useEffect(() => {
    if (!slide) return;
    camera.animateTo(slideView(camera, slide), 500);
  }, [camera, slide?.id, slide?.x, slide?.y, slide?.w, slide?.h]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onResize = () => slide && camera.set(slideView(camera, slide));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [camera, slide]);

  // keys: caught before the board's own shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea, [contenteditable]")) return;
      const k = e.key;
      const next = k === "ArrowRight" || k === "ArrowDown" || k === "PageDown" || (k === " " && !e.shiftKey) || k === "Enter";
      const prev = k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp" || (k === " " && e.shiftKey) || k === "Backspace";
      if (next) go(index + 1);
      else if (prev) go(index - 1);
      else if (k === "Home") go(0);
      else if (k === "End") go(slides.length - 1);
      else if (k === "Escape") onExit();
      else if (e.ctrlKey || e.metaKey) return; // let the browser have its shortcuts
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, index, onExit, slides.length]);

  // swipes (touch): left / right flick, measured on the whole window
  const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (e.pointerType === "touch" && e.isPrimary) swipe.current = { x: e.clientX, y: e.clientY, t: performance.now() };
    };
    const up = (e: PointerEvent) => {
      const s = swipe.current;
      swipe.current = null;
      if (!s || e.pointerType !== "touch") return;
      const dx = e.clientX - s.x;
      const dy = e.clientY - s.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && performance.now() - s.t < 800) go(index + (dx < 0 ? 1 : -1));
      // a drag or pinch moved the camera: put the slide back
      else if (slide && Math.hypot(dx, dy) > 10) camera.animateTo(slideView(camera, slide), 300);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
    };
  }, [camera, go, index, slide]);

  // Leaving full screen does not end the presentation: opening the presenter window (or
  // switching screens) leaves full screen too. Esc in full screen only leaves full screen;
  // a second Esc ends the presentation.

  if (!slide) return null;
  return (
    <>
      <div className="present-progress" style={{ width: `${((index + 1) / slides.length) * 100}%` }} />
      <div className="present-bar" role="toolbar" aria-label="プレゼン">
        {following === null && (
          <button onClick={() => go(index - 1)} disabled={index === 0} aria-label="前のスライド">
            <Ico icon={IconChevronLeft} />
          </button>
        )}
        <span className="present-pos" aria-live="polite">
          {index + 1} / {slides.length}
          <span className="present-title">{following !== null ? `${following} さんの発表を表示中` : (slide.props.title as string) || "無題"}</span>
        </span>
        {following === null && (
          <button onClick={() => go(index + 1)} disabled={index === slides.length - 1} aria-label="次のスライド">
            <Ico icon={IconChevronRight} />
          </button>
        )}
        {onPresenterWindow && (
          <button onClick={onPresenterWindow} aria-label="発表者画面を開く" title="発表者画面 (メモ・次のスライド・タイマー) を別ウィンドウで開く">
            <Ico icon={IconNotes} />
          </button>
        )}
        <button onClick={onExit} aria-label="プレゼンを終わる" title="終わる (Esc)">
          <Ico icon={IconX} />
        </button>
      </div>
    </>
  );
}
