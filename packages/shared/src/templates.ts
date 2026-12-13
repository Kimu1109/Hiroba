/**
 * Built-in board templates (M4). Each one fills an empty board document with
 * ordinary widgets, so a board made from a template is checked and edited like
 * any other.
 */
import * as Y from "yjs";
import { createWidgetMap, getWidgetsMap, zBetween, type WidgetData } from "./model.ts";

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
}

type Block = { h: 1 | 2 | 3; text: string } | { p: string } | { ul: string[] };

/** Rich text (Tiptap / ProseMirror nodes as Yjs XML) from a few simple blocks. */
function richFrom(blocks: Block[]): Y.XmlFragment {
  const f = new Y.XmlFragment();
  const para = (t: string) => {
    const p = new Y.XmlElement("paragraph");
    if (t) p.insert(0, [new Y.XmlText(t)]);
    return p;
  };
  f.insert(
    0,
    blocks.map((b) => {
      if ("h" in b) {
        const h = new Y.XmlElement("heading");
        h.setAttribute("level", b.h as unknown as string);
        h.insert(0, [new Y.XmlText(b.text)]);
        return h;
      }
      if ("ul" in b) {
        const ul = new Y.XmlElement("bulletList");
        ul.insert(
          0,
          b.ul.map((t) => {
            const li = new Y.XmlElement("listItem");
            li.insert(0, [para(t)]);
            return li;
          }),
        );
        return ul;
      }
      return para(b.p);
    }),
  );
  return f;
}

type Spec = Partial<WidgetData> & { type: WidgetData["type"]; rich?: never; blocks?: Block[] };

class Builder {
  private z: string | undefined;
  readonly ids: string[] = [];
  constructor(
    private readonly doc: Y.Doc,
    private readonly by: string,
    private readonly now: number,
  ) {}

  add(s: Spec): string {
    const id = `t${Math.random().toString(36).slice(2, 10)}${this.ids.length.toString(36)}`;
    this.z = zBetween(this.z, undefined);
    const { blocks, ...rest } = s;
    const data: Omit<WidgetData, "id"> = {
      x: 0, y: 0, w: 160, h: 160, rotation: 0, locked: false, style: {}, props: {}, v: 1,
      createdBy: this.by, createdAt: this.now, updatedBy: this.by, updatedAt: this.now,
      ...rest,
      z: this.z,
    } as Omit<WidgetData, "id">;
    const m = createWidgetMap(data);
    if (blocks) m.set("rich", richFrom(blocks));
    getWidgetsMap(this.doc).set(id, m);
    this.ids.push(id);
    return id;
  }

  frame(title: string, x: number, y: number, w: number, h: number, order: number) {
    return this.add({ type: "frame", x, y, w, h, props: { title, showInToc: true, presentationOrder: order } });
  }
  sticky(text: string, x: number, y: number, fill = "#fde68a", w = 160, h = 120) {
    return this.add({ type: "sticky", x, y, w, h, text, style: { fill } });
  }
  text(blocks: Block[], x: number, y: number, w: number, h: number, fontSize = 18) {
    return this.add({ type: "text", x, y, w, h, style: { fontSize }, blocks });
  }
  todo(title: string, texts: string[], x: number, y: number, w = 420, h = 320) {
    let order: string | undefined;
    const items = Object.fromEntries(texts.map((text, i) => [`i${i}`, { text, done: false, order: (order = zBetween(order, undefined)) }]));
    return this.add({ type: "todo", x, y, w, h, props: { title }, items });
  }
  timer(minutes: number, x: number, y: number) {
    return this.add({ type: "timer", x, y, w: 260, h: 220, props: { mode: "countdown", durationMs: minutes * 60_000, state: "idle", elapsedMs: 0 } });
  }
  button(label: string, x: number, y: number, widgetId: string, w = 180) {
    return this.add({ type: "button", x, y, w, h: 48, props: { label, action: { kind: "jumpToWidget", widgetId } } });
  }
}

const TEMPLATES: (TemplateInfo & { build(b: Builder): void })[] = [
  {
    id: "kanban",
    name: "かんばん",
    description: "「やること・進行中・完了」の 3 列。付箋を動かして進み具合を共有",
    build(b) {
      b.text([{ h: 1, text: "かんばん" }, { p: "付箋をドラッグして列を移動します。" }], 0, -160, 700, 110, 18);
      const cols: [string, string][] = [["やること", "#fde68a"], ["進行中", "#bfdbfe"], ["完了", "#bbf7d0"]];
      cols.forEach(([title, fill], i) => {
        const x = i * 420;
        b.frame(title, x, 0, 380, 760, i);
        if (i === 0) {
          b.sticky("例: 資料を集める", x + 30, 40, fill, 320, 100);
          b.sticky("例: 日程を決める", x + 30, 160, fill, 320, 100);
        }
        if (i === 1) b.sticky("例: 企画書を書く", x + 30, 40, fill, 320, 100);
      });
    },
  },
  {
    id: "retro",
    name: "ふりかえり (KPT)",
    description: "Keep・Problem・Try の 3 つの枠と、時間を区切るタイマー・決まったことのチェックリスト",
    build(b) {
      b.text(
        [
          { h: 1, text: "ふりかえり" },
          { p: "日付:    参加者:" },
          { p: "進め方: タイマーで 5 分ずつ付箋を書き、上の「ドット投票」で話す付箋を選び、決まったことを右のチェックリストに書いて担当を付けます。" },
        ],
        0,
        -220,
        1180,
        170,
        18,
      );
      b.timer(5, 1300, -220);
      const cols: [string, string, string][] = [
        ["Keep (続けること)", "#bbf7d0", "うまくいったこと"],
        ["Problem (困ったこと)", "#fecaca", "うまくいかなかったこと"],
        ["Try (次にやること)", "#bfdbfe", "次に試すこと"],
      ];
      cols.forEach(([title, fill, hint], i) => {
        b.frame(title, i * 520, 0, 480, 600, i);
        b.sticky(hint, i * 520 + 30, 40, fill, 200, 120);
      });
      b.todo("決まったこと・次にやること", [""], 1580, 0, 420, 600);
    },
  },
  {
    id: "minutes",
    name: "議事録",
    description: "議題のメモ、決まったこと・宿題のチェックリスト (担当と期限)、話し合い用のチャット",
    build(b) {
      b.frame("議事録", 0, 0, 760, 900, 0);
      b.text(
        [
          { h: 1, text: "◯◯ 会議" },
          { p: "日時:    場所:    参加者:" },
          { h: 2, text: "議題" },
          { ul: ["", ""] },
        ],
        40,
        40,
        680,
        360,
        16,
      );
      b.todo("決まったこと・宿題 (担当と期限を付ける)", [""], 40, 440, 680, 420);
      b.add({ type: "chat", x: 820, y: 0, w: 360, h: 500, props: { title: "会議中のメモ・質問" } });
    },
  },
  {
    id: "event",
    name: "イベント告知サイト",
    description: "公開ページ向け。トップ・詳細・日程・質問の 4 画面と、移動ボタン・カレンダー・チャット",
    build(b) {
      const W = 960;
      const H = 600;
      const top = b.frame("トップ", 0, 0, W, H, 0);
      const about = b.frame("詳細", W + 120, 0, W, H, 1);
      const days = b.frame("日程", 0, H + 160, W, H, 2);
      const qa = b.frame("質問", W + 120, H + 160, W, H, 3);
      b.text([{ h: 1, text: "イベント名" }, { p: "ひとことで内容を紹介します。" }], 60, 60, 840, 200, 22);
      b.button("詳細を見る", 60, 320, about);
      b.button("日程", 260, 320, days, 140);
      b.button("質問する", 420, 320, qa, 140);
      b.text([{ h: 2, text: "どんなイベント?" }, { p: "ここに説明を書きます。" }, { ul: ["対象:", "持ち物:", "参加費:"] }], W + 180, 60, 840, 420);
      b.button("トップへ戻る", W + 180, H - 90, top);
      b.add({ type: "calendar", x: 60, y: H + 220, w: 640, h: 500, props: { title: "日程", view: "month" } });
      b.button("トップへ戻る", 740, H + 220, top);
      b.add({ type: "chat", x: W + 180, y: H + 220, w: 480, h: 480, props: { title: "質問・感想" } });
      b.button("トップへ戻る", W + 700, H + 220, top);
    },
  },
];

export const TEMPLATE_LIST: TemplateInfo[] = TEMPLATES.map(({ id, name, description }) => ({ id, name, description }));

/** Fill `doc` (expected empty) with a built-in template. Returns false for an unknown id. */
export function applyTemplate(doc: Y.Doc, id: string, by: string, now = Date.now()): boolean {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return false;
  doc.transact(() => t.build(new Builder(doc, by, now)));
  return true;
}
