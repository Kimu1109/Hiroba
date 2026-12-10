/** Pick a starting point for a new board: empty, a built-in template, or a board someone shared as a template (M4). */
import { useEffect, useState } from "react";
import { IconBulb, IconFile, IconLayoutKanban, IconNotes, IconSpeakerphone, IconTemplate, IconX } from "@tabler/icons-react";
import { api, errorMessage, templatesApi, type Templates } from "../api.ts";
import { Ico, type IconType } from "../icons.tsx";
import { navigate } from "../router.ts";

const ICONS: Record<string, IconType> = { kanban: IconLayoutKanban, retro: IconBulb, minutes: IconNotes, event: IconSpeakerphone };

export function NewBoardDialog({ onClose }: { onClose(): void }) {
  const [t, setT] = useState<Templates | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    templatesApi.list().then(setT, (e) => setError(errorMessage(e)));
  }, []);

  const make = async (key: string, fn: () => Promise<{ board: { id: string } }>) => {
    setBusy(key);
    setError("");
    try {
      const { board } = await fn();
      navigate(`/b/${board.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy("");
    }
  };

  const card = (key: string, icon: IconType, name: string, description: string, fn: () => Promise<{ board: { id: string } }>) => (
    <li key={key}>
      <button className="template-card" onClick={() => make(key, fn)} disabled={!!busy}>
        <Ico icon={icon} size={28} />
        <strong>{busy === key ? "作成中…" : name}</strong>
        <span className="small muted">{description}</span>
      </button>
    </li>
  );

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog new-board" role="dialog" aria-modal="true" aria-label="新しいボード">
        <div className="row-between">
          <h2>新しいボード</h2>
          <button className="ghost" onClick={onClose} aria-label="閉じる">
            <Ico icon={IconX} />
          </button>
        </div>
        {error && <p className="error">{error}</p>}
        <ul className="template-grid">
          {card("blank", IconFile, "空のボード", "何もないところから始める", () => api.createBoard("無題のボード"))}
          {t?.builtin.map((b) => card(b.id, ICONS[b.id] ?? IconTemplate, b.name, b.description, () => templatesApi.create(b.id)))}
        </ul>
        {t && t.shared.length > 0 && (
          <>
            <h3>このサーバーで共有されているテンプレート</h3>
            <ul className="template-grid">
              {t.shared.map((s) => card(s.id, IconTemplate, s.title, s.description || `${s.ownerName} さんのボード`, () => templatesApi.create(s.id)))}
            </ul>
          </>
        )}
        {!t && !error && <p className="muted">読み込み中…</p>}
      </div>
    </div>
  );
}
