/**
 * Server-side write rules. Pure functions over before/after snapshots so they
 * are unit-testable without a network or a Y.Doc.
 */
import { LIMITS, type GuestPolicy, type Role, type Visibility, type WidgetData } from "./model.ts";
import { checkWidgetSchema } from "./schema.ts";
import { changedStyleKeys, checkStyleValue } from "./style.ts";
import { backgroundSchema } from "./background.ts";
import { replyChangeAllowed } from "./replies.ts";

export interface Actor {
  role: Role;
  userId: string;
}

export interface BoardPolicy {
  visibility: Visibility;
  guestPolicy: GuestPolicy;
}

export type Change =
  | { kind: "widget"; id: string; before?: WidgetData; after?: WidgetData }
  | { kind: "meta"; keys: string[] }
  | { kind: "unknown"; name: string };

export interface ValidationEnv {
  actor: Actor;
  policy: BoardPolicy;
  /** Frames in the post-change state, used for guest area checks. */
  getFrame(id: string): WidgetData | undefined;
  /** the server's clock when the update arrived (timers, D65); omitted in tests that do not care */
  now?: number;
  /** a board setting in the post-change state (meta values that are checked, M10) */
  getMeta?(key: string): unknown;
  /**
   * Replies (M11, D74) are written by the server. A reply a client brings back
   * whole (undo of a delete) passes only when the server wrote exactly that
   * reply with this id. Omitted: no reply may be created over a connection.
   */
  replyKnown?(w: WidgetData): boolean;
  /** the members' document (D78): replies only, no board settings */
  onlyReplies?: boolean;
}

/** Board settings editors may change too (the rest are the owner's, D16). */
const EDITOR_META_KEYS = new Set(["background"]);

const IMMUTABLE_KEYS = ["type", "createdBy", "createdAt"] as const;

function insideRect(w: WidgetData, f: WidgetData): boolean {
  return w.x >= f.x && w.y >= f.y && w.x + w.w <= f.x + f.w && w.y + w.h <= f.y + f.h;
}

function guestAreaOk(w: WidgetData, env: ValidationEnv): boolean {
  const ids = env.policy.guestPolicy.editableFrameIds;
  if (ids.length === 0) return true;
  return ids.some((fid) => {
    const f = env.getFrame(fid);
    return f !== undefined && f.type === "frame" && insideRect(w, f);
  });
}

/** Returns null when the change is allowed, otherwise the reason. */
export function validateChange(change: Change, env: ValidationEnv): string | null {
  const { actor, policy } = env;
  if (actor.role === "viewer" || actor.role === "participant") return "viewer cannot edit";
  if (change.kind === "unknown") return `unknown root type "${change.name}"`;
  if (change.kind === "meta") {
    if (env.onlyReplies) return "no settings in the members' document";
    if (actor.role !== "owner" && !(actor.role === "editor" && change.keys.every((k) => EDITOR_META_KEYS.has(k)))) return "only the owner can change board settings";
    // the background (D71): one of the offered colours, a known pattern, a grid in range
    if (change.keys.includes("background") && env.getMeta) {
      const v = env.getMeta("background");
      if (v !== undefined && !backgroundSchema.safeParse(v).success) return "bad board background";
    }
    return null;
  }

  const isGuest = actor.role === "guest";
  if (isGuest) {
    if (policy.visibility !== "public-edit" || !policy.guestPolicy.canEdit) return "guests cannot edit this board";
  }

  const { before, after } = change;

  // Delete
  if (!after) {
    if (!before) return null;
    if (before.locked && actor.role !== "owner") return "widget is locked";
    if (isGuest && !policy.guestPolicy.canEditOthers && before.createdBy !== actor.userId)
      return "guests cannot delete others' widgets";
    return null;
  }

  if (before?.locked && actor.role !== "owner") return "widget is locked";

  const schemaErr = checkWidgetSchema(after);
  if (schemaErr) return schemaErr;
  if (env.onlyReplies && after.type !== "reply") return "only replies in the members' document";
  // replies (D74): created and reworded by the server only; a reply brought back whole must be one it wrote
  if (after.type === "reply") {
    if (!before) {
      // brought back whole (undo, paste): as the server wrote it, so its author and times stay
      return env.replyKnown?.(after) ? null : "replies are written by the server";
    } else {
      const why = replyChangeAllowed(before, after);
      if (why) return why;
    }
  }
  // style (D56): every value written must be in the style table; values an older
  // board already has are left alone until someone changes them
  for (const k of changedStyleKeys(before?.style, after.style)) {
    const err = checkStyleValue(k, after.style[k]);
    if (err) return err;
  }
  if (after.id !== change.id) return "id mismatch";
  // updatedBy may stay as it was (e.g. rich-text edits arrive as their own
  // updates), but whoever sets it must set it to themselves
  if ((!before || after.updatedBy !== before.updatedBy) && after.updatedBy !== actor.userId) return "updatedBy must be the actor";
  // a timer's start is a time on the server's clock: a device with a wrong clock cannot set it far off (D65)
  if (after.type === "timer" && env.now !== undefined) {
    const start = after.props.startedAt as number | undefined;
    if (start !== undefined && start !== before?.props.startedAt && Math.abs(start - env.now) > LIMITS.maxClockSkewMs) return "timer start is not the current time";
  }

  // Create
  if (!before) {
    if (after.createdBy !== actor.userId) return "createdBy must be the actor";
    if (isGuest) {
      if (after.type === "image" && !policy.guestPolicy.canUploadImage) return "guests cannot add images";
      if (after.locked) return "guests cannot lock widgets";
      if (!guestAreaOk(after, env)) return "outside the guest editable area";
    }
    return null;
  }

  // Update
  for (const k of IMMUTABLE_KEYS) if (before[k] !== after[k]) return `${k} is immutable`;
  if (before.locked !== after.locked) {
    if (isGuest) return "guests cannot lock widgets";
    if (!after.locked && actor.role !== "owner") return "only the owner can unlock";
  }
  if (isGuest) {
    if (!policy.guestPolicy.canEditOthers && before.createdBy !== actor.userId) return "guests cannot edit others' widgets";
    if (!guestAreaOk(after, env)) return "outside the guest editable area";
  }
  return null;
}
