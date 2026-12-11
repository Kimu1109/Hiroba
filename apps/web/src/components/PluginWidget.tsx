/**
 * Plugin widgets (M5): a plugin's page in an iframe sandboxed to scripts only
 * (an opaque origin: no cookies, no access to this page), whose page is also
 * served with connect-src 'none' (no network). It talks to the board with
 * postMessage, protocol "hiroba-plugin/1":
 *
 *   board → plugin  { type: "init", data, canEdit, mode }   when the plugin says it is ready
 *                   { type: "data", data }                  when the data changed (someone else's edit)
 *   plugin → board  { type: "ready" }
 *                   { type: "setData", data }               replace this widget's data (JSON, 32KB max)
 *
 * Messages are only taken from this widget's own iframe.
 */
import { useEffect, useRef, useState } from "react";
import { LIMITS, type WidgetData } from "@hiroba/shared";
import { pluginsApi, type PluginInfo } from "../api.ts";
import { useBoard } from "../board-context.tsx";
import { useStore } from "../richtext.tsx";
import { Ico } from "../icons.tsx";
import { IconPuzzle } from "@tabler/icons-react";
import { appUrl } from "../base.ts";

const API = "hiroba-plugin/1";

// installed plugins, loaded once per page
let cache: Promise<PluginInfo[]> | null = null;
export function loadPlugins(refresh = false): Promise<PluginInfo[]> {
  if (!cache || refresh) cache = pluginsApi.list().then((r) => r.plugins, () => ((cache = null), []));
  return cache;
}
export function usePlugins(): PluginInfo[] | null {
  const [list, setList] = useState<PluginInfo[] | null>(null);
  useEffect(() => {
    let on = true;
    void loadPlugins().then((l) => on && setList(l));
    return () => {
      on = false;
    };
  }, []);
  return list;
}

const fits = (data: unknown) => {
  try {
    return !!data && typeof data === "object" && !Array.isArray(data) && new TextEncoder().encode(JSON.stringify(data)).length <= LIMITS.maxPluginDataBytes;
  } catch {
    return false;
  }
};

export function PluginWidget({ w, selected }: { w: WidgetData; selected: boolean }) {
  const board = useBoard();
  const store = useStore();
  const plugins = usePlugins();
  const frame = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const id = String(w.props.pluginId ?? "");
  const plugin = plugins?.find((p) => p.id === id);
  const canEdit = !!board?.canEdit && !w.locked && !!store;
  const live = !canEdit || selected;
  const data = (w.props.data as Record<string, unknown> | undefined) ?? {};
  const dataRef = useRef(data);
  dataRef.current = data;
  const lastSent = useRef<string>("");

  // messages from this widget's iframe only
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const m = e.data as { api?: string; type?: string; data?: unknown };
      if (!m || m.api !== API) return;
      if (m.type === "ready") {
        ready.current = true;
        lastSent.current = JSON.stringify(dataRef.current);
        frame.current?.contentWindow?.postMessage({ api: API, type: "init", data: dataRef.current, canEdit, mode: canEdit ? "edit" : "view" }, "*");
      } else if (m.type === "setData" && canEdit && fits(m.data)) {
        lastSent.current = JSON.stringify(m.data);
        store!.update(w.id, { props: { ...w.props, data: m.data } });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [canEdit, store, w.id, w.props]);

  // someone else changed the data: tell the plugin
  useEffect(() => {
    const s = JSON.stringify(data);
    if (!ready.current || s === lastSent.current) return;
    lastSent.current = s;
    frame.current?.contentWindow?.postMessage({ api: API, type: "data", data }, "*");
  }, [data]);

  if (plugins && !plugin)
    return (
      <div className="plugin plugin-missing">
        <Ico icon={IconPuzzle} />
        <span className="small muted">プラグイン「{id}」はこのサーバーで使えません</span>
      </div>
    );
  if (!plugin) return <div className="plugin" />;
  return (
    <div className={`plugin${live ? " w-live" : ""}`}>
      <iframe
        ref={frame}
        src={appUrl(`/plugins/${encodeURIComponent(plugin.id)}/${encodeURIComponent(plugin.version)}/index.html`)}
        title={plugin.name}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        loading="lazy"
        style={{ pointerEvents: live ? "auto" : "none" }}
      />
      {!live && <div className="embed-cover">選択すると操作できます</div>}
    </div>
  );
}
