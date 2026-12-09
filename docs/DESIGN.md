# UR Canvas Sites 設計書 (Draft v0.1)

> ステータス: **ドラフト**。§14「未決事項」の回答に応じて改訂する。
> 本書で「仮定」と書いた箇所は、未確認のまま置いた前提であり、変わる可能性がある。

---

## 1. 概要

### 1.1 コンセプト

マウスとキーボードだけで、無限に広いキャンバス上に **ウィジェット** (テキスト、ボタン、カレンダー、チャット、画像など) を自由に配置し、
複数人でリアルタイムに編集・閲覧できる **フリースタイル・サイトビルダー兼ホワイトボード**。

- 「誰でも描ける共有お絵かきボード」の **ウィジェット版**。線や絵だけでなく、*動く部品* を置ける。
- アイデア出し (ブレスト、ムードボード) と、その結果の共有・整理 (ポータルページ化) の両方に使う。
- **座標ジャンプボタン** で広いキャンバス内を移動でき、キャンバス自体が目次付きの「サイト」として機能する。
- **セルフホスト** 前提。`docker compose up` で自前サーバーに立てられる。

### 1.2 想定ユースケース

| # | ユースケース | 例 |
|---|---|---|
| U1 | ブレスト | 付箋・画像をペタペタ貼り、矢印で関係づける |
| U2 | 共有ポータル | チームの予定(カレンダー)、連絡(チャット)、リンク集を1枚に |
| U3 | 公開ボード | 誰でも書き込める寄せ書き・お絵かき広場 |
| U4 | プレゼン/案内 | ジャンプボタンでエリア間を移動しながら説明する |

### 1.3 用語

| 用語 | 意味 |
|---|---|
| ボード (Board) | 1 枚の無限キャンバス。共有・権限の単位 |
| ウィジェット (Widget) | ボード上に置かれる部品。位置・サイズ・種類・内容を持つ |
| ワールド座標 | ボード上の絶対座標 (px 相当, 原点はボード中央) |
| ビューポート | 利用者が今見ている範囲 `{x, y, zoom}` |
| フレーム (Frame) | 領域を区切るウィジェット。中のウィジェットをまとめて動かせる。ジャンプ先にもなる |
| ジャンプ | ビューポートを特定の座標 / ウィジェットへアニメーション移動させること |

---

## 2. スコープ

### 2.1 対象 (MVP〜v1)

- 無限キャンバス (パン・ズーム・選択・移動・リサイズ・回転・重なり順)
- 基本ウィジェット: テキスト / 付箋 / 図形・線・矢印 / 手描き / 画像 / ボタン / フレーム
- 拡張ウィジェット: カレンダー / チャット / 埋め込み (URL カード・iframe)
- 座標ジャンプ (ボタン、ブックマーク、URL ディープリンク、ミニマップ)
- リアルタイム共同編集・他者カーソル表示
- 認証・ボード単位の権限・共有リンク
- 画像アップロード (D&D, クリップボード貼り付け)
- 履歴 (Undo/Redo, スナップショットへの巻き戻し)
- セルフホスト一式 (Docker Compose)

### 2.2 対象外 (当面)

- ネイティブモバイルアプリ (Web はタッチ操作を最低限サポート)
- 独自ドメインごとの静的サイト書き出し (将来検討: §13)
- サードパーティ製ウィジェットの任意コード実行 (セキュリティ上、v1 では組み込みのみ)
- 複数サーバーにまたがる水平スケール (単一ノード前提。将来拡張は §11.4)

---

## 3. 機能要件

### 3.1 キャンバス操作

| 操作 | マウス | キーボード |
|---|---|---|
| パン | 空白ドラッグ(手のひらツール) / 中ボタン / Space+ドラッグ / ホイール | 矢印キー (選択なし時) |
| ズーム | Ctrl+ホイール / ピンチ | `+` `-` / `0`=100% / `1`=全体表示 / `2`=選択範囲へ |
| 選択 | クリック / Shift+クリックで追加 / 範囲ドラッグ | `Ctrl+A` / `Esc` で解除 / `Tab` で次のウィジェット |
| 移動 | ドラッグ (スナップ: グリッド・他ウィジェット端) | 矢印=1px, Shift+矢印=10px |
| 複製・削除 | Alt+ドラッグで複製 | `Ctrl+D` / `Delete` |
| コピペ | — | `Ctrl+C/X/V` (ボード間・外部テキスト/画像も可) |
| 重なり順 | 右クリックメニュー | `Ctrl+]` / `Ctrl+[` |
| グループ / ロック | 右クリックメニュー | `Ctrl+G` / `Ctrl+Shift+L` |
| Undo / Redo | — | `Ctrl+Z` / `Ctrl+Shift+Z` (自分の操作のみ取り消す) |
| ツール切替 | ツールバー | `V`選択 `H`手のひら `T`テキスト `N`付箋 `R`矩形 `L`線 `P`ペン `I`画像 `B`ボタン `F`フレーム |
| コマンドパレット | — | `Ctrl+K` (ウィジェット追加・ジャンプ先検索) |

- ズーム範囲: 5% 〜 800% (仮)
- 編集モードと閲覧モードを持つ。閲覧モードではウィジェットは固定され、ボタン・チャット等の *操作* のみ可能 (サイトとして振る舞う)。

### 3.2 ウィジェット一覧

| 種類 | 主な機能 | フェーズ |
|---|---|---|
| `text` | リッチテキスト (見出し・太字・リスト・リンク)。Markdown 風ショートカット | M1 |
| `sticky` | 付箋。色・自動フォントサイズ | M1 |
| `shape` | 矩形・楕円・ひし形など + 中にテキスト | M1 |
| `connector` | 線・矢印。ウィジェットにくっつき、移動に追従 | M2 |
| `ink` | 手描きストローク (筆圧対応、消しゴム) | M1 |
| `image` | アップロード画像。トリミング、代替テキスト | M1 |
| `button` | アクション付きボタン (§3.3) | M1 |
| `frame` | 領域。タイトル付き、子ウィジェットを内包、ジャンプ先・プレゼン順 | M2 |
| `calendar` | 月/週表示、予定の追加・編集、ICS 書き出し | M2 |
| `chat` | ボード内チャットルーム。発言者名・時刻・スクロール履歴 | M2 |
| `embed` | URL カード (OGP) / iframe 埋め込み (許可ドメインのみ) | M3 |
| `todo` / `vote` / `timer` 等 | 将来候補 | M3+ |

### 3.3 ボタンとジャンプ (整理機能の中核)

ボタンウィジェットはクリック時の **アクション** を持つ:

```ts
type ButtonAction =
  | { kind: "jumpToPoint";  x: number; y: number; zoom?: number }
  | { kind: "jumpToWidget"; widgetId: string; fit?: "contain" | "keepZoom" }
  | { kind: "openUrl";      url: string; newTab: boolean }
  | { kind: "jumpToBoard";  boardId: string; target?: JumpTarget };
```

- **推奨は `jumpToWidget`** (フレームを指す)。ジャンプ先を後から移動してもリンクが壊れない。
- ジャンプ先の指定 UI: ボタン設定から「ジャンプ先を選択」→ キャンバス上でクリックまたは範囲ドラッグ。
- ジャンプはイージング付きアニメーション (≈400ms)。ブラウザの戻る/進むでジャンプ前位置に戻れる (History API)。
- **ディープリンク**: `https://host/b/{boardId}#x=1200&y=-340&z=0.5` または `#w={widgetId}`。
- **ブックマーク / 目次**: ボード内のフレーム一覧をサイドパネルに表示し、クリックでジャンプ。
- **ミニマップ**: 右下に全体縮図と現在位置。ドラッグで移動。
- **開始位置**: ボードごとに「初期ビュー」を設定できる (トップページ相当)。

### 3.4 共同編集

- 同一ボードを開いている全員にリアルタイム反映 (目標: 同一リージョンで < 200ms)。
- 他者のカーソル・名前・選択中ウィジェットを表示。クリックでその人の視点へ追従 (Follow モード)。
- 同時編集の衝突は CRDT で自動マージ (§6)。テキストは文字単位でマージ。
- オフライン中の編集は再接続時に同期。

### 3.5 画像・ファイル

- 追加方法: ファイル選択 / ドラッグ&ドロップ / クリップボード貼り付け / URL 貼り付け (サーバー側で取得、オプション)。
- 対応形式: PNG, JPEG, GIF, WebP, SVG(サニタイズ後ラスタライズ)。上限 20MB/枚 (設定可)。
- サーバー側で EXIF 除去・縮小版 (256 / 1024 / 原寸) 生成。ズーム率に応じて解像度を切り替え。
- ファイルは内容ハッシュ (SHA-256) で保存し、重複を自動排除。

### 3.6 アカウント・権限・共有

- ロール: `owner` / `editor` / `viewer` (+ `commenter` は将来)。
- ボードの公開範囲: `private` / `link`(リンクを知っている人) / `public`(一覧に掲載)。
- 共有リンクにロールを付与 (`?invite=token`)。ゲスト (匿名) 参加の可否をボード単位で設定。
- ウィジェット単位のロック (`editor` でも動かせない。owner のみ解除)。
- 公開ボード向けモデレーション: レート制限、IP/ユーザー BAN、一括巻き戻し、編集可能エリアの制限 (仮)。

### 3.7 履歴

- Undo/Redo はクライアント内・自分の操作のみ。
- サーバーは一定間隔 (例: 10 分、または 500 更新毎) にスナップショットを保存し、任意時点へ巻き戻し可能 (owner)。
- 誰がいつどのウィジェットを作成/更新したかを記録 (`createdBy`, `updatedBy`)。

### 3.8 入出力

- ボード全体の JSON エクスポート / インポート (画像同梱 zip)。
- 選択範囲の PNG/SVG 書き出し。

---

## 4. 非機能要件

| 項目 | 目標 (仮) |
|---|---|
| 規模 | 1 ボード 5,000 ウィジェット・同時接続 50 人で快適に動作 |
| 描画 | 通常操作で 60fps。全体表示 (大量要素) でも 30fps 以上 |
| 初回表示 | 1,000 ウィジェットのボードで 2 秒以内に操作可能 |
| 同期遅延 | 同一 LAN/リージョンで p95 < 200ms |
| 可用性 | 単一ノード。障害時はバックアップからの復旧 (RPO 24h, 手動 RTO 1h) |
| 対応ブラウザ | 最新の Chrome / Edge / Firefox / Safari。タブレットのタッチ操作 |
| アクセシビリティ | キーボードのみで全操作可能、ウィジェットに代替テキスト |
| 国際化 | UI は日本語・英語 |
| サーバー要件 | 2 vCPU / 2GB RAM の VPS で小規模運用 (〜数十人) が可能 |

---

## 5. 全体アーキテクチャ

```
┌──────────────────────────── Browser ────────────────────────────┐
│  UI (React)                                                      │
│   ├─ Canvas Engine: カメラ / 空間インデックス / ヒットテスト     │
│   ├─ Render: DOM レイヤー(ウィジェット) + Canvas2D レイヤー(手描き) │
│   ├─ Widget Registry: 種類ごとの描画/編集/スキーマ               │
│   └─ Sync: Yjs Doc ── y-indexeddb (オフラインキャッシュ)         │
└─────────────┬───────────────────────────────┬────────────────────┘
              │ WebSocket (Yjs 差分 + Awareness) │ HTTPS (REST)
┌─────────────▼───────────────────────────────▼────────────────────┐
│ App Server (Node.js / TypeScript)                                 │
│   ├─ Realtime: Hocuspocus (Yjs サーバー) + 認可フック             │
│   ├─ REST API: 認証, ボード, 権限, アップロード, チャット履歴     │
│   └─ Worker: 画像変換, スナップショット, OGP 取得                 │
└──────┬──────────────────────┬──────────────────────┬─────────────┘
       │                      │                      │
  PostgreSQL            Object Storage          (Redis: 任意。
  (メタデータ,         (ローカル FS or          複数ノード化時の
   Yjs 更新/スナップ)    S3 互換 / MinIO)        Pub/Sub 用)
```

前段に Caddy (自動 HTTPS) を置く。

### 5.1 技術選定 (提案)

| 領域 | 選定 | 理由 / 代替案 |
|---|---|---|
| 言語 | TypeScript (フロント・サーバー共通) | 型・スキーマをクライアント/サーバーで共有できる |
| フロント | React + Vite | ウィジェットは複雑な UI (カレンダー/チャット) を持つため、コンポーネント指向が適する。代替: Svelte / SolidJS |
| 描画 | **DOM + CSS transform** (ウィジェット) + **Canvas2D** (手描き・グリッド・ミニマップ) | §5.2 参照 |
| リッチテキスト | Tiptap (ProseMirror) + y-prosemirror | Yjs と統合済み |
| 同期 | **Yjs** (CRDT) + Hocuspocus | 衝突解決・オフライン・Undo が揃う。代替: 自前 OT / Automerge / Liveblocks(SaaS のため不採用) |
| サーバー | Node.js + Fastify | Hocuspocus と同居 |
| DB | PostgreSQL (小規模向けに SQLite も選択可) | Drizzle ORM で両対応 |
| 画像処理 | sharp | 縮小・EXIF 除去・形式変換 |
| 認証 | ローカルアカウント (メール+パスワード / Passkey) + OIDC (任意) | セルフホスト先の既存 IdP と連携可能に |
| 配布 | Docker イメージ + docker-compose.yml | |

### 5.2 描画方式の判断

| 方式 | 長所 | 短所 |
|---|---|---|
| 全部 Canvas/WebGL | 大量要素でも高速 | カレンダー・チャット・テキスト入力を自前実装する必要があり重い |
| **全部 DOM** | 既存 UI 部品が使える、テキスト選択/IME/アクセシビリティが自然 | 要素数が多いと重い |
| **ハイブリッド (採用)** | 対話的ウィジェットは DOM、大量になりがちな手描き線は Canvas | レイヤー間の重なり順に制約 |

DOM の重さは次で抑える:

1. **ビューポートカリング**: R-tree (rbush) で画面内 + 余白分のウィジェットだけをマウントする。
2. **LOD (詳細度)**: ズーム < 0.3 ではウィジェットを中身なしの色付き矩形やサムネイルに置換。チャット/カレンダーは縮小時に静的プレビュー表示。
3. **カメラは親要素 1 つの `transform`** で動かし、子要素の再レンダリングを起こさない。
4. 手描きは「ink レイヤー」として Canvas に描くが、重なり順を保つため *ink ウィジェットごとの小 canvas* として DOM に置く方式も検討 (要検証: §14 Q-T1)。

---

## 6. データモデル

### 6.1 ボード文書 (Yjs ドキュメント、ボード 1 つ = Y.Doc 1 つ)

```
Y.Doc
 ├─ meta: Y.Map        { title, initialView: {x,y,zoom}, background, gridSize, schemaVersion }
 ├─ widgets: Y.Map<widgetId, Y.Map>   ← 各ウィジェット (下記)
 ├─ order: 各ウィジェットの zIndex は fractional index 文字列で持つ (並べ替えの衝突回避)
 └─ (テキスト本文は各ウィジェットの props 内の Y.XmlFragment)
```

### 6.2 ウィジェット共通スキーマ

```ts
interface WidgetBase {
  id: string;            // ULID
  type: WidgetType;      // "text" | "sticky" | "image" | "button" | ...
  x: number; y: number;  // ワールド座標 (左上)
  w: number; h: number;
  rotation: number;      // degree
  z: string;             // fractional index (例: "a0", "a0V")
  parentId?: string;     // 所属フレーム / グループ
  locked: boolean;
  style: { fill?: string; stroke?: string; opacity?: number; fontSize?: number; ... };
  props: Record<string, unknown>;   // 種類別 (下記)
  v: number;             // 種類ごとのスキーマバージョン (マイグレーション用)
  createdBy: string; createdAt: number;
  updatedBy: string; updatedAt: number;
}
```

種類別 `props` の例:

```ts
type TextProps     = { content: Y.XmlFragment; autoSize: boolean };
type ImageProps    = { assetId: string; alt: string; crop?: Rect };
type ButtonProps   = { label: string; action: ButtonAction; variant: "primary" | "ghost" };
type FrameProps    = { title: string; showInToc: boolean; presentationOrder?: number };
type InkProps      = { points: Float32Array /* x,y,pressure 列 */; color: string; width: number };
type CalendarProps = { view: "month" | "week"; calendarId: string };   // 予定本体は DB (§6.3)
type ChatProps     = { roomId: string; title: string };                // 発言本体は DB (§6.3)
type EmbedProps    = { url: string; mode: "card" | "iframe"; og?: OgData };
```

### 6.3 リレーショナル DB (PostgreSQL)

チャット発言やカレンダー予定は **件数が際限なく増える** ため、Y.Doc には入れず DB に置く
(Y.Doc に入れると初回ロードが重くなり、削除しても履歴が残るため)。

```
users            (id, email, display_name, password_hash, avatar_asset_id, created_at)
sessions         (id, user_id, expires_at, ...)
boards           (id, owner_id, title, visibility, allow_guest, thumbnail_asset_id, created_at, updated_at, deleted_at)
board_members    (board_id, user_id, role)
share_links      (token, board_id, role, expires_at, created_by)
yjs_updates      (board_id, seq, update BYTEA, created_at)          -- 追記ログ
yjs_snapshots    (board_id, id, state BYTEA, created_at, label)      -- 定期圧縮 + 巻き戻し点
assets           (id = sha256, mime, size, width, height, uploaded_by, created_at)
board_assets     (board_id, asset_id)                                 -- 参照管理 / GC 用
chat_messages    (id, room_id, board_id, user_id, body, created_at, edited_at, deleted_at)
calendar_events  (id, calendar_id, board_id, title, starts_at, ends_at, all_day, note, created_by, ...)
audit_log        (id, board_id, user_id, action, payload JSONB, ip, created_at)
bans             (board_id, subject_type, subject, reason, until)
```

### 6.4 座標系

- ワールド座標は IEEE754 double。原点 (0,0) は初期中心。理論上無限だが、精度劣化を避けるため ±1e7 に制限。
- 画面座標 ↔ ワールド座標: `screen = (world - camera.xy) * zoom`。
- ズームはカーソル位置を中心に行う。

---

## 7. 同期プロトコル

1. クライアントは `wss://host/sync` に接続し、`boardId` と認証トークン (Cookie) を送る。
2. サーバーの `onAuthenticate` フックで権限を確認。`viewer` は読み取り専用接続 (更新を拒否)。
3. Yjs の sync step1/2 で差分のみ交換。以降の編集は差分 update を配信。
4. **Awareness** でカーソル位置・選択・表示名・色を配信 (永続化しない)。
5. サーバーは update を `yjs_updates` に追記し、閾値で `yjs_snapshots` に圧縮。
6. **書き込み検証**: サーバー側でも update 適用後の文書を検証し、不正 (サイズ超過・ロック中ウィジェットの変更・スキーマ違反) なら拒否してクライアントを再同期させる。
   - 注: CRDT は本来「全て受け入れる」設計のため、サーバー側の拒否は完全には綺麗に扱えない。ロック等は主にクライアント側で強制し、サーバーはサイズ・レート・権限ロールの粗い検証に留める方針 (要議論 §14 Q-T2)。
7. チャット・カレンダーは同じ WebSocket 上の stateless メッセージ (Hocuspocus の custom message) で即時通知、取得・保存は REST。

---

## 8. ウィジェット拡張機構

新しいウィジェットを追加しやすくするため、種類ごとに定義オブジェクトを登録する。

```ts
interface WidgetDefinition<P> {
  type: string;
  version: number;
  defaultSize: { w: number; h: number };
  createProps(): P;
  migrate?(old: unknown, fromVersion: number): P;
  View: React.FC<{ widget: Widget<P>; mode: "edit" | "view"; zoom: number }>;   // 描画
  Preview?: React.FC<{ widget: Widget<P> }>;                                     // 低ズーム時
  Inspector?: React.FC<{ widget: Widget<P>; update: (p: Partial<P>) => void }>; // 設定パネル
  toolbarIcon: IconName;
  shortcut?: string;
  capabilities: { resizable: boolean; rotatable: boolean; editableText: boolean; interactiveInViewMode: boolean };
}
```

- v1 は **リポジトリ内の組み込みウィジェットのみ**。
- 将来、外部プラグインを許す場合は sandboxed iframe + postMessage API とする (任意 JS を同一オリジンで実行しない)。

---

## 9. API (REST 概要)

| メソッド | パス | 内容 |
|---|---|---|
| POST | `/api/auth/signup` `/login` `/logout` | 認証 |
| GET | `/api/me` | 自分の情報 |
| GET/POST | `/api/boards` | 一覧 / 作成 |
| GET/PATCH/DELETE | `/api/boards/:id` | メタ情報 |
| GET/PUT/DELETE | `/api/boards/:id/members` | メンバー・ロール |
| POST | `/api/boards/:id/share-links` | 共有リンク発行 |
| GET/POST | `/api/boards/:id/snapshots` | 履歴一覧 / 巻き戻し |
| GET | `/api/boards/:id/export` | JSON/zip 書き出し |
| POST | `/api/boards/import` | 取り込み |
| POST | `/api/assets` | 画像アップロード (multipart) |
| GET | `/assets/:hash/:size` | 画像配信 (長期キャッシュ) |
| GET/POST | `/api/chat/:roomId/messages?before=` | チャット履歴 / 投稿 |
| GET/POST/PATCH/DELETE | `/api/calendars/:id/events` | 予定 |
| GET | `/api/calendars/:id.ics` | ICS 配信 |
| GET | `/api/og?url=` | OGP 取得 (SSRF 対策必須) |
| WS | `/sync` | Yjs 同期 |

---

## 10. セキュリティ

| 脅威 | 対策 |
|---|---|
| XSS (テキスト・リンク・SVG) | リッチテキストはスキーマで許可ノードのみ。`javascript:` URL 禁止。SVG はサニタイズしラスタライズ。CSP 設定 |
| iframe 埋め込みの悪用 | `sandbox` 属性、許可ドメインのホワイトリスト (管理者設定) |
| SSRF (URL 画像/OGP 取得) | プライベート IP 帯拒否、リダイレクト回数・サイズ・タイムアウト制限 |
| アップロード悪用 | MIME 実体検査、サイズ・枚数上限、ユーザー毎容量クォータ |
| 荒らし (公開ボード) | レート制限 (操作数/秒、作成数/分)、BAN、巻き戻し、ゲストの書き込み領域制限 |
| 巨大文書 DoS | update サイズ上限、ボード毎ウィジェット数上限 |
| 認証 | Argon2id、セッション Cookie (HttpOnly, SameSite=Lax)、CSRF トークン、ログイン試行制限 |
| 権限昇格 | WS 接続時と REST 毎にロールを確認。viewer 接続の update は破棄 |

---

## 11. 運用 (セルフホスト)

### 11.1 構成

```yaml
# docker-compose.yml (概略)
services:
  app:      # Web + API + Realtime (単一プロセス)
    image: ur-canvas/app
    env_file: .env
    volumes: [ ./data/assets:/data/assets ]
  db:
    image: postgres:17
    volumes: [ ./data/pg:/var/lib/postgresql/data ]
  caddy:
    image: caddy:2
    ports: ["80:80", "443:443"]
```

最小構成として **SQLite + ローカルファイル** の単一コンテナモードも提供する (個人・小規模向け)。

### 11.2 設定 (環境変数の例)

`PUBLIC_URL`, `DATABASE_URL`, `STORAGE_DRIVER=fs|s3`, `S3_*`, `ALLOW_SIGNUP`, `ALLOW_GUEST`,
`MAX_UPLOAD_MB`, `EMBED_ALLOWED_HOSTS`, `OIDC_*`, `SMTP_*`(パスワードリセット用, 任意)

### 11.3 バックアップ・更新

- `pg_dump` + assets ディレクトリのバックアップスクリプトを同梱。
- DB マイグレーションは起動時に自動適用。ウィジェットスキーマは `v` によりクライアントで遅延マイグレーション。
- 管理画面: ユーザー管理、ボード一覧、ストレージ使用量、BAN 管理。

### 11.4 スケール拡張 (将来)

複数ノード化する場合は、Hocuspocus の Redis 拡張でノード間に更新を中継し、ボード単位のスティッキーセッションを使う。

---

## 12. 開発マイルストーン (案)

| フェーズ | 内容 | 完了条件 |
|---|---|---|
| **M0** 技術検証 | DOM 描画で 5,000 ウィジェットのパン/ズーム性能、Yjs 同期、ink の重なり順 | 性能目標を満たすプロトタイプ |
| **M1** MVP | キャンバス操作、text/sticky/shape/ink/image/button、ジャンプ & ディープリンク、リアルタイム同期、ローカルアカウント、Docker Compose | 2 人で同時にボードを作り共有できる |
| **M2** 整理と部品 | frame、connector、chat、calendar、ミニマップ、目次、閲覧モード、スナップショット | ポータルとして運用できる |
| **M3** 公開と運用 | 権限・共有リンク・ゲスト、モデレーション、embed、エクスポート、管理画面、OIDC | 公開ボードを安全に運用できる |
| M4+ | プレゼンモード、テンプレート、コメント、外部プラグイン、静的書き出し | — |

---

## 13. 将来構想

- **静的サイト書き出し**: 閲覧モードのボードを、そのままホスティング可能な静的 HTML として書き出す。
- **テンプレート**: よく使うレイアウト (かんばん、週次ふりかえり等) を配布。
- **プレゼンモード**: フレーム順にジャンプしてスライドとして使う。
- **ボード間リンクの網**: 複数ボードを相互リンクして大きなサイトを構成。

---

## 14. 未決事項 (要確認)

### 製品の方向性

- **Q-P1. 主な利用者は誰か。** 自分/身内の少人数、社内チーム、不特定多数の公開 (everyone draw のように誰でも書ける) のどれを主とするか。→ 認証・モデレーションの重さが大きく変わる。
- **Q-P2. 「サイト」としての性格はどの程度か。** 閲覧専用の訪問者に向けて公開ページとして見せる用途は重要か (閲覧モード・SEO・静的書き出しの優先度)。
- **Q-P3. 1 サーバー内のボード数。** 1 インスタンス = 1 つの巨大ボードか、ユーザーが複数ボードを作る形か。
- **Q-P4. チャットの性格。** ボード全体で 1 つの会話か、ウィジェットごとに独立したルームか (本書は後者を仮定)。
- **Q-P5. カレンダーの性格。** ボード内で完結する予定表か、Google カレンダー等の外部と同期したいか。
- **Q-P6. 手描きの重要度。** everyone draw 的な「お絵かき」は主機能か、補助機能か。

### 技術

- **Q-T1. 描画方式。** 本書はハイブリッド (DOM+Canvas) を提案。手描きの重なり順の実現方法は M0 で検証。
- **Q-T2. サーバー側の検証の強さ。** CRDT を使う以上、ロック等の強制はクライアント任せになる部分がある。公開ボードで厳密さが必要なら、サーバー権威型 (操作を検証してから配信) を検討。
- **Q-T3. 技術スタックの希望。** TypeScript/React/Node/PostgreSQL 以外の希望 (Go, Rust, Svelte 等) や、既に慣れている言語はあるか。
- **Q-T4. 想定サーバー。** VPS / 自宅サーバー / Raspberry Pi / Kubernetes 等。SQLite 単一コンテナモードの優先度に影響。
- **Q-T5. モバイル対応の程度。** スマホでは閲覧のみか、編集も必要か。

### その他

- **Q-O1. ライセンス・公開方針。** OSS として公開するか (AGPL / MIT 等)。
- **Q-O2. 名称。** 仮称「UR Canvas Sites」で良いか。
