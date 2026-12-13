/** Who may do what on a board. The single place that decides board roles. */
import { DEFAULT_GUEST_POLICY, readReplyPolicy, type BoardPolicy, type GuestPolicy, type ReplyPolicy, type Visibility } from "@hiroba/shared";
import type { Db } from "./db.ts";

/**
 * guest: someone who is not a member of a public-edit board; what they may do comes from the guest policy.
 * participant (M11, D79): a member who sees, chats, replies, reacts and votes; viewer: a member who only sees
 * (and a visitor of a link / public-view / team board, who takes part like a guest, see mayParticipate).
 */
export type BoardRole = "owner" | "editor" | "participant" | "viewer" | "guest";

export interface BoardRow {
  id: string;
  owner_id: string;
  title: string;
  visibility: Visibility;
  slug: string | null;
  guest_policy: Partial<GuestPolicy> | null;
  created_at: Date;
  updated_at: Date;
  [k: string]: unknown;
}

export interface Access {
  board: BoardRow;
  role: BoardRole;
  /** owner or invited member (false: access only through the board's visibility) */
  member: boolean;
}

/** Draft mode (D11): people who are not members see the last published version, never the live board. */
export const seesPublished = (a: Access) => a.board.publish_mode === "draft" && !a.member;

/**
 * Role of `userId` (null = not logged in) on a board, or null for no access.
 *   owner > member role > visibility-based read access
 */
export async function boardAccess(db: Db, boardId: string, userId: string | null): Promise<Access | null> {
  const board = await db.one<BoardRow>("SELECT * FROM boards WHERE id = $1 AND deleted_at IS NULL", [boardId]);
  if (!board) return null;
  if (userId && board.owner_id === userId) return { board, role: "owner", member: true };
  if (userId) {
    const m = await db.one<{ role: BoardRole }>("SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2", [boardId, userId]);
    if (m) return { board, role: m.role, member: true };
  }
  switch (board.visibility) {
    case "link":
    case "public-view":
      return { board, role: "viewer", member: false };
    case "public-edit":
      return { board, role: "guest", member: false };
    case "team":
      return userId ? { board, role: "viewer", member: false } : null;
    default:
      return null;
  }
}

export const ROLE_RANK: Record<BoardRole, number> = { viewer: 1, guest: 1, participant: 1.5, editor: 2, owner: 3 };
export const atLeast = (role: BoardRole, min: BoardRole) => ROLE_RANK[role] >= ROLE_RANK[min];

export function policyOf(board: BoardRow): BoardPolicy {
  return { visibility: board.visibility, guestPolicy: { ...DEFAULT_GUEST_POLICY, ...(board.guest_policy ?? {}) } };
}

export const replyPolicyOf = (board: BoardRow): ReplyPolicy => readReplyPolicy(board.reply_policy);

export type Participation = "chat" | "vote" | "react" | "reply";

/**
 * May this person take part (chat, vote, react, reply) on the board (D79)?
 *   members: participants and up; viewers only look
 *   others (guests, and visitors of link / public-view / team boards): the guest
 *   policy, or as participants when the board treats logged-in visitors so
 * The caller still needs an identity (a login, or a guest on a public-edit board).
 */
export function mayParticipate(a: Access, what: Participation, loggedIn: boolean): boolean {
  const rp = replyPolicyOf(a.board);
  if (what === "reply" && !rp.enabled) return false;
  if (a.member) return a.role !== "viewer";
  if (loggedIn && rp.visitorsAsParticipants) return true;
  const gp = policyOf(a.board).guestPolicy;
  return { chat: gp.canChat, vote: gp.canVote, react: gp.canReact, reply: gp.canReply }[what];
}
