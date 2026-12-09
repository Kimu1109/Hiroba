/**
 * Widget renderers. Each widget is an absolutely positioned DOM element in
 * world coordinates; the parent "world" element carries the camera transform.
 * Ink is an SVG inside its own widget element, so it stacks (z-order) with
 * every other widget naturally.
 */
import { memo, useEffect, useMemo, useRef } from "react";
import type { WidgetData } from "@hiroba/shared";

export interface WidgetViewProps {
  w: WidgetData;
  selected: boolean;
  editing: boolean;
  onTextChange(id: string, text: string): void;
  onEditEnd(): void;
}

export const WidgetView = memo(function WidgetView({ w, selected, editing, onTextChange, onEditEnd }: WidgetViewProps) {
  const style: React.CSSProperties = {
    transform: `translate(${w.x}px, ${w.y}px)${w.rotation ? ` rotate(${w.rotation}deg)` : ""}`,
    width: w.w,
    height: w.h,
  };
  const cls = `w w-${w.type}${selected ? " sel" : ""}${w.locked ? " locked" : ""}`;
  return (
    <div className={cls} style={style} data-wid={w.id}>
      <Body w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />
      {w.locked && <span className="lock-badge" aria-label="ロック中">🔒</span>}
    </div>
  );
});

function Body({ w, editing, onTextChange, onEditEnd }: Omit<WidgetViewProps, "selected">) {
  const fill = (w.style.fill as string) ?? undefined;
  switch (w.type) {
    case "sticky":
      return (
        <div className="sticky" style={{ background: fill ?? "#fde68a" }}>
          <TextBody w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />
        </div>
      );
    case "text":
      return <TextBody w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />;
    case "shape": {
      const shape = (w.props.shape as string) ?? "rect";
      return (
        <div className={`shape shape-${shape}`} style={{ background: fill ?? "#bfdbfe", borderColor: (w.style.stroke as string) ?? "#334155" }}>
          <TextBody w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />
        </div>
      );
    }
    case "image":
      return <img className="image" src={w.props.src as string} alt={(w.props.alt as string) ?? ""} draggable={false} decoding="async" loading="lazy" />;
    case "button": {
      const a = w.props.action as { kind: string } | undefined;
      return (
        <div className="button" role="button">
          <span>{(w.props.label as string) || "ボタン"}</span>
          {a && <span className="button-kind">{a.kind === "openUrl" ? "↗" : "⌖"}</span>}
        </div>
      );
    }
    case "frame":
      return (
        <div className="frame" style={{ background: fill ?? "rgba(0,0,0,0.03)" }}>
          <div className="frame-title">{(w.props.title as string) || "フレーム"}</div>
        </div>
      );
    case "ink":
      return <Ink w={w} />;
    default:
      return null;
  }
}

function TextBody({ w, editing, onTextChange, onEditEnd }: Omit<WidgetViewProps, "selected">) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editing]);
  const fontSize = (w.style.fontSize as number) ?? (w.type === "sticky" ? 16 : 18);
  if (editing) {
    return (
      <textarea
        ref={ref}
        className="text-edit"
        style={{ fontSize }}
        value={w.text ?? ""}
        onChange={(e) => onTextChange(w.id, e.target.value)}
        onBlur={onEditEnd}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onEditEnd();
        }}
        onPointerDown={(e) => e.stopPropagation()}
      />
    );
  }
  return (
    <div className="text" style={{ fontSize }}>
      {w.text}
    </div>
  );
}

function Ink({ w }: { w: WidgetData }) {
  const pts = w.props.points as number[];
  const d = useMemo(() => inkPath(pts), [pts]);
  return (
    <svg className="ink" width={w.w} height={w.h} viewBox={`0 0 ${w.w} ${w.h}`}>
      <path d={d} fill="none" stroke={(w.props.color as string) ?? "#111"} strokeWidth={(w.props.width as number) ?? 3} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Smooth path through points using quadratic midpoints. */
export function inkPath(p: number[]): string {
  if (p.length < 4) return p.length === 2 ? `M${p[0]} ${p[1]}l0.01 0` : "";
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 2; i < p.length - 2; i += 2) {
    const mx = (p[i]! + p[i + 2]!) / 2;
    const my = (p[i + 1]! + p[i + 3]!) / 2;
    d += `Q${p[i]} ${p[i + 1]} ${mx} ${my}`;
  }
  d += `L${p[p.length - 2]} ${p[p.length - 1]}`;
  return d;
}

/** Colours used by the low-zoom canvas renderer. */
export function lodColor(w: WidgetData): string {
  switch (w.type) {
    case "frame":
      return "rgba(100,116,139,0.10)";
    case "ink":
      return "rgba(30,41,59,0.35)";
    case "image":
      return "#94a3b8";
    case "button":
      return "#2563eb";
    case "text":
      return "rgba(30,41,59,0.25)";
    default:
      return (w.style.fill as string) ?? "#fde68a";
  }
}
