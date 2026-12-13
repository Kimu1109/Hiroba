/**
 * Email (M10, D68): notifications by mail, address checks and password resets.
 *
 * Nothing is sent straight away. Mails are rows of the email_outbox table and a
 * sender works through them in order (one at a time, at most 60 a minute),
 * trying again later when the SMTP server fails, for up to 24 hours.
 *
 * Notifications (mentions, replies, checklist assignments) are turned into mails
 * by a composer: it waits 5 minutes (a notification read in the app by then is
 * not mailed), groups each person's notifications per board (one mail per board
 * every 10 minutes at most), or keeps them for a daily digest. Only addresses
 * their owner has confirmed get mail, and every mail carries signed links to stop
 * mail for the board or altogether (also as List-Unsubscribe headers).
 */
import nodemailer, { type Transporter } from "nodemailer";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Secrets } from "./secrets.ts";
import { newId } from "./ids.ts";
import { boardAccess } from "./access.ts";
import { brandingOf } from "./routes/branding.ts";

const MINUTE = 60_000;
const RETRY_FOR_MS = 24 * 3600_000;
const PER_MINUTE = 60;

export type MailKind = "notify" | "digest" | "verify" | "reset" | "test";

export interface OutgoingMail {
  userId: string | null;
  kind: MailKind;
  boardId?: string | null;
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
}

/** The payload of an unsubscribe link: a user, and a board (or every mail). */
export interface UnsubscribeToken {
  u: string;
  b?: string;
}

type PendingRow = {
  id: string;
  user_id: string;
  kind: "mention" | "reply" | "assigned" | "sticky_mention" | "sticky_parent" | "sticky_target" | "sticky_watch";
  board_id: string;
  thread_id: string;
  comment_id: string;
  subject: string;
  actor_name: string;
  excerpt: string;
  created_at: Date;
  title: string;
  email: string;
  notify_excerpt: boolean;
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** "◯◯ さんが…" for each kind of notification. */
const VERB: Record<PendingRow["kind"], string> = {
  mention: "あなたをメンションしました",
  reply: "コメントに返信しました",
  assigned: "あなたを担当にしました",
  // M11 (D77)
  sticky_mention: "返信であなたをメンションしました",
  sticky_parent: "あなたの返信に返信しました",
  sticky_target: "付箋で返信しました",
  sticky_watch: "返信しました",
};

/** The hour (0-23) of a moment in a time zone; UTC when the zone is unknown. */
export function hourIn(tz: string, at: Date): number {
  try {
    return Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(at)) % 24;
  } catch {
    return at.getUTCHours();
  }
}

export class Mailer {
  private transport: Transporter | null;
  private timers: NodeJS.Timeout[] = [];
  private sentAt: number[] = [];
  private busy = false;
  private readonly first: number;
  private readonly perBoard: number;

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly secrets: Secrets,
    private readonly warn: (msg: string, extra?: object) => void = () => {},
  ) {
    this.transport = config.mailTransport
      ? nodemailer.createTransport(config.mailTransport as never)
      : config.smtpUrl
        ? nodemailer.createTransport(config.smtpUrl)
        : null;
    this.first = config.mailDelays?.first ?? 5 * MINUTE;
    this.perBoard = config.mailDelays?.perBoard ?? 10 * MINUTE;
  }

  /** Is email set up on this server? */
  get enabled(): boolean {
    return this.transport !== null;
  }

  start() {
    if (!this.enabled) return;
    this.timers.push(setInterval(() => void this.compose().catch((e) => this.warn("composing mail failed", { err: String(e) })), 30_000));
    this.timers.push(setInterval(() => void this.flush().catch((e) => this.warn("sending mail failed", { err: String(e) })), 10_000));
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.transport?.close();
  }

  // ---- links in mails ----

  unsubscribeUrl(userId: string, boardId?: string) {
    return `${this.config.publicUrl}/unsubscribe/${this.secrets.sign("unsubscribe", boardId ? { u: userId, b: boardId } : { u: userId })}`;
  }

  /** The address mail clients call for one-click unsubscribe (RFC 8058). */
  private oneClickUrl(userId: string, boardId?: string) {
    return `${this.config.publicUrl}/api/email/unsubscribe/${this.secrets.sign("unsubscribe", boardId ? { u: userId, b: boardId } : { u: userId })}`;
  }

  verifyToken(userId: string, email: string) {
    return this.secrets.sign("verify-email", { u: userId, e: email, x: Date.now() + 48 * 3600_000 });
  }

  // ---- queue ----

  async enqueue(m: OutgoingMail, sendAfter?: Date) {
    await this.db.query(
      `INSERT INTO email_outbox (id, user_id, kind, board_id, to_addr, subject, body_text, body_html, headers, send_after)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, COALESCE($10, now()))`,
      [newId(), m.userId, m.kind, m.boardId ?? null, m.to, m.subject, m.text, m.html, JSON.stringify(m.headers ?? {}), sendAfter ?? null],
    );
  }

  private async siteName() {
    return (await brandingOf(this.db)).siteName || "Hiroba";
  }

  /** A mail in the house layout: a heading, paragraphs and links, a footer. All values are escaped. */
  private async layout(o: { heading: string; blocks: { text: string; href?: string; note?: string }[]; footer: { text: string; href: string }[] }) {
    const site = await this.siteName();
    const text = [
      o.heading,
      "",
      ...o.blocks.flatMap((b) => [b.text, ...(b.note ? [`  ${b.note}`] : []), ...(b.href ? [`  ${b.href}`] : []), ""]),
      "--",
      site,
      ...o.footer.map((f) => `${f.text}: ${f.href}`),
    ].join("\n");
    const html = `<!doctype html><html lang="ja"><body style="margin:0;padding:24px;background:#f6f5f1;font-family:system-ui,-apple-system,'Hiragino Sans','Noto Sans JP',sans-serif;color:#1e293b">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:20px 24px">
<h1 style="font-size:18px;margin:0 0 16px">${esc(o.heading)}</h1>
${o.blocks
  .map(
    (b) =>
      `<p style="margin:0 0 14px;line-height:1.6">${b.href ? `<a href="${esc(b.href)}" style="color:#2563eb">${esc(b.text)}</a>` : esc(b.text)}${b.note ? `<br><span style="color:#475569">${esc(b.note)}</span>` : ""}</p>`,
  )
  .join("\n")}
</div>
<p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#64748b;line-height:1.6">${esc(site)}<br>${o.footer.map((f) => `<a href="${esc(f.href)}" style="color:#64748b">${esc(f.text)}</a>`).join(" · ")}</p>
</body></html>`;
    return { text, html };
  }

  private linkOf(n: PendingRow) {
    if (n.kind.startsWith("sticky_")) return `${this.config.publicUrl}/b/${n.board_id}#w=${encodeURIComponent(n.thread_id)}&r=${encodeURIComponent(n.comment_id)}`;
    return `${this.config.publicUrl}/b/${n.board_id}#${n.kind === "assigned" ? "w" : "c"}=${encodeURIComponent(n.thread_id)}`;
  }

  /** One notification as a paragraph of a mail. */
  private block(n: PendingRow) {
    const text =
      n.kind === "sticky_target" ? `${n.actor_name} さんが「${n.subject}」に付箋で返信しました`
      : n.kind === "sticky_watch" ? `見守っている「${n.subject}」に ${n.actor_name} さんが返信しました`
      : `${n.actor_name} さんが${VERB[n.kind]}`;
    return { text, href: this.linkOf(n), note: n.notify_excerpt && n.excerpt ? `「${n.excerpt.slice(0, 200)}」` : undefined };
  }

  // ---- notifications → mails ----

  /** Turn waiting notifications into mails (instant ones grouped per board, digests at their hour). */
  async compose(now = new Date()) {
    if (!this.enabled) return;
    await this.composeInstant();
    await this.composeDigests(now);
  }

  private pending(where: string, params: unknown[]) {
    return this.db.query<PendingRow>(
      `SELECT n.id, n.user_id, n.kind, n.board_id, n.thread_id, n.comment_id, n.subject, n.actor_name, n.excerpt, n.created_at, b.title, u.email, u.notify_excerpt
         FROM notifications n
         JOIN users u ON u.id = n.user_id AND u.disabled_at IS NULL AND u.email_verified_at IS NOT NULL
         JOIN boards b ON b.id = n.board_id AND b.deleted_at IS NULL
        WHERE n.emailed_at IS NULL AND n.read_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM email_mutes m WHERE m.user_id = n.user_id AND m.board_id = n.board_id)
          AND ${where}
        ORDER BY n.created_at LIMIT 1000`,
      params,
    );
  }

  private async markEmailed(ids: string[]) {
    if (ids.length) await this.db.query("UPDATE notifications SET emailed_at = now() WHERE id = ANY($1)", [ids]);
  }

  /** People still able to open the board (others never get mail about it). */
  private async canOpen(boardId: string, userId: string, cache: Map<string, boolean>) {
    const key = `${boardId}|${userId}`;
    if (!cache.has(key)) cache.set(key, !!(await boardAccess(this.db, boardId, userId)));
    return cache.get(key)!;
  }

  private async composeInstant() {
    const rows = await this.pending(`u.notify_email = 'instant' AND n.created_at <= now() - ($1::text || ' milliseconds')::interval`, [String(this.first)]);
    const groups = new Map<string, PendingRow[]>();
    for (const r of rows) {
      const k = `${r.user_id}|${r.board_id}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
    }
    const access = new Map<string, boolean>();
    const site = await this.siteName();
    for (const list of groups.values()) {
      const n0 = list[0]!;
      if (!(await this.canOpen(n0.board_id, n0.user_id, access))) {
        await this.markEmailed(list.map((n) => n.id));
        continue;
      }
      // one mail per board every 10 minutes: later notifications wait for the next one
      const recent = await this.db.one(
        "SELECT 1 FROM email_outbox WHERE user_id = $1 AND board_id = $2 AND kind = 'notify' AND created_at > now() - ($3::text || ' milliseconds')::interval LIMIT 1",
        [n0.user_id, n0.board_id, String(this.perBoard)],
      );
      if (recent) continue;
      const subject = list.length === 1 ? `[${site}] ${n0.actor_name} さんが${VERB[n0.kind]}` : `[${site}] 「${n0.title}」に新しい通知が ${list.length} 件あります`;
      const { text, html } = await this.layout({
        heading: `「${n0.title}」の通知`,
        blocks: list.map((n) => this.block(n)),
        footer: [
          { text: "このボードの通知メールを止める", href: this.unsubscribeUrl(n0.user_id, n0.board_id) },
          { text: "メールの受け取り方を変える", href: `${this.config.publicUrl}/settings` },
        ],
      });
      await this.enqueue({
        userId: n0.user_id,
        kind: "notify",
        boardId: n0.board_id,
        to: n0.email,
        subject,
        text,
        html,
        headers: { "List-Unsubscribe": `<${this.oneClickUrl(n0.user_id, n0.board_id)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      });
      await this.markEmailed(list.map((n) => n.id));
    }
  }

  private async composeDigests(now: Date) {
    const people = await this.db.query<{ id: string; email: string; digest_hour: number; tz: string; last_digest_at: Date | null }>(
      `SELECT id, email, digest_hour, tz, last_digest_at FROM users
        WHERE notify_email = 'digest' AND email_verified_at IS NOT NULL AND disabled_at IS NULL
          AND (last_digest_at IS NULL OR last_digest_at < $1)`,
      [new Date(now.getTime() - 20 * 3600_000)],
    );
    const site = await this.siteName();
    const access = new Map<string, boolean>();
    for (const p of people) {
      if (hourIn(p.tz, now) !== p.digest_hour) continue;
      await this.db.query("UPDATE users SET last_digest_at = $2 WHERE id = $1", [p.id, now]);
      const rows = await this.pending(`n.user_id = $1 AND n.created_at <= now() - ($2::text || ' milliseconds')::interval`, [p.id, String(this.first)]);
      const visible: PendingRow[] = [];
      for (const r of rows) if (await this.canOpen(r.board_id, r.user_id, access)) visible.push(r);
      await this.markEmailed(rows.map((r) => r.id));
      if (!visible.length) continue;
      const boards = [...new Set(visible.map((r) => r.board_id))];
      const blocks = boards.flatMap((b) => {
        const list = visible.filter((r) => r.board_id === b);
        return [{ text: `■ ${list[0]!.title} (${list.length} 件)` }, ...list.slice(0, 20).map((n) => this.block(n))];
      });
      const { text, html } = await this.layout({
        heading: `きょうの通知 (${visible.length} 件)`,
        blocks,
        footer: [
          { text: "通知メールをすべて止める", href: this.unsubscribeUrl(p.id) },
          { text: "メールの受け取り方を変える", href: `${this.config.publicUrl}/settings` },
        ],
      });
      await this.enqueue({
        userId: p.id,
        kind: "digest",
        to: p.email,
        subject: `[${site}] きょうの通知 ${visible.length} 件`,
        text,
        html,
        headers: { "List-Unsubscribe": `<${this.oneClickUrl(p.id)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      });
    }
  }

  // ---- mails people ask for ----

  async sendVerify(userId: string, email: string) {
    const site = await this.siteName();
    const { text, html } = await this.layout({
      heading: "メールアドレスの確認",
      blocks: [
        { text: `${site} の通知をこのアドレスで受け取るには、次のリンクを開いてください (48 時間有効)。` },
        { text: "メールアドレスを確認する", href: `${this.config.publicUrl}/verify-email/${this.verifyToken(userId, email)}` },
        { text: "心当たりがなければ、このメールは無視してください。" },
      ],
      footer: [],
    });
    await this.enqueue({ userId, kind: "verify", to: email, subject: `[${site}] メールアドレスの確認`, text, html });
    await this.flush();
  }

  async sendReset(userId: string, email: string, token: string) {
    const site = await this.siteName();
    const { text, html } = await this.layout({
      heading: "パスワードの再設定",
      blocks: [
        { text: "次のリンクから新しいパスワードを決めてください (1 時間有効)。" },
        { text: "パスワードを再設定する", href: `${this.config.publicUrl}/reset/${token}` },
        { text: "心当たりがなければ、このメールは無視してください。パスワードは変わりません。" },
      ],
      footer: [],
    });
    await this.enqueue({ userId, kind: "reset", to: email, subject: `[${site}] パスワードの再設定`, text, html });
    await this.flush();
  }

  async sendTest(userId: string, to: string) {
    const site = await this.siteName();
    const { text, html } = await this.layout({ heading: "テストメール", blocks: [{ text: `${site} からメールを送れることを確かめるためのメールです。` }], footer: [] });
    await this.enqueue({ userId, kind: "test", to, subject: `[${site}] テストメール`, text, html });
    await this.flush();
  }

  // ---- sending ----

  /** Send what is due, within the rate limit. */
  async flush() {
    if (!this.transport || this.busy) return;
    this.busy = true;
    try {
      const now = Date.now();
      this.sentAt = this.sentAt.filter((t) => t > now - MINUTE);
      const budget = PER_MINUTE - this.sentAt.length;
      if (budget <= 0) return;
      const due = await this.db.query<{ id: string; to_addr: string; subject: string; body_text: string; body_html: string; headers: Record<string, string>; attempts: number; created_at: Date }>(
        "SELECT id, to_addr, subject, body_text, body_html, headers, attempts, created_at FROM email_outbox WHERE sent_at IS NULL AND failed_at IS NULL AND send_after <= now() ORDER BY send_after LIMIT $1",
        [budget],
      );
      for (const m of due) {
        try {
          await this.transport.sendMail({ from: this.config.mailFrom, to: m.to_addr, subject: m.subject, text: m.body_text, html: m.body_html, headers: m.headers });
          this.sentAt.push(Date.now());
          await this.db.query("UPDATE email_outbox SET sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1", [m.id]);
        } catch (e) {
          const err = String((e as Error).message ?? e).slice(0, 500);
          const giveUp = Date.now() - new Date(m.created_at).getTime() > RETRY_FOR_MS;
          // 1, 2, 4 … minutes, at most 2 hours
          const wait = Math.min(2 * 3600_000, MINUTE * 2 ** m.attempts);
          await this.db.query(
            `UPDATE email_outbox SET attempts = attempts + 1, last_error = $2, failed_at = CASE WHEN $3::boolean THEN now() END,
                    send_after = now() + ($4::text || ' milliseconds')::interval WHERE id = $1`,
            [m.id, err, giveUp, String(wait)],
          );
          this.warn("mail not sent", { id: m.id, err });
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /** For the admin page: is it set up, what waits and what failed. */
  async status() {
    const r = await this.db.one<{ waiting: string; failed: string; sent: string }>(
      `SELECT count(*) FILTER (WHERE sent_at IS NULL AND failed_at IS NULL)::text AS waiting,
              count(*) FILTER (WHERE failed_at IS NOT NULL)::text AS failed,
              count(*) FILTER (WHERE sent_at > now() - interval '1 day')::text AS sent
         FROM email_outbox`,
    );
    const failures = await this.db.query<{ to_addr: string; subject: string; last_error: string | null; failed_at: Date }>(
      "SELECT to_addr, subject, last_error, failed_at FROM email_outbox WHERE failed_at IS NOT NULL ORDER BY failed_at DESC LIMIT 20",
    );
    const errors = await this.db.query<{ to_addr: string; subject: string; last_error: string | null; attempts: number }>(
      "SELECT to_addr, subject, last_error, attempts FROM email_outbox WHERE sent_at IS NULL AND failed_at IS NULL AND attempts > 0 ORDER BY send_after LIMIT 20",
    );
    return {
      enabled: this.enabled,
      from: this.config.mailFrom,
      waiting: Number(r?.waiting ?? 0),
      failed: Number(r?.failed ?? 0),
      sentToday: Number(r?.sent ?? 0),
      failures: failures.map((f) => ({ to: f.to_addr, subject: f.subject, error: f.last_error, at: f.failed_at })),
      retrying: errors.map((f) => ({ to: f.to_addr, subject: f.subject, error: f.last_error, attempts: f.attempts })),
    };
  }
}
