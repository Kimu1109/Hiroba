/** Instance administration (admins only): users, boards, reports, settings, overview. */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Auth } from "../auth.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { Sync } from "../sync.ts";
import type { BoardRow } from "../access.ts";
import { fail, parse, requireUser } from "../http.ts";
import { newId } from "../ids.ts";
import { listReports } from "./moderation.ts";
import { TOP_BOARD } from "./public.ts";

export const ALLOW_SIGNUP = "allowSignup";

export function adminRoutes(app: FastifyInstance, db: Db, auth: Auth, sync: Sync, config: Config) {
  const admin = (req: FastifyRequest) => {
    const user = requireUser(req);
    if (!user.isAdmin) fail(403, "forbidden", "管理者だけが使えます");
    return user;
  };
  const resetUrl = (token: string) => `${config.publicUrl}/reset/${token}`;

  // ---- overview ----

  app.get("/api/admin/overview", async (req) => {
    admin(req);
    const [c] = await db.query<Record<string, string>>(
      `SELECT (SELECT count(*) FROM users)::text AS users,
              (SELECT count(*) FROM users WHERE disabled_at IS NOT NULL)::text AS disabled,
              (SELECT count(*) FROM boards WHERE deleted_at IS NULL)::text AS boards,
              (SELECT count(*) FROM boards WHERE deleted_at IS NULL AND visibility IN ('public-view', 'public-edit'))::text AS public_boards,
              (SELECT count(*) FROM assets)::text AS images,
              (SELECT coalesce(sum(size), 0) FROM assets)::text AS image_bytes,
              (SELECT count(*) FROM reports WHERE status = 'open')::text AS open_reports,
              (SELECT count(*) FROM guests WHERE last_seen_at > now() - interval '30 days')::text AS active_guests,
              pg_database_size(current_database())::text AS db_bytes`,
    );
    const n = (k: string) => Number(c![k]);
    return {
      users: n("users"), disabledUsers: n("disabled"), boards: n("boards"), publicBoards: n("public_boards"),
      images: n("images"), imageBytes: n("image_bytes"), openReports: n("open_reports"), activeGuests: n("active_guests"), dbBytes: n("db_bytes"),
      openBoards: sync.hocuspocus.documents.size, connections: sync.hocuspocus.getConnectionsCount(),
      memoryMB: Math.round(process.memoryUsage().rss / 1e6),
    };
  });

  // ---- users ----

  app.get("/api/admin/users", async (req) => {
    admin(req);
    const { q } = parse(z.object({ q: z.string().max(100).default("") }), req.query);
    const rows = await db.query<{ id: string; email: string; display_name: string; is_admin: boolean; disabled_at: Date | null; created_at: Date; boards: string }>(
      `SELECT u.id, u.email, u.display_name, u.is_admin, u.disabled_at, u.created_at,
              (SELECT count(*) FROM boards b WHERE b.owner_id = u.id AND b.deleted_at IS NULL)::text AS boards
         FROM users u WHERE $1 = '' OR u.email ILIKE '%' || $1 || '%' OR u.display_name ILIKE '%' || $1 || '%'
        ORDER BY u.created_at DESC LIMIT 200`,
      [q],
    );
    return {
      users: rows.map((r) => ({ id: r.id, email: r.email, displayName: r.display_name, isAdmin: r.is_admin, disabled: !!r.disabled_at, createdAt: r.created_at, boards: Number(r.boards) })),
    };
  });

  /** Create an account; the person sets their own password with the returned link. */
  app.post("/api/admin/users", async (req) => {
    const me = admin(req);
    const body = parse(z.object({ email: z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+$/), displayName: z.string().trim().min(1).max(60) }), req.body);
    const id = newId();
    const r = await db.query(
      `INSERT INTO users (id, email, display_name, password_hash) VALUES ($1, $2, $3, '!') ON CONFLICT (email) DO NOTHING RETURNING id`,
      [id, body.email, body.displayName],
    );
    if (!r.length) fail(409, "email_taken", "このメールアドレスは登録済みです");
    // "!" is not a valid hash: nobody can log in until the link is used
    return { user: { id }, url: resetUrl(await auth.createResetToken(id, me.id, 24 * 7)) };
  });

  app.patch("/api/admin/users/:id", async (req) => {
    const me = admin(req);
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    const body = parse(z.object({ isAdmin: z.boolean().optional(), disabled: z.boolean().optional() }), req.body);
    if (id === me.id && (body.isAdmin === false || body.disabled)) fail(400, "self", "自分自身の管理者権限は外せず、無効化もできません");
    const r = await db.query(
      `UPDATE users SET is_admin = COALESCE($2, is_admin),
              disabled_at = CASE WHEN $3::boolean IS NULL THEN disabled_at WHEN $3 THEN COALESCE(disabled_at, now()) ELSE NULL END
        WHERE id = $1 RETURNING id`,
      [id, body.isAdmin ?? null, body.disabled ?? null],
    );
    if (!r.length) fail(404, "not_found");
    if (body.disabled) {
      await auth.endSessions(id);
      sync.closeUserEverywhere(id);
    }
    return { ok: true };
  });

  app.post("/api/admin/users/:id/reset", async (req) => {
    const me = admin(req);
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    if (!(await db.one("SELECT 1 FROM users WHERE id = $1", [id]))) fail(404, "not_found");
    return { url: resetUrl(await auth.createResetToken(id, me.id)) };
  });

  // ---- boards & reports ----

  app.get("/api/admin/boards", async (req) => {
    admin(req);
    const { q } = parse(z.object({ q: z.string().max(100).default("") }), req.query);
    const rows = await db.query<BoardRow & { owner_name: string; owner_email: string; doc_bytes: string | null; open_reports: string }>(
      `SELECT b.*, u.display_name AS owner_name, u.email AS owner_email, octet_length(d.state)::text AS doc_bytes,
              (SELECT count(*) FROM reports r WHERE r.board_id = b.id AND r.status = 'open')::text AS open_reports
         FROM boards b JOIN users u ON u.id = b.owner_id LEFT JOIN board_docs d ON d.board_id = b.id
        WHERE b.deleted_at IS NULL AND ($1 = '' OR b.title ILIKE '%' || $1 || '%' OR b.slug ILIKE '%' || $1 || '%')
        ORDER BY b.updated_at DESC LIMIT 200`,
      [q],
    );
    return {
      boards: rows.map((b) => ({
        id: b.id, title: b.title, visibility: b.visibility, slug: b.slug, owner: b.owner_name, ownerEmail: b.owner_email,
        bytes: Number(b.doc_bytes ?? 0), openReports: Number(b.open_reports), updatedAt: b.updated_at,
      })),
    };
  });

  app.get("/api/admin/reports", async (req) => {
    admin(req);
    const { status } = parse(z.object({ status: z.enum(["open", "resolved", "dismissed"]).default("open") }), req.query);
    return { reports: await listReports(db, null, status) };
  });

  // ---- settings ----

  const getSetting = async <T>(key: string) => (await db.one<{ value: T }>("SELECT value FROM instance_settings WHERE key = $1", [key]))?.value;
  const setSetting = (key: string, value: unknown) =>
    value === null
      ? db.query("DELETE FROM instance_settings WHERE key = $1", [key])
      : db.query(
          `INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
          [key, JSON.stringify(value)],
        );

  app.get("/api/admin/settings", async (req) => {
    admin(req);
    const top = await getSetting<string>(TOP_BOARD);
    const b = top ? await db.one<BoardRow>("SELECT * FROM boards WHERE id = $1 AND deleted_at IS NULL", [top]) : undefined;
    const isPublic = b && (b.visibility === "public-view" || b.visibility === "public-edit") && b.slug;
    return { topBoardId: isPublic ? b!.id : null, allowSignup: (await getSetting<boolean>(ALLOW_SIGNUP)) ?? config.allowSignup, allowSignupFromEnv: config.allowSignup };
  });

  app.put("/api/admin/settings", async (req) => {
    admin(req);
    const body = parse(z.object({ topBoardId: z.string().min(1).max(64).nullable().optional(), allowSignup: z.boolean().optional() }), req.body);
    if (body.topBoardId !== undefined) {
      if (body.topBoardId !== null) {
        const b = await db.one<BoardRow>("SELECT * FROM boards WHERE id = $1 AND deleted_at IS NULL", [body.topBoardId]);
        if (!b || !(b.visibility === "public-view" || b.visibility === "public-edit") || !b.slug)
          fail(400, "not_public", "トップページにできるのは公開ページのボードだけです");
      }
      await setSetting(TOP_BOARD, body.topBoardId);
    }
    if (body.allowSignup !== undefined) await setSetting(ALLOW_SIGNUP, body.allowSignup);
    const top = await getSetting<string>(TOP_BOARD);
    return { topBoardId: top ?? null, allowSignup: (await getSetting<boolean>(ALLOW_SIGNUP)) ?? config.allowSignup };
  });
}

/** Effective signup switch: the admin's choice if made, else ALLOW_SIGNUP. */
export function allowSignupFrom(db: Db, config: Config) {
  return async () => (await db.one<{ value: boolean }>("SELECT value FROM instance_settings WHERE key = $1", [ALLOW_SIGNUP]))?.value ?? config.allowSignup;
}
