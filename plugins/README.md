# Hiroba プラグインの作り方

プラグインは、ボードに置ける新しい部品です。管理者が **管理画面 → プラグイン** から zip を追加すると、全ボードのツールバーの「プラグイン」から使えるようになります。見本: [`examples/vote`](examples/vote) (投票)。

## zip の中身

| ファイル | 内容 |
|---|---|
| `manifest.json` | `id` (英小文字・数字・ハイフン、40 文字まで)、`name`、`description`、`version` (`1.0.0` の形)、`width` / `height` (置いたときの大きさ) |
| `index.html` | 部品の中身。スクリプトとスタイルはこのファイルに直接書く (512KB まで) |

同じ `id` で新しい zip を追加すると上書き (アップグレード) になります。

## できること・できないこと

プラグインは、ボードとは切り離された環境で動きます。

- `sandbox="allow-scripts"` の iframe の中 (自分専用のオリジン)。ボードの画面・Cookie・ほかの部品には触れない
- ネットワークに一切つながらない (`connect-src 'none'`)。外部のスクリプト・画像・フォントも読めない。画像は `data:` URL で埋め込む
- フォーム送信・ポップアップ・別ウィンドウは使えない (`<form>` の submit イベントは起きないので、ボタンと Enter キーで処理する)
- 自分の部品のデータ (JSON、32KB まで) を読み書きできる。データはボードと一緒に保存・同期・履歴管理され、サーバーが大きさを検査する

## ボードとのやりとり (postMessage、`hiroba-plugin/1`)

すべてのメッセージに `api: "hiroba-plugin/1"` を付けます。受け取るときは `event.source === parent` を確かめてください。

| 向き | メッセージ | 意味 |
|---|---|---|
| プラグイン → ボード | `{ type: "ready" }` | 準備ができた。これを送ると `init` が届く |
| ボード → プラグイン | `{ type: "init", data, canEdit, mode }` | 今のデータと、この人が編集できるか (`mode` は `"edit"` / `"view"`) |
| ボード → プラグイン | `{ type: "data", data }` | ほかの人がデータを変えた |
| プラグイン → ボード | `{ type: "setData", data }` | データをまるごと置き換える (編集できる人のときだけ反映) |

同時に 2 人が `setData` すると、あとから届いた方が残ります (数を数えるなど、取り合いになりやすいデータは工夫が必要です)。

```js
const API = "hiroba-plugin/1";
let data = {};
addEventListener("message", (e) => {
  if (e.source !== parent || e.data?.api !== API) return;
  if (e.data.type === "init" || e.data.type === "data") { data = e.data.data; render(); }
});
parent.postMessage({ api: API, type: "ready" }, "*");
function save() { parent.postMessage({ api: API, type: "setData", data }, "*"); }
```
