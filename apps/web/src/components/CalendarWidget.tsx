/**
 * Calendar widget: month / week view of a board calendar (calendar id = widget id).
 * Times are shown in the viewer's time zone; all-day events use UTC dates (see the migration).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { PALETTE, type WidgetData } from "@hiroba/shared";
import { boardApi, errorMessage, type CalendarEvent } from "../api.ts";
import { useBoard, useServerEvents } from "../board-context.tsx";
import { ICON, Ico, TOOL_ICONS } from "../icons.tsx";
import { IconBrandGoogle, IconCalendarShare, IconChevronLeft, IconChevronRight, IconCloud, IconDownload, IconFileImport, IconPlus, IconRepeat, IconTrash, IconX } from "@tabler/icons-react";
import { CalendarLinksDialog } from "./CalendarLinksDialog.tsx";

const DAY = 86_400_000;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const hm = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Does the event cover this local calendar day? */
function onDay(e: CalendarEvent, day: Date) {
  if (e.allDay) {
    const key = ymd(day);
    return e.startsAt.slice(0, 10) <= key && key < e.endsAt.slice(0, 10);
  }
  const s = new Date(e.startsAt).getTime();
  const end = new Date(e.endsAt).getTime();
  const d0 = day.getTime();
  return s < d0 + DAY && (end > d0 || (end === s && s >= d0));
}

export function CalendarWidget({ w }: { w: WidgetData }) {
  const board = useBoard();
  const calId = w.id;
  const canEdit = !!board?.user && (board.role === "owner" || board.role === "editor");
  const [view, setView] = useState<"month" | "week">((w.props.view as "month" | "week") ?? "month");
  const [cursor, setCursor] = useState(() => startOfDay(new Date()));
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<{ event?: CalendarEvent; day?: Date } | null>(null);
  const [linksOpen, setLinksOpen] = useState(false);

  const days = useMemo(() => {
    if (view === "week") {
      const s = addDays(cursor, -cursor.getDay());
      return Array.from({ length: 7 }, (_, i) => addDays(s, i));
    }
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const s = addDays(first, -first.getDay());
    return Array.from({ length: 42 }, (_, i) => addDays(s, i));
  }, [cursor, view]);

  const load = useCallback(async () => {
    if (!board?.online) return;
    try {
      // a day of margin each side covers all-day events stored in UTC
      const r = await boardApi.events(board.boardId, calId, addDays(days[0]!, -1), addDays(days[days.length - 1]!, 2));
      setEvents(r.events);
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [board?.boardId, board?.online, calId, days]);

  useEffect(() => {
    void load();
  }, [load]);
  useServerEvents(
    (e) => {
      if (e.type === "synced" || (e.type === "calendar" && e.calendarId === calId)) void load();
    },
    [calId, load],
  );

  const step = (n: number) =>
    setCursor((c) => (view === "week" ? addDays(c, 7 * n) : new Date(c.getFullYear(), c.getMonth() + n, 1)));
  const today = ymd(new Date());
  const title =
    view === "week"
      ? `${days[0]!.getMonth() + 1}/${days[0]!.getDate()} – ${days[6]!.getMonth() + 1}/${days[6]!.getDate()}`
      : `${cursor.getFullYear()}年 ${cursor.getMonth() + 1}月`;

  return (
    <div className="calendar">
      <div className="live-head cal-head">
        <span className="live-title">
          <Ico icon={TOOL_ICONS.calendar} size={ICON.small} />
          {(w.props.title as string) || "カレンダー"}
        </span>
        <span className="cal-nav w-live">
          <button onClick={() => step(-1)} aria-label="前へ">
            <Ico icon={IconChevronLeft} size={ICON.small} />
          </button>
          <button onClick={() => setCursor(startOfDay(new Date()))}>今日</button>
          <button onClick={() => step(1)} aria-label="次へ">
            <Ico icon={IconChevronRight} size={ICON.small} />
          </button>
          <strong className="cal-title">{title}</strong>
          <button className={view === "month" ? "on" : ""} onClick={() => setView("month")}>月</button>
          <button className={view === "week" ? "on" : ""} onClick={() => setView("week")}>週</button>
          {board?.online && (
            <a className="cal-ics" href={boardApi.icsUrl(board.boardId, calId)} download title=".ics で書き出し">
              <Ico icon={IconDownload} size={ICON.small} />
            </a>
          )}
          {board?.online && canEdit && (
            <label className="cal-import" title=".ics ファイルを読み込む" aria-label=".ics ファイルを読み込む">
              <Ico icon={IconFileImport} size={ICON.small} />
              <input
                type="file"
                accept=".ics,text/calendar"
                hidden
                onChange={async (ev) => {
                  const f = ev.target.files?.[0];
                  ev.target.value = "";
                  if (!f || !board) return;
                  try {
                    const r = await boardApi.importIcs(board.boardId, calId, f);
                    setError("");
                    window.dispatchEvent(new CustomEvent("hiroba:toast", { detail: { text: `${r.imported} 件の予定を読み込みました` } }));
                    void load();
                  } catch (e) {
                    setError(errorMessage(e));
                  }
                }}
              />
            </label>
          )}
          {board?.online && canEdit && (
            <button onClick={() => setLinksOpen(true)} title="外部カレンダー (Google / iCloud / iCal)" aria-label="外部カレンダー">
              <Ico icon={IconCalendarShare} size={ICON.small} />
            </button>
          )}
        </span>
      </div>
      {error && <div className="error small">{error}</div>}
      <div className={`cal-grid cal-${view} w-live w-scroll`}>
        {WEEKDAYS.map((d, i) => (
          <div key={d} className={`cal-wd${i === 0 ? " sun" : i === 6 ? " sat" : ""}`}>
            {d}
          </div>
        ))}
        {days.map((day) => {
          const list = events.filter((e) => onDay(e, day));
          const max = view === "month" ? 3 : 20;
          const out = view === "month" && day.getMonth() !== cursor.getMonth();
          return (
            <div
              key={ymd(day)}
              className={`cal-day${out ? " out" : ""}${ymd(day) === today ? " today" : ""}`}
              onDoubleClick={() => canEdit && setDialog({ day })}
            >
              <div className="cal-num">
                {day.getDate()}
                {canEdit && (
                  <button className="cal-add" aria-label={`${ymd(day)} に予定を追加`} onClick={() => setDialog({ day })}>
                    <Ico icon={IconPlus} size={14} />
                  </button>
                )}
              </div>
              {list.slice(0, max).map((e) => (
                <button key={e.id} className={`cal-ev${e.allDay ? " allday" : ""}${e.source ? " ext" : ""}`} style={eventColors(e.color)} onClick={() => setDialog({ event: e })} title={e.title}>
                  {e.source && <Ico icon={e.series ? IconRepeat : e.source === "google" ? IconBrandGoogle : IconCloud} size={11} className="cal-src" />}
                  {!e.allDay && <span className="cal-time">{hm(new Date(e.startsAt))}</span>} {e.title}
                </button>
              ))}
              {list.length > max && <div className="cal-more">他 {list.length - max} 件</div>}
            </div>
          );
        })}
      </div>
      {dialog &&
        board &&
        createPortal(
          <EventDialog
            event={dialog.event}
            day={dialog.day}
            canEdit={canEdit}
            onClose={() => setDialog(null)}
            onSave={async (e, id, scope) => {
              await boardApi.saveEvent(board.boardId, calId, e, id, scope);
              await load();
            }}
            onDelete={async (id, scope) => {
              await boardApi.deleteEvent(board.boardId, calId, id, scope);
              await load();
            }}
          />,
          document.body,
        )}
      {linksOpen &&
        board &&
        createPortal(<CalendarLinksDialog boardId={board.boardId} calId={calId} onClose={() => setLinksOpen(false)} onChanged={() => void load()} />, document.body)}
    </div>
  );
}

function EventDialog({
  event,
  day,
  canEdit,
  onClose,
  onSave,
  onDelete,
}: {
  event?: CalendarEvent;
  day?: Date;
  canEdit: boolean;
  onClose(): void;
  onSave(e: Omit<CalendarEvent, "id">, id: string | undefined, scope: "this" | "following"): Promise<void>;
  onDelete(id: string, scope: "this" | "following"): Promise<void>;
}) {
  const s = event ? new Date(event.startsAt) : new Date((day ?? new Date()).setHours(10, 0, 0, 0));
  const e = event ? new Date(event.endsAt) : new Date(s.getTime() + 3600_000);
  const [title, setTitle] = useState(event?.title ?? "");
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [date, setDate] = useState(event?.allDay ? event.startsAt.slice(0, 10) : ymd(s));
  // all-day ends are exclusive; show the inclusive last day
  const [endDate, setEndDate] = useState(event?.allDay ? new Date(Date.parse(event.endsAt) - DAY).toISOString().slice(0, 10) : ymd(e));
  const [start, setStart] = useState(hmInput(s));
  const [end, setEnd] = useState(hmInput(e));
  const [note, setNote] = useState(event?.note ?? "");
  // occurrences of an external series: change this one, or this and all after it
  const [scope, setScope] = useState<"this" | "following">("this");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // events from a read-only iCal URL are not editable on the board
  const readOnly = !canEdit || !!event?.readOnly;
  const [color, setColor] = useState<string | null>(event?.color ?? null);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = allDay
        ? {
            title,
            allDay,
            note,
            color,
            startsAt: `${date}T00:00:00Z`,
            endsAt: new Date(new Date(`${endDate < date ? date : endDate}T00:00:00Z`).getTime() + DAY).toISOString(),
          }
        : { title, allDay, note, color, startsAt: new Date(`${date}T${start}`).toISOString(), endsAt: new Date(`${endDate}T${end}`).toISOString() };
      await onSave(body, event?.id, scope);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog" role="dialog" aria-modal="true" aria-label="予定" onSubmit={submit}>
        <div className="row-between">
          <h2>{event ? (readOnly ? "予定" : "予定を編集") : "予定を追加"}</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        <label className="field">
          タイトル
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} readOnly={readOnly} autoFocus={!readOnly} />
        </label>
        <label className="row">
          <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} disabled={readOnly} /> 終日
        </label>
        <div className="row">
          <label className="field">
            開始
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required readOnly={readOnly} />
          </label>
          {!allDay && <input type="time" aria-label="開始時刻" value={start} onChange={(e) => setStart(e.target.value)} required readOnly={readOnly} />}
        </div>
        <div className="row">
          <label className="field">
            終了
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required readOnly={readOnly} />
          </label>
          {!allDay && <input type="time" aria-label="終了時刻" value={end} onChange={(e) => setEnd(e.target.value)} required readOnly={readOnly} />}
        </div>
        <label className="field">
          メモ
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={3} readOnly={readOnly} />
        </label>
        {!readOnly && (
          <div className="row swatches" role="group" aria-label="予定の色">
            <button type="button" className={`none${color === null ? " on" : ""}`} aria-label="色: なし" title="カレンダーの色" onClick={() => setColor(null)} />
            {PALETTE.map((c) => (
              <button type="button" key={c.id} className={color === c.id ? "on" : ""} style={{ background: c.strong }} aria-label={`色: ${c.name}`} title={c.name} onClick={() => setColor(c.id)} />
            ))}
          </div>
        )}
        {event?.readOnly && <p className="small muted">iCal の URL から読み込んだ予定です。変更は元のカレンダーで行ってください。</p>}
        {event?.series && !readOnly && (
          <fieldset className="series-scope">
            <legend>繰り返しの予定です。変更・削除するのは</legend>
            <label className="row">
              <input type="radio" name="scope" checked={scope === "this"} onChange={() => setScope("this")} /> この回だけ
            </label>
            <label className="row">
              <input type="radio" name="scope" checked={scope === "following"} onChange={() => setScope("following")} /> この回以降すべて
            </label>
            <span className="small muted">元のカレンダー (Google / iCloud など) にも反映されます。</span>
          </fieldset>
        )}
        {error && <p className="error">{error}</p>}
        {!readOnly && (
          <div className="row-between">
            {event ? (
              <button
                type="button"
                className="danger"
                onClick={async () => {
                  if (!confirm(scope === "following" ? "この回以降の予定をすべて削除しますか？" : "この予定を削除しますか？")) return;
                  await onDelete(event.id, scope).catch((e) => setError(errorMessage(e)));
                  onClose();
                }}
              >
                <Ico icon={IconTrash} />
                削除
              </button>
            ) : (
              <span />
            )}
            <button className="primary" disabled={busy}>
              保存
            </button>
          </div>
        )}
      </form>
    </div>
  );
}

/** Chip colours for an event colour id (one of the 8; none: the default look). */
function eventColors(id: string | null | undefined): React.CSSProperties | undefined {
  const c = PALETTE.find((p) => p.id === id);
  return c ? { background: c.light, borderLeftColor: c.strong, color: "#1e293b" } : undefined;
}

const hmInput = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
