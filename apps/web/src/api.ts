/** Typed client for the Hiroba REST API. */
import { appUrl } from "./base.ts";
export type BoardRole = "owner" | "editor" | "participant" | "viewer" | "guest";
/** roles a member can be given (M11, D79) */
export type MemberRole = "editor" | "participant" | "viewer";

/** What anonymous guests may do on a public-edit board (D16). */
export interface GuestPolicy {
  canEdit: boolean;
  canChat: boolean;
  canUploadImage: boolean;
  canSetDisplayName: boolean;
  editableFrameIds: string[];
  canEditOthers: boolean;
  /** polls and dot votes (M9) */
  canVote: boolean;
  /** reactions (M9) */
  canReact: boolean;
  /** replies with sticky notes (M11, D79) */
  canReply: boolean;
}

/** Replies on a board (M11, D75/D79); the owner sets them. */
export interface ReplyPolicy {
  enabled: boolean;
  hideInPublic: boolean;
  visitorsAsParticipants: boolean;
}

export interface Guest {
  id: string;
  displayName: string;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
  /** the screen's colours (M10, D72) */
  theme?: ThemePref;
  /** the address is confirmed (M10, D68) */
  emailVerified?: boolean;
}

export type ThemePref = "system" | "light" | "dark";

/** Site branding (M8, D62) */
export interface Branding {
  siteName: string;
  logo: string | null;
  favicon: string | null;
  accent: string | null;
  header: { text: string; links: { label: string; url: string }[] };
  footer: { text: string; links: { label: string; url: string }[] };
}

export interface ServerConfig {
  allowSignup: boolean;
  needsSetup: boolean;
  assetsUrl: string;
  /** EMBED_ALLOWED_HOSTS: extra hosts the embed widget may frame */
  embedHosts: string[];
  /** single sign-on (OIDC), if the instance has one */
  sso: { name: string } | null;
  maxUploadMb: number;
  /** public board shown at "/" (D13) */
  topBoardSlug: string | null;
  branding?: Branding;
  /** the server can send mail (M10, D68) */
  mail?: boolean;
}

export interface Board {
  id: string;
  title: string;
  visibility: "private" | "team" | "link" | "public-view" | "public-edit";
  slug: string | null;
  guestPolicy: GuestPolicy;
  /** D11: live (edits show at once) or draft (visitors see the last published version) */
  publishMode: "live" | "draft";
  publishedAt: string | null;
  /** you are a visitor of a board in draft mode: you see the published version */
  publishedView: boolean;
  /** draft mode, members: the board has edits the public page does not show yet */
  unpublishedChanges?: boolean;
  ownerId: string;
  role: BoardRole;
  replyPolicy: ReplyPolicy;
  /** owner or invited member: sees members-only replies (D78) */
  member: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Member {
  id: string;
  displayName: string;
  role: BoardRole;
  email?: string;
}

export interface Invite {
  id: string;
  role: MemberRole;
  createdAt?: string;
  url?: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(appUrl(path), {
    method,
    credentials: "same-origin",
    headers: {
      ...(method !== "GET" ? { "X-Hiroba": "1" } : {}), // CSRF guard on the server
      ...(body !== undefined && !isForm ? { "Content-Type": "application/json" } : {}),
    },
    body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error ?? "error", json.message ?? `HTTP ${res.status}`);
  return json as T;
}

export const api = {
  importBoard: (file: File) => {
    const f = new FormData();
    f.append("file", file);
    return call<{ board: { id: string; title: string }; widgets: number; skipped: number; images: number; imagesSkipped: number; chat: number; events: number }>(
      "POST",
      "/api/boards/import",
      f,
    );
  },
  me: () => call<{ user: User | null; config: ServerConfig }>("GET", "/api/me"),
  signup: (b: { email: string; password: string; displayName: string; invite?: string }) => call<{ user: User }>("POST", "/api/auth/signup", b),
  login: (b: { email: string; password: string }) => call<{ user: User }>("POST", "/api/auth/login", b),
  logout: () => call("POST", "/api/auth/logout"),

  boards: () => call<{ boards: Board[] }>("GET", "/api/boards"),
  /** where linked boards open for you (M7): null for boards you cannot open */
  boardLinks: (ids: string[]) =>
    call<{ links: Record<string, { title: string; path: string; public: boolean } | null> }>("GET", `/api/board-links?ids=${ids.map(encodeURIComponent).join(",")}`),
  boardFrames: (id: string) =>
    call<{ board: { title: string; path: string; public: boolean }; frames: { id: string; title: string }[] }>("GET", `/api/boards/${encodeURIComponent(id)}/frames`),
  backlinks: (id: string) => call<{ boards: { id: string; title: string; path: string; public: boolean }[] }>("GET", `/api/boards/${encodeURIComponent(id)}/backlinks`),
  createBoard: (title: string) => call<{ board: Board }>("POST", "/api/boards", { title }),
  board: (id: string) => call<{ board: Board }>("GET", `/api/boards/${id}`),
  updateBoard: (id: string, b: { title?: string; visibility?: Board["visibility"]; slug?: string | null; guestPolicy?: Partial<GuestPolicy>; replyPolicy?: Partial<ReplyPolicy> }) => call<{ board: Board }>("PATCH", `/api/boards/${id}`, b),
  deleteBoard: (id: string) => call("DELETE", `/api/boards/${id}`),

  ensureGuest: () => call<{ guest: Guest }>("POST", "/api/guest"),
  renameGuest: (displayName: string) => call<{ guest: Guest }>("PATCH", "/api/guest", { displayName }),
  publicBoard: (slug: string) => call<{ board: Board }>("GET", `/api/public/${encodeURIComponent(slug)}`),
  adminSettings: () => call<{ topBoardId: string | null; allowSignup: boolean }>("GET", "/api/admin/settings"),
  setTopBoard: (topBoardId: string | null) => call<{ topBoardId: string | null }>("PUT", "/api/admin/settings", { topBoardId }),
  members: (id: string) => call<{ members: Member[] }>("GET", `/api/boards/${id}/members`),
  setMemberRole: (id: string, userId: string, role: MemberRole) => call("PATCH", `/api/boards/${id}/members/${userId}`, { role }),
  removeMember: (id: string, userId: string) => call("DELETE", `/api/boards/${id}/members/${userId}`),

  invites: (id: string) => call<{ invites: Invite[] }>("GET", `/api/boards/${id}/invites`),
  createInvite: (id: string, role: MemberRole) => call<{ invite: Invite }>("POST", `/api/boards/${id}/invites`, { role }),
  revokeInvite: (id: string, inviteId: string) => call("DELETE", `/api/boards/${id}/invites/${inviteId}`),
  invite: (token: string) => call<{ invite: { boardId: string; boardTitle: string; role: string } }>("GET", `/api/invites/${token}`),
  acceptInvite: (token: string) => call<{ boardId: string }>("POST", `/api/invites/${token}/accept`),

  upload: (boardId: string, file: File) => {
    const f = new FormData();
    f.append("file", file);
    return call<{ asset: { hash: string; width: number; height: number; src: string } }>("POST", `/api/assets?board=${encodeURIComponent(boardId)}`, f);
  },
};

export interface ChatMessage {
  id: string;
  userId: string | null;
  author: string;
  body: string;
  createdAt: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  note: string;
  /** set when the event comes from (or goes to) an external calendar */
  source?: "google" | "caldav" | "ics" | null;
  /** one occurrence of an external recurring series (edits change that occurrence only) */
  series?: boolean;
  /** one of the 8 colour ids (M8): the event's own or its linked calendar's */
  color?: string | null;
  /** from a read-only iCal URL */
  readOnly?: boolean;
}

export interface CalendarLink {
  id: string;
  provider: "google" | "caldav" | "ics";
  name: string;
  color: string | null;
  privacyMode: "full" | "title" | "busy";
  status: "ok" | "error" | "disconnected";
  error: string | null;
  lastSyncedAt: string | null;
  mine: boolean;
  accountName: string | null;
}

const linksPath = (boardId: string, calId: string) => `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/links`;
export const calendarLinksApi = {
  list: (boardId: string, calId: string) => call<{ links: CalendarLink[]; google: boolean }>("GET", linksPath(boardId, calId)),
  googleStart: (boardId: string, calId: string, next: string) => call<{ url: string }>("POST", `${linksPath(boardId, calId)}/google`, { next }),
  davDiscover: (boardId: string, calId: string, b: { url?: string; username: string; password: string }) =>
    call<{ calendars: { url: string; name: string }[] }>("POST", `${linksPath(boardId, calId)}/caldav/discover`, b),
  davLink: (boardId: string, calId: string, b: { url?: string; username: string; password: string; calendarUrl: string }) =>
    call<{ id: string }>("POST", `${linksPath(boardId, calId)}/caldav`, b),
  setPrivacy: (boardId: string, calId: string, linkId: string, privacyMode: CalendarLink["privacyMode"]) =>
    call("PATCH", `${linksPath(boardId, calId)}/${enc(linkId)}`, { privacyMode }),
  sync: (boardId: string, calId: string, linkId: string) => call<{ link: CalendarLink }>("POST", `${linksPath(boardId, calId)}/${enc(linkId)}/sync`),
  remove: (boardId: string, calId: string, linkId: string) => call("DELETE", `${linksPath(boardId, calId)}/${enc(linkId)}`),
  addIcs: (boardId: string, calId: string, url: string) => call<{ id: string }>("POST", `${linksPath(boardId, calId)}/ics`, { url }),
  setColor: (boardId: string, calId: string, linkId: string, color: string | null) => call("PATCH", `${linksPath(boardId, calId)}/${enc(linkId)}`, { color }),
};

export interface Snapshot {
  id: string;
  label: string | null;
  widgetCount: number;
  createdAt: string;
  author: string | null;
}

const enc = encodeURIComponent;
export const boardApi = {
  chat: (boardId: string, roomId: string, before?: string) =>
    call<{ messages: ChatMessage[]; hasMore: boolean }>("GET", `/api/boards/${enc(boardId)}/chat/${enc(roomId)}?limit=50${before ? `&before=${enc(before)}` : ""}`),
  postChat: (boardId: string, roomId: string, body: string) => call<{ message: ChatMessage }>("POST", `/api/boards/${enc(boardId)}/chat/${enc(roomId)}`, { body }),
  deleteChat: (boardId: string, roomId: string, id: string) => call("DELETE", `/api/boards/${enc(boardId)}/chat/${enc(roomId)}/${enc(id)}`),

  events: (boardId: string, calId: string, from: Date, to: Date) =>
    call<{ events: CalendarEvent[] }>("GET", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/events?from=${from.toISOString()}&to=${to.toISOString()}`),
  /** scope "following": this occurrence of an external series and all after it */
  importIcs: (boardId: string, calId: string, file: File) => {
    const f = new FormData();
    f.append("file", file);
    return call<{ imported: number }>("POST", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/import`, f);
  },
  saveEvent: (boardId: string, calId: string, e: Omit<CalendarEvent, "id">, id?: string, scope: "this" | "following" = "this") =>
    id
      ? call<{ event?: CalendarEvent }>("PUT", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/events/${enc(id)}${scope === "following" ? "?scope=following" : ""}`, e)
      : call<{ event?: CalendarEvent }>("POST", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/events`, e),
  deleteEvent: (boardId: string, calId: string, id: string, scope: "this" | "following" = "this") =>
    call("DELETE", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/events/${enc(id)}${scope === "following" ? "?scope=following" : ""}`),
  icsUrl: (boardId: string, calId: string) => appUrl(`/api/boards/${enc(boardId)}/calendars/${enc(calId)}/export.ics`),

  snapshots: (boardId: string) => call<{ snapshots: Snapshot[] }>("GET", `/api/boards/${enc(boardId)}/snapshots`),
  saveSnapshot: (boardId: string, label: string) => call("POST", `/api/boards/${enc(boardId)}/snapshots`, { label }),
  restore: (boardId: string, id: string) =>
    call<{ restored: { removed: number; replaced: number; added: number } }>("POST", `/api/boards/${enc(boardId)}/snapshots/${enc(id)}/restore`),
};

// ---- M9: polls, reactions, dot votes, the server's clock ----

export interface PollState {
  closed: boolean;
  /** option ids I voted for */
  mine: string[];
  voters: number;
  /** null while the results are hidden from me */
  counts: Record<string, number> | null;
  /** voters' names per option (never for a secret ballot) */
  names: Record<string, string[]> | null;
}

export type ReactionSummary = Record<string, { key: string; name: string }[]>;

export interface DotVoteState {
  session: {
    id: string;
    active: boolean;
    perPerson: number;
    maxPerWidget: number | null;
    hideCounts: boolean;
    frameId: string | null;
    startedAt: string;
    endedAt: string | null;
  } | null;
  counts?: Record<string, number> | null;
  mine?: Record<string, number>;
  left?: number;
  voters?: number;
}

export const togetherApi = {
  time: () => call<{ now: number }>("GET", "/api/time"),
  poll: (boardId: string, widgetId: string) => call<PollState>("GET", `/api/boards/${enc(boardId)}/polls/${enc(widgetId)}/votes`),
  vote: (boardId: string, widgetId: string, optionId: string) => call<PollState>("PUT", `/api/boards/${enc(boardId)}/polls/${enc(widgetId)}/votes`, { optionId }),
  unvote: (boardId: string, widgetId: string, optionId: string) => call<PollState>("DELETE", `/api/boards/${enc(boardId)}/polls/${enc(widgetId)}/votes/${enc(optionId)}`),
  prunePoll: (boardId: string, widgetId: string) => call("POST", `/api/boards/${enc(boardId)}/polls/${enc(widgetId)}/prune`),
  pollCsvUrl: (boardId: string, widgetId: string) => appUrl(`/api/boards/${enc(boardId)}/polls/${enc(widgetId)}/export.csv`),
  reactions: (boardId: string) => call<{ reactions: Record<string, ReactionSummary>; me: string | null }>("GET", `/api/boards/${enc(boardId)}/reactions`),
  react: (boardId: string, widgetId: string, emoji: string, on: boolean) =>
    call<{ widgetId: string; summary: ReactionSummary }>(on ? "PUT" : "DELETE", `/api/boards/${enc(boardId)}/reactions`, { widgetId, emoji }),
  dotVotes: (boardId: string) => call<DotVoteState>("GET", `/api/boards/${enc(boardId)}/dot-votes`),
  startDotVote: (boardId: string, o: { perPerson: number; maxPerWidget: number | null; hideCounts: boolean; frameId: string | null }) =>
    call<DotVoteState>("POST", `/api/boards/${enc(boardId)}/dot-votes`, o),
  endDotVote: (boardId: string) => call<DotVoteState>("PATCH", `/api/boards/${enc(boardId)}/dot-votes/current`, { action: "end" }),
  clearDotVote: (boardId: string) => call<DotVoteState>("DELETE", `/api/boards/${enc(boardId)}/dot-votes/current`),
  dot: (boardId: string, widgetId: string, add: boolean) => call<DotVoteState>(add ? "PUT" : "DELETE", `/api/boards/${enc(boardId)}/dot-votes/current/${enc(widgetId)}`),
};

export interface Actor {
  actorKey: string;
  name: string;
  guest: boolean;
  widgets: number;
  created: number;
  /** everything this writer did has been reverted */
  reverted: boolean;
  firstAt: string;
  lastAt: string;
}

export interface Report {
  id: string;
  boardId: string;
  boardTitle: string;
  widgetId: string | null;
  messageId: string | null;
  message: { body: string; author: string } | null;
  reporter: string;
  reason: string;
  status: string;
  createdAt: string;
}

export interface Ban {
  id: string;
  type: "user" | "guest" | "ip";
  label: string;
  reason: string;
  createdAt: string;
  until: string | null;
}

export const moderationApi = {
  activity: (boardId: string) => call<{ actors: Actor[] }>("GET", `/api/boards/${enc(boardId)}/activity`),
  revert: (boardId: string, actorKey: string, deleteMessages: boolean) =>
    call<{ reverted: { restored: number; removed: number; messages: number } }>("POST", `/api/boards/${enc(boardId)}/revert`, { actorKey, deleteMessages }),
  ban: (boardId: string, actorKey: string, includeIp: boolean, reason: string) =>
    call<{ ok: true; ipBanned: boolean }>("POST", `/api/boards/${enc(boardId)}/bans`, { actorKey, includeIp, reason }),
  bans: (boardId: string) => call<{ bans: Ban[] }>("GET", `/api/boards/${enc(boardId)}/bans`),
  unban: (boardId: string, banId: string) => call("DELETE", `/api/boards/${enc(boardId)}/bans/${enc(banId)}`),
  report: (boardId: string, target: { widgetId?: string; messageId?: string }, reason: string) =>
    call("POST", `/api/boards/${enc(boardId)}/reports`, { ...target, reason }),
  reports: (boardId: string) => call<{ reports: Report[] }>("GET", `/api/boards/${enc(boardId)}/reports`),
  setReport: (id: string, status: "resolved" | "dismissed" | "open") => call("PATCH", `/api/reports/${enc(id)}`, { status }),
};

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
  disabled: boolean;
  createdAt: string;
  boards: number;
}

export interface AdminBoard {
  id: string;
  title: string;
  visibility: Board["visibility"];
  slug: string | null;
  owner: string;
  ownerEmail: string;
  bytes: number;
  openReports: number;
  updatedAt: string;
}

export interface Overview {
  users: number;
  disabledUsers: number;
  boards: number;
  publicBoards: number;
  images: number;
  imageBytes: number;
  openReports: number;
  activeGuests: number;
  dbBytes: number;
  openBoards: number;
  connections: number;
  memoryMB: number;
}

export const brandingApi = {
  save: (b: Partial<Branding>) => call<{ branding: Branding }>("PUT", "/api/admin/branding", b),
  upload: (file: File) => {
    const f = new FormData();
    f.append("file", file);
    return call<{ src: string }>("POST", "/api/admin/branding/image", f);
  },
};

export const adminApi = {
  overview: () => call<Overview>("GET", "/api/admin/overview"),
  users: (q = "") => call<{ users: AdminUser[] }>("GET", `/api/admin/users?q=${enc(q)}`),
  createUser: (email: string, displayName: string) => call<{ url: string }>("POST", "/api/admin/users", { email, displayName }),
  updateUser: (id: string, b: { isAdmin?: boolean; disabled?: boolean }) => call("PATCH", `/api/admin/users/${enc(id)}`, b),
  resetLink: (id: string) => call<{ url: string }>("POST", `/api/admin/users/${enc(id)}/reset`),
  boards: (q = "") => call<{ boards: AdminBoard[] }>("GET", `/api/admin/boards?q=${enc(q)}`),
  reports: (status = "open") => call<{ reports: Report[] }>("GET", `/api/admin/reports?status=${status}`),
  settings: () => call<{ topBoardId: string | null; allowSignup: boolean; allowSignupFromEnv: boolean }>("GET", "/api/admin/settings"),
  saveSettings: (b: { topBoardId?: string | null; allowSignup?: boolean }) => call<{ topBoardId: string | null; allowSignup: boolean }>("PUT", "/api/admin/settings", b),
};

export const accountApi = {
  passwordState: () => call<{ hasPassword: boolean }>("GET", "/api/auth/password"),
  changePassword: (current: string, next: string) => call("POST", "/api/auth/password", { current, next }),
  resetInfo: (token: string) => call<{ email: string }>("GET", `/api/auth/reset/${enc(token)}`),
  reset: (token: string, password: string) => call("POST", `/api/auth/reset/${enc(token)}`, { password }),
};

export interface LinkPreview {
  url: string;
  ok: boolean;
  title: string;
  description: string;
  siteName: string;
  image: string | null;
}

export const embedApi = {
  preview: (url: string) => call<LinkPreview>("GET", `/api/og?url=${encodeURIComponent(url)}`),
};

export interface Templates {
  builtin: { id: string; name: string; description: string }[];
  shared: { id: string; title: string; description: string; ownerName: string }[];
}

export const templatesApi = {
  list: () => call<Templates>("GET", "/api/templates"),
  /** a built-in template id, or the id of a board shared as a template */
  create: (template: string, title?: string) => call<{ board: Board }>("POST", "/api/boards/from-template", { template, ...(title ? { title } : {}) }),
  duplicate: (boardId: string) => call<{ board: Board }>("POST", `/api/boards/${encodeURIComponent(boardId)}/duplicate`),
  shared: (boardId: string) => call<{ shared: boolean; description: string; includeReplies: boolean }>("GET", `/api/boards/${encodeURIComponent(boardId)}/template`),
  /** includeReplies: the board's replies (not members-only ones) go into boards made from it (M11) */
  setShared: (boardId: string, shared: boolean, description = "", includeReplies = false) =>
    call("PUT", `/api/boards/${encodeURIComponent(boardId)}/template`, { shared, description, includeReplies }),
};

// ---- replies with sticky notes (M11, D74〜D79) ----

export type ReplyScope = "board" | "members";
export interface ReplyDraft {
  /** what it answers (a widget or a reply); none: a note placed on the board */
  to?: string;
  scope?: ReplyScope;
  text: string;
  mentions: string[];
  images: string[];
  /** the address shown as a card; null: none */
  link?: string | null;
  color: string;
  x?: number;
  y?: number;
}
const rpath = (boardId: string, rest = "") => `/api/boards/${enc(boardId)}${rest}`;
export const repliesApi = {
  create: (boardId: string, d: ReplyDraft) => call<{ reply: { id: string; scope: ReplyScope } }>("POST", rpath(boardId, "/replies"), d),
  update: (boardId: string, replyId: string, p: Partial<Pick<ReplyDraft, "text" | "mentions" | "images" | "link" | "color" | "x" | "y">> & { attached?: boolean }) =>
    call("PATCH", rpath(boardId, `/replies/${enc(replyId)}`), p),
  remove: (boardId: string, replyId: string) => call("DELETE", rpath(boardId, `/replies/${enc(replyId)}`)),
  resolve: (boardId: string, replyId: string, resolved: boolean) => call(resolved ? "PUT" : "DELETE", rpath(boardId, `/replies/${enc(replyId)}/resolve`)),
  image: (boardId: string, file: File) => {
    const f = new FormData();
    f.append("file", file);
    return call<{ image: { hash: string; width: number; height: number } }>("POST", rpath(boardId, "/reply-images"), f);
  },
  me: (boardId: string) => call<{ readAt: string | null; watches: Record<string, "watch" | "mute"> }>("GET", rpath(boardId, "/replies/me")),
  read: (boardId: string) => call("PUT", rpath(boardId, "/replies/read")),
  unread: () => call<{ unread: Record<string, number> }>("GET", "/api/replies/unread"),
  watch: (boardId: string, widgetId: string, mode: "watch" | "mute" | null) =>
    mode ? call("PUT", rpath(boardId, `/widgets/${enc(widgetId)}/watch`), { mode }) : call("DELETE", rpath(boardId, `/widgets/${enc(widgetId)}/watch`)),
};

export const publishApi = {
  setMode: (boardId: string, mode: "live" | "draft") => call<{ board: Board }>("PUT", `/api/boards/${encodeURIComponent(boardId)}/publish-mode`, { mode }),
  publish: (boardId: string) => call<{ board: Board }>("POST", `/api/boards/${encodeURIComponent(boardId)}/publish`),
  /** the published document (a Yjs update) */
  async state(boardId: string): Promise<Uint8Array> {
    const r = await fetch(appUrl(`/api/boards/${encodeURIComponent(boardId)}/published`), { credentials: "same-origin" });
    if (!r.ok) throw new ApiError(r.status, "not_published", r.status === 404 ? "まだ公開されていません" : `HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  },
};

export interface PluginInfo {
  id: string;
  name: string;
  description: string;
  version: string;
  width: number;
  height: number;
  enabled: boolean;
}

export interface CatalogEntry {
  catalog: string;
  id: string;
  name: string;
  description: string;
  version: string;
  url: string;
  sha256: string;
  /** installed version, if any */
  installed: string | null;
  update: boolean;
}

export const pluginsApi = {
  list: () => call<{ plugins: PluginInfo[] }>("GET", "/api/plugins"),
  adminList: () => call<{ plugins: (PluginInfo & { installedAt: string; size: number })[] }>("GET", "/api/admin/plugins"),
  install: (file: File) => {
    const f = new FormData();
    f.append("file", file);
    return call<{ plugin: PluginInfo }>("POST", "/api/admin/plugins", f);
  },
  setEnabled: (id: string, enabled: boolean) => call("PATCH", `/api/admin/plugins/${encodeURIComponent(id)}`, { enabled }),
  catalogs: () => call<{ catalogs: string[] }>("GET", "/api/admin/plugin-catalogs"),
  setCatalogs: (catalogs: string[]) => call<{ catalogs: string[] }>("PUT", "/api/admin/plugin-catalogs", { catalogs }),
  catalog: () => call<{ entries: CatalogEntry[]; errors: { catalog: string; message: string }[] }>("GET", "/api/admin/plugin-catalog"),
  installUrl: (b: { url: string; sha256?: string; id?: string }) => call<{ plugin: PluginInfo }>("POST", "/api/admin/plugins/install-url", b),
  downloadUrl: (id: string) => appUrl(`/api/admin/plugins/${encodeURIComponent(id)}/download`),
  remove: (id: string) => call("DELETE", `/api/admin/plugins/${encodeURIComponent(id)}`),
};

/** template distribution (M7): admins install template files from catalogs, URLs or uploads */
export const templateDistApi = {
  catalogs: () => call<{ catalogs: string[] }>("GET", "/api/admin/template-catalogs"),
  setCatalogs: (catalogs: string[]) => call<{ catalogs: string[] }>("PUT", "/api/admin/template-catalogs", { catalogs }),
  catalog: () => call<{ entries: CatalogEntry[]; errors: { catalog: string; message: string }[] }>("GET", "/api/admin/template-catalog"),
  installUrl: (b: { url: string; sha256?: string; id?: string; version?: string; description?: string }) =>
    call<{ template: { id: string; title: string; templateId: string | null; version: string | null } }>("POST", "/api/admin/templates/install-url", b),
  install: (file: File) => {
    const f = new FormData();
    f.append("file", file);
    return call<{ template: { id: string; title: string; templateId: string | null; version: string | null } }>("POST", "/api/admin/templates/install", f);
  },
  fileUrl: (boardId: string) => appUrl(`/api/boards/${encodeURIComponent(boardId)}/template-file`),
};

export interface Notification {
  id: string;
  kind: "assigned" | "sticky_mention" | "sticky_parent" | "sticky_target" | "sticky_watch";
  boardId: string;
  boardTitle: string;
  /** the widget a thread hangs on, or the first reply of a note (sticky_*); the checklist (assigned) */
  threadId: string;
  /** the reply (sticky_*) or the checklist item (assigned) */
  itemId: string | null;
  /** what was replied to (sticky_target / sticky_watch) */
  subject: string | null;
  actor: string;
  excerpt: string;
  createdAt: string;
  read: boolean;
}

export const notificationsApi = {
  list: () => call<{ unread: number; notifications: Notification[] }>("GET", "/api/notifications"),
  read: (ids?: string[]) => call("POST", "/api/notifications/read", ids ? { ids } : {}),
};

export const notesApi = {
  /** speaker notes per frame id (members only) */
  list: (boardId: string) => call<{ notes: Record<string, string> }>("GET", `/api/boards/${encodeURIComponent(boardId)}/notes`),
  save: (boardId: string, frameId: string, notes: string) => call("PUT", `/api/boards/${encodeURIComponent(boardId)}/notes/${encodeURIComponent(frameId)}`, { notes }),
};

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---- M10: settings, email, a site of several boards ----

export interface MySettings {
  email: string;
  emailVerified: boolean;
  notifyEmail: "instant" | "digest" | "off";
  notifyExcerpt: boolean;
  digestHour: number;
  tz: string;
  theme: ThemePref;
  mailEnabled: boolean;
  mutedBoards: { id: string; title: string }[];
}

export interface MailStatus {
  enabled: boolean;
  from: string;
  waiting: number;
  failed: number;
  sentToday: number;
  failures: { to: string; subject: string; error: string | null; at: string }[];
  retrying: { to: string; subject: string; error: string | null; attempts: number }[];
}

export interface SiteBoard {
  id: string;
  title: string;
  slug?: string | null;
  depth: number;
  ok: boolean;
  reason?: "not_public" | "no_access";
}

export const settingsApi = {
  get: () => call<MySettings>("GET", "/api/me/settings"),
  put: (b: Partial<Omit<MySettings, "email" | "emailVerified" | "mailEnabled" | "mutedBoards">> & { unmute?: string[] }) => call<{ ok: true }>("PUT", "/api/me/settings", b),
  sendVerify: () => call<{ ok: true }>("POST", "/api/me/email/verify"),
  verify: (token: string) => call<{ ok: true; email: string }>("POST", `/api/email/verify/${enc(token)}`),
  unsubscribeInfo: (token: string) => call<{ email: string; board: { title: string; muted: boolean } | null; allOff: boolean }>("GET", `/api/email/unsubscribe/${enc(token)}`),
  unsubscribe: (token: string, scope: "board" | "all") => call<{ ok: true; scope: "board" | "all" }>("POST", `/api/email/unsubscribe/${enc(token)}`, { scope }),
  forgot: (email: string) => call<{ ok: true }>("POST", "/api/auth/forgot", { email }),
  mailStatus: () => call<MailStatus>("GET", "/api/admin/email"),
  testMail: (to?: string) => call<{ ok: true; status: MailStatus }>("POST", "/api/admin/email/test", to ? { to } : {}),
  siteBoards: (boardId: string) => call<{ boards: SiteBoard[]; max: number }>("GET", `/api/boards/${enc(boardId)}/site-boards`),
  /** the zip of a site of several boards */
  async staticSite(boardId: string, b: { boards: string[]; layout: "article" | "canvas"; name?: string }): Promise<Blob> {
    const res = await fetch(appUrl(`/api/boards/${enc(boardId)}/static-site`), {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-hiroba": "1" },
      body: JSON.stringify(b),
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(res.status, j.error ?? "error", j.message ?? "書き出せませんでした");
    }
    return res.blob();
  },
};
