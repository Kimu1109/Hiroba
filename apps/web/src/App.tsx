import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { JumpTarget, Role, Visibility, WidgetData } from "@hiroba/shared";
import { BoardCanvas, type CanvasApi, type Tool } from "./Canvas.tsx";
import { Camera } from "./camera.ts";
import { openSession, type Session, type SyncStatus } from "./sync.ts";
import { seedBench } from "./bench.ts";
import { runScenario } from "./scenarios.ts";

const q = new URLSearchParams(location.search);
const ROLE = (q.get("role") as Role) ?? "owner";
const USER = q.get("user") ?? `u${Math.random().toString(36).slice(2, 7)}`;
const BOARD = q.get("board") ?? "demo";
const BENCH = Number(q.get("bench") ?? 0);
const LOCAL = q.has("local") || (BENCH > 0 && !q.has("sync"));
const SERVER = LOCAL ? null : (q.get("server") ?? `ws://${location.hostname || "localhost"}:1234`);
const LOD_ZOOM = Number(q.get("lodz") ?? 0.45);
const UNSAFE = q.has("unsafe"); // skip UI permission checks to demo server-side rejection
const COLOR = `hsl(${Math.floor(Math.random() * 360)} 70% 45%)`;

const TOOLS: { t: Tool; label: string; key: string; icon: string }[] = [
  { t: "select", label: "選択", key: "V", icon: "↖" },
  { t: "hand", label: "手のひら", key: "H", icon: "✋" },
  { t: "sticky", label: "付箋", key: "N", icon: "🗒" },
  { t: "text", label: "テキスト", key: "T", icon: "T" },
  { t: "shape", label: "図形", key: "R", icon: "▭" },
  { t: "pen", label: "ペン", key: "P", icon: "✎" },
  { t: "button", label: "ボタン", key: "B", icon: "⌖" },
  { t: "frame", label: "フレーム", key: "F", icon: "⬚" },
];

const SWATCHES = ["#fde68a", "#bbf7d0", "#bfdbfe", "#fecaca", "#e9d5ff", "#fed7aa", "#ffffff"];

export function App() {
  const [sessionKey, setSessionKey] = useState(0);
  const [status, setStatus] = useState<SyncStatus>("connecting");
  const [toast, setToast] = useState<string | null>(null);
  const session = useMemo<Session>(
    () =>
      openSession({
        board: BOARD,
        token: `dev:${ROLE}:${USER}`,
        userId: USER,
        serverUrl: SERVER,
        seed: BENCH ? (doc) => seedBench(doc, BENCH, USER) : undefined,
        onStatus: setStatus,
        onRejected: (reason) => {
          setToast(`サーバーが変更を拒否しました: ${reason}。サーバーの状態から読み直します。`);
          setTimeout(() => setSessionKey((k) => k + 1), 50);
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionKey],
  );
  useEffect(() => () => session.destroy(), [session]);

  useEffect(() => {
    session.provider?.awareness?.setLocalStateField("user", { name: USER, color: COLOR });
  }, [session]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const store = session.store;
  const storeVersion = useSyncExternalStore(
    useCallback((cb) => store.subscribe(cb), [store]),
    () => store.version,
  );
  const camera = useMemo(() => new Camera(), []);
  const apiRef = useRef<CanvasApi | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState(ROLE === "viewer");
  const [pickTarget, setPickTarget] = useState(false);
  const [stats, setStats] = useState({ rendered: 0, mode: "dom" as "dom" | "canvas" });
  const statsRef = useRef(stats);
  statsRef.current = stats;

  const meta = store.meta;
  const canEdit =
    UNSAFE ||
    ROLE === "owner" ||
    ROLE === "editor" ||
    (ROLE === "guest" && meta.visibility === "public-edit" && !!meta.guestPolicy?.canEdit);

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
    };
  }, [camera, store]);

  const selected = [...selection].map((id) => store.widgets.get(id)).filter(Boolean) as WidgetData[];
  const one = selected.length === 1 ? selected[0] : undefined;

  const onPickTarget = (id: string) => {
    if (one?.type === "button") store.update(one.id, { props: { ...one.props, action: { kind: "jumpToWidget", widgetId: id } } });
    setPickTarget(false);
  };

  return (
    <div className="app">
      <BoardCanvas
        key={sessionKey}
        store={store}
        camera={camera}
        canEdit={canEdit}
        viewMode={viewMode}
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
      />

      <header className="topbar">
        <strong className="brand">Hiroba</strong>
        <span className="board-title">{meta.title || BOARD}</span>
        <span className={`status status-${status}`}>{statusLabel(status)}</span>
        <span className="who">
          {USER} · {roleLabel(ROLE)}
        </span>
        {canEdit && (
          <button className={`mode ${viewMode ? "on" : ""}`} onClick={() => setViewMode((v) => !v)}>
            {viewMode ? "閲覧モード" : "編集モード"}
          </button>
        )}
      </header>

      {canEdit && !viewMode && (
        <nav className="toolbar" aria-label="ツール">
          {TOOLS.map((x) => (
            <button key={x.t} className={tool === x.t ? "on" : ""} onClick={() => setTool(x.t)} title={`${x.label} (${x.key})`}>
              <span className="icon">{x.icon}</span>
              <span className="label">{x.label}</span>
            </button>
          ))}
          <span className="sep" />
          <button onClick={() => store.undo.undo()} title="元に戻す (Ctrl+Z)">
            <span className="icon">↶</span>
          </button>
          <button onClick={() => store.undo.redo()} title="やり直す (Ctrl+Shift+Z)">
            <span className="icon">↷</span>
          </button>
        </nav>
      )}

      <div className="zoombar">
        <button onClick={() => camera.zoomAt(camera.viewW / 2, camera.viewH / 2, 0.8)} aria-label="縮小">−</button>
        <button onClick={() => apiRef.current?.fitAll()} title="全体表示 (1)">全体</button>
        <button onClick={() => camera.zoomAt(camera.viewW / 2, camera.viewH / 2, 1.25)} aria-label="拡大">＋</button>
      </div>

      {selected.length > 0 && canEdit && !viewMode && (
        <aside className="inspector">
          <div className="row">
            <span className="muted">{selected.length === 1 ? typeLabel(one!.type) : `${selected.length} 個選択`}</span>
          </div>
          {selected.some((w) => ["sticky", "shape", "frame"].includes(w.type)) && (
            <div className="row swatches">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  style={{ background: c }}
                  aria-label={c}
                  onClick={() => store.updateMany(selected.filter((w) => !w.locked).map((w) => [w.id, { style: { ...w.style, fill: c } }]))}
                />
              ))}
            </div>
          )}
          {one?.type === "shape" && (
            <div className="row">
              {(["rect", "ellipse", "diamond"] as const).map((sh) => (
                <button key={sh} className={one.props.shape === sh ? "on" : ""} onClick={() => store.update(one.id, { props: { ...one.props, shape: sh } })}>
                  {{ rect: "四角", ellipse: "楕円", diamond: "ひし形" }[sh]}
                </button>
              ))}
            </div>
          )}
          {one?.type === "frame" && (
            <label className="row">
              タイトル
              <input value={String(one.props.title ?? "")} onChange={(e) => store.update(one.id, { props: { ...one.props, title: e.target.value } })} />
            </label>
          )}
          {one?.type === "button" && <ButtonEditor w={one} store={store} camera={camera} picking={pickTarget} setPicking={setPickTarget} run={(a) => apiRef.current?.runAction(a)} />}
          <div className="row">
            <button onClick={() => store.bringToFront(selected.map((w) => w.id))}>前面へ</button>
            <button onClick={() => store.sendToBack(selected.map((w) => w.id))}>背面へ</button>
            <button
              disabled={selected.every((w) => w.locked) && ROLE !== "owner" && !UNSAFE}
              title={selected.every((w) => w.locked) && ROLE !== "owner" ? "ロック解除はオーナーのみ" : undefined}
              onClick={() => {
                const lock = !selected.every((w) => w.locked);
                store.updateMany(selected.map((w) => [w.id, { locked: lock }]));
              }}
            >
              {selected.every((w) => w.locked) ? "ロック解除" : "ロック"}
            </button>
            <button
              className="danger"
              onClick={() => {
                store.remove(selected.filter((w) => !w.locked).map((w) => w.id));
                setSelection(new Set());
              }}
            >
              削除
            </button>
          </div>
        </aside>
      )}

      {ROLE === "owner" && !viewMode && <BoardSettings store={store} selected={selected} />}

      <Hud stats={stats} total={store.widgets.size} camera={camera} />

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function ButtonEditor({
  w,
  store,
  camera,
  picking,
  setPicking,
  run,
}: {
  w: WidgetData;
  store: Session["store"];
  camera: Camera;
  picking: boolean;
  setPicking(b: boolean): void;
  run(a: JumpTarget): void;
}) {
  const action = w.props.action as JumpTarget;
  const target =
    action.kind === "jumpToWidget"
      ? `ウィジェット ${typeLabel(store.widgets.get(action.widgetId)?.type ?? "frame")}`
      : action.kind === "jumpToPoint"
        ? `座標 (${Math.round(action.x)}, ${Math.round(action.y)})`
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
        <button onClick={() => run(action)} title="Ctrl+クリックでも実行">
          ▶ 実行
        </button>
      </div>
    </>
  );
}

function BoardSettings({ store, selected }: { store: Session["store"]; selected: WidgetData[] }) {
  const [open, setOpen] = useState(false);
  const meta = store.meta;
  const gp = meta.guestPolicy;
  const frames = selected.filter((w) => w.type === "frame");
  if (!open)
    return (
      <button className="settings-toggle" onClick={() => setOpen(true)}>
        ⚙ ボード設定
      </button>
    );
  return (
    <aside className="settings">
      <div className="row">
        <strong>ボード設定</strong>
        <button onClick={() => setOpen(false)} aria-label="閉じる">
          ×
        </button>
      </div>
      <label className="row">
        公開範囲
        <select value={meta.visibility} onChange={(e) => store.setMeta("visibility", e.target.value as Visibility)}>
          <option value="private">非公開</option>
          <option value="team">チーム</option>
          <option value="link">リンク共有</option>
          <option value="public-view">公開 (閲覧のみ)</option>
          <option value="public-edit">公開 (誰でも編集)</option>
        </select>
      </label>
      {gp && (
        <>
          <label className="row">
            <input type="checkbox" checked={gp.canEdit} onChange={(e) => store.setMeta("guestPolicy", { ...gp, canEdit: e.target.checked })} />
            ゲストの編集を許可
          </label>
          <div className="row muted">ゲスト編集エリア: {gp.editableFrameIds.length ? `${gp.editableFrameIds.length} フレーム` : "ボード全体"}</div>
          <div className="row">
            <button disabled={!frames.length} onClick={() => store.setMeta("guestPolicy", { ...gp, editableFrameIds: frames.map((f) => f.id) })}>
              選択中のフレームに限定
            </button>
            <button onClick={() => store.setMeta("guestPolicy", { ...gp, editableFrameIds: [] })}>全体</button>
          </div>
        </>
      )}
    </aside>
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

const statusLabel = (s: SyncStatus) => ({ local: "ローカル", connecting: "接続中…", synced: "同期済み", offline: "オフライン" })[s];
const roleLabel = (r: Role) => ({ owner: "オーナー", editor: "編集者", viewer: "閲覧者", guest: "ゲスト" })[r];
const typeLabel = (t: string) =>
  (({ sticky: "付箋", text: "テキスト", shape: "図形", image: "画像", button: "ボタン", frame: "フレーム", ink: "手描き" }) as Record<string, string>)[t] ?? t;
