/**
 * Checklist (M9, D63). Items live in the widget's own Y.Map ("items"), so two
 * people checking different items at once both keep their change.
 */
import { useEffect, useRef, useState } from "react";
import { IconArrowDown, IconArrowUp, IconDots, IconGripVertical, IconPlus, IconTrash } from "@tabler/icons-react";
import { sortedTodoItems, zBetween, type TodoItem, type WidgetData } from "@hiroba/shared";

const generateKeyBetween = (a: string | null, b: string | null) => zBetween(a ?? undefined, b ?? undefined);
import { useBoard } from "../board-context.tsx";
import { useStore } from "../richtext.tsx";
import { ICON, Ico, TOOL_ICONS } from "../icons.tsx";
import { useMembers } from "../reply-view.tsx";

const newItemId = () => `i${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const today = () => new Date().toISOString().slice(0, 10);

export function TodoWidget({ w }: { w: WidgetData }) {
  const board = useBoard();
  const store = useStore();
  const me = board?.user?.id ?? board?.guest?.id ?? "";
  // guests change only their own widgets unless the owner allows more (D16); a locked widget is the owner's to change
  const canChange =
    !!store &&
    !!board?.canEdit &&
    !w.locked &&
    (board.role !== "guest" || board.guestPolicy.canEditOthers || w.createdBy === me);
  const members = useMembers(board?.boardId, !!board?.user && board.online);
  const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? "(元メンバー)";
  const all = sortedTodoItems(w.items);
  const doneLast = w.props.doneLast !== false;
  const hideDone = w.props.hideDone === true;
  const list = (doneLast ? [...all.filter((i) => !i.done), ...all.filter((i) => i.done)] : all).filter((i) => !hideDone || !i.done);
  const done = all.filter((i) => i.done).length;
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [details, setDetails] = useState<string | null>(null);

  useEffect(() => {
    if (!focusId) return;
    const el = inputs.current.get(focusId);
    if (el) {
      el.focus();
      setFocusId(null);
    }
  }, [focusId, w.items]);

  const save = (id: string, item: TodoItem) => store?.setTodoItem(w.id, id, item);
  const add = (after?: string) => {
    if (!store) return;
    const idx = after ? all.findIndex((i) => i.id === after) : all.length - 1;
    const order = generateKeyBetween(all[idx]?.order ?? null, all[idx + 1]?.order ?? null);
    const id = newItemId();
    store.setTodoItem(w.id, id, { text: "", done: false, order });
    setFocusId(id);
  };
  const move = (id: string, dir: -1 | 1) => {
    const i = all.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= all.length) return;
    // between the neighbour and the one beyond it
    const lo = dir < 0 ? all[j - 1]?.order ?? null : all[j]!.order;
    const hi = dir < 0 ? all[j]!.order : all[j + 1]?.order ?? null;
    const { id: _id, ...item } = all[i]!;
    save(id, { ...item, order: generateKeyBetween(lo, hi) });
  };
  /** Put an item just before or after another (drag to reorder, M10 D73). */
  const place = (id: string, target: string, after: boolean) => {
    if (id === target) return;
    const rest = all.filter((x) => x.id !== id);
    const t = rest.findIndex((x) => x.id === target);
    const item = all.find((x) => x.id === id);
    if (t < 0 || !item) return;
    const lo = after ? rest[t]!.order : rest[t - 1]?.order ?? null;
    const hi = after ? rest[t + 1]?.order ?? null : rest[t]!.order;
    const { id: _id, ...data } = item;
    save(id, { ...data, order: generateKeyBetween(lo, hi) });
  };
  const [drag, setDrag] = useState<{ id: string; over?: string; after?: boolean } | null>(null);
  const startDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grip = e.currentTarget as HTMLElement;
    grip.setPointerCapture(e.pointerId);
    let state: { id: string; over?: string; after?: boolean } = { id };
    setDrag(state);
    const onMove = (ev: PointerEvent) => {
      const li = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("li[data-item]");
      const over = li?.dataset.item;
      if (!li || !over || over === id) state = { id };
      else {
        const r = li.getBoundingClientRect();
        state = { id, over, after: ev.clientY > r.top + r.height / 2 };
      }
      setDrag(state);
    };
    const onUp = () => {
      grip.removeEventListener("pointermove", onMove);
      grip.removeEventListener("pointerup", onUp);
      grip.removeEventListener("pointercancel", onCancel);
      if (state.over) place(id, state.over, !!state.after);
      setDrag(null);
    };
    const onCancel = () => {
      state = { id };
      onUp();
    };
    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("pointerup", onUp);
    grip.addEventListener("pointercancel", onCancel);
  };
  const remove = (id: string) => {
    const i = list.findIndex((x) => x.id === id);
    store?.setTodoItem(w.id, id, null);
    const prev = list[i - 1] ?? list[i + 1];
    if (prev) setFocusId(prev.id);
  };

  return (
    <div className="todo">
      <div className="live-head live-title">
        <Ico icon={TOOL_ICONS.todo} size={ICON.small} />
        <span className="todo-title">{(w.props.title as string) || "チェックリスト"}</span>
        <span className="todo-progress" aria-label={`${all.length} 項目中 ${done} 項目完了`}>
          {done}/{all.length}
        </span>
      </div>
      {all.length > 0 && (
        <div className="todo-bar" aria-hidden>
          <span style={{ width: `${(done / all.length) * 100}%` }} />
        </div>
      )}
      <ul className="todo-list w-live w-scroll">
        {list.map((it) => {
          const late = !it.done && it.due && it.due < today();
          return (
            <li
              key={it.id}
              data-item={it.id}
              className={`todo-item${it.done ? " done" : ""}${drag?.id === it.id ? " dragging" : ""}${drag?.over === it.id ? (drag.after ? " drop-after" : " drop-before") : ""}`}
            >
              <div className="todo-row">
                {canChange && (
                  <span className="todo-grip" title="ドラッグで並べ替え" aria-hidden onPointerDown={(e) => startDrag(e, it.id)}>
                    <Ico icon={IconGripVertical} size={14} />
                  </span>
                )}
                <input
                  type="checkbox"
                  checked={it.done}
                  disabled={!canChange}
                  aria-label={`${it.text || "項目"} を完了にする`}
                  onChange={(e) => {
                    const { id: _id, ...item } = it;
                    save(it.id, e.target.checked ? { ...item, done: true, doneBy: me, doneAt: Date.now() } : { ...item, done: false, doneBy: undefined, doneAt: undefined });
                  }}
                />
                {canChange ? (
                  <input
                    ref={(el) => void (el ? inputs.current.set(it.id, el) : inputs.current.delete(it.id))}
                    className="todo-text"
                    value={it.text}
                    maxLength={500}
                    placeholder="項目"
                    aria-label="項目"
                    onChange={(e) => {
                      const { id: _id, ...item } = it;
                      save(it.id, { ...item, text: e.target.value });
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        add(it.id);
                      } else if (e.key === "Backspace" && it.text === "") {
                        e.preventDefault();
                        remove(it.id);
                      } else if (e.key === "Escape") (e.target as HTMLInputElement).blur();
                    }}
                  />
                ) : (
                  <span className="todo-text">{it.text}</span>
                )}
                {it.assignee && <span className="todo-chip" title="担当">{nameOf(it.assignee)}</span>}
                {it.due && (
                  <span className={`todo-chip${late ? " late" : ""}`} title={late ? "期限切れ" : "期限"}>
                    {it.due.slice(5).replace("-", "/")}
                  </span>
                )}
                {canChange && (
                  <button className="todo-more" aria-label="担当・期限・削除" title="担当・期限・削除" aria-expanded={details === it.id} onClick={() => setDetails((d) => (d === it.id ? null : it.id))}>
                    <Ico icon={IconDots} size={16} />
                  </button>
                )}
              </div>
              {details === it.id && canChange && (
                <div className="todo-details">
                  <label>
                    担当
                    <select
                      value={it.assignee ?? ""}
                      onChange={(e) => {
                        const { id: _id, ...item } = it;
                        save(it.id, { ...item, assignee: e.target.value || undefined });
                      }}
                    >
                      <option value="">なし</option>
                      {it.assignee && !members.some((m) => m.id === it.assignee) && <option value={it.assignee}>(元メンバー)</option>}
                      {members.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    期限
                    <input
                      type="date"
                      value={it.due ?? ""}
                      onChange={(e) => {
                        const { id: _id, ...item } = it;
                        save(it.id, { ...item, due: e.target.value || undefined });
                      }}
                    />
                  </label>
                  <span className="todo-actions">
                    <button aria-label="上へ" title="上へ" onClick={() => move(it.id, -1)}>
                      <Ico icon={IconArrowUp} size={16} />
                    </button>
                    <button aria-label="下へ" title="下へ" onClick={() => move(it.id, 1)}>
                      <Ico icon={IconArrowDown} size={16} />
                    </button>
                    <button className="danger" aria-label="削除" title="削除" onClick={() => (setDetails(null), remove(it.id))}>
                      <Ico icon={IconTrash} size={16} />
                    </button>
                  </span>
                </div>
              )}
            </li>
          );
        })}
        {all.length === 0 && !canChange && <li className="muted small">項目はありません</li>}
        {hideDone && done > 0 && <li className="muted small">完了した {done} 項目を隠しています</li>}
      </ul>
      {canChange && (
        <button className="todo-add w-live" onClick={() => add()} disabled={all.length >= 200}>
          <Ico icon={IconPlus} size={16} />
          項目を追加
        </button>
      )}
    </div>
  );
}
