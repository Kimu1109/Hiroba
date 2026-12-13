/**
 * M9 (D64〜D67): polls, reactions, dot votes, and the server's clock for timers.
 *
 * Votes and reactions are kept here, never in the board document: the
 * document reaches everyone, and a secret ballot must not. Who may take part
 * is the same as who may chat (D25): logged-in people who can see the board,
 * and guests of a public-edit board when its guest policy allows it.
 * Changes are announced with a stateless message; clients then fetch what
 * they may see (results can differ from person to person).
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { REACTABLE_TYPES, REACTION_EMOJIS, type WidgetData } from "@hiroba/shared";
import type { Db, Queryable } from "../db.ts";
import type { Sync } from "../sync.ts";
import { atLeast, boardAccess, policyOf, type Access } from "../access.ts";
import { RateLimiter } from "../auth.ts";
import { fail, parse } from "../http.ts";
import { newId } from "../ids.ts";
import type { Secrets } from "../secrets.ts";

const boardParam = z.object({ id: z.string().min(1).max(64) });
const widgetParam = boardParam.extend({ widgetId: z.string().min(1).max(64) });

type Kind = "user" | "guest";
interface Who {
  kind: Kind;
  id: string;
  key: string;
}

interface PollProps {
  question: string;
  options: { id: string; label: string }[];
  maxChoices: number;
  anonymous: boolean;
  showResults: "always" | "after-vote" | "after-close";
  closesAt?: number;
  closed: boolean;
}

/** A poll is closed when someone closed it or its deadline has passed. */
export const pollClosed = (p: PollProps, now = Date.now()) => p.closed || (p.closesAt !== undefined && p.closesAt <= now);

/** Votes per option, for the polls whose results visitors may see (static export, M9). */
export async function pollTallies(db: Db, boardId: string, widgets: Iterable<WidgetData>): Promise<Map<string, Record<string, number>>> {
  const out = new Map<string, Record<string, number>>();
  const open = [...widgets].filter((w) => w.type === "vote" && ((w.props as unknown as PollProps).showResults === "always" || pollClosed(w.props as unknown as PollProps)));
  if (!open.length) return out;
  const rows = await db.query<{ widget_id: string; option_id: string; n: string }>(
    "SELECT widget_id, option_id, count(*)::text AS n FROM poll_votes WHERE board_id = $1 AND widget_id = ANY($2) GROUP BY widget_id, option_id",
    [boardId, open.map((w) => w.id)],
  );
  for (const w of open) out.set(w.id, {});
  for (const r of rows) out.get(r.widget_id)![r.option_id] = Number(r.n);
  return out;
}

/** Names of people and guests, by "user:<id>" / "guest:<id>". */
async function namesOf(db: Queryable, keys: { kind: Kind; id: string }[]): Promise<Map<string, string>> {
  const users = [...new Set(keys.filter((k) => k.kind === "user").map((k) => k.id))];
  const guests = [...new Set(keys.filter((k) => k.kind === "guest").map((k) => k.id))];
  const out = new Map<string, string>();
  if (users.length) for (const r of await db.query<{ id: string; display_name: string }>("SELECT id, display_name FROM users WHERE id = ANY($1)", [users])) out.set(`user:${r.id}`, r.display_name);
  if (guests.length) for (const r of await db.query<{ id: string; display_name: string }>("SELECT id, display_name FROM guests WHERE id = ANY($1)", [guests])) out.set(`guest:${r.id}`, r.display_name);
  return out;
}

const centerInside = (w: WidgetData, f: WidgetData) => {
  const cx = w.x + w.w / 2;
  const cy = w.y + w.h / 2;
  return cx >= f.x && cy >= f.y && cx <= f.x + f.w && cy <= f.y + f.h;
};

export function togetherRoutes(app: FastifyInstance, db: Db, sync: Sync, secrets: Secrets) {
  const acting = new RateLimiter(30, 10_000);

  async function view(req: FastifyRequest, boardId: string): Promise<Access> {
    const a = await boardAccess(db, boardId, req.user?.id ?? null);
    if (!a) fail(404, "not_found");
    return a!;
  }

  /** Who is voting or reacting; refuses those who may not. */
  async function participant(req: FastifyRequest, boardId: string, what: "vote" | "react"): Promise<{ a: Access; who: Who }> {
    const a = await view(req, boardId);
    const gp = policyOf(a.board).guestPolicy;
    if (a.role === "guest" && !(what === "vote" ? gp.canVote : gp.canReact))
      fail(403, "forbidden", what === "vote" ? "このボードではゲストは投票できません" : "このボードではゲストはリアクションできません");
    const guest = a.role === "guest" && !req.user ? req.guest : null;
    if (!req.user && !guest) fail(401, "login_required", what === "vote" ? "ログインすると投票できます" : "ログインするとリアクションできます");
    if (await sync.isBanned(boardId, { userId: req.user?.id ?? null, guestId: guest?.id ?? null, ipHash: secrets.ipHash(req.ip) })) fail(403, "banned", "このボードには書き込めません");
    const who: Who = req.user ? { kind: "user", id: req.user.id, key: `user:${req.user.id}` } : { kind: "guest", id: guest!.id, key: `guest:${guest!.id}` };
    if (!acting.take(who.key)) fail(429, "too_many", "操作が多すぎます。少し待ってください");
    return { a, who };
  }

  /** The caller, if they could take part (for "mine" in answers); never refuses. */
  function me(req: FastifyRequest): Who | null {
    if (req.user) return { kind: "user", id: req.user.id, key: `user:${req.user.id}` };
    if (req.guest) return { kind: "guest", id: req.guest.id, key: `guest:${req.guest.id}` };
    return null;
  }

  async function widgetOf(boardId: string, widgetId: string, type?: WidgetData["type"]): Promise<WidgetData> {
    const w = await sync.readWidget(boardId, widgetId);
    if (!w || (type && w.type !== type)) fail(404, "not_found", "部品が見つかりません");
    return w!;
  }

  // ---- the server's clock (timers, D65) ----
  app.get("/api/time", async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return { now: Date.now() };
  });

  // ---- polls (D64) ----

  async function pollState(req: FastifyRequest, a: Access, w: WidgetData) {
    const p = w.props as unknown as PollProps;
    const rows = await db.query<{ option_id: string; voter_kind: Kind; voter_id: string }>(
      "SELECT option_id, voter_kind, voter_id FROM poll_votes WHERE board_id = $1 AND widget_id = $2 ORDER BY created_at",
      [a.board.id, w.id],
    );
    const live = new Set(p.options.map((o) => o.id));
    const votes = rows.filter((r) => live.has(r.option_id));
    const m = me(req);
    const mine = m ? votes.filter((r) => r.voter_kind === m.kind && r.voter_id === m.id).map((r) => r.option_id) : [];
    const closed = pollClosed(p);
    // editors manage the poll and always see where it stands
    const visible = atLeast(a.role, "editor") || p.showResults === "always" || (p.showResults === "after-vote" && (mine.length > 0 || closed)) || closed;
    const voters = new Set(votes.map((r) => `${r.voter_kind}:${r.voter_id}`)).size;
    if (!visible) return { closed, mine, voters, counts: null, names: null };
    const counts: Record<string, number> = Object.fromEntries(p.options.map((o) => [o.id, 0]));
    for (const r of votes) counts[r.option_id]!++;
    let names: Record<string, string[]> | null = null;
    // a secret ballot (anonymous) never names anyone, to anyone (owners and admins included)
    if (!p.anonymous) {
      const n = await namesOf(db, votes.map((r) => ({ kind: r.voter_kind, id: r.voter_id })));
      names = Object.fromEntries(p.options.map((o) => [o.id, [] as string[]]));
      for (const r of votes) names[r.option_id]!.push(n.get(`${r.voter_kind}:${r.voter_id}`) ?? "(退会したユーザー)");
    }
    return { closed, mine, voters, counts, names };
  }

  app.get("/api/boards/:id/polls/:widgetId/votes", async (req) => {
    const { id, widgetId } = parse(widgetParam, req.params);
    const a = await view(req, id);
    return pollState(req, a, await widgetOf(id, widgetId, "vote"));
  });

  app.put("/api/boards/:id/polls/:widgetId/votes", async (req) => {
    const { id, widgetId } = parse(widgetParam, req.params);
    const { optionId } = parse(z.object({ optionId: z.string().min(1).max(64) }), req.body);
    const { a, who } = await participant(req, id, "vote");
    const w = await widgetOf(id, widgetId, "vote");
    const p = w.props as unknown as PollProps;
    if (pollClosed(p)) fail(409, "closed", "この投票は締め切られました");
    if (!p.options.some((o) => o.id === optionId)) fail(400, "invalid_input", "その選択肢はありません");
    await db.tx(async (q) => {
      // one voter at a time per poll, so the limit holds under concurrent votes
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`poll:${widgetId}:${who.key}`]);
      const live = p.options.map((o) => o.id);
      const mine = (await q.query<{ option_id: string }>("SELECT option_id FROM poll_votes WHERE widget_id = $1 AND voter_kind = $2 AND voter_id = $3", [widgetId, who.kind, who.id]))
        .map((r) => r.option_id)
        .filter((o) => live.includes(o));
      if (mine.includes(optionId)) return;
      if (p.maxChoices === 1) {
        // a single choice moves to the new option
        await q.query("DELETE FROM poll_votes WHERE widget_id = $1 AND voter_kind = $2 AND voter_id = $3", [widgetId, who.kind, who.id]);
      } else if (mine.length >= p.maxChoices) {
        fail(409, "too_many_choices", `選べるのは ${p.maxChoices} つまでです`);
      }
      await q.query("INSERT INTO poll_votes (board_id, widget_id, option_id, voter_kind, voter_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [id, widgetId, optionId, who.kind, who.id]);
    });
    sync.broadcast(id, { type: "poll", widgetId });
    return pollState(req, a, w);
  });

  app.delete("/api/boards/:id/polls/:widgetId/votes/:optionId", async (req) => {
    const { id, widgetId, optionId } = parse(widgetParam.extend({ optionId: z.string().min(1).max(64) }), req.params);
    const { a, who } = await participant(req, id, "vote");
    const w = await widgetOf(id, widgetId, "vote");
    if (pollClosed(w.props as unknown as PollProps)) fail(409, "closed", "この投票は締め切られました");
    await db.query("DELETE FROM poll_votes WHERE widget_id = $1 AND voter_kind = $2 AND voter_id = $3 AND option_id = $4", [widgetId, who.kind, who.id, optionId]);
    sync.broadcast(id, { type: "poll", widgetId });
    return pollState(req, a, w);
  });

  /** Editors: forget the votes of options that are gone (after an option was removed). */
  app.post("/api/boards/:id/polls/:widgetId/prune", async (req) => {
    const { id, widgetId } = parse(widgetParam, req.params);
    const a = await view(req, id);
    if (!atLeast(a.role, "editor")) fail(403, "forbidden");
    const w = await widgetOf(id, widgetId, "vote");
    const live = (w.props as unknown as PollProps).options.map((o) => o.id);
    await db.query("DELETE FROM poll_votes WHERE board_id = $1 AND widget_id = $2 AND NOT (option_id = ANY($3))", [id, widgetId, live]);
    sync.broadcast(id, { type: "poll", widgetId });
    return { ok: true };
  });

  app.get("/api/boards/:id/polls/:widgetId/export.csv", async (req, reply) => {
    const { id, widgetId } = parse(widgetParam, req.params);
    const a = await view(req, id);
    if (!atLeast(a.role, "editor")) fail(403, "forbidden", "結果の書き出しは編集者以上ができます");
    const w = await widgetOf(id, widgetId, "vote");
    const p = w.props as unknown as PollProps;
    const s = await pollState(req, a, w);
    const cell = (v: unknown) => {
      const t = String(v ?? "");
      // quote, and keep spreadsheet apps from running a formula
      return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
    };
    const head = p.anonymous ? ["選択肢", "票数"] : ["選択肢", "票数", "投票した人"];
    const lines = [head.map(cell).join(","), ...p.options.map((o) => [o.label, s.counts?.[o.id] ?? 0, ...(p.anonymous ? [] : [(s.names?.[o.id] ?? []).join(" / ")])].map(cell).join(","))];
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="poll-${widgetId}.csv"`);
    return "﻿" + [cell(p.question), ...lines].join("\r\n") + "\r\n";
  });

  // ---- reactions (D66) ----

  async function reactionSummary(boardId: string, widgetId?: string) {
    const rows = await db.query<{ widget_id: string; emoji: string; actor_kind: Kind; actor_id: string }>(
      `SELECT widget_id, emoji, actor_kind, actor_id FROM reactions WHERE board_id = $1 AND ($2::text IS NULL OR widget_id = $2) ORDER BY created_at LIMIT 20000`,
      [boardId, widgetId ?? null],
    );
    const names = await namesOf(db, rows.map((r) => ({ kind: r.actor_kind, id: r.actor_id })));
    const out: Record<string, Record<string, { key: string; name: string }[]>> = {};
    for (const r of rows) {
      const k = `${r.actor_kind}:${r.actor_id}`;
      ((out[r.widget_id] ??= {})[r.emoji] ??= []).push({ key: k, name: names.get(k) ?? "(退会したユーザー)" });
    }
    return out;
  }

  app.get("/api/boards/:id/reactions", async (req) => {
    const { id } = parse(boardParam, req.params);
    await view(req, id);
    return { reactions: await reactionSummary(id), me: me(req)?.key ?? null };
  });

  const reactionBody = z.object({ widgetId: z.string().min(1).max(64), emoji: z.enum(REACTION_EMOJIS) });
  const react = async (req: FastifyRequest, on: boolean) => {
    const { id } = parse(boardParam, req.params);
    const b = parse(reactionBody, req.body);
    const { who } = await participant(req, id, "react");
    if ((await sync.readMeta(id, "reactions")) === false) fail(403, "forbidden", "このボードではリアクションを使いません");
    const w = await widgetOf(id, b.widgetId);
    if (!REACTABLE_TYPES.includes(w.type)) fail(400, "invalid_input", "この部品にはリアクションを付けられません");
    if (on)
      await db.query("INSERT INTO reactions (board_id, widget_id, emoji, actor_kind, actor_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [id, b.widgetId, b.emoji, who.kind, who.id]);
    else await db.query("DELETE FROM reactions WHERE widget_id = $1 AND emoji = $2 AND actor_kind = $3 AND actor_id = $4 AND board_id = $5", [b.widgetId, b.emoji, who.kind, who.id, id]);
    const summary = (await reactionSummary(id, b.widgetId))[b.widgetId] ?? {};
    sync.broadcast(id, { type: "reactions", widgetId: b.widgetId, summary });
    return { widgetId: b.widgetId, summary };
  };
  app.put("/api/boards/:id/reactions", (req) => react(req, true));
  app.delete("/api/boards/:id/reactions", (req) => react(req, false));

  // ---- dot votes (D67) ----

  interface SessionRow {
    id: string;
    per_person: number;
    max_per_widget: number | null;
    hide_counts: boolean;
    frame_id: string | null;
    started_at: Date;
    ended_at: Date | null;
    [k: string]: unknown;
  }
  const latest = (boardId: string) =>
    db.one<SessionRow>("SELECT * FROM dot_vote_sessions WHERE board_id = $1 AND cleared_at IS NULL ORDER BY started_at DESC LIMIT 1", [boardId]);

  async function dotState(req: FastifyRequest, a: Access) {
    const s = await latest(a.board.id);
    if (!s) return { session: null };
    const rows = await db.query<{ widget_id: string; actor_kind: Kind; actor_id: string; points: number }>("SELECT widget_id, actor_kind, actor_id, points FROM dot_votes WHERE session_id = $1", [s.id]);
    const m = me(req);
    const mine: Record<string, number> = {};
    for (const r of rows) if (m && r.actor_kind === m.kind && r.actor_id === m.id) mine[r.widget_id] = r.points;
    const used = Object.values(mine).reduce((x, y) => x + y, 0);
    const active = !s.ended_at;
    let counts: Record<string, number> | null = null;
    if (!(active && s.hide_counts)) {
      counts = {};
      for (const r of rows) counts[r.widget_id] = (counts[r.widget_id] ?? 0) + r.points;
    }
    return {
      session: { id: s.id, active, perPerson: s.per_person, maxPerWidget: s.max_per_widget, hideCounts: s.hide_counts, frameId: s.frame_id, startedAt: s.started_at, endedAt: s.ended_at },
      counts,
      mine,
      left: Math.max(0, s.per_person - used),
      voters: new Set(rows.map((r) => `${r.actor_kind}:${r.actor_id}`)).size,
    };
  }

  const editorOf = async (req: FastifyRequest, boardId: string) => {
    const a = await view(req, boardId);
    if (!req.user || !atLeast(a.role, "editor")) fail(403, "forbidden", "ドット投票を始めたり終えたりできるのは編集者以上です");
    return a;
  };

  app.get("/api/boards/:id/dot-votes", async (req) => {
    const { id } = parse(boardParam, req.params);
    return dotState(req, await view(req, id));
  });

  app.post("/api/boards/:id/dot-votes", async (req) => {
    const { id } = parse(boardParam, req.params);
    const b = parse(
      z.object({ perPerson: z.number().int().min(1).max(20), maxPerWidget: z.number().int().min(1).max(20).nullable(), hideCounts: z.boolean(), frameId: z.string().min(1).max(64).nullable() }),
      req.body,
    );
    const a = await editorOf(req, id);
    if (b.frameId) await widgetOf(id, b.frameId, "frame");
    const cur = await latest(id);
    if (cur && !cur.ended_at) fail(409, "already_running", "ドット投票はすでに始まっています");
    await db.tx(async (q) => {
      await q.query("UPDATE dot_vote_sessions SET cleared_at = now() WHERE board_id = $1 AND cleared_at IS NULL", [id]);
      await q.query("INSERT INTO dot_vote_sessions (id, board_id, started_by, per_person, max_per_widget, hide_counts, frame_id) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
        newId(), id, req.user!.id, b.perPerson, b.maxPerWidget, b.hideCounts, b.frameId,
      ]);
    });
    sync.broadcast(id, { type: "dotvote" });
    return dotState(req, a);
  });

  app.patch("/api/boards/:id/dot-votes/current", async (req) => {
    const { id } = parse(boardParam, req.params);
    parse(z.object({ action: z.literal("end") }), req.body);
    const a = await editorOf(req, id);
    await db.query("UPDATE dot_vote_sessions SET ended_at = now() WHERE board_id = $1 AND cleared_at IS NULL AND ended_at IS NULL", [id]);
    sync.broadcast(id, { type: "dotvote" });
    return dotState(req, a);
  });

  app.delete("/api/boards/:id/dot-votes/current", async (req) => {
    const { id } = parse(boardParam, req.params);
    const a = await editorOf(req, id);
    await db.query("UPDATE dot_vote_sessions SET cleared_at = now(), ended_at = COALESCE(ended_at, now()) WHERE board_id = $1 AND cleared_at IS NULL", [id]);
    sync.broadcast(id, { type: "dotvote" });
    return dotState(req, a);
  });

  const dot = async (req: FastifyRequest, delta: 1 | -1) => {
    const { id, widgetId } = parse(widgetParam, req.params);
    const { a, who } = await participant(req, id, "vote");
    const s = await latest(id);
    if (!s || s.ended_at) fail(409, "not_running", "ドット投票は行われていません");
    if (delta > 0) {
      const w = await widgetOf(id, widgetId);
      if (!REACTABLE_TYPES.includes(w.type) || (w.type === "frame" && s!.frame_id === w.id)) fail(400, "invalid_input", "この部品には投票できません");
      if (s!.frame_id) {
        const f = await sync.readWidget(id, s!.frame_id);
        if (!f || !centerInside(w, f)) fail(400, "outside", "投票の対象のフレームの外です");
      }
    }
    await db.tx(async (q) => {
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`dot:${s!.id}:${who.key}`]);
      const rows = await q.query<{ widget_id: string; points: number }>("SELECT widget_id, points FROM dot_votes WHERE session_id = $1 AND actor_kind = $2 AND actor_id = $3", [s!.id, who.kind, who.id]);
      const here = rows.find((r) => r.widget_id === widgetId)?.points ?? 0;
      if (delta > 0) {
        if (rows.reduce((x, r) => x + r.points, 0) >= s!.per_person) fail(409, "no_points_left", "持ち点を使い切りました");
        if (s!.max_per_widget !== null && here >= s!.max_per_widget) fail(409, "widget_limit", `1 つの部品に入れられるのは ${s!.max_per_widget} 点までです`);
        await q.query(
          `INSERT INTO dot_votes (session_id, widget_id, actor_kind, actor_id, points) VALUES ($1, $2, $3, $4, 1)
           ON CONFLICT (session_id, widget_id, actor_kind, actor_id) DO UPDATE SET points = dot_votes.points + 1`,
          [s!.id, widgetId, who.kind, who.id],
        );
      } else if (here > 1) {
        await q.query("UPDATE dot_votes SET points = points - 1 WHERE session_id = $1 AND widget_id = $2 AND actor_kind = $3 AND actor_id = $4", [s!.id, widgetId, who.kind, who.id]);
      } else if (here === 1) {
        await q.query("DELETE FROM dot_votes WHERE session_id = $1 AND widget_id = $2 AND actor_kind = $3 AND actor_id = $4", [s!.id, widgetId, who.kind, who.id]);
      }
    });
    sync.broadcast(id, { type: "dotvote" });
    return dotState(req, a);
  };
  app.put("/api/boards/:id/dot-votes/current/:widgetId", (req) => dot(req, 1));
  app.delete("/api/boards/:id/dot-votes/current/:widgetId", (req) => dot(req, -1));
}
