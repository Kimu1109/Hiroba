/** Typed client for the Hiroba REST API. */
export type BoardRole = "owner" | "editor" | "viewer" | "guest";

/** What anonymous guests may do on a public-edit board (D16). */
export interface GuestPolicy {
  canEdit: boolean;
  canChat: boolean;
  canUploadImage: boolean;
  canSetDisplayName: boolean;
  editableFrameIds: string[];
  canEditOthers: boolean;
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
}

export interface ServerConfig {
  allowSignup: boolean;
  needsSetup: boolean;
  assetsUrl: string;
  maxUploadMb: number;
  /** public board shown at "/" (D13) */
  topBoardSlug: string | null;
}

export interface Board {
  id: string;
  title: string;
  visibility: "private" | "team" | "link" | "public-view" | "public-edit";
  slug: string | null;
  guestPolicy: GuestPolicy;
  ownerId: string;
  role: BoardRole;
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
  role: "editor" | "viewer";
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
  const res = await fetch(path, {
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
  me: () => call<{ user: User | null; config: ServerConfig }>("GET", "/api/me"),
  signup: (b: { email: string; password: string; displayName: string; invite?: string }) => call<{ user: User }>("POST", "/api/auth/signup", b),
  login: (b: { email: string; password: string }) => call<{ user: User }>("POST", "/api/auth/login", b),
  logout: () => call("POST", "/api/auth/logout"),

  boards: () => call<{ boards: Board[] }>("GET", "/api/boards"),
  createBoard: (title: string) => call<{ board: Board }>("POST", "/api/boards", { title }),
  board: (id: string) => call<{ board: Board }>("GET", `/api/boards/${id}`),
  updateBoard: (id: string, b: { title?: string; visibility?: Board["visibility"]; slug?: string | null; guestPolicy?: Partial<GuestPolicy> }) => call<{ board: Board }>("PATCH", `/api/boards/${id}`, b),
  deleteBoard: (id: string) => call("DELETE", `/api/boards/${id}`),

  ensureGuest: () => call<{ guest: Guest }>("POST", "/api/guest"),
  renameGuest: (displayName: string) => call<{ guest: Guest }>("PATCH", "/api/guest", { displayName }),
  publicBoard: (slug: string) => call<{ board: Board }>("GET", `/api/public/${encodeURIComponent(slug)}`),
  adminSettings: () => call<{ topBoardId: string | null }>("GET", "/api/admin/settings"),
  setTopBoard: (topBoardId: string | null) => call<{ topBoardId: string | null }>("PUT", "/api/admin/settings", { topBoardId }),
  members: (id: string) => call<{ members: Member[] }>("GET", `/api/boards/${id}/members`),
  setMemberRole: (id: string, userId: string, role: "editor" | "viewer") => call("PATCH", `/api/boards/${id}/members/${userId}`, { role }),
  removeMember: (id: string, userId: string) => call("DELETE", `/api/boards/${id}/members/${userId}`),

  invites: (id: string) => call<{ invites: Invite[] }>("GET", `/api/boards/${id}/invites`),
  createInvite: (id: string, role: "editor" | "viewer") => call<{ invite: Invite }>("POST", `/api/boards/${id}/invites`, { role }),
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
}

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
  saveEvent: (boardId: string, calId: string, e: Omit<CalendarEvent, "id">, id?: string) =>
    id
      ? call<{ event: CalendarEvent }>("PUT", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/events/${enc(id)}`, e)
      : call<{ event: CalendarEvent }>("POST", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/events`, e),
  deleteEvent: (boardId: string, calId: string, id: string) => call("DELETE", `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/events/${enc(id)}`),
  icsUrl: (boardId: string, calId: string) => `/api/boards/${enc(boardId)}/calendars/${enc(calId)}/export.ics`,

  snapshots: (boardId: string) => call<{ snapshots: Snapshot[] }>("GET", `/api/boards/${enc(boardId)}/snapshots`),
  saveSnapshot: (boardId: string, label: string) => call("POST", `/api/boards/${enc(boardId)}/snapshots`, { label }),
  restore: (boardId: string, id: string) =>
    call<{ restored: { removed: number; replaced: number; added: number } }>("POST", `/api/boards/${enc(boardId)}/snapshots/${enc(id)}/restore`),
};

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
