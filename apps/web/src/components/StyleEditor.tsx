/**
 * The look of the selected widgets (M8): fill, text colour, size, font,
 * bold / italic, alignment, and the format painter. Shows only what the
 * selected types use (STYLE_GROUPS), and changes all of them at once.
 */
import { useState } from "react";
import {
  ALL_COLORS,
  FONT_KINDS,
  FONT_LABELS,
  FONT_SIZE_PRESETS,
  STYLE_GROUPS,
  type WidgetData,
  type WidgetStyle,
} from "@hiroba/shared";
import {
  IconAlignCenter,
  IconAlignLeft,
  IconAlignRight,
  IconBold,
  IconBrush,
  IconClipboardCheck,
  IconItalic,
  IconLayoutAlignBottom,
  IconLayoutAlignMiddle,
  IconLayoutAlignTop,
} from "@tabler/icons-react";
import type { BoardStore } from "../store.ts";
import { copiedFormat, copyFormat, pasteFormat } from "../format-painter.ts";
import { Ico } from "../icons.tsx";

type Key = keyof WidgetStyle;

export function StyleEditor({ store, selected }: { store: BoardStore; selected: WidgetData[] }) {
  const [, rerender] = useState(0);
  const editable = selected.filter((w) => !w.locked);
  const uses = (k: Key) => editable.some((w) => STYLE_GROUPS[w.type]?.includes(k));
  /** the value when all selected widgets that use the key agree */
  const value = <K extends Key>(k: K): WidgetStyle[K] | undefined => {
    const vals = editable.filter((w) => STYLE_GROUPS[w.type]?.includes(k)).map((w) => (w.style as WidgetStyle)[k]);
    return vals.length && vals.every((v) => v === vals[0]) ? vals[0] : undefined;
  };
  const set = (k: Key, v: string | number | undefined) =>
    store.updateMany(
      editable
        .filter((w) => STYLE_GROUPS[w.type]?.includes(k))
        .map((w) => {
          const style = { ...w.style };
          if (v === undefined) delete style[k];
          else style[k] = v;
          return [w.id, { style }];
        }),
    );
  const autoOk = editable.every((w) => w.type === "sticky" || w.type === "shape" || !STYLE_GROUPS[w.type]?.includes("fontSize"));
  const size = value("fontSize");
  const align = value("textAlign");
  const valign = value("verticalAlign");
  const fmt = copiedFormat();

  if (!editable.length) return null;
  return (
    <div className="style-editor">
      {uses("fill") && (
        <div className="row swatches" role="group" aria-label="塗りの色">
          {ALL_COLORS.map((c) => (
            <button key={c.id} className={value("fill") === c.light ? "on" : ""} style={{ background: c.light }} aria-label={`塗り: ${c.name}`} title={c.name} onClick={() => set("fill", c.light)} />
          ))}
        </div>
      )}
      {uses("textColor") && (
        <div className="row swatches text-swatches" role="group" aria-label="文字の色">
          <button className={`auto${value("textColor") === undefined ? " on" : ""}`} aria-label="文字の色: 自動" title="自動 (塗りに合わせる)" onClick={() => set("textColor", undefined)}>
            A
          </button>
          {ALL_COLORS.map((c) => (
            <button key={c.id} className={value("textColor") === c.strong ? "on" : ""} style={{ color: c.strong, ...(c.id === "white" ? { background: "#334155" } : {}) }} aria-label={`文字: ${c.name}`} title={`文字: ${c.name}`} onClick={() => set("textColor", c.strong)}>
              A
            </button>
          ))}
        </div>
      )}
      {uses("fontSize") && (
        <div className="row" role="group" aria-label="文字の大きさ">
          {FONT_SIZE_PRESETS.map((p) => (
            <button key={p.size} className={size === p.size ? "on" : ""} onClick={() => set("fontSize", p.size)} title={`${p.size}px`}>
              {p.label}
            </button>
          ))}
          {autoOk && (
            <button className={size === "auto" ? "on" : ""} onClick={() => set("fontSize", "auto")} title="部品の大きさに合わせる">
              自動
            </button>
          )}
          <input
            type="number"
            min={6}
            max={200}
            aria-label="文字の大きさ (px)"
            className="size-input"
            value={typeof size === "number" ? size : ""}
            placeholder={size === "auto" ? "自動" : "—"}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (n >= 6 && n <= 200) set("fontSize", n);
            }}
          />
        </div>
      )}
      {uses("fontFamily") && (
        <label className="row">
          フォント
          <select aria-label="フォント" value={value("fontFamily") ?? ""} onChange={(e) => set("fontFamily", e.target.value || undefined)}>
            <option value="">ボードの既定</option>
            {FONT_KINDS.map((f) => (
              <option key={f} value={f}>
                {FONT_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
      )}
      {(uses("fontWeight") || uses("textAlign")) && (
        <div className="row">
          {uses("fontWeight") && (
            <button className={value("fontWeight") === "bold" ? "on" : ""} aria-label="太字" title="太字" onClick={() => set("fontWeight", value("fontWeight") === "bold" ? undefined : "bold")}>
              <Ico icon={IconBold} />
            </button>
          )}
          {uses("fontStyle") && (
            <button className={value("fontStyle") === "italic" ? "on" : ""} aria-label="斜体" title="斜体" onClick={() => set("fontStyle", value("fontStyle") === "italic" ? undefined : "italic")}>
              <Ico icon={IconItalic} />
            </button>
          )}
          {uses("textAlign") &&
            ([
              ["left", IconAlignLeft, "左揃え"],
              ["center", IconAlignCenter, "中央揃え"],
              ["right", IconAlignRight, "右揃え"],
            ] as const).map(([a, icon, label]) => (
              <button key={a} className={align === a ? "on" : ""} aria-label={label} title={label} onClick={() => set("textAlign", a)}>
                <Ico icon={icon} />
              </button>
            ))}
          {uses("verticalAlign") &&
            ([
              ["top", IconLayoutAlignTop, "上揃え"],
              ["middle", IconLayoutAlignMiddle, "上下中央"],
              ["bottom", IconLayoutAlignBottom, "下揃え"],
            ] as const).map(([a, icon, label]) => (
              <button key={a} className={valign === a ? "on" : ""} aria-label={label} title={label} onClick={() => set("verticalAlign", a)}>
                <Ico icon={icon} />
              </button>
            ))}
        </div>
      )}
      <div className="row">
        {selected.length === 1 && (
          <button
            title="書式をコピー (Ctrl+Alt+C)"
            onClick={() => {
              copyFormat(selected[0]!);
              rerender((n) => n + 1);
            }}
          >
            <Ico icon={IconBrush} />
            書式をコピー
          </button>
        )}
        {fmt && (
          <button title="書式を貼り付け (Ctrl+Alt+V)" onClick={() => pasteFormat(store, editable.map((w) => w.id))}>
            <Ico icon={IconClipboardCheck} />
            書式を貼り付け
          </button>
        )}
      </div>
    </div>
  );
}
