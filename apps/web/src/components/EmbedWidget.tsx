/**
 * Embed widget (D29): a link card from the server's preview, or an iframe for
 * the few providers that are allowed in one (YouTube, Vimeo, Google Maps, and
 * the instance's EMBED_ALLOWED_HOSTS).
 *
 * The iframe only takes input when the widget is selected (or the board is
 * read-only), so it never swallows the pointer while someone drags across it.
 */
import { useEffect, useState } from "react";
import { embedFrameUrl, isHttpUrl, type WidgetData } from "@hiroba/shared";
import { embedApi, type LinkPreview } from "../api.ts";
import { useBoard } from "../board-context.tsx";
import { useServerConfig } from "../auth.tsx";
import { useStore } from "../richtext.tsx";
import { Ico, TOOL_ICONS } from "../icons.tsx";
import { IconExternalLink, IconPlayerPlay } from "@tabler/icons-react";
import { appUrl } from "../base.ts";

const cache = new Map<string, Promise<LinkPreview>>();
function preview(url: string): Promise<LinkPreview> {
  let p = cache.get(url);
  if (!p) {
    p = embedApi.preview(url).catch((e) => {
      cache.delete(url); // try again next time (rate limit, busy...)
      throw e;
    });
    cache.set(url, p);
  }
  return p;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

export function EmbedWidget({ w, selected }: { w: WidgetData; selected: boolean }) {
  const board = useBoard();
  const config = useServerConfig();
  const url = String(w.props.url ?? "");
  const frameUrl = url ? embedFrameUrl(url, config?.embedHosts ?? []) : null;
  const asFrame = !!frameUrl && w.props.mode === "frame";
  const canEdit = !!board?.canEdit && !w.locked;
  // read-only boards: everything is live; editors: only once selected
  const live = !canEdit || selected;

  if (!url) return <EmptyEmbed w={w} canEdit={canEdit} />;

  return (
    <div className="embed">
      <div className="live-head embed-head">
        <Ico icon={asFrame ? IconPlayerPlay : TOOL_ICONS.embed} size={16} />
        <span className="embed-host">{hostOf(url)}</span>
        <a className="embed-open w-live" href={url} target="_blank" rel="noopener noreferrer nofollow" aria-label="新しいタブで開く" title="新しいタブで開く">
          <Ico icon={IconExternalLink} size={16} />
        </a>
      </div>
      {asFrame ? (
        <div className={`embed-frame${live ? " w-live" : ""}`}>
          <iframe
            src={frameUrl}
            title={hostOf(url)}
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
            allow="fullscreen; picture-in-picture; encrypted-media; clipboard-write"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            style={{ pointerEvents: live ? "auto" : "none" }}
          />
          {!live && <div className="embed-cover">選択すると操作できます</div>}
        </div>
      ) : (
        <LinkCard url={url} link={!canEdit} />
      )}
    </div>
  );
}

function LinkCard({ url, link }: { url: string; link: boolean }) {
  const [p, setP] = useState<LinkPreview | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let on = true;
    setP(null);
    setFailed(false);
    preview(url).then(
      (r) => on && setP(r),
      () => on && setFailed(true),
    );
    return () => {
      on = false;
    };
  }, [url]);
  const title = p?.title || (failed || p ? url : "読み込み中…");
  const body = (
    <>
      {p?.image && <img className="embed-img" src={appUrl(p.image)} alt="" loading="lazy" draggable={false} />}
      <div className="embed-text">
        <strong className="embed-title">{title}</strong>
        {p?.description && <p className="embed-desc">{p.description}</p>}
        <span className="embed-site">{p?.siteName || hostOf(url)}</span>
      </div>
    </>
  );
  // read-only: the whole card is the link; editors open it with the head button
  return link ? (
    <a className="embed-card w-live" href={url} target="_blank" rel="noopener noreferrer nofollow">
      {body}
    </a>
  ) : (
    <div className="embed-card">{body}</div>
  );
}

function EmptyEmbed({ w, canEdit }: { w: WidgetData; canEdit: boolean }) {
  const store = useStore();
  const config = useServerConfig();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  if (!canEdit || !store)
    return (
      <div className="embed embed-empty">
        <Ico icon={TOOL_ICONS.embed} />
        <span className="muted">リンクはまだありません</span>
      </div>
    );
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const url = value.trim();
    if (!isHttpUrl(url)) return setError("http:// か https:// で始まる URL を入れてください");
    const frame = !!embedFrameUrl(url, config?.embedHosts ?? []);
    store.update(w.id, { props: { ...w.props, url, mode: frame ? "frame" : "card" } });
  };
  return (
    <form className="embed embed-empty w-live" onSubmit={submit}>
      <Ico icon={TOOL_ICONS.embed} />
      <label className="embed-label">
        埋め込む URL
        <input type="url" inputMode="url" placeholder="https://" value={value} onChange={(e) => (setValue(e.target.value), setError(""))} aria-label="埋め込む URL" />
      </label>
      {error && <span className="error">{error}</span>}
      <button className="primary" type="submit">
        埋め込む
      </button>
      <span className="muted small">YouTube・Vimeo・Google マップはその場で再生・表示、その他のページはリンクカードになります。</span>
    </form>
  );
}
