import { z } from "zod";
import { LIMITS, WIDGET_TYPES } from "./model.ts";
import { CALLOUT_TAILS, SHAPE_KINDS } from "./shapes.ts";
import { replyPropsSchema, replyRefSchema } from "./replies.ts";

/** plugin ids: lower-case letters, digits and hyphens */
export const PLUGIN_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const coord = z.number().finite().min(-LIMITS.maxCoord).max(LIMITS.maxCoord);
const size = z.number().finite().positive().max(LIMITS.maxSize);
const id = z.string().min(1).max(64);

const jumpTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("jumpToPoint"), x: coord, y: coord, zoom: z.number().positive().max(16).optional() }),
  z.object({ kind: z.literal("jumpToWidget"), widgetId: id }),
  z.object({
    kind: z.literal("openUrl"),
    url: z.string().max(2048).refine((u) => /^https?:\/\//i.test(u), "only http(s) URLs"),
  }),
  z.object({ kind: z.literal("openBoard"), boardId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), widgetId: id.optional() }),
]);

export const todoItemSchema = z.object({
  text: z.string().max(500),
  done: z.boolean(),
  order: z.string().min(1).max(64),
  assignee: id.optional(),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "期限は YYYY-MM-DD").optional(),
  doneBy: id.optional(),
  doneAt: z.number().optional(),
});

const connectorEnd = z.object({ id: id.optional(), x: coord, y: coord, anchor: z.enum(["auto", "top", "right", "bottom", "left"]).optional() });

const propsByType = {
  sticky: z.object({}).passthrough(),
  text: z.object({}).passthrough(),
  shape: z.object({ shape: z.enum(SHAPE_KINDS), tail: z.enum(CALLOUT_TAILS).optional() }),
  image: z.object({
    src: z.string().max(4096).refine((u) => /^(https?:\/\/|data:image\/(png|jpeg|gif|webp);base64,|\/assets\/)/i.test(u), "bad image src"),
    alt: z.string().max(500),
  }),
  button: z.object({ label: z.string().max(200), action: jumpTarget }),
  frame: z.object({ title: z.string().max(200), showInToc: z.boolean(), presentationOrder: z.number().int().min(0).max(100_000).optional() }),
  connector: z.object({
    from: connectorEnd,
    to: connectorEnd,
    /** before M8: the ends' shapes in one word; now startCap / endCap (capsOf reads both) */
    arrow: z.enum(["none", "end", "both"]).optional(),
    color: z.string().regex(/^#[0-9a-f]{3,8}$/i, "色は #rrggbb の形"),
    width: z.number().positive().max(40),
    // M8 (D59)
    route: z.enum(["straight", "elbow", "curve"]).optional(),
    bend: z.number().min(-2).max(2).optional(),
    dash: z.enum(["solid", "dashed", "dotted"]).optional(),
    startCap: z.enum(["none", "arrow", "arrow-open", "dot", "diamond", "bar"]).optional(),
    endCap: z.enum(["none", "arrow", "arrow-open", "dot", "diamond", "bar"]).optional(),
    label: z.string().max(100).optional(),
    labelAt: z.number().min(0).max(1).optional(),
  }),
  chat: z.object({ title: z.string().max(100) }),
  calendar: z.object({ title: z.string().max(100), view: z.enum(["month", "week"]) }),
  embed: z.object({
    // empty until someone pastes a link
    url: z.string().max(2048).refine((u) => u === "" || /^https?:\/\/[^\s/]+/i.test(u), "only http(s) URLs"),
    mode: z.enum(["card", "frame"]),
  }),
  plugin: z.object({
    pluginId: z.string().regex(PLUGIN_ID, "bad plugin id"),
    // whatever the plugin keeps (JSON), size-limited
    data: z.record(z.string(), z.unknown()).refine((d) => {
      try {
        return new TextEncoder().encode(JSON.stringify(d)).length <= LIMITS.maxPluginDataBytes;
      } catch {
        return false;
      }
    }, "plugin data too large"),
  }),
  // M9 (D63〜D65)
  todo: z.object({ title: z.string().max(100), hideDone: z.boolean().optional(), doneLast: z.boolean().optional() }),
  vote: z
    .object({
      question: z.string().max(200),
      options: z.array(z.object({ id, label: z.string().max(100) })).min(2).max(20),
      maxChoices: z.number().int().min(1).max(20),
      anonymous: z.boolean(),
      showResults: z.enum(["always", "after-vote", "after-close"]),
      closesAt: z.number().int().positive().optional(),
      closed: z.boolean(),
    })
    .refine((p) => new Set(p.options.map((o) => o.id)).size === p.options.length, "選択肢の id が重複しています")
    .refine((p) => p.maxChoices <= p.options.length, "選べる数が選択肢の数を超えています"),
  timer: z.object({
    mode: z.enum(["countdown", "stopwatch"]),
    durationMs: z.number().int().min(1000).max(24 * 3600_000),
    state: z.enum(["idle", "running", "paused"]),
    startedAt: z.number().int().positive().optional(),
    elapsedMs: z.number().int().min(0).max(30 * 24 * 3600_000),
    sound: z.boolean().optional(),
  }),
  // M11 (D74)
  reply: replyPropsSchema,
  ink: z.object({
    points: z.array(z.number().finite()).max(LIMITS.maxInkPoints * 2),
    color: z.string().max(32),
    width: z.number().positive().max(200),
  }),
} as const;

export const widgetBaseSchema = z.object({
  id,
  type: z.enum(WIDGET_TYPES),
  x: coord,
  y: coord,
  w: size,
  h: size,
  rotation: z.number().finite(),
  z: z.string().min(1).max(64),
  locked: z.boolean(),
  parentId: id.optional(),
  style: z.record(z.string(), z.union([z.string().max(64), z.number().finite()])),
  props: z.record(z.string(), z.unknown()),
  text: z.string().max(LIMITS.maxTextLength).optional(),
  /** rich text (text widgets): Y.XmlFragment serialised as XML by Yjs */
  rich: z.string().max(LIMITS.maxRichLength).optional(),
  /** checklist items (todo widgets, D63) */
  items: z
    .record(id, todoItemSchema)
    .refine((r) => Object.keys(r).length <= LIMITS.maxTodoItems, `項目は ${LIMITS.maxTodoItems} 個まで`)
    .optional(),
  /** reply widgets (M11, D74) */
  reply: replyRefSchema.optional(),
  v: z.number().int().nonnegative(),
  createdBy: id,
  createdAt: z.number(),
  updatedBy: id,
  updatedAt: z.number(),
});

/** Returns null when valid, otherwise a short reason. */
export function checkWidgetSchema(w: unknown): string | null {
  const base = widgetBaseSchema.safeParse(w);
  if (!base.success) return `schema: ${base.error.issues[0]?.path.join(".")} ${base.error.issues[0]?.message}`;
  if (base.data.items !== undefined && base.data.type !== "todo") return "schema: items only on checklists";
  if ((base.data.reply !== undefined) !== (base.data.type === "reply")) return "schema: reply only on replies";
  const props = propsByType[base.data.type].safeParse(base.data.props);
  if (!props.success) return `schema: props.${props.error.issues[0]?.path.join(".")} ${props.error.issues[0]?.message}`;
  return null;
}
