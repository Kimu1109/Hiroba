import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess, policyOf, replyPolicyOf, ROLE_RANK, type BoardRole, type BoardRow } from "../access.ts";
import { replyPolicySchema } from "@hiroba/shared";
import { fail, parse, requireUser } from "../http.ts";
import { newId, newToken, sha256 } from "../ids.ts";
import type { Secrets } from "../secrets.ts";

const title = z.string().trim().min(1).max(120);
// private / link (M1); public-view (M2, a public page at /s/<slug>);
// team: every logged-in user of the instance can view; public-edit: a public page anyone may edit as a guest (M3)
const visibility = z.enum(["private", "team", "link", "public-view", "public-edit"]);
const guestPolicy = z
  .object({
    canEdit: z.boolean(),
    canChat: z.boolean(),
    canUploadImage: z.boolean(),
    canSetDisplayName: z.boolean(),
    editableFrameIds: z.array(z.string().min(1).max(64)).max(50),
    canEditOthers: z.boolean(),
    canVote: z.boolean(),
    canReact: z.boolean(),
    canReply: z.boolean(),
  })
  .partial();
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const slug = z.string().trim().toLowerCase().regex(SLUG_RE, "英小文字・数字・ハイフン (先頭と末尾は英数字) で 64 文字まで");
// participant (M11, D79): sees and takes part; viewer: only sees
const memberRole = z.enum(["editor", "participant", "viewer"]);
const idParam = z.object({ id: z.string().min(1).max(64) });

export const boardJson = (b: BoardRow, role: BoardRole, member = true) => ({
  id: b.id,
  title: b.title,
  visibility: b.visibility,
  slug: b.slug,
  guestPolicy: policyOf(b).guestPolicy,
  /** sticky-note replies (M11, D75・D79) */
  replyPolicy: replyPolicyOf(b),
  /** owner or invited member (members see members-only replies, D78) */
  member,
  publishMode: (b.publish_mode as "live" | "draft" | undefined) ?? "live",
  publishedAt: (b.published_at as Date | null | undefined) ?? null,
  /** this person sees the published version, not the live board (draft mode, not a member) */
  publishedView: b.publish_mode === "draft" && !member,
  ownerId: b.owner_id,
  role,
  createdAt: b.created_at,
  updatedAt: b.updated_at,
});

export function boardRoutes(app: FastifyInstance, db: Db, sync: Sync, config: Config, secrets: Secrets) {
  async function access(boardId: string, userId: string | null, min: BoardRole) {
    const a = await boardAccess(db, boardId, userId);
    if (!a) fail(404, "not_found", "ボードが見つからないか、アクセス権がありません");
    if (!atLeast(a!.role, min)) fail(403, "forbidden", "この操作の権限がありません");
    return a!;
  }

  app.get("/api/boards", async (req) => {
    const user = requireUser(req);
    const rows = await db.query<BoardRow & { role: BoardRole }>(
      `SELECT b.*, CASE WHEN b.owner_id = $1 THEN 'owner' ELSE m.role END AS role
         FROM boards b LEFT JOIN board_members m ON m.board_id = b.id AND m.user_id = $1
        WHERE b.deleted_at IS NULL AND (b.owner_id = $1 OR m.user_id IS NOT NULL)
        ORDER BY b.updated_at DESC`,
      [user.id],
    );
    return { boards: rows.map((r) => boardJson(r, r.role)) };
  });

  app.post("/api/boards", async (req) => {
    const user = requireUser(req);
    const body = parse(z.object({ title }), req.body);
    const [b] = await db.query<BoardRow>(`INSERT INTO boards (id, owner_id, title) VALUES ($1, $2, $3) RETURNING *`, [newId(), user.id, body.title]);
    return { board: boardJson(b!, "owner") };
  });

  app.get("/api/boards/:id", async (req) => {
    const { id } = parse(idParam, req.params);
    const a = await access(id, req.user?.id ?? null, "viewer");
    if (a.role !== "owner" && (await sync.isBanned(id, { userId: req.user?.id ?? null, guestId: req.guest?.id ?? null, ipHash: secrets.ipHash(req.ip) })))
      fail(403, "banned", "このボードには参加できません");
    const board = boardJson(a.board, a.role, a.member);
    if (board.publishMode === "draft" && a.member) {
      // members: are there edits the page does not show yet?
      const d = await db.one<{ updated_at: Date }>("SELECT updated_at FROM board_docs WHERE board_id = $1", [id]);
      return { board: { ...board, unpublishedChanges: !!d && (!board.publishedAt || d.updated_at > board.publishedAt) } };
    }
    return { board };
  });

  app.patch("/api/boards/:id", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({ title: title.optional(), visibility: visibility.optional(), slug: slug.nullable().optional(), guestPolicy: guestPolicy.optional(), replyPolicy: replyPolicySchema.partial().optional() }),
      req.body,
    );
    const ownerOnly = body.visibility || body.slug !== undefined || body.guestPolicy || body.replyPolicy;
    const a = await access(id, user.id, ownerOnly ? "owner" : "editor");
    const nextVisibility = body.visibility ?? a.board.visibility;
    const nextSlug = body.slug !== undefined ? body.slug : a.board.slug;
    if ((nextVisibility === "public-view" || nextVisibility === "public-edit") && !nextSlug)
      fail(400, "slug_required", "公開ページにするには URL (スラッグ) を決めてください");
    const nextPolicy = body.guestPolicy ? { ...policyOf(a.board).guestPolicy, ...body.guestPolicy } : null;
    if (nextVisibility === "public-edit" && a.board.publish_mode === "draft")
      fail(400, "draft_mode", "下書きモードのボードは「公開・誰でも編集」にできません。先にライブに戻してください");
    let b: BoardRow | undefined;
    try {
      [b] = await db.query<BoardRow>(
        `UPDATE boards SET title = COALESCE($2, title), visibility = $3, slug = $4, guest_policy = COALESCE($5, guest_policy),
                reply_policy = COALESCE($6, reply_policy), updated_at = now()
          WHERE id = $1 RETURNING *`,
        [id, body.title ?? null, nextVisibility, nextSlug, nextPolicy ? JSON.stringify(nextPolicy) : null, body.replyPolicy ? JSON.stringify({ ...replyPolicyOf(a.board), ...body.replyPolicy }) : null],
      );
    } catch (e) {
      if ((e as { code?: string }).code === "23505") fail(409, "slug_taken", "この URL はほかのボードで使われています");
      throw e;
    }
    if ((body.visibility && body.visibility !== a.board.visibility) || nextPolicy) {
      sync.setPolicy(id, policyOf(b!));
      // re-authorise everyone who only had access through the old visibility or guest policy
      sync.closeConnections(id, (ctx) => ctx.actor.role === "viewer" || ctx.actor.role === "guest");
    }
    if (body.replyPolicy) sync.broadcast(id, { type: "board-settings" });
    return { board: boardJson(b!, a.role) };
  });

  app.delete("/api/boards/:id", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await access(id, user.id, "owner");
    await db.query("UPDATE boards SET deleted_at = now() WHERE id = $1", [id]);
    sync.closeConnections(id);
    return { ok: true };
  });

  // ---- members ----

  app.get("/api/boards/:id/members", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const a = await access(id, user.id, "viewer");
    const isOwner = a.role === "owner";
    const rows = await db.query<{ id: string; display_name: string; email: string; role: BoardRole }>(
      `SELECT u.id, u.display_name, u.email, 'owner' AS role FROM users u WHERE u.id = $2
       UNION ALL
       SELECT u.id, u.display_name, u.email, m.role FROM board_members m JOIN users u ON u.id = m.user_id WHERE m.board_id = $1
       ORDER BY role, display_name`,
      [id, a.board.owner_id],
    );
    // emails are visible to the owner only
    return { members: rows.map((r) => ({ id: r.id, displayName: r.display_name, role: r.role, ...(isOwner ? { email: r.email } : {}) })) };
  });

  app.patch("/api/boards/:id/members/:userId", async (req) => {
    const user = requireUser(req);
    const { id, userId } = parse(idParam.extend({ userId: z.string().min(1).max(64) }), req.params);
    const { role } = parse(z.object({ role: memberRole }), req.body);
    await access(id, user.id, "owner");
    const r = await db.query("UPDATE board_members SET role = $3 WHERE board_id = $1 AND user_id = $2 RETURNING user_id", [id, userId, role]);
    if (!r.length) fail(404, "not_found");
    sync.closeConnections(id, (ctx) => ctx.userId === userId);
    return { ok: true };
  });

  app.delete("/api/boards/:id/members/:userId", async (req) => {
    const user = requireUser(req);
    const { id, userId } = parse(idParam.extend({ userId: z.string().min(1).max(64) }), req.params);
    // the owner removes anyone; a member may leave
    await access(id, user.id, userId === user.id ? "viewer" : "owner");
    await db.query("DELETE FROM board_members WHERE board_id = $1 AND user_id = $2", [id, userId]);
    sync.closeConnections(id, (ctx) => ctx.userId === userId);
    return { ok: true };
  });

  // ---- invite links ----

  app.get("/api/boards/:id/invites", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    await access(id, user.id, "owner");
    const rows = await db.query<{ id: string; role: string; created_at: Date }>(
      "SELECT id, role, created_at FROM invites WHERE board_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC",
      [id],
    );
    return { invites: rows.map((r) => ({ id: r.id, role: r.role, createdAt: r.created_at })) };
  });

  app.post("/api/boards/:id/invites", async (req) => {
    const user = requireUser(req);
    const { id } = parse(idParam, req.params);
    const { role } = parse(z.object({ role: memberRole }), req.body);
    await access(id, user.id, "owner");
    const token = newToken();
    const inviteId = newId();
    await db.query("INSERT INTO invites (id, token_hash, board_id, role, created_by) VALUES ($1, $2, $3, $4, $5)", [inviteId, sha256(token), id, role, user.id]);
    // the token is shown once; only its hash is stored
    return { invite: { id: inviteId, role, url: `${config.publicUrl}/invite/${token}` } };
  });

  app.delete("/api/boards/:id/invites/:inviteId", async (req) => {
    const user = requireUser(req);
    const { id, inviteId } = parse(idParam.extend({ inviteId: z.string().min(1).max(64) }), req.params);
    await access(id, user.id, "owner");
    await db.query("UPDATE invites SET revoked_at = now() WHERE id = $1 AND board_id = $2", [inviteId, id]);
    return { ok: true };
  });

  const tokenParam = z.object({ token: z.string().min(20).max(100) });
  const findInvite = async (token: string) => {
    const inv = await db.one<{ board_id: string; role: "editor" | "participant" | "viewer"; title: string }>(
      `SELECT i.board_id, i.role, b.title FROM invites i JOIN boards b ON b.id = i.board_id
        WHERE i.token_hash = $1 AND i.revoked_at IS NULL AND b.deleted_at IS NULL`,
      [sha256(token)],
    );
    if (!inv) fail(404, "invite_invalid", "招待リンクが無効か、取り消されています");
    return inv!;
  };

  app.get("/api/invites/:token", async (req) => {
    const { token } = parse(tokenParam, req.params);
    const inv = await findInvite(token);
    return { invite: { boardId: inv.board_id, boardTitle: inv.title, role: inv.role } };
  });

  app.post("/api/invites/:token/accept", async (req) => {
    const user = requireUser(req);
    const { token } = parse(tokenParam, req.params);
    const inv = await findInvite(token);
    const a = await boardAccess(db, inv.board_id, user.id);
    const isMember = a && a.role !== "owner" && (await db.one("SELECT 1 FROM board_members WHERE board_id = $1 AND user_id = $2", [inv.board_id, user.id]));
    if (a?.role === "owner") return { boardId: inv.board_id };
    if (isMember && ROLE_RANK[a!.role] >= ROLE_RANK[inv.role]) return { boardId: inv.board_id }; // never downgrade
    await db.query(
      `INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, $3)
       ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [inv.board_id, user.id, inv.role],
    );
    sync.closeConnections(inv.board_id, (ctx) => ctx.userId === user.id);
    return { boardId: inv.board_id };
  });
}
