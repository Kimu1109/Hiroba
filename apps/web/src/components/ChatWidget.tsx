/** Chat widget: a room per widget (room id = widget id). Messages live on the server, not in the board doc. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WidgetData } from "@hiroba/shared";
import { boardApi, errorMessage, moderationApi, type ChatMessage } from "../api.ts";
import { useBoard, useServerEvents } from "../board-context.tsx";
import { ICON, Ico, TOOL_ICONS } from "../icons.tsx";
import { IconFlag, IconSend, IconX } from "@tabler/icons-react";

const time = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function ChatWidget({ w }: { w: WidgetData }) {
  const board = useBoard();
  const roomId = w.id;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const keepOffset = useRef<number | null>(null);

  const load = useCallback(async () => {
    if (!board?.online) return;
    try {
      const r = await boardApi.chat(board.boardId, roomId);
      setMessages(r.messages);
      setHasMore(r.hasMore);
      stickToBottom.current = true;
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [board?.boardId, board?.online, roomId]);

  useEffect(() => {
    void load();
  }, [load]);

  useServerEvents(
    (e) => {
      if (e.type === "synced") void load(); // catch up after a reconnect
      if (e.roomId !== roomId) return;
      if (e.type === "chat") {
        const m = e.message as ChatMessage;
        const el = listRef.current;
        stickToBottom.current = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        setMessages((ms) => (ms.some((x) => x.id === m.id) ? ms : [...ms, m]));
      }
      if (e.type === "chat-delete") setMessages((ms) => ms.filter((x) => x.id !== e.id));
    },
    [roomId, load],
  );

  // keep the view at the bottom for new messages, and in place when older ones load
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (keepOffset.current !== null) {
      el.scrollTop = el.scrollHeight - keepOffset.current;
      keepOffset.current = null;
    } else if (stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const older = async () => {
    if (!board || !messages[0]) return;
    const r = await boardApi.chat(board.boardId, roomId, messages[0].createdAt);
    keepOffset.current = listRef.current ? listRef.current.scrollHeight - listRef.current.scrollTop : null;
    setMessages((ms) => [...r.messages, ...ms]);
    setHasMore(r.hasMore);
  };

  const send = async () => {
    const body = text.trim();
    if (!body || !board || sending) return;
    setSending(true);
    try {
      const { message } = await boardApi.postChat(board.boardId, roomId, body);
      stickToBottom.current = true;
      setMessages((ms) => (ms.some((x) => x.id === message.id) ? ms : [...ms, message]));
      setText("");
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  const meId = board?.user?.id ?? board?.guest?.id;
  const canDelete = (m: ChatMessage) => !!meId && (m.userId === meId || board?.role === "owner");
  // members post; guests post on public-edit boards when the owner allows it
  const canPost = !!board?.user || (!!board?.guest && board.guestPolicy.canChat);

  return (
    <div className="chat">
      <div className="live-head live-title">
        <Ico icon={TOOL_ICONS.chat} size={ICON.small} />
        {(w.props.title as string) || "チャット"}
      </div>
      {/* interactive area: the canvas must not start drags or zoom here */}
      <div className="chat-list w-scroll w-live" ref={listRef}>
        {!board?.online && <p className="muted small">チャットはサーバーに接続したボードで使えます</p>}
        {hasMore && (
          <button className="chat-older" onClick={older}>
            以前のメッセージ
          </button>
        )}
        {board?.online && messages.length === 0 && <p className="muted small">まだメッセージはありません</p>}
        {messages.map((m) => (
          <div key={m.id} className={`chat-msg${m.userId && m.userId === meId ? " mine" : ""}`}>
            <div className="chat-meta">
              <strong>{m.author}</strong> <span className="muted">{time(m.createdAt)}</span>
              {board?.online && !canDelete(m) && (meId || board?.user) && (
                <button
                  className="chat-del"
                  aria-label="通報"
                  title="通報"
                  onClick={async () => {
                    const reason = prompt("通報の理由 (ボードのオーナーに届きます)");
                    if (!reason?.trim()) return;
                    try {
                      await moderationApi.report(board!.boardId, { messageId: m.id }, reason.trim());
                      setError("");
                      alert("通報しました");
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  }}
                >
                  <Ico icon={IconFlag} size={14} />
                </button>
              )}
              {canDelete(m) && (
                <button
                  className="chat-del"
                  aria-label="削除"
                  title="削除"
                  onClick={() => boardApi.deleteChat(board!.boardId, roomId, m.id).catch((e) => setError(errorMessage(e)))}
                >
                  <Ico icon={IconX} size={14} />
                </button>
              )}
            </div>
            <div className="chat-body">{m.body}</div>
          </div>
        ))}
      </div>
      {error && <div className="error small chat-error">{error}</div>}
      {board?.online &&
        (canPost ? (
          <div className="chat-input w-live">
            <textarea
              value={text}
              rows={1}
              maxLength={2000}
              placeholder="メッセージ (Enter で送信)"
              aria-label="メッセージ"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                // Enter sends; Shift+Enter is a newline; never send mid-IME composition
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button className="primary chat-send" onClick={send} disabled={sending || !text.trim()} aria-label="送信" title="送信 (Enter)">
              <Ico icon={IconSend} />
            </button>
          </div>
        ) : (
          <div className="chat-input muted small">{board.guest ? "このボードではゲストはチャットできません" : "ログインすると書き込めます"}</div>
        ))}
    </div>
  );
}
