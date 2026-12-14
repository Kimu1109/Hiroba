/**
 * Static site export (M4): one self-contained HTML page from a board document.
 *
 * Two layouts. "article" (M4): each frame (in presentation order) becomes a section that is scaled to the
 * window by a few lines of inline script (without script it scrolls
 * sideways); widgets outside every frame go into a last section. Jump buttons
 * become in-page links, images are files next to the page, chat and live
 * widgets become static notes. "canvas" (M7, D55): the whole board as it is
 * on screen, moved and zoomed with mouse, wheel, touch and keyboard by a small
 * inline script (without script it scrolls at full size); frames are listed
 * for jumping, and jump buttons move the view. Every value from the board is escaped, and
 * colours and sizes are checked, so the page cannot carry markup or styles
 * someone typed into the board.
 */
import * as Y from "yjs";
import { embedFrameUrl } from "./embed.ts";
import { autoFontSize, cleanStyle, DASH, fillWithOpacity, FONT_KINDS, FONT_STACKS, PALETTE, textCss, type FontKind } from "./style.ts";
import { CALLOUT_TAILS, SHAPE_KINDS, shapePath, shapeTextBox } from "./shapes.ts";
import { capMarkerDefs, capMarkerId, capsOf, connectorGeometry, lineColor, type Cap } from "./connector-geometry.ts";
import { getMetaMap, getWidgetsMap, widgetToJSON, type ConnectorEnd, type JumpTarget, type TodoItem, type WidgetData } from "./model.ts";
import { orderFrames } from "./outline.ts";
import { gridCss, isDarkBackground, readBackground } from "./background.ts";
import { parseBoardHref, splitLinks } from "./links.ts";
import { replyFill, replyProps, withoutReplies, withReplyPlaces } from "./replies.ts";

export interface StaticEvent {
  title: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  /** one of the 8 colour ids (M8) */
  color?: string | null;
}

export interface StaticOptions {
  title: string;
  description?: string;
  /** "/assets/<hash>" → path of the file in the export (null: leave the image out) */
  imagePath(src: string): string | null;
  /** upcoming events per calendar widget id (already filtered for what visitors may see) */
  events?: Map<string, StaticEvent[]>;
  embedHosts?: readonly string[];
  /** e.g. "2026-12-10 12:00", shown in the footer */
  generatedAt?: string;
  /** a button that opens another board (D53) → the URL of that board's public page (null: no link) */
  boardHref?(target: { boardId: string; widgetId?: string }): string | null;
  /** "article" (default): frames as sections one below another; "canvas": the whole board, to pan and zoom */
  layout?: "article" | "canvas";
  /** votes per option of each poll widget (M9), given only where the poll shows its results to visitors */
  polls?: Map<string, Record<string, number>>;
  /** this board's id: text links to it (D69) become jumps on the page */
  boardId?: string;
  /** part of a site of several boards (M10, D70): the link back to the site's front page, and the site's name */
  home?: { href: string; name: string };
  /** sticky-note replies (M11, D75): shown unless the board hides them (false) */
  replies?: boolean;
}

/** "mm:ss" or "h:mm:ss" */
export function formatDuration(ms: number): string {
  const t = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

/** Checklist items in their order (D63). */
export function sortedTodoItems(items: Record<string, TodoItem> | undefined): (TodoItem & { id: string })[] {
  return Object.entries(items ?? {})
    .map(([id, it]) => ({ ...it, id }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : 1));
}

/** React-style CSS properties → a style attribute value (values come from the style table only). */
function cssText(css: Record<string, string | number>): string {
  return Object.entries(css)
    .filter(([, v]) => v !== "" && v !== undefined)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${typeof v === "number" && k === "fontSize" ? `${v}px` : esc(String(v)).replace(/&quot;/g, "'")}`)
    .join(";");
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** A colour we are sure is only a colour. */
const color = (v: unknown, d: string) => (typeof v === "string" && /^(#[0-9a-f]{3,8}|rgba?\([\d.,\s%]+\)|[a-z]{3,20})$/i.test(v.trim()) ? v.trim() : d);
const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const px = (n: number) => `${Math.round(n * 100) / 100}px`;
const safeHref = (h: unknown) => (typeof h === "string" && /^(https?:|mailto:)/i.test(h.trim()) ? h.trim() : null);
const extLink = (href: string, inner: string) => `<a href="${esc(href)}" rel="noopener noreferrer nofollow" target="_blank">${inner}</a>`;
/** Plain text with its web addresses as links (D69). */
const linkText = (t: unknown) =>
  splitLinks(String(t ?? ""))
    .map((p) => (p.href ? extLink(p.href, esc(p.text)) : esc(p.text)))
    .join("");

/** Where a board link in rich text goes on the page (null: not a link here). */
export type RichHref = (href: string) => { href: string; external: boolean } | null;

// ---- rich text (Tiptap / ProseMirror nodes as Yjs XML) → HTML ----

const BLOCKS: Record<string, string> = { paragraph: "p", bulletList: "ul", orderedList: "ol", listItem: "li", blockquote: "blockquote" };

function richText(t: Y.XmlText, resolve?: RichHref): string {
  return (t.toDelta() as { insert: unknown; attributes?: Record<string, Record<string, unknown>> }[])
    .map((op) => {
      let s = typeof op.insert === "string" ? esc(op.insert) : "";
      const a = op.attributes ?? {};
      if (a.code) s = `<code>${s}</code>`;
      if (a.bold) s = `<strong>${s}</strong>`;
      if (a.italic) s = `<em>${s}</em>`;
      if (a.underline) s = `<u>${s}</u>`;
      if (a.strike) s = `<s>${s}</s>`;
      const raw = a.link?.href;
      const href = safeHref(raw);
      if (href) return extLink(href, s);
      const local = typeof raw === "string" && parseBoardHref(raw) ? resolve?.(raw) : null;
      if (local) return local.external ? extLink(local.href, s) : `<a href="${esc(local.href)}">${s}</a>`;
      return s;
    })
    .join("");
}

function richNode(n: Y.XmlElement | Y.XmlText, resolve?: RichHref): string {
  if (n instanceof Y.XmlText) return richText(n, resolve);
  const inner = n.toArray().map((c) => richNode(c as Y.XmlElement | Y.XmlText, resolve)).join("");
  if (n.nodeName === "heading") {
    const l = Math.min(3, Math.max(1, Number(n.getAttribute("level")) || 1));
    return `<h${l}>${inner}</h${l}>`;
  }
  if (n.nodeName === "codeBlock") return `<pre><code>${inner}</code></pre>`;
  if (n.nodeName === "horizontalRule") return "<hr>";
  if (n.nodeName === "hardBreak") return "<br>";
  const tag = BLOCKS[n.nodeName];
  return tag ? `<${tag}>${inner}</${tag}>` : `<div>${inner}</div>`;
}

export function richToHtml(f: Y.XmlFragment, resolve?: RichHref): string {
  return f
    .toArray()
    .map((c) => richNode(c as Y.XmlElement | Y.XmlText, resolve))
    .join("");
}

// ---- geometry ----

interface Pt {
  x: number;
  y: number;
}
const center = (w: WidgetData): Pt => ({ x: w.x + w.w / 2, y: w.y + w.h / 2 });
function inkPath(p: number[]): string {
  if (p.length < 4) return p.length === 2 ? `M${p[0]} ${p[1]}l0.01 0` : "";
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 2; i < p.length - 2; i += 2) d += `Q${p[i]} ${p[i + 1]} ${(p[i]! + p[i + 2]!) / 2} ${(p[i + 1]! + p[i + 3]!) / 2}`;
  return `${d}L${p[p.length - 2]} ${p[p.length - 1]}`;
}

// ---- the page ----

const CSS = `
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;color:#0f172a;background:#f5f4f0;line-height:1.5}
header.site{padding:24px 16px 8px;max-width:1200px;margin:0 auto}header.site h1{margin:0;font-size:28px}
nav.toc{max-width:1200px;margin:0 auto;padding:0 16px 8px;display:flex;flex-wrap:wrap;gap:8px}nav.toc a{color:#2563eb;text-decoration:none;font-size:14px;padding:2px 8px;border-radius:999px;background:#fff}
section{max-width:1200px;margin:16px auto 40px;padding:0 16px}section>h2{font-size:20px;margin:8px 0}
.fit{width:100%;overflow-x:auto}.stage{position:relative;transform-origin:0 0;background:rgba(255,255,255,.55);border-radius:12px}
.w{position:absolute;overflow:hidden}
.sticky{padding:12px;box-shadow:0 1px 1px rgba(0,0,0,.08),0 6px 12px -6px rgba(0,0,0,.25);white-space:pre-wrap;word-break:break-word}
.text{white-space:pre-wrap;word-break:break-word}.rich{white-space:normal}.rich h1,.rich h2,.rich h3{margin:.2em 0}.rich p{margin:.3em 0}.rich ul,.rich ol{margin:.3em 0;padding-left:1.4em}
.shape-svg{position:absolute;left:0;top:0;overflow:visible}.shape-text{position:absolute;display:flex;flex-direction:column;text-align:center;white-space:pre-wrap;overflow:hidden}.sticky{display:flex;flex-direction:column}.va-top{justify-content:flex-start}.va-middle{justify-content:center}.va-bottom{justify-content:flex-end}.shape-ellipse{border-radius:50%}.shape-diamond{clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%);border:none}
.img{width:100%;height:100%;object-fit:contain}
a.btn{display:flex;align-items:center;justify-content:center;border-radius:10px;background:#2563eb;color:#fff;font-weight:600;text-decoration:none;padding:0 12px;text-align:center}
.inner-frame{border:1px dashed #94a3b8;border-radius:8px;background:rgba(0,0,0,.03)}.inner-frame>span{position:absolute;top:-1.6em;left:0;font-size:13px;color:#475569}
.live{background:#fff;border-radius:12px;box-shadow:0 1px 2px rgba(0,0,0,.08);padding:10px 12px;font-size:14px;overflow:auto}.live h4{margin:0 0 6px}.live ul{margin:0;padding-left:1.2em}.live ul.todo,.live ul.vote{list-style:none;padding:0}.todo li.done{color:#64748b;text-decoration:line-through}.vote li{position:relative;padding:2px 0}.vote .bar{display:block;height:4px;background:#0284c7;border-radius:2px}.timer .t{font-size:2.4em;font-variant-numeric:tabular-nums;text-align:center}.muted{color:#64748b}
.reply{border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,.18);padding:6px 10px;font-size:13px;line-height:19px;overflow:hidden;display:flex;flex-direction:column;gap:4px;color:#1e293b}.reply.deleted{background:#f1f5f9;color:#64748b}.reply .rtext{white-space:pre-wrap;word-break:break-word}.reply .rimgs{display:flex;gap:4px}.reply .rimgs img{width:40px;height:60px;object-fit:cover;border-radius:3px;flex:1;min-width:0}.reply .rcard{display:flex;flex-direction:column;background:rgba(255,255,255,.7);border-radius:4px;padding:4px 6px;color:inherit;text-decoration:none;font-size:12px}.reply .rcard img{width:100%;height:60px;object-fit:cover}.reply .rby{margin-top:auto;font-size:11px;color:#475569}
.card{background:#fff;border-radius:12px;box-shadow:0 1px 2px rgba(0,0,0,.08);padding:12px;display:flex;flex-direction:column;gap:4px;color:inherit;text-decoration:none}
iframe{border:0;width:100%;height:100%;border-radius:12px}
svg.lines{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.ev-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:middle}footer{text-align:center;color:#64748b;font-size:12px;padding:24px}a.home{color:#2563eb;text-decoration:none;font-size:14px;margin-right:12px}header.site a.home{display:inline-block;margin-bottom:4px}`;

const FIT_JS = `(function(){function fit(){document.querySelectorAll('.fit').forEach(function(f){var s=f.firstElementChild,w=+s.dataset.w,h=+s.dataset.h,k=Math.min(1,f.clientWidth/w);s.style.transform='scale('+k+')';f.style.height=(h*k)+'px';f.style.overflow='hidden'})}addEventListener('resize',fit);fit()})();`;

const CANVAS_CSS = `
html,body{height:100%}body.canvas{display:flex;flex-direction:column;overflow:hidden}
.bar{display:flex;gap:8px;align-items:center;padding:8px 12px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.12);z-index:2;flex-wrap:wrap}.bar h1{font-size:17px;margin:0 auto 0 0}
.bar .ctl{display:none;font:inherit;font-size:14px;border:1px solid #cbd5e1;background:#fff;border-radius:8px;min-height:32px;min-width:32px;padding:2px 10px;cursor:pointer}.js .bar .ctl{display:inline-block}
#vp{flex:1;position:relative;overflow:auto}.js #vp{overflow:hidden;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}.js #vp.drag{cursor:grabbing}
#stage{position:absolute;left:0;top:0;transform-origin:0 0}#stage .inner-frame{background:rgba(255,255,255,.6)}
.note{position:fixed;left:8px;bottom:6px;font-size:11px;color:#64748b;background:rgba(255,255,255,.8);padding:2px 6px;border-radius:6px;pointer-events:none}`;

// pan (drag, two fingers, trackpad scroll), zoom (wheel, pinch, + / - / 0 keys and buttons),
// "#w=<id>" and "#x=..&y=..&z=.." jumps (links, the frame list, the address bar)
const PANZOOM_JS = `(function(){
var vp=document.getElementById('vp'),st=document.getElementById('stage'),T=JSON.parse(document.getElementById('targets').textContent);
var W=+st.dataset.w,H=+st.dataset.h,OX=+st.dataset.ox,OY=+st.dataset.oy,x=0,y=0,k=1,pts={},moved=false;
document.body.classList.add('js');
function ck(v){return Math.min(8,Math.max(0.02,v))}
function apply(a){st.style.transition=a?'transform .4s ease':'none';st.style.transform='translate('+x+'px,'+y+'px) scale('+k+')'}
function fit(r,a,max){var m=32,vw=vp.clientWidth,vh=vp.clientHeight;k=ck(Math.min((vw-2*m)/r[2],(vh-2*m)/r[3],max));x=(vw-r[2]*k)/2-r[0]*k;y=(vh-r[3]*k)/2-r[1]*k;apply(a)}
function all(a){fit([0,0,W,H],a,1)}
function zoomAt(f,cx,cy,a){var n=ck(k*f);x=cx-(cx-x)*n/k;y=cy-(cy-y)*n/k;k=n;apply(a)}
function go(h,a){var m=/^#w=([^&]+)/.exec(h),id=m&&decodeURIComponent(m[1]);if(id&&T.r[id]){fit(T.r[id],a,1.5);return true}
m=/^#x=(-?[0-9.]+)&y=(-?[0-9.]+)(?:&z=([0-9.]+))?/.exec(h);if(m){k=ck(+m[3]||1);x=vp.clientWidth/2-(+m[1]-OX)*k;y=vp.clientHeight/2-(+m[2]-OY)*k;apply(a);return true}return false}
vp.addEventListener('pointerdown',function(e){if(e.button>0)return;pts[e.pointerId]={x:e.clientX,y:e.clientY};moved=false});
addEventListener('pointermove',function(e){var p=pts[e.pointerId];if(!p)return;var ids=Object.keys(pts);
if(ids.length===1){var dx=e.clientX-p.x,dy=e.clientY-p.y;if(!moved&&Math.abs(dx)+Math.abs(dy)<5)return;moved=true;vp.classList.add('drag');x+=dx;y+=dy;p.x=e.clientX;p.y=e.clientY;apply()}
else if(ids.length===2){var a=pts[ids[0]],b=pts[ids[1]],d0=Math.hypot(a.x-b.x,a.y-b.y),c0x=(a.x+b.x)/2,c0y=(a.y+b.y)/2;p.x=e.clientX;p.y=e.clientY;
var d1=Math.hypot(a.x-b.x,a.y-b.y),r=vp.getBoundingClientRect();moved=true;x+=(a.x+b.x)/2-c0x;y+=(a.y+b.y)/2-c0y;if(d0>0)zoomAt(d1/d0,(a.x+b.x)/2-r.left,(a.y+b.y)/2-r.top)}});
function up(e){delete pts[e.pointerId];vp.classList.remove('drag')}
addEventListener('pointerup',up);addEventListener('pointercancel',up);
vp.addEventListener('click',function(e){if(moved){e.preventDefault();e.stopPropagation();moved=false}},true);
vp.addEventListener('wheel',function(e){e.preventDefault();var r=vp.getBoundingClientRect();
if(e.ctrlKey||e.metaKey||e.deltaMode>0||(!e.deltaX&&Math.abs(e.deltaY)>=40))zoomAt(Math.exp(-e.deltaY*(e.deltaMode?0.05:(e.ctrlKey?0.01:0.002))),e.clientX-r.left,e.clientY-r.top);else{x-=e.deltaX;y-=e.deltaY;apply()}},{passive:false});
document.addEventListener('click',function(e){var l=e.target.closest&&e.target.closest('a[href^="#"]');if(!l)return;var h=l.getAttribute('href');if(h==='#'){e.preventDefault();return}if(go(h,true)){e.preventDefault();history.pushState(null,'',h)}});
addEventListener('hashchange',function(){go(location.hash,true)});
document.querySelectorAll('[data-zoom]').forEach(function(b){b.addEventListener('click',function(){var z=b.dataset.zoom;if(z==='all')all(true);else zoomAt(z==='in'?1.25:0.8,vp.clientWidth/2,vp.clientHeight/2,true)})});
var sel=document.querySelector('select.ctl');if(sel)sel.addEventListener('change',function(){if(sel.value){var h='#w='+encodeURIComponent(sel.value);history.pushState(null,'',h);go(h,true);sel.value=''}});
addEventListener('keydown',function(e){if(e.target.closest&&e.target.closest('input,select,textarea'))return;if(e.key==='+'||e.key==='=')zoomAt(1.25,vp.clientWidth/2,vp.clientHeight/2,true);else if(e.key==='-')zoomAt(0.8,vp.clientWidth/2,vp.clientHeight/2,true);else if(e.key==='0')all(true)});
if(!go(location.hash,false))all(false);
})();`;

/** A font the page uses (D58): the export copies its files for the characters on the page. */
export interface StaticFont {
  kind: FontKind;
  bold: boolean;
}

export function renderStaticSite(doc: Y.Doc, o: StaticOptions): { html: string; images: string[]; fonts: StaticFont[] } {
  const ymap = getWidgetsMap(doc);
  const metaFont = getMetaMap(doc).get("defaultFont");
  // the board's background (D71): its colour everywhere, its pattern on the pan/zoom page
  const bg = readBackground(getMetaMap(doc).get("background"));
  const boardFont = (FONT_KINDS as readonly unknown[]).includes(metaFont) ? (metaFont as FontKind) : undefined;
  const all = new Map<string, WidgetData>();
  const rich = new Map<string, Y.XmlFragment>();
  ymap.forEach((m, id) => {
    if (!(m instanceof Y.Map)) return;
    try {
      all.set(id, widgetToJSON(id, m));
      const r = m.get("rich");
      if (r instanceof Y.XmlFragment) rich.set(id, r);
    } catch {
      /* skip anything unreadable */
    }
  });
  // replies (D74): attached ones in their column next to what they answer; none when the board hides them
  {
    const placed = o.replies === false ? withoutReplies(all) : withReplyPlaces(all);
    all.clear();
    for (const [k, w] of placed) all.set(k, w);
  }
  const images = new Set<string>();
  // fonts on the page: the board's default (or ゴシック) for everything, plus each widget's own
  const fontUse = new Map<FontKind, boolean>([[boardFont ?? "sans", false]]);
  const frames = orderFrames([...all.values()].filter((w) => w.type === "frame"));
  const area = (w: WidgetData) => w.w * w.h;
  // each widget belongs to the smallest frame its centre is in
  const owner = new Map<string, string>();
  for (const w of all.values()) {
    if (w.type === "connector") continue;
    const c = center(w);
    const f = frames.filter((f) => f.id !== w.id && c.x >= f.x && c.y >= f.y && c.x <= f.x + f.w && c.y <= f.y + f.h && area(f) > area(w)).sort((a, b) => area(a) - area(b))[0];
    if (f) owner.set(w.id, f.id);
  }
  const topFrames = frames.filter((f) => !owner.has(f.id));
  const sectionOf = (id: string): string | null => {
    let cur: string | undefined = id;
    let last: string | null = null;
    while (cur) {
      if (frames.some((f) => f.id === cur)) last = cur;
      cur = owner.get(cur);
    }
    return last;
  };
  const anchor = (frameId: string | null) => (frameId ? `#s-${esc(frameId)}` : "#");
  const canvas = o.layout === "canvas";
  const bodyFont = `.stage,#stage{font-family:${FONT_STACKS[boardFont ?? "sans"].replace(/"/g, "'")}}`;
  const dark = isDarkBackground(bg);
  const pattern = gridCss(bg, 1);
  const bgCss =
    (bg.color ? `.stage{background:${bg.color}}#vp{background:${bg.color}}#stage .inner-frame{background:rgba(255,255,255,.08)}` : "") +
    (pattern.backgroundImage ? `#stage{background-image:${pattern.backgroundImage};background-size:${pattern.backgroundSize}}` : "") +
    (dark ? `.stage .text,.stage .rich,#stage .text,#stage .rich,.inner-frame>span{color:#f1f5f9}.stage a:not(.btn):not(.card),#stage a:not(.btn):not(.card){color:#93c5fd}` : "");
  const homeLink = o.home ? `<a class="home" href="${esc(o.home.href)}">← ${esc(o.home.name)}</a>` : "";
  const jumpHref = (a: JumpTarget): string | null => {
    if (a.kind === "openUrl") return safeHref(a.url);
    if (canvas && a.kind === "jumpToWidget") return all.has(a.widgetId) ? `#w=${encodeURIComponent(a.widgetId)}` : null;
    if (canvas && a.kind === "jumpToPoint") return `#x=${Math.round(num(a.x, 0, -1e7, 1e7))}&y=${Math.round(num(a.y, 0, -1e7, 1e7))}&z=${num(a.zoom, 1, 0.02, 16)}`;
    if (a.kind === "jumpToWidget") return all.has(a.widgetId) ? anchor(sectionOf(a.widgetId) ?? null) : null;
    if (a.kind === "openBoard") {
      const h = o.boardHref?.(a) ?? null;
      return h && (safeHref(h) || /^\.\.\/[A-Za-z0-9_-]+\/index\.html(#[A-Za-z0-9_=&%-]*)?$/.test(h)) ? h : null;
    }
    const f = topFrames.find((f) => a.x >= f.x && a.y >= f.y && a.x <= f.x + f.w && a.y <= f.y + f.h);
    return f ? anchor(f.id) : null;
  };

  // text links to boards (D69): this board → a jump on the page, another board → what the caller says
  const resolveRich: RichHref = (raw) => {
    const t = parseBoardHref(raw);
    if (!t) return null;
    const h = t.boardId === o.boardId ? (t.widgetId ? jumpHref({ kind: "jumpToWidget", widgetId: t.widgetId }) : "#") : jumpHref({ kind: "openBoard", ...t });
    return h ? { href: h, external: /^https?:/i.test(h) } : null;
  };

  const widgetHtml = (w: WidgetData, ox: number, oy: number): string => {
    const box = `left:${px(w.x - ox)};top:${px(w.y - oy)};width:${px(w.w)};height:${px(w.h)}${w.rotation ? `;transform:rotate(${num(w.rotation, 0, -360, 360)}deg)` : ""}`;
    // only values from the style table reach the page (old boards may hold anything)
    const st = cleanStyle(w.style);
    const kind = st.fontFamily ?? boardFont ?? "sans";
    fontUse.set(kind, (fontUse.get(kind) ?? false) || st.fontWeight === "bold");
    const auto = st.fontSize === "auto" ? autoFontSize(String(w.text ?? ""), w.w, w.h) : undefined;
    const tcss = cssText(textCss(w.type, st, boardFont, auto));
    const va = st.verticalAlign ?? (w.type === "shape" ? "middle" : "top");
    switch (w.type) {
      case "sticky":
        return `<div class="w sticky va-${va}" style="${box};background:${color(st.fill, "#fde68a")};${tcss}"><span>${linkText(w.text)}</span></div>`;
      case "text": {
        const r = rich.get(w.id);
        return r ? `<div class="w rich" style="${box};${tcss}">${richToHtml(r, resolveRich)}</div>` : `<div class="w text" style="${box};${tcss}">${linkText(w.text)}</div>`;
      }
      case "shape": {
        // the same outline and text box as the editor (shapes.ts)
        const kind = (SHAPE_KINDS as readonly string[]).includes(String(w.props.shape)) ? String(w.props.shape) : "rect";
        const tail = (CALLOUT_TAILS as readonly string[]).includes(String(w.props.tail)) ? String(w.props.tail) : undefined;
        const sw = st.strokeWidth ?? 2;
        const dash = DASH[st.strokeStyle ?? "solid"];
        const [bx, by, bw, bh] = shapeTextBox(kind, tail);
        const svg = `<svg class="shape-svg" width="${px(w.w)}" height="${px(w.h)}" viewBox="0 0 ${w.w} ${w.h}"><path d="${shapePath(kind, w.w, w.h, tail)}" fill="${fillWithOpacity(st.fill ?? "#bfdbfe", st.fillOpacity)}" stroke="${sw > 0 ? (st.stroke ?? "#334155") : "none"}" stroke-width="${sw}"${dash ? ` stroke-dasharray="${dash.split(" ").map((n) => Number(n) * Math.max(1, sw / 2)).join(" ")}"` : ""} stroke-linejoin="round"/></svg>`;
        return `<div class="w shape" style="${box};overflow:visible">${svg}<div class="shape-text va-${va}" style="left:${bx * 100}%;top:${by * 100}%;width:${bw * 100}%;height:${bh * 100}%;${tcss}"><span>${linkText(w.text)}</span></div></div>`;
      }
      case "image": {
        const src = String(w.props.src ?? "");
        const path = /^\/assets\/[0-9a-f]{64}$/.test(src) ? o.imagePath(src) : /^https?:\/\//i.test(src) ? src : null;
        if (!path) return "";
        if (path !== src) images.add(src);
        return `<div class="w" style="${box}"><img class="img" src="${esc(path)}" alt="${esc(w.props.alt)}" loading="lazy"></div>`;
      }
      case "button": {
        const href = jumpHref(w.props.action as JumpTarget);
        const ext = (w.props.action as JumpTarget | undefined)?.kind === "openUrl";
        return `<a class="w btn" style="${box}${st.fill ? `;background:${st.fill}` : ""};${tcss}" href="${esc(href ?? "#")}"${ext ? ' rel="noopener noreferrer nofollow" target="_blank"' : ""}>${esc(w.props.label || "ボタン")}</a>`;
      }
      case "frame":
        return `<div class="w inner-frame" style="${box};overflow:visible${st.fill ? `;background:${st.fill}` : ""}"><span style="${cssText({ fontFamily: textCss("frame", st, boardFont).fontFamily ?? "" })}">${esc(w.props.title)}</span></div>`;
      case "ink": {
        const pts = (Array.isArray(w.props.points) ? w.props.points : []).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
        return `<svg class="w" style="${box};overflow:visible" viewBox="0 0 ${w.w} ${w.h}"><path d="${inkPath(pts)}" fill="none" stroke="${color(w.props.color, "#111")}" stroke-width="${num(w.props.width, 3, 0.5, 200)}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      }
      case "chat":
        return `<div class="w live" style="${box}"><h4>${esc(w.props.title || "チャット")}</h4><p class="muted">チャットは元のボードで参加できます。</p></div>`;
      case "calendar": {
        const evs = o.events?.get(w.id) ?? [];
        const when = (e: StaticEvent) =>
          e.allDay ? e.startsAt.toISOString().slice(0, 10) : `${e.startsAt.toISOString().slice(0, 16).replace("T", " ")} (UTC)`;
        const dot = (e: StaticEvent) => {
          const c = PALETTE.find((p) => p.id === e.color);
          return c ? `<span class="ev-dot" style="background:${c.strong}"></span>` : "";
        };
        const list = evs.length ? `<ul>${evs.map((e) => `<li>${dot(e)}${esc(when(e))} ${esc(e.title)}</li>`).join("")}</ul>` : `<p class="muted">予定はありません。</p>`;
        return `<div class="w live" style="${box}"><h4>${esc(w.props.title || "カレンダー")}</h4>${list}</div>`;
      }
      case "todo": {
        const items = sortedTodoItems(w.items);
        const done = items.filter((i) => i.done).length;
        const list = items.length
          ? `<ul class="todo">${items.map((i) => `<li class="${i.done ? "done" : ""}"><span class="box">${i.done ? "☑" : "☐"}</span> ${esc(i.text)}${i.due ? ` <span class="muted">(${esc(i.due)})</span>` : ""}</li>`).join("")}</ul>`
          : `<p class="muted">項目はありません。</p>`;
        return `<div class="w live" style="${box}"><h4>${esc(w.props.title || "チェックリスト")} <span class="muted">${done}/${items.length}</span></h4>${list}</div>`;
      }
      case "vote": {
        const opts = Array.isArray(w.props.options) ? (w.props.options as { id: string; label: string }[]) : [];
        const tally = o.polls?.get(w.id);
        const total = tally ? Object.values(tally).reduce((a, b) => a + b, 0) : 0;
        const li = opts
          .map((op) => {
            const n = tally?.[op.id] ?? 0;
            const bar = tally ? `<span class="bar" style="width:${total ? Math.round((n / total) * 100) : 0}%"></span>` : "";
            return `<li>${esc(op.label)}${tally ? ` <span class="muted">${n} 票</span>${bar}` : ""}</li>`;
          })
          .join("");
        return `<div class="w live" style="${box}"><h4>${esc(w.props.question || "投票")}</h4><ul class="vote">${li}</ul>${tally ? "" : `<p class="muted">投票は元のボードでできます。</p>`}</div>`;
      }
      case "timer": {
        const label = w.props.mode === "stopwatch" ? "ストップウォッチ" : "タイマー";
        const ms = w.props.mode === "stopwatch" ? 0 : num(w.props.durationMs, 0, 0, 24 * 3600_000);
        return `<div class="w live timer" style="${box}"><h4>${label}</h4><div class="t">${formatDuration(ms)}</div></div>`;
      }
      case "plugin":
        return `<div class="w live" style="${box}"><h4>プラグイン</h4><p class="muted">この部品は元のボードで使えます。</p></div>`;
      case "embed": {
        const url = String(w.props.url ?? "");
        if (!url) return "";
        const frame = w.props.mode === "frame" ? embedFrameUrl(url, o.embedHosts ?? []) : null;
        if (frame)
          return `<div class="w" style="${box}"><iframe src="${esc(frame)}" title="${esc(url)}" loading="lazy" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" allow="fullscreen; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`;
        const href = safeHref(url);
        return href ? `<a class="w card" style="${box}" href="${esc(href)}" rel="noopener noreferrer nofollow" target="_blank"><strong>${esc(new URL(href).hostname)}</strong><span class="muted">${esc(href)}</span></a>` : "";
      }
      case "reply": {
        const p = replyProps(w);
        if (p.deleted) return `<div class="w reply deleted" style="${box}">(削除された返信)</div>`;
        const imgs = (p.images ?? [])
          .map((h) => {
            const src = `/assets/${h}`;
            const path = /^[0-9a-f]{64}$/.test(h) ? o.imagePath(src) : null;
            if (!path) return "";
            if (path !== src) images.add(src);
            return `<img src="${esc(path)}" alt="" loading="lazy">`;
          })
          .join("");
        let card = "";
        if (p.link?.boardId) {
          const h = jumpHref({ kind: "openBoard", boardId: p.link.boardId, ...(p.link.widgetId ? { widgetId: p.link.widgetId } : {}) });
          card = h ? `<a class="rcard" href="${esc(h)}">${esc(p.link.title || "ボード")}</a>` : "";
        } else if (p.link) {
          const href = safeHref(p.link.url);
          let thumb = "";
          if (p.link.imageAssetId && /^[0-9a-f]{64}$/.test(p.link.imageAssetId)) {
            const src = `/assets/${p.link.imageAssetId}`;
            const path = o.imagePath(src);
            if (path) {
              if (path !== src) images.add(src);
              thumb = `<img src="${esc(path)}" alt="" loading="lazy">`;
            }
          }
          card = href ? `<a class="rcard" href="${esc(href)}" rel="noopener noreferrer nofollow" target="_blank">${thumb}<strong>${esc(p.link.title || p.link.siteName || href)}</strong><span>${esc(p.link.siteName ?? "")}</span></a>` : "";
        }
        const when = new Date(w.createdAt);
        const date = `${when.getMonth() + 1}/${when.getDate()}`;
        return `<div class="w reply" style="${box};background:${replyFill(p.color)}"><div class="rtext">${linkText(p.text)}</div>${imgs ? `<div class="rimgs">${imgs}</div>` : ""}${card}<div class="rby">${esc(p.author?.name ?? "")} · ${date}${p.editedAt ? " (編集済み)" : ""}</div></div>`;
      }
      default:
        return "";
    }
  };

  const connectorsIn = (ids: Set<string>, ox: number, oy: number) => {
    const lines: string[] = [];
    const markers: [Cap, string][] = [];
    for (const c of all.values()) {
      if (c.type !== "connector") continue;
      const from = c.props.from as ConnectorEnd;
      const to = c.props.to as ConnectorEnd;
      if (!(from?.id && ids.has(from.id)) && !(to?.id && ids.has(to.id))) continue;
      // the same line as in the editor (connector-geometry.ts), moved to the section's origin
      const g = connectorGeometry(c, all);
      const col = lineColor(c.props.color);
      const width = num(c.props.width, 2, 0.5, 40);
      const [sc, ec] = capsOf(c.props);
      markers.push([sc, col], [ec, col]);
      const dash = DASH[String(c.props.dash ?? "solid")];
      lines.push(
        `<g transform="translate(${-ox} ${-oy})"><path d="${g.d}" fill="none" stroke="${col}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash.split(" ").map((n) => Number(n) * Math.max(1, width / 2)).join(" ")}"` : ""}${sc !== "none" ? ` marker-start="url(#${capMarkerId(sc, col)})"` : ""}${ec !== "none" ? ` marker-end="url(#${capMarkerId(ec, col)})"` : ""}/>` +
          (typeof c.props.label === "string" && c.props.label
            ? `<text x="${g.mid.x}" y="${g.mid.y}" text-anchor="middle" dominant-baseline="central" font-size="13" fill="${col}" stroke="#fff" stroke-width="4" paint-order="stroke">${esc(c.props.label)}</text>`
            : "") +
          `</g>`,
      );
    }
    return lines.length ? `<svg class="lines" width="1" height="1"><defs>${capMarkerDefs(markers)}</defs>${lines.join("")}</svg>` : "";
  };

  const stage = (members: WidgetData[], x: number, y: number, w: number, h: number) => {
    const ids = new Set(members.map((m) => m.id));
    const sorted = [...members].sort((a, b) => (a.z < b.z ? -1 : 1));
    return `<div class="fit"><div class="stage" data-w="${Math.ceil(w)}" data-h="${Math.ceil(h)}" style="width:${px(w)};height:${px(h)}">${sorted.map((m) => widgetHtml(m, x, y)).join("")}${connectorsIn(ids, x, y)}</div></div>`;
  };

  const fonts = (): StaticFont[] => [...fontUse].map(([kind, bold]) => ({ kind, bold }));
  if (canvas) return { html: canvasPage(), images: [...images], fonts: fonts() };

  /** The whole board on one stage, with the pan/zoom script and a list of frames to jump to. */
  function canvasPage(): string {
    const items = [...all.values()].filter((w) => w.type !== "connector");
    const pad = 80;
    const ox = items.length ? Math.min(...items.map((w) => w.x)) - pad : 0;
    const oy = items.length ? Math.min(...items.map((w) => w.y)) - pad : 0;
    const W = items.length ? Math.max(...items.map((w) => w.x + w.w)) + pad - ox : 800;
    const H = items.length ? Math.max(...items.map((w) => w.y + w.h)) + pad - oy : 600;
    const sorted = [...items].sort((a, b) => (a.type === "frame") !== (b.type === "frame") ? (a.type === "frame" ? -1 : 1) : a.z < b.z ? -1 : 1);
    // where the view can jump: frames, and widgets that buttons jump to
    const targetIds = new Set(frames.map((f) => f.id));
    for (const w of items) {
      const a = w.type === "button" ? (w.props.action as JumpTarget | undefined) : undefined;
      if (a?.kind === "jumpToWidget" && all.has(a.widgetId)) targetIds.add(a.widgetId);
    }
    const rects: Record<string, number[]> = {};
    for (const id of targetIds) {
      const w = all.get(id)!;
      rects[id] = [w.x - ox, w.y - oy, w.w, w.h].map((n) => Math.round(n));
    }
    const data = JSON.stringify({ r: rects }).replace(/</g, "\\u003c");
    const listed = frames.filter((f) => f.props.showInToc !== false);
    const nav = listed.length
      ? `<select class="ctl" aria-label="フレームへ移動"><option value="">フレームへ移動…</option>${listed.map((f) => `<option value="${esc(f.id)}">${esc(f.props.title || "無題")}</option>`).join("")}</select>`
      : "";
    return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
${o.description ? `<meta name="description" content="${esc(o.description)}">` : ""}
<meta property="og:title" content="${esc(o.title)}">
<!--hiroba-fonts-->
<style>${CSS}${CANVAS_CSS}${bodyFont}${bgCss}</style>
</head>
<body class="canvas">
<header class="bar">${homeLink}<h1>${esc(o.title)}</h1>${nav}<button class="ctl" data-zoom="out" aria-label="縮小">−</button><button class="ctl" data-zoom="in" aria-label="拡大">+</button><button class="ctl" data-zoom="all">全体</button></header>
<main id="vp"><div id="stage" data-w="${Math.ceil(W)}" data-h="${Math.ceil(H)}" data-ox="${Math.round(ox)}" data-oy="${Math.round(oy)}" style="width:${px(W)};height:${px(H)}">${sorted.map((w) => widgetHtml(w, ox, oy)).join("")}${connectorsIn(new Set(items.map((w) => w.id)), ox, oy)}</div></main>
<footer class="note">Hiroba から書き出し${o.generatedAt ? ` (${esc(o.generatedAt)})` : ""} · ドラッグで移動、ホイール・ピンチで拡大縮小</footer>
<script type="application/json" id="targets">${data}</script>
<script>${PANZOOM_JS}</script>
</body>
</html>
`;
  }

  const descendants = (frameId: string) => [...all.values()].filter((w) => w.type !== "connector" && w.id !== frameId && sectionOf(w.id) === frameId);
  const sections = topFrames.map(
    (f) => `<section id="s-${esc(f.id)}"><h2>${esc(f.props.title || "無題")}</h2>${stage(descendants(f.id), f.x, f.y, f.w, f.h)}</section>`,
  );
  const loose = [...all.values()].filter((w) => w.type !== "connector" && w.type !== "frame" && !owner.has(w.id));
  if (loose.length) {
    const x = Math.min(...loose.map((w) => w.x)) - 20;
    const y = Math.min(...loose.map((w) => w.y)) - 20;
    const r = Math.max(...loose.map((w) => w.x + w.w)) + 20;
    const b = Math.max(...loose.map((w) => w.y + w.h)) + 20;
    sections.push(`<section id="s-rest">${topFrames.length ? "<h2>その他</h2>" : ""}${stage(loose, x, y, r - x, b - y)}</section>`);
  }
  const toc =
    topFrames.length > 1 ? `<nav class="toc">${topFrames.map((f) => `<a href="#s-${esc(f.id)}">${esc(f.props.title || "無題")}</a>`).join("")}</nav>` : "";

  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
${o.description ? `<meta name="description" content="${esc(o.description)}">` : ""}
<meta property="og:title" content="${esc(o.title)}">
<!--hiroba-fonts-->
<style>${CSS}${bodyFont}${bgCss}</style>
</head>
<body>
<header class="site">${homeLink}<h1>${esc(o.title)}</h1></header>
${toc}
${sections.join("\n")}
<footer>Hiroba から書き出し${o.generatedAt ? ` (${esc(o.generatedAt)})` : ""}</footer>
<script>${FIT_JS}</script>
</body>
</html>
`;
  return { html, images: [...images], fonts: fonts() };
}

/** One board in a site of several boards (D70). */
export interface SiteBoard {
  slug: string;
  title: string;
  description?: string;
}

/** The front page of a site of several boards (D70): the site's name and a list of its boards, the first one leading. */
export function renderSiteIndex(o: { name: string; boards: SiteBoard[]; generatedAt?: string }): string {
  const items = o.boards
    .map(
      (b, i) =>
        `<li${i === 0 ? ' class="first"' : ""}><a href="${esc(b.slug)}/index.html"><strong>${esc(b.title)}</strong>${b.description ? `<span class="muted">${esc(b.description)}</span>` : ""}</a></li>`,
    )
    .join("");
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.name)}</title>
<meta property="og:title" content="${esc(o.name)}">
<style>${CSS}main{max-width:900px;margin:0 auto;padding:0 16px 24px}ul.boards{list-style:none;padding:0;display:grid;gap:12px}ul.boards a{display:flex;flex-direction:column;gap:4px;background:#fff;border-radius:12px;box-shadow:0 1px 2px rgba(0,0,0,.08);padding:14px 16px;color:inherit;text-decoration:none}ul.boards a:hover{box-shadow:0 2px 8px rgba(0,0,0,.14)}ul.boards li.first a{border-left:4px solid #2563eb}</style>
</head>
<body>
<header class="site"><h1>${esc(o.name)}</h1></header>
<main><ul class="boards">${items}</ul></main>
<footer>Hiroba から書き出し${o.generatedAt ? ` (${esc(o.generatedAt)})` : ""}</footer>
</body>
</html>
`;
}
