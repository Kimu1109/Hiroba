/**
 * Widget renderers. Each widget is an absolutely positioned DOM element in
 * world coordinates; the parent "world" element carries the camera transform.
 * Ink is an SVG inside its own widget element, so it stacks (z-order) with
 * every other widget naturally.
 */
import { memo, Suspense, useEffect, useMemo, useRef } from "react";
import { autoFontSize, replyFill, splitLinks, DASH, fillWithOpacity, shapePath, shapeTextBox, textCss, type FontKind, type WidgetData, type WidgetStyle } from "@hiroba/shared";
import { RichEditor, RichView, useStore } from "./richtext.tsx";
import { ChatWidget } from "./components/ChatWidget.tsx";
import { CalendarWidget } from "./components/CalendarWidget.tsx";
import { EmbedWidget } from "./components/EmbedWidget.tsx";
import { PluginWidget } from "./components/PluginWidget.tsx";
import { TodoWidget } from "./components/TodoWidget.tsx";
import { VoteWidget } from "./components/VoteWidget.tsx";
import { TimerWidget } from "./components/TimerWidget.tsx";
import { WidgetExtras } from "./together.tsx";
import { ReplyBody } from "./reply-view.tsx";
import { Ico } from "./icons.tsx";
import { IconArrowRight, IconExternalLink, IconLayoutBoard, IconLock } from "@tabler/icons-react";

export interface WidgetViewProps {
  w: WidgetData;
  selected: boolean;
  editing: boolean;
  onTextChange(id: string, text: string): void;
  onEditEnd(): void;
  /** zoom bucket × devicePixelRatio: screen pixels per world pixel, for picking image sizes */
  imageScale: number;
  assetsUrl: string;
}

export const WidgetView = memo(function WidgetView({ w, selected, editing, onTextChange, onEditEnd, imageScale, assetsUrl }: WidgetViewProps) {
  const style: React.CSSProperties = {
    transform: `translate(${w.x}px, ${w.y}px)${w.rotation ? ` rotate(${w.rotation}deg)` : ""}`,
    // rotate about the centre, as the static export and the arrows assume
    ...(w.rotation ? { transformOrigin: "50% 50%" } : {}),
    width: w.w,
    height: w.h,
  };
  const cls = `w w-${w.type}${selected ? " sel" : ""}${w.locked ? " locked" : ""}`;
  return (
    <div className={cls} style={style} data-wid={w.id}>
      <Body w={w} selected={selected} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} imageScale={w.type === "image" ? imageScale : 1} assetsUrl={assetsUrl} />
      <WidgetExtras w={w} />
      {w.locked && (
        <span className="lock-badge">
          <Ico icon={IconLock} size={14} label="ロック中" />
        </span>
      )}
    </div>
  );
}, sameProps);

/** Only image widgets care about the zoom bucket; don't re-render the rest when it changes. */
function sameProps(a: WidgetViewProps, b: WidgetViewProps) {
  return (
    a.w === b.w &&
    a.selected === b.selected &&
    a.editing === b.editing &&
    a.onTextChange === b.onTextChange &&
    a.onEditEnd === b.onEditEnd &&
    a.assetsUrl === b.assetsUrl &&
    (a.w.type !== "image" || a.imageScale === b.imageScale)
  );
}

function Body({ w, selected, editing, onTextChange, onEditEnd, imageScale, assetsUrl }: WidgetViewProps) {
  const fill = (w.style.fill as string) ?? undefined;
  const boardFont = useBoardFont();
  switch (w.type) {
    case "sticky":
      return (
        <div className={`sticky va-${(w.style.verticalAlign as string) ?? "top"}`} style={{ background: fill ?? "#fde68a" }}>
          <TextBody w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />
        </div>
      );
    case "text":
      // M1+: rich text; text widgets from M0 keep their plain text
      return w.rich !== undefined ? (
        <RichBody w={w} editing={editing} onEditEnd={onEditEnd} />
      ) : (
        <TextBody w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />
      );
    case "shape":
      return <ShapeBody w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />;
    case "image":
      return <img className="image" src={imageSrc(w, imageScale, assetsUrl)} alt={(w.props.alt as string) ?? ""} draggable={false} decoding="async" loading="lazy" />;
    case "button": {
      const a = w.props.action as { kind: string } | undefined;
      return (
        <div className="wbutton" role="button" style={fill ? { background: fill } : undefined}>
          <span style={textCss("button", w.style as WidgetStyle, boardFont) as React.CSSProperties}>{(w.props.label as string) || "ボタン"}</span>
          {a && (
            <span className="button-kind">
              <Ico icon={a.kind === "openUrl" ? IconExternalLink : a.kind === "openBoard" ? IconLayoutBoard : IconArrowRight} size={16} />
            </span>
          )}
        </div>
      );
    }
    case "frame":
      return (
        <div className="frame" style={{ background: fill ?? "rgba(0,0,0,0.03)" }}>
          <div className="frame-title" style={textCss("frame", w.style as WidgetStyle, boardFont) as React.CSSProperties}>{(w.props.title as string) || "フレーム"}</div>
        </div>
      );
    case "ink":
      return <Ink w={w} />;
    case "chat":
      return <ChatWidget w={w} />;
    case "calendar":
      return <CalendarWidget w={w} />;
    case "embed":
      return <EmbedWidget w={w} selected={selected} />;
    case "plugin":
      return <PluginWidget w={w} selected={selected} />;
    case "todo":
      return <TodoWidget w={w} />;
    case "vote":
      return <VoteWidget w={w} />;
    case "timer":
      return <TimerWidget w={w} />;
    case "reply":
      return <ReplyBody w={w} />;
    case "connector":
      return null; // drawn by the connector layer (connectors.tsx)
    default:
      return null;
  }
}

/** A shape (D57): its outline as one SVG path (drawn and clicked), the text in the shape's text box. */
function ShapeBody({ w, editing, onTextChange, onEditEnd }: TextBodyProps) {
  const kind = (w.props.shape as string) ?? "rect";
  const tail = w.props.tail as string | undefined;
  const st = w.style as WidgetStyle;
  const d = useMemo(() => shapePath(kind, w.w, w.h, tail), [kind, w.w, w.h, tail]);
  const sw = st.strokeWidth ?? 2;
  const dash = DASH[st.strokeStyle ?? "solid"];
  const [bx, by, bw, bh] = shapeTextBox(kind, tail);
  return (
    <>
      <svg className="shape-svg" width={w.w} height={w.h} viewBox={`0 0 ${w.w} ${w.h}`}>
        <path
          d={d}
          fill={fillWithOpacity(st.fill ?? "#bfdbfe", st.fillOpacity)}
          stroke={sw > 0 ? (st.stroke ?? "#334155") : "none"}
          strokeWidth={sw}
          strokeDasharray={dash ? dash.split(" ").map((n) => Number(n) * Math.max(1, sw / 2)).join(" ") : undefined}
          strokeLinejoin="round"
          strokeLinecap={st.strokeStyle === "dotted" ? "round" : undefined}
        />
      </svg>
      <div className={`shape-text va-${st.verticalAlign ?? "middle"}`} style={{ left: `${bx * 100}%`, top: `${by * 100}%`, width: `${bw * 100}%`, height: `${bh * 100}%` }}>
        <TextBody w={w} editing={editing} onTextChange={onTextChange} onEditEnd={onEditEnd} />
      </div>
    </>
  );
}

/** Widgets without a font of their own take the board's default font from the canvas (CSS), so none is passed here. */
function useBoardFont(): FontKind | undefined {
  return undefined;
}

type TextBodyProps = Pick<WidgetViewProps, "w" | "editing" | "onTextChange" | "onEditEnd">;

function TextBody({ w, editing, onTextChange, onEditEnd }: TextBodyProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editing]);
  const boardFont = useBoardFont();
  const auto = w.style.fontSize === "auto" ? autoFontSize(w.text ?? "", w.w, w.h) : undefined;
  const css = textCss(w.type, w.style as WidgetStyle, boardFont, auto) as React.CSSProperties;
  if (editing) {
    return (
      <textarea
        ref={ref}
        className="text-edit"
        style={css}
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
    <div className="text" style={css}>
      <LinkedText text={w.text ?? ""} />
    </div>
  );
}

/** Plain text with its web addresses as links (D69: only on screen, the text itself is unchanged). */
export function LinkedText({ text }: { text: string }) {
  if (!/https?:\/\//i.test(text)) return <>{text}</>;
  return (
    <>
      {splitLinks(text).map((p, i) =>
        p.href ? (
          <a key={i} href={p.href} data-href={p.href} target="_blank" rel="noopener noreferrer nofollow">
            {p.text}
          </a>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

function RichBody({ w, editing, onEditEnd }: { w: WidgetData; editing: boolean; onEditEnd(): void }) {
  const store = useStore();
  const fragment = store?.getRich(w.id);
  if (!store || !fragment) return null;
  // (hooks before the early return below)
  const css = textCss("text", w.style as WidgetStyle) as React.CSSProperties;
  if (editing)
    return (
      <div className="rich" style={css}>
        <Suspense fallback={<div className="rich text"><RichView fragment={fragment} /></div>}>
          <RichEditor
            fragment={fragment}
            onDone={onEditEnd}
            onEdit={() => store.touch(w.id)}
            onHeight={(px) => {
              // grow to fit the text (never shrink: a size set by hand is kept)
              const cur = store.widgets.get(w.id);
              if (cur && !cur.locked && px > cur.h + 1) store.update(w.id, { h: Math.ceil(px) });
            }}
          />
        </Suspense>
      </div>
    );
  return (
    <div className="rich text" style={css}>
      <RichView fragment={fragment} />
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

/**
 * Uploaded images ("/assets/<hash>") come in 256px, 1024px and original
 * sizes; load the smallest that is sharp at the current zoom.
 */
export function imageSrc(w: WidgetData, scale: number, assetsUrl: string): string {
  const src = w.props.src as string;
  if (!/^\/assets\/[0-9a-f]{64}$/.test(src)) return src;
  const px = Math.max(w.w, w.h) * scale;
  const size = px <= 256 ? "256" : px <= 1024 ? "1024" : "orig";
  return `${assetsUrl}${src}/${size}`;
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
    case "chat":
      return "#c7d2fe";
    case "calendar":
      return "#bae6fd";
    case "embed":
    case "plugin":
      return "#e2e8f0";
    case "todo":
      return "#d9f99d";
    case "vote":
      return "#fbcfe8";
    case "timer":
      return "#fed7aa";
    case "reply":
      return replyFill(w.props.color as string | undefined);
    default:
      return (w.style.fill as string) ?? "#fde68a";
  }
}
