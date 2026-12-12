/**
 * What a widget may look like (M8, D56/D58/D61): the colour palette, the
 * allowed `style` keys and values, and how a style turns into CSS. Shared by
 * the editor, the server's checks and the static site export, so all three
 * agree on what is valid and how it looks.
 */
import { z } from "zod";

// ---- colours (D61): 8 hues + white / grey / black, each in a light and a strong tone ----

export interface PaletteColor {
  id: string;
  name: string;
  /** fills: stickies, shapes, frames */
  light: string;
  /** lines and text: outlines, arrows, ink, text colour */
  strong: string;
}

export const PALETTE: readonly PaletteColor[] = [
  { id: "yellow", name: "黄", light: "#fde68a", strong: "#ca8a04" },
  { id: "orange", name: "橙", light: "#fed7aa", strong: "#ea580c" },
  { id: "red", name: "赤", light: "#fecaca", strong: "#dc2626" },
  { id: "pink", name: "桃", light: "#fbcfe8", strong: "#db2777" },
  { id: "purple", name: "紫", light: "#e9d5ff", strong: "#7c3aed" },
  { id: "blue", name: "青", light: "#bfdbfe", strong: "#2563eb" },
  { id: "cyan", name: "水色", light: "#a5f3fc", strong: "#0891b2" },
  { id: "green", name: "緑", light: "#bbf7d0", strong: "#16a34a" },
];
export const NEUTRALS: readonly PaletteColor[] = [
  { id: "white", name: "白", light: "#ffffff", strong: "#ffffff" },
  { id: "grey", name: "灰", light: "#e2e8f0", strong: "#64748b" },
  { id: "black", name: "黒", light: "#334155", strong: "#1e293b" },
];
/** Every colour offered, in display order. */
export const ALL_COLORS: readonly PaletteColor[] = [...PALETTE, ...NEUTRALS];

/** The 8 hues (for things that take one colour, e.g. calendar events, the site accent). */
export const HUE_IDS = PALETTE.map((c) => c.id) as [string, ...string[]];

/** A colour code we are sure is only a colour (D56). */
export const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
export const colorSchema = z.string().regex(COLOR_RE, "色は #rrggbb の形");

/** Perceived lightness 0..1 of a #rgb/#rrggbb colour (for picking readable text on a fill). */
export function lightness(hex: string): number {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255) as [number, number, number];
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

// ---- fonts (D58) ----

export const FONT_KINDS = ["sans", "serif", "rounded", "hand", "mono"] as const;
export type FontKind = (typeof FONT_KINDS)[number];
export const FONT_LABELS: Record<FontKind, string> = { sans: "ゴシック", serif: "明朝", rounded: "丸ゴシック", hand: "手書き風", mono: "等幅" };
/** The bundled web font first, then what the device has. */
export const FONT_STACKS: Record<FontKind, string> = {
  sans: `"Noto Sans JP", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, system-ui, sans-serif`,
  serif: `"Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", serif`,
  rounded: `"Zen Maru Gothic", "Hiragino Maru Gothic ProN", "Noto Sans JP", sans-serif`,
  hand: `"Klee One", "Noto Sans JP", sans-serif`,
  mono: `"M PLUS 1 Code", ui-monospace, SFMono-Regular, Menlo, monospace`,
};
/** The bundled font of each kind (their files are in the web build; the static export copies what a page uses). */
export const FONT_FAMILIES: Record<FontKind, string> = { sans: "Noto Sans JP", serif: "Noto Serif JP", rounded: "Zen Maru Gothic", hand: "Klee One", mono: "M PLUS 1 Code" };

// ---- text sizes ----

export const FONT_SIZE_PRESETS: readonly { label: string; size: number }[] = [
  { label: "小", size: 12 },
  { label: "中", size: 16 },
  { label: "大", size: 24 },
  { label: "特大", size: 36 },
  { label: "見出し", size: 48 },
];

// ---- the style table (D56) ----

export const styleSchema = z
  .object({
    fill: colorSchema,
    fillOpacity: z.number().min(0).max(1),
    stroke: colorSchema,
    strokeWidth: z.number().min(0).max(12),
    strokeStyle: z.enum(["solid", "dashed", "dotted"]),
    textColor: colorSchema,
    fontSize: z.union([z.number().min(6).max(200), z.literal("auto")]),
    fontFamily: z.enum(FONT_KINDS),
    fontWeight: z.enum(["normal", "bold"]),
    fontStyle: z.enum(["normal", "italic"]),
    textAlign: z.enum(["left", "center", "right"]),
    verticalAlign: z.enum(["top", "middle", "bottom"]),
    opacity: z.number().min(0).max(1),
  })
  .partial();
export type WidgetStyle = z.infer<typeof styleSchema>;
export const STYLE_KEYS = Object.keys(styleSchema.shape) as (keyof WidgetStyle)[];

/** Why a style value may not be written (null: fine). Unknown keys are refused. */
export function checkStyleValue(key: string, value: unknown): string | null {
  const s = (styleSchema.shape as Record<string, z.ZodType>)[key];
  if (!s) return `style.${key} is not a style`;
  const r = s.safeParse(value);
  return r.success ? null : `style.${key}: ${r.error.issues[0]?.message ?? "invalid"}`;
}

/** The style keys whose value differs between two styles (added, changed or removed). */
export function changedStyleKeys(before: Record<string, unknown> | undefined, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after)]);
  return [...keys].filter((k) => (before ?? {})[k] !== after[k] && k in after);
}

/** Keep only valid keys and values (imports, templates, and old boards being copied). */
export function cleanStyle(style: Record<string, unknown> | undefined): WidgetStyle {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(style ?? {})) if (!checkStyleValue(k, v)) out[k] = v;
  return out as WidgetStyle;
}

// ---- style → CSS (editor and static export) ----

/** Which style groups each widget type uses (the inspector shows these, the format painter copies these). */
export const STYLE_GROUPS: Record<string, readonly (keyof WidgetStyle)[]> = {
  sticky: ["fill", "textColor", "fontSize", "fontFamily", "fontWeight", "fontStyle", "textAlign", "verticalAlign"],
  shape: ["fill", "fillOpacity", "stroke", "strokeWidth", "strokeStyle", "textColor", "fontSize", "fontFamily", "fontWeight", "fontStyle", "textAlign", "verticalAlign"],
  text: ["textColor", "fontSize", "fontFamily", "textAlign"],
  button: ["fill", "textColor", "fontSize", "fontFamily", "fontWeight"],
  frame: ["fill", "fontFamily"],
};

export const DEFAULT_FONT_SIZE: Record<string, number> = { sticky: 16, shape: 16, text: 18, button: 15, frame: 13 };

/** Font size in px for a widget, with "auto" resolved by the caller (here: the default). */
export function fontSizeOf(type: string, style: WidgetStyle): number {
  return typeof style.fontSize === "number" ? style.fontSize : (DEFAULT_FONT_SIZE[type] ?? 16);
}

/** CSS for a widget's text (React style keys; the static export converts them). */
export function textCss(type: string, style: WidgetStyle, boardFont?: FontKind, autoSize?: number): Record<string, string | number> {
  const css: Record<string, string | number> = {};
  css.fontSize = style.fontSize === "auto" && autoSize ? autoSize : fontSizeOf(type, style);
  const font = style.fontFamily ?? boardFont;
  if (font) css.fontFamily = FONT_STACKS[font];
  if (style.textColor) css.color = style.textColor;
  else if (style.fill && (type === "sticky" || type === "shape" || type === "button") && lightness(style.fill) < 0.45) css.color = "#ffffff"; // readable on dark fills
  if (style.fontWeight) css.fontWeight = style.fontWeight === "bold" ? (font === "hand" ? 600 : 700) : 400;
  if (style.fontStyle) css.fontStyle = style.fontStyle;
  if (style.textAlign) css.textAlign = style.textAlign;
  return css;
}

/** Fill with opacity applied (#rrggbb + alpha), or "transparent". */
export function fillWithOpacity(fill: string, opacity: number | undefined): string {
  if (opacity === undefined || opacity >= 1) return fill;
  if (opacity <= 0) return "transparent";
  const h = fill.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6);
  return `#${full}${Math.round(opacity * 255).toString(16).padStart(2, "0")}`;
}

export const DASH: Record<string, string | undefined> = { solid: undefined, dashed: "8 6", dotted: "1 5" };

/**
 * "auto" text size: the largest size (10..48) at which the text roughly fits
 * the box. An estimate from the text length (no measuring), the same in the
 * editor and the static export.
 */
export function autoFontSize(text: string, w: number, h: number, padding = 24): number {
  const iw = Math.max(10, w - padding);
  const ih = Math.max(10, h - padding);
  const chars = Math.max(1, [...text].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0));
  const lines = Math.max(1, text.split("\n").length);
  // area per character ~ size² × 1.4 (line height); also keep the longest line within the width
  let size = Math.sqrt((iw * ih) / (chars * 1.4));
  size = Math.min(size, ih / (lines * 1.4));
  const longest = Math.max(...text.split("\n").map((l) => [...l].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0)), 1);
  if (lines > 1 || chars < 8) size = Math.min(size, iw / longest);
  return Math.max(10, Math.min(48, Math.floor(size)));
}
