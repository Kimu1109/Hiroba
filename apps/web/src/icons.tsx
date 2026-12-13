/**
 * All UI icons come from Tabler Icons (https://tabler.io/icons), drawn with
 * the same stroke so the interface looks of a piece. Import icons from here,
 * not from emoji or text symbols.
 */
import type { Icon as TablerIcon, IconProps } from "@tabler/icons-react";
import {
  IconArrowUpRight,
  IconCalendar,
  IconChartBar,
  IconHourglass,
  IconListCheck,
  IconWorldWww,
  IconPuzzle,
  IconClick,
  IconFrame,
  IconHandStop,
  IconMessageCircle,
  IconNote,
  IconPencil,
  IconPhoto,
  IconPointer,
  IconSquare,
  IconTypography,
} from "@tabler/icons-react";

export type IconType = TablerIcon;

/** Standard sizes: toolbar tools, buttons in bars and panels, small inline marks. */
export const ICON = { tool: 20, button: 18, small: 16 } as const;
export const STROKE = 1.75;

/** An icon with the house stroke; decorative unless given a label. */
export function Ico({ icon: I, size = ICON.button, label, ...rest }: { icon: IconType; size?: number; label?: string } & Omit<IconProps, "size">) {
  return <I size={size} stroke={STROKE} aria-hidden={label ? undefined : true} aria-label={label} role={label ? "img" : undefined} {...rest} />;
}

/** One icon per tool and widget type, shared by the toolbar and the widgets themselves. */
export const TOOL_ICONS = {
  select: IconPointer,
  hand: IconHandStop,
  sticky: IconNote,
  text: IconTypography,
  shape: IconSquare,
  pen: IconPencil,
  image: IconPhoto,
  button: IconClick,
  frame: IconFrame,
  connector: IconArrowUpRight,
  chat: IconMessageCircle,
  calendar: IconCalendar,
  embed: IconWorldWww,
  plugin: IconPuzzle,
  todo: IconListCheck,
  vote: IconChartBar,
  timer: IconHourglass,
} satisfies Record<string, IconType>;
