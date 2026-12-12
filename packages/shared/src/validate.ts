/**
 * Server-side write rules. Pure functions over before/after snapshots so they
 * are unit-testable without a network or a Y.Doc.
 */
import type { GuestPolicy, Role, Visibility, WidgetData } from "./model.ts";
import { checkWidgetSchema } from "./schema.ts";
import { changedStyleKeys, checkStyleValue } from "./style.ts";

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
}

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
  if (actor.role === "viewer") return "viewer cannot edit";
  if (change.kind === "unknown") return `unknown root type "${change.name}"`;
  if (change.kind === "meta") return actor.role === "owner" ? null : "only the owner can change board settings";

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
