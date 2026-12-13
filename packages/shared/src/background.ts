/**
 * The board's background and grid (M10, D71): a colour, a pattern and the grid
 * spacing, kept in the board's meta under `background`. Editors change it, the
 * server checks it, and the editor, the public page and the static export draw it.
 */
import { z } from "zod";
import { lightness, PALETTE } from "./style.ts";

export const BACKGROUND_PATTERNS = ["dots", "lines", "none"] as const;
export type BackgroundPattern = (typeof BACKGROUND_PATTERNS)[number];

/** The colours a board may take: the light tone of the 8 hues, white, a pale grey and a dark slate. */
export const BACKGROUND_COLORS: readonly { color: string; name: string }[] = [
  ...PALETTE.map((c) => ({ color: c.light, name: c.name })),
  { color: "#ffffff", name: "白" },
  { color: "#f1f5f9", name: "薄い灰" },
  { color: "#1e293b", name: "黒" },
];

export const GRID_MIN = 8;
export const GRID_MAX = 200;

export const backgroundSchema = z
  .object({
    color: z
      .string()
      .refine((c) => BACKGROUND_COLORS.some((b) => b.color === c), "背景の色は選択肢から")
      .optional(),
    pattern: z.enum(BACKGROUND_PATTERNS),
    gridSize: z.number().int().min(GRID_MIN).max(GRID_MAX),
  })
  .strict();

export type BoardBackground = z.infer<typeof backgroundSchema>;

/** What a board without settings looks like (the dotted paper of M1). */
export const DEFAULT_BACKGROUND: BoardBackground = { pattern: "dots", gridSize: 24 };

/** The board's background from its meta value; anything unreadable falls back to the default. */
export function readBackground(value: unknown): BoardBackground {
  const r = backgroundSchema.safeParse(value);
  return r.success ? r.data : DEFAULT_BACKGROUND;
}

/** Is the background dark (so text without a colour of its own is drawn light)? */
export function isDarkBackground(bg: BoardBackground): boolean {
  return bg.color !== undefined && lightness(bg.color) < 0.4;
}

/** The colour of the grid's dots or lines on a background. */
export function gridInk(bg: BoardBackground, darkTheme = false): string {
  if (isDarkBackground(bg) || (darkTheme && !bg.color)) return "rgba(255,255,255,.14)";
  return bg.color ? "rgba(15,23,42,.13)" : "#d9d6cc";
}

/**
 * CSS for the pattern at a scale (screen pixels per board unit). Very fine grids are drawn every 5th
 * line, and not at all when even that would be crowded.
 */
export function gridCss(bg: BoardBackground, scale: number, darkTheme = false): { backgroundImage?: string; backgroundSize?: string } {
  if (bg.pattern === "none") return {};
  let step = bg.gridSize * scale;
  if (step < 6) step *= 5;
  if (step < 6) return {};
  const ink = gridInk(bg, darkTheme);
  const size = `${Math.round(step * 100) / 100}px ${Math.round(step * 100) / 100}px`;
  if (bg.pattern === "dots") return { backgroundImage: `radial-gradient(circle, ${ink} 1px, transparent 1.2px)`, backgroundSize: size };
  return {
    backgroundImage: `linear-gradient(to right, ${ink} 1px, transparent 1px), linear-gradient(to bottom, ${ink} 1px, transparent 1px)`,
    backgroundSize: size,
  };
}

/** A value moved to the nearest grid line. */
export const snapTo = (v: number, grid: number) => Math.round(v / grid) * grid;
