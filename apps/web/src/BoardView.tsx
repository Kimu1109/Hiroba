/**
 * One open board: canvas + toolbar + inspector + top bar.
 * The board's role comes from the server (api.board); the server enforces it
 * again on every write (BoardGuard), the UI only avoids offering what would be refused.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ALL_COLORS, embedFrameUrl, isHttpUrl, type JumpTarget, type WidgetData } from "@hiroba/shared";
import { BoardCanvas, type CanvasApi, type Tool } from "./Canvas.tsx";
import { BackgroundControls, useSnap } from "./components/BackgroundControls.tsx";
import { Camera } from "./camera.ts";
import { openSession, syncUrl, type Session, type SyncStatus } from "./sync.ts";
import { seedBench } from "./bench.ts";
import { runScenario } from "./scenarios.ts";
import { api, errorMessage, moderationApi, notesApi, publishApi, repliesApi, type Board, type PluginInfo, type Guest, type User } from "./api.ts";
import { useAuth } from "./auth.tsx";
import { linkProps } from "./router.ts";
import { ShareDialog } from "./components/ShareDialog.tsx";
import { UserMenu } from "./components/UserMenu.tsx";
import { RichTools } from "./components/RichTools.tsx";
import { preloadRichEditor, useActiveEditor } from "./richtext.tsx";
import { HistoryDialog } from "./components/HistoryDialog.tsx";
import { ModerationDialog } from "./components/ModerationDialog.tsx";
import { Minimap } from "./components/Minimap.tsx";
import { Toc, tocFrames } from "./components/Toc.tsx";
import { Presenter } from "./components/Presenter.tsx";
import { presentChannel, type PresentMessage } from "./present-channel.ts";
import { anchorOf, canReplyTo, ImageLightbox, RepliesLayer, RepliesPanel, useReplies, useReplyFolds, type Compose, type ReplyAbilities } from "./components/Replies.tsx";
import { ReplyViewContext, type ReplyViewState } from "./reply-view.tsx";
import { usePlugins } from "./components/PluginWidget.tsx";
import { Reflow } from "./components/Reflow.tsx";
import { TogetherContext, TogetherStore } from "./together.tsx";
import { DotVoteBar, DotVoteDialog, StickiesToChecklist, TimerEditor, TodoEditor, VoteEditor } from "./components/TogetherEditors.tsx";
import { ICON, Ico, TOOL_ICONS, type IconType } from "./icons.tsx";
import {
  IconCircleDot,
  IconFoldDown,
  IconFoldUp,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconArrowNarrowRight,
  IconArrowsHorizontal,
  IconArticle,
  IconDots,
  IconEdit,
  IconEye,
  IconHistory,
  IconLayoutBoard,
  IconLayoutCards,
  IconLayoutGrid,
  IconLink,
  IconLine,
  IconListNumbers,
  IconLock,
  IconLockOpen,
  IconLogin,
  IconMap,
  IconMinus,
  IconPlayerPlay,
  IconPresentation,
  IconMessageDots,
  IconWorldUpload,
  IconPlus,
  IconShare,
  IconStackBack,
  IconStackFront,
  IconTrash,
  IconUser,
  IconShieldCheck,
  IconFlag,
  IconZoomScan,
} from "@tabler/icons-react";
import { BoardContext, type BoardContextValue } from "./board-context.tsx";
import { appPath, appUrl } from "./base.ts";
import { useBoardLinks } from "./board-links.ts";
import { BoardLinkDialog } from "./components/BoardLinkDialog.tsx";
import { StyleEditor } from "./components/StyleEditor.tsx";
import { ShapeEditor } from "./components/ShapeEditor.tsx";
import { ConnectorEditor } from "./components/ConnectorEditor.tsx";
import { Brand, SiteBar } from "./components/Brand.tsx";

const q = new URLSearchParams(location.search);
const LOD_ZOOM = Number(q.get("lodz") ?? 0.45);
const SHOW_HUD = q.has("hud"); // performance overlay (always on in /bench)

interface ToolDef {
  t: Tool | "image";
  label: string;
  key: string;
  icon: IconType;
  /** shown directly in the phone toolbar; the rest go under "その他" */
  phone?: boolean;
}

const TOOLS: ToolDef[] = [
  { t: "select", label: "選択", key: "V", icon: TOOL_ICONS.select, phone: true },
  { t: "hand", label: "手のひら", key: "H", icon: TOOL_ICONS.hand },
  { t: "sticky", label: "付箋", key: "N", icon: TOOL_ICONS.sticky, phone: true },
  { t: "text", label: "テキスト", key: "T", icon: TOOL_ICONS.text, phone: true },
  { t: "shape", label: "図形", key: "R", icon: TOOL_ICONS.shape },
  { t: "pen", label: "ペン", key: "P", icon: TOOL_ICONS.pen, phone: true },
  { t: "image", label: "画像", key: "I", icon: TOOL_ICONS.image, phone: true },
  { t: "button", label: "ボタン", key: "B", icon: TOOL_ICONS.button },
  { t: "frame", label: "フレーム", key: "F", icon: TOOL_ICONS.frame },
  { t: "connector", label: "矢印", key: "L", icon: TOOL_ICONS.connector },
  { t: "chat", label: "チャット", key: "M", icon: TOOL_ICONS.chat },
  { t: "calendar", label: "カレンダー", key: "C", icon: TOOL_ICONS.calendar },
  { t: "embed", label: "埋め込み", key: "E", icon: TOOL_ICONS.embed },
  { t: "todo", label: "チェックリスト", key: "K", icon: TOOL_ICONS.todo },
  { t: "vote", label: "投票", key: "O", icon: TOOL_ICONS.vote },
  { t: "timer", label: "タイマー", key: "W", icon: TOOL_ICONS.timer },
];

const COLORS = ["#e11d48", "#d97706", "#059669", "#0284c7", "#7c3aed", "#db2777", "#0d9488", "#4f46e5"];

export interface BoardViewProps {
  board: Board;
  user: User | null;
  /** Local-only board with generated content (performance bench). */
  bench?: number;
  onBoardChange(b: Board): void;
  /** The server closed or refused the board; the page re-checks access. */
  onAccessLost(reason: string): void;
  /** Visitor view of a public page (/s/<slug> or the top page): no editing chrome (guests may still edit public-edit boards). */
  publicMode?: boolean;
  /** Anonymous guest identity on a public-edit board. */
  guest?: Guest | null;
  onGuestChange?(g: Guest): void;
}

export function BoardView({ board, user, bench, onBoardChange, onAccessLost, publicMode, guest, onGuestChange }: BoardViewProps) {
  const { config } = useAuth();
  // the id written into createdBy / updatedBy: the server checks it is ours
  const userId = user?.id ?? guest?.id ?? "anonymous";
  const [sessionKey, setSessionKey] = useState(0);
  const [status, setStatus] = useState<SyncStatus>("connecting");
  const statusRef = useRef(status);
  statusRef.current = status;
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => {
    // messages from parts outside this component (a board link that did not open)
    const on = (e: Event) => setToast((e as CustomEvent<{ text: string; error?: boolean }>).detail);
    window.addEventListener("hiroba:toast", on);
    return () => window.removeEventListener("hiroba:toast", on);
  }, []);
  const lostRef = useRef(onAccessLost);
  lostRef.current = onAccessLost;

  const session = useMemo<Session>(
    () =>
      openSession({
        board: board.id,
        userId,
        serverUrl: bench ? null : syncUrl(),
        published: board.publishedView ? () => publishApi.state(board.id) : undefined,
        seed: bench ? (doc) => seedBench(doc, bench, userId) : undefined,
        onStatus: setStatus,
        onRejected: (reason) => {
          setToast({ text: `サーバーが変更を拒否しました: ${reason}。サーバーの状態から読み直します。`, error: true });
          setTimeout(() => setSessionKey((k) => k + 1), 50);
        },
        onClosed: (reason) => lostRef.current(reason),
        onAuthFailed: (reason) => lostRef.current(reason),
        // members see the members-only replies (D78)
        members: !bench && !!board.member && !publicMode && !board.publishedView,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionKey, board.id, userId, bench, board.publishedView, board.member, publicMode],
  );
  useEffect(() => () => session.destroy(), [session]);

  useEffect(() => {
    const name = user?.displayName ?? guest?.displayName ?? "ゲスト";
    const color = COLORS[[...userId].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % COLORS.length];
    session.provider?.awareness?.setLocalStateField("user", { name, color });
  }, [session, user, userId, guest]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.error ? 6000 : 3000);
    return () => clearTimeout(t);
  }, [toast]);

  // back from Google's consent screen (calendar-links.ts): say how it went
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const r = q.get("calendar");
    if (!r) return;
    const msg: Record<string, string> = {
      linked: "Google カレンダーをつなぎました。予定を読み込んでいます…",
      cancelled: "Google カレンダーの接続をやめました",
      forbidden: "このボードを編集する権限がないため、つなげませんでした",
      wrong_user: "接続を始めた人と違うアカウントでログインしています",
      failed: "Google カレンダーをつなげませんでした。もう一度試してください",
    };
    setToast({ text: msg[r] ?? msg.failed!, error: r !== "linked" });
    q.delete("calendar");
    history.replaceState(history.state, "", `${location.pathname}${q.size ? `?${q}` : ""}`);
  }, []);

  const store = session.store;
  const storeVersion = useSyncExternalStore(
    useCallback((cb) => store.subscribe(cb), [store]),
    () => store.version,
  );
  const camera = useMemo(() => new Camera(), []);
  const apiRef = useRef<CanvasApi | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const isMemberEditor = board.role === "owner" || board.role === "editor";
  const [snap, setSnap] = useSnap();
  const isGuest = board.role === "guest";
  const policy = board.guestPolicy;
  // guests edit public-edit boards when the owner allows it, once they have an identity
  const canEdit = isGuest ? policy.canEdit && !!(user || guest) : isMemberEditor && !publicMode;
  const canAddImages = !isGuest || policy.canUploadImage;
  /** widgets this person may change (guests: their own, unless the owner lets them edit others'); the server checks it too */
  const mayChange = (w: WidgetData) => canEdit && !w.locked && (!isGuest || policy.canEditOthers || w.createdBy === userId);
  const tools = TOOLS.filter((x) => x.t !== "image" || canAddImages);
  // public pages on phones open as a vertical article of frames (D17), unless the visitor came to write
  const [reflow, setReflow] = useState(() => !!publicMode && window.innerWidth < 768 && !canEdit);
  const [viewMode, setViewMode] = useState(!canEdit);
  const [pickTarget, setPickTarget] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [moderationOpen, setModerationOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  // presentation mode: index of the slide on screen, or null
  const [present, setPresent] = useState<number | null>(null);
  // replies (M11): the side list, the writing place, picking a spot for a note
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [placing, setPlacing] = useState(false);
  const [minimapOpen, setMinimapOpen] = useState(() => window.innerWidth >= 768);
  const [stats, setStats] = useState({ rendered: 0, mode: "dom" as "dom" | "canvas" });
  const statsRef = useRef(stats);
  statsRef.current = stats;
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!canEdit) setViewMode(true);
  }, [canEdit]);

  // Fetch the rich-text editor in the background for people who can edit, so
  // the first keystrokes in a new text widget are not lost while it loads.
  useEffect(() => {
    if (!canEdit) return;
    // (Safari has no requestIdleCallback; a short timeout does the same job)
    const id = setTimeout(() => void preloadRichEditor(), 300);
    return () => clearTimeout(id);
  }, [canEdit]);

  // drop selected ids that no longer exist
  useEffect(() => {
    const live = [...selection].filter((id) => store.widgets.has(id));
    if (live.length !== selection.size) setSelection(new Set(live));
  }, [storeVersion, selection, store]);

  // bench hook for Playwright
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__hiroba = {
      ready: () => store.widgets.size,
      run: (name: string, ms?: number) => runScenario(camera, store, name, ms, () => statsRef.current),
      stats: () => statsRef.current,
      widgets: () => [...store.widgets.values()].map((w) => ({ id: w.id, type: w.type, x: w.x, y: w.y, w: w.w, h: w.h })),
    };
  }, [camera, store]);

  useEffect(() => {
    document.title = `${board.title} - Hiroba`;
  }, [board.title]);

  // ---- images ----
  const insertImages = useCallback(
    async (files: File[], at: { x: number; y: number }) => {
      if (!canEdit || bench) return;
      const max = (config?.maxUploadMb ?? 20) * 1024 * 1024;
      let offset = 0;
      for (const file of files) {
        if (file.size > max) {
          setToast({ text: `${file.name}: ${config?.maxUploadMb}MB を超える画像はアップロードできません`, error: true });
          continue;
        }
        setToast({ text: `${file.name} をアップロード中…` });
        try {
          const { asset } = await api.upload(board.id, file);
          // about 360 screen pixels on the long side at the current zoom
          const long = Math.min(360 / camera.zoom, Math.max(asset.width, asset.height));
          const k = long / Math.max(asset.width, asset.height);
          const w = Math.max(20, Math.round(asset.width * k));
          const h = Math.max(20, Math.round(asset.height * k));
          const id = store.create({
            type: "image",
            x: Math.round(at.x - w / 2 + offset),
            y: Math.round(at.y - h / 2 + offset),
            w,
            h,
            props: { src: asset.src, alt: file.name.replace(/\.[^.]+$/, "").slice(0, 200) },
          });
          setSelection(new Set([id]));
          offset += 24 / camera.zoom;
          setToast(null);
        } catch (e) {
          setToast({ text: `${file.name}: ${errorMessage(e)}`, error: true });
        }
      }
    },
    [board.id, bench, camera, canEdit, config?.maxUploadMb, store],
  );

  const pickTool = (t: Tool | "image") => {
    setMoreOpen(false);
    if (t === "image") fileRef.current?.click();
    else setTool(t);
  };
  // "I" opens the image picker like the other tool shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if (e.key.toLowerCase() === "i" && !e.ctrlKey && !e.metaKey && !e.altKey && canEdit && !viewMode) fileRef.current?.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, viewMode]);

  const selected = [...selection].map((id) => store.widgets.get(id)).filter(Boolean) as WidgetData[];
  const one = selected.length === 1 ? selected[0] : undefined;
  const richEditor = useActiveEditor();
  // who takes part (chat, votes, reactions, replies; D79): members other than viewers;
  // logged-in visitors when the board treats them as participants; else the guest policy
  const rp = board.replyPolicy ?? { enabled: true, hideInPublic: false, visitorsAsParticipants: false };
  function takesPart(what: "chat" | "vote" | "react" | "reply"): boolean {
    if (bench) return false;
    if (what === "reply" && !rp.enabled) return false;
    if (board.member) return board.role !== "viewer";
    if (user && rp.visitorsAsParticipants) return true;
    if (!user && !guest) return false;
    return { chat: policy.canChat, vote: policy.canVote, react: policy.canReact, reply: policy.canReply ?? false }[what];
  }
  const canChat = takesPart("chat");
  const boardCtx = useMemo<BoardContextValue>(
    () => ({ boardId: board.id, role: board.role, user, guest: guest ?? null, guestPolicy: board.guestPolicy, canEdit, canChat, canVote: takesPart("vote"), online: !bench, onEvent: session.onEvent }),
    [board.id, board.role, user, guest, board.guestPolicy, canEdit, canChat, bench, session, board.member, rp.visitorsAsParticipants], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // ---- M9: reactions and dot votes (D66・D67) ----
  const canReact = takesPart("react");
  const canVote = takesPart("vote");
  const together = useMemo(() => new TogetherStore(board.id, canReact, canVote, !bench), [board.id, canReact, canVote, bench, session]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void together.load();
    return session.onEvent((e) => together.onEvent(e));
  }, [together, session]);
  const reactionsOn = store.meta.reactions && !bench;
  const togetherCtx = useMemo(() => ({ store: together, reactionsOn, frames: (id: string) => store.widgets.get(id) }), [together, reactionsOn, store]);
  const [dotDialog, setDotDialog] = useState(false);

  // ---- draft mode (D11): edits since the last "公開する" ----
  const canPublish = !bench && board.publishMode === "draft" && !board.publishedView && isMemberEditor && !publicMode;
  const [unpublished, setUnpublished] = useState(!!board.unpublishedChanges);
  const [publishing, setPublishing] = useState(false);
  useEffect(() => {
    if (!canPublish) return;
    // any change once the board is loaded counts (ours or someone else's)
    const offEvents = session.onEvent((e) => e.type === "published" && setUnpublished(false));
    const offStore = store.subscribe(() => statusRef.current === "synced" && setUnpublished(true));
    return () => (offEvents(), offStore());
  }, [canPublish, session, store]);
  const publishNow = async () => {
    setPublishing(true);
    try {
      const r = await publishApi.publish(board.id);
      onBoardChange({ ...board, ...r.board });
      setUnpublished(false);
      setToast({ text: "公開しました" });
    } catch (e) {
      setToast({ text: errorMessage(e), error: true });
    } finally {
      setPublishing(false);
    }
  };

  // ---- plugins ----
  const plugins = usePlugins();
  const [pluginMenu, setPluginMenu] = useState(false);
  const addPlugin = (pl: PluginInfo) => {
    const c = camera.center();
    const id = store.create({
      type: "plugin",
      x: Math.round(c.x - pl.width / 2),
      y: Math.round(c.y - pl.height / 2),
      w: pl.width,
      h: pl.height,
      props: { pluginId: pl.id, data: {} },
    });
    setSelection(new Set([id]));
    setPluginMenu(false);
  };

  // ---- replies with sticky notes (M11, D74〜D79) ----
  const canReplyHere = takesPart("reply") && !board.publishedView;
  const replies = useReplies({ boardId: board.id, store, online: !bench, loggedIn: !!user, me: user?.id ?? guest?.id ?? null, onEvent: session.onEvent });
  const setFold = useReplyFolds(store, board.id);
  const ab = useMemo<ReplyAbilities>(
    () => ({
      boardId: board.id,
      canReply: canReplyHere,
      canAttach: !isGuest || policy.canUploadImage,
      isEditor: isMemberEditor && !publicMode,
      isMember: !!board.member && !publicMode && !board.publishedView,
      isAdmin: !!user?.isAdmin,
      loggedIn: !!user,
      me: user?.id ?? guest?.id ?? null,
      publicBoard: board.visibility !== "private" && board.visibility !== "team",
      assetsUrl: config?.assetsUrl ?? "",
    }),
    [board.id, canReplyHere, isGuest, policy.canUploadImage, isMemberEditor, publicMode, board.member, board.publishedView, user, guest, board.visibility, config?.assetsUrl],
  );
  // the owner's "hide replies in public" (D75): off the screens of people who are not members
  useEffect(() => store.setHideReplies(!!rp.hideInPublic && !board.member), [store, rp.hideInPublic, board.member]);
  const [flash, setFlash] = useState<string | null>(null);
  const [bigImage, setBigImage] = useState<string | null>(null);
  const replyView = useMemo<ReplyViewState>(
    () => ({ readAt: replies.readAt, me: ab.me, flash, assetsUrl: ab.assetsUrl, openImage: setBigImage }),
    [replies.readAt, ab.me, flash, ab.assetsUrl],
  );
  /** Show a reply: open its column, go there and make it glow. */
  const goToReply = useCallback(
    (id: string) => {
      if (!store.raw.has(id)) return false;
      if (store.layout.hidden.has(id)) setFold(anchorOf(store, id), "open");
      const w = store.widgets.get(id);
      if (w) camera.animateTo(camera.centeredOn(w.x + w.w / 2, w.y + w.h / 2, Math.max(camera.zoom, 0.8)));
      setFlash(id);
      setTimeout(() => setFlash((f) => (f === id ? null : f)), 2600);
      return true;
    },
    [store, camera, setFold],
  );
  // "#w=<widget>&r=<reply>" (from a notification): once the reply is there (members' replies come a little later)
  const replyLink = useRef(new URLSearchParams(location.hash.slice(1)).get("r"));
  useEffect(() => {
    const id = replyLink.current;
    if (id && goToReply(id)) replyLink.current = null;
  }, [storeVersion, goToReply]);
  useEffect(() => {
    const onNav = () => {
      const id = new URLSearchParams(location.hash.slice(1)).get("r");
      if (id && !goToReply(id)) replyLink.current = id;
    };
    window.addEventListener("hiroba:navigate", onNav);
    window.addEventListener("popstate", onNav);
    return () => (window.removeEventListener("hiroba:navigate", onNav), window.removeEventListener("popstate", onNav));
  }, [goToReply]);
  useEffect(() => {
    if (repliesOpen) replies.markRead();
  }, [repliesOpen, replies]);
  useEffect(() => {
    if (!placing) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPlacing(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [placing]);
  // participants (who cannot select) get the buttons for the widget under the pointer
  const [hovered, setHovered] = useState<string | null>(null);
  useEffect(() => {
    if (bench || !rp.enabled) return;
    let t = 0;
    const onMove = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest(".reply-tools, .reply-badge")) return void clearTimeout(t);
      const id = el?.closest<HTMLElement>("[data-wid]")?.dataset.wid ?? null;
      clearTimeout(t);
      if (id) setHovered(id);
      else t = window.setTimeout(() => setHovered(null), 600);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerdown", onMove);
    return () => (clearTimeout(t), window.removeEventListener("pointermove", onMove), window.removeEventListener("pointerdown", onMove));
  }, [bench, rp.enabled]);
  const focusId = one?.id ?? (viewMode || !canEdit ? hovered : null);
  /** "R": reply to the selected (or pointed at) widget; otherwise R stays the shape tool. */
  const onReplyKey = () => {
    if (!canReplyHere || !focusId || !canReplyTo(store.widgets.get(focusId))) return false;
    setCompose({ kind: "new", to: focusId });
    return true;
  };
  /** Delete widgets: a reply that has replies goes through the server (it leaves "(削除された返信)", D74). */
  const removeWidgets = (ids: string[]) => {
    const hasKids = (id: string) => store.raw.get(id)?.type === "reply" && [...store.replyIds].some((c) => store.raw.get(c)?.reply?.to === id);
    const viaServer = ids.filter(hasKids);
    store.remove(ids.filter((id) => !viaServer.includes(id)));
    for (const id of viaServer) void repliesApi.remove(board.id, id).catch((e) => setToast({ text: errorMessage(e), error: true }));
  };

  // ---- presentation mode ----
  const slides = useMemo(() => tocFrames(store), [store, storeVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const startPresentation = useCallback(
    (i = 0) => {
      setSelection(new Set());
      setTocOpen(false);
      setMoreOpen(false);
      setPresent(i);
      // full screen if the browser allows it (it needs this click); fine without
      document.documentElement.requestFullscreen?.().catch(() => {});
    },
    [],
  );
  const endPresentation = useCallback(() => {
    setPresent(null);
    camera.hashOverride = null;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }, [camera]);
  useEffect(() => {
    if (present === null) return;
    camera.hashOverride = `#slide=${present + 1}`;
    history.replaceState(null, "", camera.hashOverride);
  }, [camera, present]);
  // ---- presenter window (BroadcastChannel) and "watch together" (awareness) ----
  const isMember = !!board.member && !publicMode && !board.publishedView && !!user;
  const [following, setFollowing] = useState<number | null>(null); // awareness client id of the presenter we follow
  const aw = session.provider?.awareness ?? null;
  const presentRef = useRef(present);
  presentRef.current = present;
  const slidesRef = useRef(slides);
  slidesRef.current = slides;
  // tell the presenter window, and everyone on the board, where we are (not while following someone)
  useEffect(() => {
    if (bench || following !== null) return;
    const ch = presentChannel(board.id);
    const state = () =>
      presentRef.current === null
        ? ({ type: "ended" } as const)
        : ({ type: "state", index: presentRef.current, slides: slidesRef.current.map((f) => ({ id: f.id, title: String(f.props.title ?? "") })) } as const);
    ch.postMessage(state());
    aw?.setLocalStateField("presenting", present === null ? null : { frameId: slides[present]?.id ?? null, index: present });
    const onMsg = (e: MessageEvent<PresentMessage>) => {
      const m = e.data;
      if (m.type === "hello") ch.postMessage(state());
      else if (m.type === "go" && presentRef.current !== null) setPresent(Math.max(0, Math.min(slidesRef.current.length - 1, m.index)));
      else if (m.type === "exit") endPresentation();
    };
    ch.addEventListener("message", onMsg);
    return () => {
      ch.removeEventListener("message", onMsg);
      ch.close();
    };
  }, [board.id, bench, present, slides, following, aw, endPresentation]);
  useEffect(() => () => aw?.setLocalStateField("presenting", null), [aw]);
  // who else is presenting right now
  const [presenters, setPresenters] = useState<{ client: number; name: string; frameId: string | null }[]>([]);
  useEffect(() => {
    if (!aw) return;
    const read = () => {
      const out: { client: number; name: string; frameId: string | null }[] = [];
      aw.getStates().forEach((st, client) => {
        const p = st.presenting as { frameId: string | null } | null | undefined;
        if (client !== aw.clientID && p) out.push({ client, name: String((st.user as { name?: string } | undefined)?.name ?? "誰か"), frameId: p.frameId });
      });
      setPresenters(out);
    };
    read();
    aw.on("change", read);
    return () => aw.off("change", read);
  }, [aw]);
  // following: our slide is the presenter's slide; when they stop, so do we
  const followed = following === null ? null : presenters.find((p) => p.client === following);
  useEffect(() => {
    if (following === null) return;
    if (!followed) {
      setFollowing(null);
      endPresentation();
      return;
    }
    const i = slides.findIndex((f) => f.id === followed.frameId);
    if (i >= 0) setPresent(i);
  }, [following, followed?.frameId, followed === undefined, slides]); // eslint-disable-line react-hooks/exhaustive-deps
  const leaveFollow = useCallback(() => {
    setFollowing(null);
    endPresentation();
  }, [endPresentation]);
  const openPresenterWindow = () => window.open(appUrl(`/b/${board.id}/presenter`), `hiroba-presenter-${board.id}`, "width=980,height=640");

  // a "#slide=N" link opens straight into the presentation, once the frames are there
  const slideLink = useRef(/^#slide=(\d+)$/.exec(location.hash)?.[1]);
  useEffect(() => {
    if (!slideLink.current || !slides.length) return;
    setPresent(Math.min(slides.length, Math.max(1, Number(slideLink.current))) - 1);
    slideLink.current = undefined;
  }, [slides.length]);

  const onPickTarget = (id: string) => {
    if (one?.type === "button") store.update(one.id, { props: { ...one.props, action: { kind: "jumpToWidget", widgetId: id } } });
    setPickTarget(false);
  };

  return (
    <BoardContext.Provider value={boardCtx}>
    <TogetherContext.Provider value={togetherCtx}>
    <ReplyViewContext.Provider value={replyView}>
    <div className={`app${present !== null ? " presenting" : ""}${repliesOpen ? " commenting" : ""}`}>
      {reflow && (
        <Reflow store={store} assetsUrl={config?.assetsUrl ?? ""} onOpenUrl={(url) => window.open(url, "_blank", "noopener,noreferrer")} />
      )}
      <BoardCanvas
        key={sessionKey}
        store={store}
        camera={camera}
        canEdit={canEdit}
        viewMode={viewMode || present !== null}
        tool={tool}
        setTool={setTool}
        selection={selection}
        setSelection={setSelection}
        pickTarget={pickTarget}
        onPickTarget={onPickTarget}
        awareness={session.provider?.awareness ?? null}
        lodZoom={LOD_ZOOM}
        apiRef={apiRef}
        onStats={setStats}
        loaded={status !== "connecting"}
        assetsUrl={config?.assetsUrl ?? ""}
        onFiles={canEdit && !viewMode && canAddImages ? insertImages : undefined}
        boardId={board.id}
        snap={snap && canEdit && !viewMode}
        onRemove={removeWidgets}
        onReplyKey={onReplyKey}
      />
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) void insertImages(files, camera.center());
        }}
      />

      <header className="topbar">
        <a className="brand" {...linkProps(publicMode ? "/" : user ? "/boards" : "/")} title={publicMode ? "トップ" : "ボード一覧"}>
          <Brand />
        </a>
        <BoardTitle board={board} editable={canEdit && !bench} onChange={onBoardChange} />
        {!publicMode && <span className={`status status-${status}`}>{statusLabel(status)}</span>}
        <span className="spacer" />
        {publicMode && (
          <button
            className={reflow ? "on" : ""}
            onClick={() => setReflow((r) => !r)}
            aria-label={reflow ? "キャンバスで見る" : "記事で読む"}
            title="フレームを縦に並べて読む / キャンバスで見る"
          >
            <Ico icon={reflow ? IconLayoutBoard : IconArticle} />
            <span className="long">{reflow ? "キャンバスで見る" : "記事で読む"}</span>
          </button>
        )}
        {publicMode && isMemberEditor && (
          <a className="button" {...linkProps(`/b/${board.id}`)}>
            <Ico icon={IconEdit} />
            編集する
          </a>
        )}
        {publicMode && user && !isMemberEditor && (
          <a className="button" {...linkProps("/boards")}>
            <Ico icon={IconLayoutGrid} />
            ボード一覧
          </a>
        )}
        {guest && !user && (
          <button
            className="guest-chip"
            title={policy.canSetDisplayName ? "表示名を変える" : "このボードでは表示名を変えられません"}
            disabled={!policy.canSetDisplayName}
            onClick={async () => {
              const name = prompt("ほかの人に表示される名前", guest.displayName);
              if (!name || name === guest.displayName) return;
              try {
                onGuestChange?.((await api.renameGuest(name)).guest);
              } catch (e) {
                setToast({ text: errorMessage(e), error: true });
              }
            }}
          >
            <Ico icon={IconUser} />
            <span className="guest-name">
              <span className="long">ゲスト: </span>
              {guest.displayName}
            </span>
          </button>
        )}
        {canEdit && (
          <button
            className={`mode ${viewMode ? "on" : ""}`}
            onClick={() => setViewMode((v) => !v)}
            aria-label={viewMode ? "閲覧モード" : "編集モード"}
            title="閲覧モードではボタンをクリックで実行できます"
          >
            <Ico icon={viewMode ? IconEye : IconEdit} />
            <span className="long">
              {viewMode ? "閲覧" : "編集"}
              モード
            </span>
          </button>
        )}
        {canPublish && (
          <button className={`publish-btn${unpublished ? " primary" : ""}`} onClick={publishNow} disabled={publishing} title={unpublished ? "公開ページに反映していない変更があります" : "公開ページは最新です"}>
            <Ico icon={IconWorldUpload} />
            {publishing ? "公開中…" : unpublished ? "公開する" : "公開済み"}
          </button>
        )}
        {!bench && !reflow && (
          <button
            className={`history-btn comments-btn${repliesOpen ? " on" : ""}`}
            onClick={() => (setRepliesOpen((o) => !o), setPlacing(false))}
            title="返信の一覧"
            aria-label={replies.unread ? `返信 (新しい返信 ${replies.unread})` : "返信"}
          >
            <Ico icon={IconMessageDots} />
            <span className="long">返信</span>
            {replies.unread > 0 && <span className="unread">{replies.unread}</span>}
          </button>
        )}
        {!bench && !publicMode && user && isMemberEditor && !reflow && (
          <button
            className="history-btn"
            onClick={() => (together.dot.session?.active ? setToast({ text: "ドット投票はすでに始まっています" }) : setDotDialog(true))}
            title="ドット投票 (持ち点を付箋などに配って選ぶ)"
            aria-label="ドット投票"
          >
            <Ico icon={IconCircleDot} />
            <span className="long">ドット投票</span>
          </button>
        )}
        {slides.length > 0 && !reflow && (
          <button className="history-btn" onClick={() => startPresentation(0)} title="プレゼン (フレームを順に全画面で表示)" aria-label="プレゼン">
            <Ico icon={IconPresentation} />
            <span className="long">プレゼン</span>
          </button>
        )}
        {!bench && !publicMode && user && canEdit && (
          <button className="history-btn" onClick={() => setHistoryOpen(true)} title="履歴">
            <Ico icon={IconHistory} />
            <span className="long">履歴</span>
          </button>
        )}
        {!bench && !publicMode && user && (board.role === "owner" || user.isAdmin) && (
          <button className="history-btn" onClick={() => setModerationOpen(true)} title="ボードの管理 (書き込み・通報・締め出し)" aria-label="管理">
            <Ico icon={IconShieldCheck} />
            <span className="long">管理</span>
          </button>
        )}
        {!bench && !publicMode && user && (
          <button className="share" onClick={() => setShareOpen(true)}>
            <Ico icon={IconShare} />
            共有
          </button>
        )}
        {!bench && !user && (
          <a className="button" aria-label="ログイン" {...linkProps(`/login?next=${encodeURIComponent(appPath())}`)}>
            <Ico icon={IconLogin} />
            <span className="long">ログイン</span>
          </a>
        )}
        {user && <UserMenu />}
      </header>
      {/* the site's header and footer on public pages (D62) */}
      {publicMode && present === null && <SiteBar which="header" />}
      {publicMode && present === null && <SiteBar which="footer" />}

      {canEdit && !viewMode && !reflow && (
        <nav className="toolbar" aria-label="ツール">
          {tools.map((x) => (
            <button
              key={x.t}
              className={`${tool === x.t ? "on" : ""}${x.phone ? "" : " desktop-only"}`}
              onClick={() => pickTool(x.t)}
              title={`${x.label} (${x.key})`}
            >
              <Ico icon={x.icon} size={ICON.tool} className="icon" />
              <span className="label">{x.label}</span>
            </button>
          ))}
          {plugins && plugins.length > 0 && (
            <span className="plugin-tool">
              <button className={pluginMenu ? "on" : ""} onClick={() => setPluginMenu((o) => !o)} title="プラグイン" aria-expanded={pluginMenu}>
                <Ico icon={TOOL_ICONS.plugin} size={ICON.tool} className="icon" />
                <span className="label">プラグイン</span>
              </button>
              {pluginMenu && (
                <div className="plugin-menu" role="menu" aria-label="プラグイン">
                  {plugins.map((pl) => (
                    <button key={pl.id} role="menuitem" onClick={() => addPlugin(pl)}>
                      <strong>{pl.name}</strong>
                      <span className="small muted">{pl.description}</span>
                    </button>
                  ))}
                </div>
              )}
            </span>
          )}
          <button className={`phone-only${moreOpen ? " on" : ""}`} onClick={() => setMoreOpen((o) => !o)} aria-expanded={moreOpen}>
            <Ico icon={IconDots} size={ICON.tool} className="icon" />
            <span className="label">その他</span>
          </button>
          <span className="sep desktop-only" />
          <button className="desktop-only" onClick={() => store.undo.undo()} title="元に戻す (Ctrl+Z)" aria-label="元に戻す">
            <Ico icon={IconArrowBackUp} size={ICON.tool} className="icon" />
          </button>
          <button className="desktop-only" onClick={() => store.undo.redo()} title="やり直す (Ctrl+Shift+Z)" aria-label="やり直す">
            <Ico icon={IconArrowForwardUp} size={ICON.tool} className="icon" />
          </button>
        </nav>
      )}
      {isGuest && canEdit && !viewMode && policy.editableFrameIds.length > 0 && (
        <div className="guest-hint" role="note">
          <span>
            書き込めるのは「{policy.editableFrameIds.map((id) => (store.widgets.get(id)?.props.title as string) || "指定の枠").join("」「")}」の中だけです
          </span>
          <button onClick={() => apiRef.current?.runAction({ kind: "jumpToWidget", widgetId: policy.editableFrameIds[0]! })}>そこへ移動</button>
        </div>
      )}
      {moreOpen && canEdit && !viewMode && (
        <div className="more-sheet" role="menu">
          {tools.filter((x) => !x.phone).map((x) => (
            <button key={x.t} className={tool === x.t ? "on" : ""} onClick={() => pickTool(x.t)} role="menuitem">
              <Ico icon={x.icon} className="icon" /> {x.label}
            </button>
          ))}
          <button onClick={() => (store.undo.undo(), setMoreOpen(false))} role="menuitem">
            <Ico icon={IconArrowBackUp} className="icon" /> 元に戻す
          </button>
          <button onClick={() => (store.undo.redo(), setMoreOpen(false))} role="menuitem">
            <Ico icon={IconArrowForwardUp} className="icon" /> やり直す
          </button>
        </div>
      )}

      {!bench && (
        <RepliesLayer
          store={store}
          camera={camera}
          ab={ab}
          focus={focusId}
          compose={compose}
          setCompose={setCompose}
          placing={placing}
          setPlacing={setPlacing}
          setFold={setFold}
          watches={replies.watches}
          setWatch={replies.setWatch}
          readAt={replies.readAt}
          onToast={(text, error) => setToast({ text, error })}
          hidden={present !== null || reflow}
        />
      )}
      {repliesOpen && present === null && !reflow && (
        <RepliesPanel
          store={store}
          ab={ab}
          readAt={replies.readAt}
          onGo={(id) => goToReply(id)}
          onAddNote={() => (setPlacing(true), setCompose(null))}
          onClose={() => (setRepliesOpen(false), setPlacing(false))}
        />
      )}
      {bigImage && <ImageLightbox src={bigImage} onClose={() => setBigImage(null)} />}
      {present !== null && (
        <Presenter
          slides={slides}
          index={present}
          camera={camera}
          onIndex={following === null ? setPresent : () => {}}
          onExit={following === null ? endPresentation : leaveFollow}
          following={followed?.name ?? null}
          onPresenterWindow={following === null && isMember && user ? openPresenterWindow : undefined}
        />
      )}
      {present === null && presenters.length > 0 && !reflow && (
        <div className="present-invite" role="status">
          <Ico icon={IconPresentation} />
          <span>{presenters[0]!.name} さんが発表しています</span>
          <button
            className="primary"
            onClick={() => {
              setFollowing(presenters[0]!.client);
              setSelection(new Set());
              const i = slides.findIndex((f) => f.id === presenters[0]!.frameId);
              setPresent(Math.max(0, i));
            }}
          >
            一緒に見る
          </button>
        </div>
      )}
      {!bench && present === null && !reflow && (
        <DotVoteBar
          boardId={board.id}
          store={store}
          canManage={!!user && isMemberEditor}
          onJump={(id) => {
            setSelection(new Set([id]));
            apiRef.current?.runAction({ kind: "jumpToWidget", widgetId: id });
          }}
        />
      )}
      {dotDialog && <DotVoteDialog boardId={board.id} frames={[...store.widgets.values()].filter((w) => w.type === "frame")} onClose={() => setDotDialog(false)} />}
      {minimapOpen && <Minimap store={store} camera={camera} />}
      {tocOpen && (
        <Toc
          boardId={bench ? undefined : board.id}
          store={store}
          canReorder={isMemberEditor && !publicMode && !bench}
          newReplies={replies.unread}
          onReplies={() => setRepliesOpen(true)}
          onPresent={(i) => startPresentation(i)}
          onJump={(id) => {
            apiRef.current?.runAction({ kind: "jumpToWidget", widgetId: id });
            if (window.innerWidth < 768) setTocOpen(false);
          }}
          onClose={() => setTocOpen(false)}
        />
      )}
      <div className="zoombar">
        <button className={tocOpen ? "on" : ""} onClick={() => setTocOpen((o) => !o)} aria-label="目次" title="目次 (フレームの一覧)">
          <Ico icon={IconListNumbers} />
        </button>
        <button className={minimapOpen ? "on" : ""} onClick={() => setMinimapOpen((o) => !o)} aria-label="ミニマップ" title="ミニマップ">
          <Ico icon={IconMap} />
        </button>
        {store.replyIds.size > 0 && (
          <button
            onClick={() => {
              store.foldAll(store.foldAllState === "closed" ? "open" : "closed");
              try {
                localStorage.removeItem(`hiroba:reply-folds:${board.id}`);
              } catch {
                /* ignore */
              }
            }}
            aria-label={store.foldAllState === "closed" ? "返信をすべて広げる" : "返信をすべてたたむ"}
            title={store.foldAllState === "closed" ? "返信をすべて広げる" : "返信をすべてたたむ"}
          >
            <Ico icon={store.foldAllState === "closed" ? IconFoldDown : IconFoldUp} />
          </button>
        )}
        {canEdit && !viewMode && (
          <>
            <span className="zoombar-sep" />
            <BackgroundControls store={store} canChange={isMemberEditor && !publicMode} snap={snap} setSnap={setSnap} />
          </>
        )}
        <span className="zoombar-sep" />
        <button onClick={() => camera.zoomAt(camera.viewW / 2, camera.viewH / 2, 0.8)} aria-label="縮小" title="縮小 (-)">
          <Ico icon={IconMinus} />
        </button>
        <button onClick={() => apiRef.current?.fitAll()} aria-label="全体表示" title="全体表示 (1)">
          <Ico icon={IconZoomScan} />
        </button>
        <button onClick={() => camera.zoomAt(camera.viewW / 2, camera.viewH / 2, 1.25)} aria-label="拡大" title="拡大 (+)">
          <Ico icon={IconPlus} />
        </button>
      </div>

      {selected.length > 0 && canEdit && !viewMode && (
        <aside className="inspector" onKeyDown={(e) => e.key === "Escape" && e.target instanceof HTMLInputElement && e.target.blur()}>
          <div className="row">
            <span className="muted">{selected.length === 1 ? typeLabel(one!.type) : `${selected.length} 個選択`}</span>
          </div>
          <StyleEditor store={store} selected={selected.filter((w) => mayChange(w) && w.type !== "reply")} />
          {selected.some((w) => w.type === "shape" && mayChange(w)) && <ShapeEditor store={store} shapes={selected.filter((w) => w.type === "shape" && mayChange(w))} />}
          {richEditor && one?.type === "text" && <RichTools editor={richEditor} boardId={bench ? undefined : board.id} />}
          {selected.some((w) => w.type === "connector" && mayChange(w)) && <ConnectorEditor store={store} lines={selected.filter((w) => w.type === "connector" && mayChange(w))} />}
          {(one?.type === "chat" || one?.type === "calendar") && (
            <label className="row">
              タイトル
              <input value={String(one.props.title ?? "")} maxLength={100} onChange={(e) => store.update(one.id, { props: { ...one.props, title: e.target.value } })} />
            </label>
          )}
          {one?.type === "embed" && <EmbedEditor w={one} store={store} embedHosts={config?.embedHosts ?? []} />}
          {one?.type === "todo" && mayChange(one) && <TodoEditor w={one} store={store} />}
          {one?.type === "vote" && mayChange(one) && <VoteEditor w={one} store={store} boardId={board.id} />}
          {one?.type === "timer" && mayChange(one) && <TimerEditor w={one} store={store} />}
          {selected.length > 0 && selected.every((w) => w.type === "sticky") && (
            <StickiesToChecklist stickies={selected} store={store} onDone={(id) => setSelection(new Set([id]))} />
          )}
          {one?.type === "frame" && (
            <>
              <label className="row">
                タイトル
                <input value={String(one.props.title ?? "")} onChange={(e) => store.update(one.id, { props: { ...one.props, title: e.target.value } })} />
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={one.props.showInToc !== false}
                  onChange={(e) => store.update(one.id, { props: { ...one.props, showInToc: e.target.checked } })}
                />
                目次に表示
              </label>
              {isMemberEditor && !publicMode && !bench && <SlideNotes boardId={board.id} frameId={one.id} onEvent={session.onEvent} />}
            </>
          )}
          {one?.type === "image" && (
            <label className="row">
              代替テキスト
              <input value={String(one.props.alt ?? "")} maxLength={500} onChange={(e) => store.update(one.id, { props: { ...one.props, alt: e.target.value } })} />
            </label>
          )}
          {one?.type === "button" && (
            <ButtonEditor boardId={board.id} w={one} store={store} camera={camera} picking={pickTarget} setPicking={setPickTarget} run={(a) => apiRef.current?.runAction(a)} />
          )}
          <div className="row">
            <button onClick={() => store.bringToFront(selected.map((w) => w.id))}>
              <Ico icon={IconStackFront} />
              前面へ
            </button>
            <button onClick={() => store.sendToBack(selected.map((w) => w.id))}>
              <Ico icon={IconStackBack} />
              背面へ
            </button>
            {!isGuest && (
            <button
              disabled={selected.every((w) => w.locked) && board.role !== "owner"}
              title={selected.every((w) => w.locked) && board.role !== "owner" ? "ロック解除はオーナーのみ" : undefined}
              onClick={() => {
                const lock = !selected.every((w) => w.locked);
                store.updateMany(selected.map((w) => [w.id, { locked: lock }]));
              }}
            >
              <Ico icon={selected.every((w) => w.locked) ? IconLockOpen : IconLock} />
              {selected.every((w) => w.locked) ? "ロック解除" : "ロック"}
            </button>
            )}
            {one && board.role !== "owner" && one.createdBy !== userId && !bench && (
              <button
                onClick={async () => {
                  const reason = prompt("通報の理由 (ボードのオーナーに届きます)");
                  if (!reason?.trim()) return;
                  try {
                    await moderationApi.report(board.id, { widgetId: one.id }, reason.trim());
                    setToast({ text: "通報しました。ありがとうございます" });
                  } catch (e) {
                    setToast({ text: errorMessage(e), error: true });
                  }
                }}
              >
                <Ico icon={IconFlag} />
                通報
              </button>
            )}
            <button
              className="danger"
              onClick={() => {
                removeWidgets(selected.filter((w) => !w.locked).map((w) => w.id));
                setSelection(new Set());
              }}
            >
              <Ico icon={IconTrash} />
              削除
            </button>
          </div>
        </aside>
      )}

      {(bench || SHOW_HUD) && <Hud stats={stats} total={store.widgets.size} camera={camera} />}

      {shareOpen && (
        <ShareDialog
          board={board}
          selectedFrameIds={selected.filter((w) => w.type === "frame").map((w) => w.id)}
          frameTitle={(id) => (store.widgets.get(id)?.props.title as string) || "無題のフレーム"}
          onClose={() => setShareOpen(false)}
          onBoardChange={onBoardChange}
        />
      )}
      {moderationOpen && (
        <ModerationDialog
          board={board}
          onClose={() => setModerationOpen(false)}
          onJump={(id) => {
            setModerationOpen(false);
            setSelection(new Set([id]));
            apiRef.current?.runAction({ kind: "jumpToWidget", widgetId: id });
          }}
          onDone={(text) => setToast({ text })}
          look={{
            defaultFont: store.meta.defaultFont,
            setDefaultFont: (f) => store.setMeta("defaultFont", f ?? null),
            images: [...new Set([...store.widgets.values()].filter((w) => w.type === "image" && /^\/assets\/[0-9a-f]{64}$/.test(String(w.props.src))).map((w) => String(w.props.src)))].slice(0, 24),
            ogImage: typeof store.doc.getMap("meta").get("ogImage") === "string" ? (store.doc.getMap("meta").get("ogImage") as string) : undefined,
            setOgImage: (src) => store.setMeta("ogImage", src ?? null),
            reactions: store.meta.reactions,
            setReactions: (on) => store.setMeta("reactions", on),
          }}
        />
      )}
      {historyOpen && <HistoryDialog board={board} onClose={() => setHistoryOpen(false)} onRestored={(text) => setToast({ text })} />}

      {toast && (
        <div className={`toast${toast.error ? " error" : ""}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
    </ReplyViewContext.Provider>
    </TogetherContext.Provider>
    </BoardContext.Provider>
  );
}

function BoardTitle({ board, editable, onChange }: { board: Board; editable: boolean; onChange(b: Board): void }) {
  const [value, setValue] = useState(board.title);
  useEffect(() => setValue(board.title), [board.title]);
  if (!editable) return <span className="board-title">{board.title}</span>;
  const save = async () => {
    const t = value.trim();
    if (!t || t === board.title) return setValue(board.title);
    try {
      onChange((await api.updateBoard(board.id, { title: t })).board);
    } catch {
      setValue(board.title);
    }
  };
  return (
    <input
      className="board-title-input"
      // size to the text: CJK characters are about 1em wide, others about 0.6em
      style={{ width: `calc(${[...value].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.6), 0) + 1}em + 14px)` }}
      value={value}
      maxLength={120}
      aria-label="ボード名"
      onChange={(e) => setValue(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setValue(board.title);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

function ButtonEditor({
  boardId,
  w,
  store,
  camera,
  picking,
  setPicking,
  run,
}: {
  boardId: string;
  w: WidgetData;
  store: Session["store"];
  camera: Camera;
  picking: boolean;
  setPicking(b: boolean): void;
  run(a: JumpTarget): void;
}) {
  const action = w.props.action as JumpTarget;
  const [linking, setLinking] = useState(false);
  const linked = useBoardLinks(action.kind === "openBoard" ? [action.boardId] : []).get(action.kind === "openBoard" ? action.boardId : "");
  const target =
    action.kind === "jumpToWidget"
      ? `${typeLabel(store.widgets.get(action.widgetId)?.type ?? "frame")}`
      : action.kind === "jumpToPoint"
        ? `座標 (${Math.round(action.x)}, ${Math.round(action.y)})`
        : action.kind === "openBoard"
          ? linked === undefined
            ? "ボード (確認中…)"
            : linked
              ? `ボード「${linked.title || "無題"}」${action.widgetId ? " のフレーム" : ""}`
              : "開けないボード (リンク切れ)"
          : action.url;
  return (
    <>
      <label className="row">
        ラベル
        <input value={String(w.props.label ?? "")} onChange={(e) => store.update(w.id, { props: { ...w.props, label: e.target.value } })} />
      </label>
      <div className="row muted">ジャンプ先: {target}</div>
      <div className="row">
        <button className={picking ? "on" : ""} onClick={() => setPicking(!picking)}>
          {picking ? "ウィジェットをクリック…" : "ジャンプ先を選ぶ"}
        </button>
        <button
          onClick={() => {
            const c = camera.center();
            store.update(w.id, { props: { ...w.props, action: { kind: "jumpToPoint", x: Math.round(c.x), y: Math.round(c.y), zoom: +camera.zoom.toFixed(3) } } });
          }}
        >
          今の表示位置
        </button>
        <button onClick={() => setLinking(true)}>
          <Ico icon={IconLink} />
          別のボード
        </button>
        <button onClick={() => run(action)} title="Ctrl+クリックでも実行">
          <Ico icon={IconPlayerPlay} />
          実行
        </button>
      </div>
      {linking && (
        <BoardLinkDialog
          selfId={boardId}
          current={action.kind === "openBoard" ? action : undefined}
          onClose={() => setLinking(false)}
          onPick={(a) => {
            store.update(w.id, { props: { ...w.props, action: a } });
            setLinking(false);
          }}
        />
      )}
    </>
  );
}

function Hud({ stats, total, camera }: { stats: { rendered: number; mode: string }; total: number; camera: Camera }) {
  const [fps, setFps] = useState(0);
  const [zoom, setZoom] = useState(camera.zoom);
  useEffect(() => {
    let frames = 0;
    let raf = 0;
    const loop = () => {
      frames++;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const iv = setInterval(() => {
      setFps(frames);
      frames = 0;
      setZoom(camera.zoom);
    }, 1000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(iv);
    };
  }, [camera]);
  return (
    <div className="hud" aria-hidden>
      {fps} fps · {Math.round(zoom * 100)}% · {stats.mode === "canvas" ? "canvas" : `DOM ${stats.rendered}`}/{total}
    </div>
  );
}

const statusLabel = (s: SyncStatus) => ({ local: "ローカル", connecting: "接続中…", synced: "保存済み", offline: "オフライン", published: "公開中の版" })[s];
export const typeLabel = (t: string) =>
  (({ sticky: "付箋", text: "テキスト", shape: "図形", image: "画像", button: "ボタン", frame: "フレーム", ink: "手描き", connector: "矢印", chat: "チャット", calendar: "カレンダー", embed: "埋め込み", todo: "チェックリスト", vote: "投票", timer: "タイマー", plugin: "プラグイン" }) as Record<string, string>)[t] ?? t;

/** Inspector for an embed widget: change the link, and card / player when the link can be framed. */
function EmbedEditor({ w, store, embedHosts }: { w: WidgetData; store: Session["store"]; embedHosts: string[] }) {
  const url = String(w.props.url ?? "");
  const [draft, setDraft] = useState(url);
  useEffect(() => setDraft(url), [url]);
  const framable = !!url && !!embedFrameUrl(url, embedHosts);
  const commit = () => {
    const v = draft.trim();
    if (v === url) return;
    if (v && !isHttpUrl(v)) return setDraft(url);
    store.update(w.id, { props: { ...w.props, url: v, mode: v && embedFrameUrl(v, embedHosts) ? "frame" : "card" } });
  };
  return (
    <>
      <label className="row">
        URL
        <input type="url" value={draft} maxLength={2048} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      </label>
      {framable && (
        <div className="row seg" role="group" aria-label="表示方法">
          <button className={w.props.mode === "frame" ? "on" : ""} aria-pressed={w.props.mode === "frame"} onClick={() => store.update(w.id, { props: { ...w.props, mode: "frame" } })}>
            <Ico icon={IconPlayerPlay} />
            プレーヤー
          </button>
          <button className={w.props.mode !== "frame" ? "on" : ""} aria-pressed={w.props.mode !== "frame"} onClick={() => store.update(w.id, { props: { ...w.props, mode: "card" } })}>
            <Ico icon={IconLayoutCards} />
            カード
          </button>
        </div>
      )}
    </>
  );
}

/** Speaker notes for a frame (members only; kept on the server, not in the board). */
function SlideNotes({ boardId, frameId, onEvent }: { boardId: string; frameId: string; onEvent: Session["onEvent"] }) {
  const [notes, setNotes] = useState<Record<string, string> | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(() => notesApi.list(boardId).then((r) => setNotes(r.notes), (e) => setError(errorMessage(e))), [boardId]);
  useEffect(() => void load(), [load]);
  useEffect(() => onEvent((e) => e.type === "notes" && void load()), [onEvent, load]);
  useEffect(() => setDraft(notes?.[frameId] ?? ""), [notes, frameId]);
  if (!notes) return null;
  return (
    <label className="field slide-notes">
      発表者メモ (メンバーだけに見える)
      <textarea
        value={draft}
        rows={4}
        maxLength={5000}
        placeholder="プレゼンの発表者画面に表示されます"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={async () => {
          if (draft === (notes[frameId] ?? "")) return;
          try {
            await notesApi.save(boardId, frameId, draft);
            setNotes({ ...notes, [frameId]: draft });
          } catch (e) {
            setError(errorMessage(e));
          }
        }}
      />
      {error && <span className="error small">{error}</span>}
    </label>
  );
}

