# Hiroba 設計書 (v1.4)

> ステータス: **M3 実装済み**。実装メモ: [M0-REPORT.md](M0-REPORT.md) / [M1-NOTES.md](M1-NOTES.md) / [M2-NOTES.md](M2-NOTES.md) / [M3-NOTES.md](M3-NOTES.md)。
> 本書で「仮定」と書いた箇所は、未確認のまま置いた前提であり、変わる可能性がある。

## 0. 決定事項

| # | 論点 | 決定 | 設計への影響 |
|---|---|---|---|
| D1 | 主な利用者 | **全部。ボードごとに公開範囲を設定** (私的 / チーム / 匿名で誰でも書ける公開) | 権限モデルとモデレーションを中核機能に。サーバー側の書き込み検証を必須化 (§7) |
| D2 | サイト性 | **編集(作業場)と閲覧(公開サイト)が同じくらい重要** | 「公開ビュー」を独立した機能として設計 (§3.10) |
| D3 | 技術スタック | **TypeScript / React / Node.js / PostgreSQL / Yjs** (提案どおり) | §5.1 |
| D4 | 運用先 | **小さな VPS (1〜2 vCPU) + Docker Compose** | PostgreSQL 構成を標準に。SQLite 単一コンテナは後回し。メモリ節約策 (§11.5) |
| D5 | チャット | **ウィジェットごとに独立したルーム** | `ChatProps.roomId` をウィジェット作成時に発行 |
| D6 | カレンダー | **外部カレンダーと双方向同期** | 同期機構を設計 (§3.9)。M2 はボード内完結、M3 で同期 |
| D7 | 手描き | **補助機能** (囲む・矢印を描く程度) | ink はシンプルなペンのみ。お絵かき特化機能は作らない |
| D8 | スマホ | **タッチで編集もフル対応** | タッチ操作体系を定義 (§3.1.1)。UI はレスポンシブ必須 |
| D9 | 同期する外部カレンダー | **Google カレンダーと iCloud (CalDAV) が必須** | Outlook は対象外 (要望があれば将来) |
| D10 | 外部カレンダーとゲスト | **ゲストは閲覧のみ** | 予定の作成・編集はメンバー (editor 以上) に限定 |
| D11 | 公開ビューの反映 | **即時反映 (ライブ) が標準** | 下書き/公開モードはボードごとのオプション |
| D12 | 画像・iframe の配信ドメイン | **別ドメインを任意で設定可能** | `ASSETS_URL` 未設定なら同一オリジンで配信 (§10, §11.2) |
| D13 | トップページ `/` | **特定ボードの公開ビューを表示** | 管理画面で「トップボード」を指定。ボード一覧は `/boards` |
| D14 | ライセンス・名称 | **OSS (MIT)。名称は「Hiroba」(広場)** | リポジトリに `LICENSE` を置く。パッケージ名・イメージ名は `hiroba` |
| D15 | ボードの持ち方 | **1 ユーザーが複数ボードを作成できる** | ボード一覧 `/boards`、ボード作成・複製・削除 |
| D16 | 匿名ゲストの権限 | **ボードごとに設定。既定は「チャット可・画像アップロード不可・表示名は自由」** | `boards.guest_policy` (§3.6) |
| D17 | スマホの公開ビュー | **フレームを縦に並べるリフロー表示を提供** | §3.10.1 |
| D18 | 描画方式 (M0 で確定) | **DOM (画面内のみ) + ズーム 0.45 未満は Canvas。手描きはウィジェットごとの SVG** | §5.2。5,000 個で PC 平均 220fps 以上 |
| D19 | サーバー側検証 (M0 で確定) | **影 Doc 方式**。連続違反者は段階的に締め出す | §7。1 編集あたり p95 0.43ms |
| D20 | リッチテキストの保存形式 (M1) | **テキストウィジェットは `rich` (Y.XmlFragment、Tiptap/ProseMirror 形式)**。付箋・図形は従来の `text` (Y.Text) | 表示は fragment から直接描画 (innerHTML 不使用)。エディタは編集中のみ遅延読込 |
| D21 | `updatedBy` の検証 (M1) | **変更しないのは可、変更するなら本人に限る** | リッチテキストの編集は Tiptap が独立した update として送るため。なりすましは引き続き不可 |
| D22 | 巻き戻しの高速化 (M1) | **予備の影 Doc は作らない** | CPU は減らず (再構築を前倒しするだけ)、メモリがボード 3 コピーに増えるため。連続違反者の締め出しで上限を抑える |
| D23 | 招待リンク (M1) | **トークンは作成時に 1 回だけ表示、DB にはハッシュのみ** | 招待で権限が下がることはない。取り消し可 |
| D24 | 履歴 (M2) | **編集中は 10 分ごとに自動スナップショット (ボードあたり 50 個まで)、名前付きは削除しない。戻すのはオーナーのみ** | 復元は「今の状態をスナップショットと同じに編集する」前向きの変更として全員に届く。復元前の状態も自動で残す |
| D25 | チャットの書き込み (M2) | **ログインしているメンバー (閲覧者を含む) が書ける。ログインしていない人は読むだけ** | 自分の発言は削除可、オーナーは全発言を削除可。匿名ゲストの書き込みは M3 (public-edit) |
| D26 | カレンダー (M2) | **予定の編集は編集者以上。終日の予定は UTC の日付で保存** | 時刻のある予定は閲覧者のタイムゾーンで表示。.ics で書き出し可。外部同期は M3 |
| D27 | 矢印 (M2) | **端点はウィジェットに付く (動くと追従) か自由な点。形は毎回現在の位置から計算** | 保存する範囲 (x, y, w, h) は検証用の目安。ウィジェットを消すと付いている矢印も消える |
| D28 | 公開ページ (M2) | **公開範囲「公開ページ」+ URL (スラッグ)。タイトル・説明・OGP・本文をサーバーで HTML に埋め込む** | 編集が即時反映される「ライブ」のみ (D11 の下書き/公開モードは M3 で検討)。アプリ画面は noindex |
| D29 | 埋め込み (M3) | **iframe で表示するのは YouTube (youtube-nocookie)・Vimeo・Google マップの埋め込み URL と、管理者が `EMBED_ALLOWED_HOSTS` で許可したホストだけ。それ以外はリンクカード** | カードの内容はサーバーが取得 (公開アドレスのみ・ポート 80/443・リダイレクトごとに再検査・接続先 IP を固定・サイズと時間の上限)。サムネイルは再エンコードして自サーバーから配信し、閲覧者のブラウザはリンク先に接続しない。URL の貼り付けでも作れる |
| D30 | 書き出し・読み込み (M3) | **ボード 1 枚を .zip (Yjs 文書・チャット・予定・画像) で書き出す。読み込みは常に読み込んだ人がオーナーの新しい非公開ボード** | 書き出しはオーナー (と管理者) のみ。読み込み時は全ウィジェットを通常の検証にかけ、通らないものは数えて飛ばす。画像はアップロードと同じ処理を通す。チャットは発言者名だけ残す。上限は IMPORT_MAX_MB (既定 200) と展開後サイズの上限 |
| D31 | シングルサインオン (M3) | **汎用 OpenID Connect (認可コード + PKCE + state + nonce)。プロバイダは 1 つ。state は Cookie にも置き、一致しないと拒否** | 既存アカウントとのひも付けはプロバイダがメールアドレスを「確認済み」と言うときだけ。新規作成は OIDC_ALLOW_SIGNUP (既定 true)。SSO で作ったアカウントはパスワードなし (あとから設定可)。無効化したアカウントは SSO でも入れない |
| D32 | 外部カレンダー同期 (M3) | **ウィジェットごとに Google (OAuth・オフラインアクセス) / iCloud・CalDAV (App 用パスワード) をつなぐ。取得は 5 分ごと + 手動、ボードでの変更は約 1.5 秒後にまとめて送信。衝突は `updated` の新しい方 (LWW)、負けた版は calendar_sync_log へ** | 同期範囲は 30 日前〜1 年先。繰り返し予定は展開して取り込み、ボードでは読み取り専用 (例外インスタンスの編集は将来)。Google の push 通知 (webhook) は未実装でポーリングのみ。接続した人が編集権限を失うと停止。編集できない人には「タイトルのみ」「予定ありのみ」に絞れる。CalDAV の宛先は埋め込みと同じ SSRF 対策を通す |
| D33 | 公開範囲 (M3) | **非公開 / チーム (このサーバーにログインしている人は閲覧) / リンク共有 / 公開ページ / 公開・誰でも編集 の 5 種類。公開の 2 つは URL (スラッグ) 必須** | 「公開・誰でも編集」では、ログインしていない人はゲストとして D16 のポリシーの範囲で書ける。書ける場所は選んだフレームの中に限定できる |
| D34 | ゲストの身元 (M3) | **ランダムなトークンを Cookie で渡し、DB にはハッシュのみ。名前は自動生成 (変更可、NG ワードとスタッフを装う名前は拒否)** | カーソルの名前はサーバーが上書きする。ゲストの書き込みは 1 回 64KB、40 回/秒まで |
| D35 | 接続元 (IP) での措置 (M3) | **IP 単位の締め出し・一時停止は、ログインしていない人にだけかける** | 学校や会社では大勢が 1 つの IP を共有するため。IP はアプリ秘密鍵で HMAC してから保存・比較する |
| D36 | 書き込みの一括取り消し (M3) | **書き手ごとに、最初に書く直前のスナップショット (baseline) を取り、その人が触った部品だけをその状態に戻す** | 他の人の変更は残る。取り消しも前向きの変更 (D24 と同じ)。記録は消さずに「取り消し済み」とし、あとから締め出せる |
| D37 | 管理画面とパスワード (M3) | **メールは送らない。パスワードの設定・再設定リンクは管理者が発行して本人に渡す** | リンクは 1 回限り (新規 7 日、再設定 24 時間)。無効化したアカウントは全端末から即ログアウト、SSO でも入れない。`SMTP_*` は不要 |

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

- ネイティブモバイルアプリ (スマホ・タブレットは Web/PWA で編集までフル対応する)
- 本格的なお絵かき機能 (ブラシ種類、レイヤー、塗りつぶし等)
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

#### 3.1.1 タッチ操作 (D8)

| 操作 | ジェスチャ |
|---|---|
| パン | 1 本指ドラッグ (空白上) / 2 本指ドラッグ |
| ズーム | ピンチ |
| 選択 | タップ。長押しで範囲選択モード、もう 1 本指タップで追加選択 |
| 移動・リサイズ | 選択後にドラッグ / ハンドル (タッチ用に 44px 以上のヒット領域) |
| メニュー | 長押し or 選択時に浮かぶアクションバー (複製・削除・前面へ・ロック等) |
| Undo / Redo | 2 本指タップ / 3 本指タップ + 画面上ボタン |
| テキスト編集 | ダブルタップ。編集中はソフトキーボード表示に合わせてビューを自動スクロール |
| ペン | Apple Pencil 等のスタイラスは自動でペンツール扱い (指はパン) |

- 画面幅 < 768px ではツールバーを下部に、プロパティパネルをボトムシートに切り替える。
- PWA としてホーム画面に追加可能にし、オフライン編集にも対応する (y-indexeddb)。
- 編集モードと閲覧モードを持つ。閲覧モードではウィジェットは固定され、ボタン・チャット等の *操作* のみ可能 (サイトとして振る舞う)。

### 3.2 ウィジェット一覧

| 種類 | 主な機能 | フェーズ |
|---|---|---|
| `text` | リッチテキスト (見出し・太字・リスト・リンク)。Markdown 風ショートカット | M1 |
| `sticky` | 付箋。色・自動フォントサイズ | M1 |
| `shape` | 矩形・楕円・ひし形など + 中にテキスト | M1 |
| `connector` | 線・矢印。ウィジェットにくっつき、移動に追従 | M2 |
| `ink` | 手描きストローク (補助用: 色・太さ・消しゴムのみ) | M1 |
| `image` | アップロード画像。トリミング、代替テキスト | M1 |
| `button` | アクション付きボタン (§3.3) | M1 |
| `frame` | 領域。タイトル付き、子ウィジェットを内包、ジャンプ先・プレゼン順 | M2 |
| `calendar` | 月/週表示、予定の追加・編集、ICS 書き出し。外部カレンダーと双方向同期 (§3.9) | M2 (同期は M3) |
| `chat` | ウィジェットごとに独立したチャットルーム。発言者名・時刻・スクロール履歴 | M2 |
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
- ボードの公開範囲 (D1、ボードごとに設定):

| 公開範囲 | 閲覧 | 編集 | 想定 |
|---|---|---|---|
| `private` | メンバーのみ | メンバー (ロール次第) | 個人・身内 |
| `team` | インスタンスのログインユーザー全員 | メンバー | 社内・チーム |
| `link` | リンクを知っている人 | リンクに付与したロール | 限定共有 |
| `public-view` | 誰でも (一覧に掲載可) | メンバーのみ | 公開サイト |
| `public-edit` | 誰でも | 誰でも (匿名ゲスト含む) | everyone draw 型の広場 |

- 共有リンクにロールを付与 (`?invite=token`)。
- 匿名ゲストは初回アクセス時にランダムな表示名とゲスト ID (署名付き Cookie) を発行。チャット発言等はこの ID に紐づける。
- ゲストの権限はボードごとに設定する (D16)。`guest_policy` の既定値:

```jsonc
{
  "canEdit": false,          // public-edit ボードでのみ true にできる
  "canChat": true,           // チャット投稿
  "canUploadImage": false,   // 画像アップロード
  "canSetDisplayName": true, // 表示名の自由設定 (NG ワードフィルタあり)
  "editableFrameIds": [],    // 空 = ボード全体 (canEdit 時のみ有効)
  "canEditOthers": false     // 他人のウィジェットの編集・削除
}
```

- ゲストは外部カレンダーの予定を閲覧のみ (D10)。
- ウィジェット単位のロック (`editor` でも動かせない。owner / 管理者のみ解除)。**サーバー側で強制** (§7)。
- 公開ボード向けモデレーション (`public-edit` では必須):
  - レート制限 (操作数/秒、ウィジェット作成数/分、画像アップロード数/時)
  - ゲストが編集できる **エリア (フレーム) の指定**。指定外は閲覧のみ
  - ゲストによる他人のウィジェット編集・削除の禁止 (設定で切替)
  - BAN (ゲスト ID / ユーザー / IP)、特定ユーザーの変更をまとめて取り消す「一括巻き戻し」
  - 通報ボタンと管理者向け通報キュー

### 3.7 履歴

- Undo/Redo はクライアント内・自分の操作のみ。
- サーバーは一定間隔 (例: 10 分、または 500 更新毎) にスナップショットを保存し、任意時点へ巻き戻し可能 (owner)。
- 誰がいつどのウィジェットを作成/更新したかを記録 (`createdBy`, `updatedBy`)。

### 3.8 入出力

- ボード全体の JSON エクスポート / インポート (画像同梱 zip)。
- 選択範囲の PNG/SVG 書き出し。

### 3.9 カレンダー同期 (D6)

- **ボード内カレンダー** (M2): 予定は DB の `calendar_events` に保存。ICS URL で外部から購読も可能。
- **外部連携** (M3): カレンダーウィジェットに外部カレンダーを 1 つ以上接続し、双方向に同期する。
  - 対応先 (D9): **Google Calendar API** と **iCloud (CalDAV)** を必須とする。CalDAV 実装は汎用に作るため、Nextcloud / Fastmail 等も追加コストほぼなしで接続できる。Outlook (Microsoft Graph) は対象外。
  - iCloud は OAuth が無いため、Apple ID + **App 用パスワード** で接続する (接続画面に発行手順を案内)。サーバーは `caldav.icloud.com` からユーザー固有のホストを自動検出する。
  - 接続はウィジェットの owner/editor が自分のアカウントで行う。トークン・パスワードは暗号化して保存。
  - **ゲスト (匿名・viewer) は予定の閲覧のみ** (D10)。作成・編集・削除は editor 以上に限り、外部への書き込みもその操作者の権限で行う。
  - 同期方式:
    - 取得: (M3 の実装) 30 日前〜1 年先の範囲を 5 分ごと + 「今すぐ同期」で読み、差分をボードへ反映。Google は `singleEvents=true` で繰り返しを展開、CalDAV は `calendar-query` で取得して ical.js で展開。Google の push 通知 (webhook) と `syncToken` / `sync-collection` による差分取得は将来の最適化。
    - 送信: ボード上で作成・編集・削除された予定を即時に外部へ反映。外部 ID と ETag を保持。
    - 衝突: 両側で同時に変更された場合は **外部側の `updated` が新しい方を採用** (last-writer-wins)。上書きされた版は監査ログに残す。
  - 公開ボードでは、外部カレンダーの予定を「タイトルのみ表示」「空き/予定ありのみ表示」に絞れる (プライバシー対策)。
  - 接続したユーザーがボードを離れた・認可を取り消した場合は同期を停止し、ウィジェットに警告を表示。
- 繰り返し予定 (RRULE) は外部の定義を尊重する。M3 ではボード側では読み取り専用 (1 回だけの変更を例外 (EXDATE / 上書きインスタンス) として書き戻すのは将来)。

### 3.10 公開ビュー (サイトとしての表示) (D2)

編集用の画面とは別に、訪問者向けに最適化した **公開ビュー** を持つ。

- URL: `https://host/s/{slug}` (編集画面は `/b/{boardId}`)。slug はボードごとに設定。
- トップページ `/` には管理者が指定した **トップボード** の公開ビューを表示する (D13)。未指定時はログイン画面またはボード一覧 (`/boards`) へ。
- 表示内容: ウィジェットは固定。ボタン・リンク・チャット投稿・カレンダー閲覧など *操作* のみ可能。編集 UI・他者カーソルは非表示 (設定で表示も可)。
- 初回表示を軽くするため、サーバーが作成した **公開用スナップショット (JSON)** を HTTP で配信し CDN/ブラウザでキャッシュ。WebSocket は更新通知とチャット等のためだけに接続する。
- 標準は編集が即時反映される **ライブ** モード (D11)。ボードごとに、「公開」ボタンで反映する **下書き/公開の分離** モード (編集途中を見せない) へ切り替えられる。
- SEO: サーバー側でテキストウィジェットとフレーム見出しから `<title>`・`<meta description>`・OGP 画像 (初期ビューのサムネイル) と、クローラー向けのテキスト版 HTML を出力。
- ナビゲーション: フレーム一覧から自動生成する目次メニュー、初期ビュー、ジャンプボタン、ディープリンクにより「ページ」のように回遊できる。
- スマホでは下記のリフロー表示を提供する (D17)。

#### 3.10.1 スマホ向けリフロー表示 (D17)

- 画面幅 < 768px で公開ビューを開くと、**フレームを縦に並べた「記事」形式** で表示する。上部の切替ボタンでキャンバス表示にも戻れる。
- 並び順: フレームの `presentationOrder`、未設定なら上→下・左→右の位置順。目次はページ内リンクになる。
- 各フレームは画面幅に合わせて縮小表示。縮小で文字が小さくなりすぎる (実効 12px 未満) 場合は、フレーム内のウィジェットを上→下の順で 1 列に並べ直して表示する。
- フレームに属さないウィジェットは「その他」として末尾にまとめる (ボード設定で非表示も可)。
- ジャンプボタンは、リフロー表示では対応するフレームへのスクロールに変換する。
- 編集画面には影響しない (表示専用の変換)。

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

### 5.1 技術選定 (D3 で確定)

| 領域 | 選定 | 理由 / 代替案 |
|---|---|---|
| 言語 | TypeScript (フロント・サーバー共通) | 型・スキーマをクライアント/サーバーで共有できる |
| フロント | React + Vite | ウィジェットは複雑な UI (カレンダー/チャット) を持つため、コンポーネント指向が適する。代替: Svelte / SolidJS |
| 描画 | **DOM + CSS transform** (ウィジェット) + **Canvas2D** (手描き・グリッド・ミニマップ) | §5.2 参照 |
| リッチテキスト | Tiptap (ProseMirror) + y-prosemirror | Yjs と統合済み |
| アイコン | [Tabler Icons](https://tabler.io/icons) (`@tabler/icons-react`) | 線の太さを揃えた (1.75) 一式で統一。絵文字・記号は使わない (`apps/web/src/icons.tsx`) |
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
4. 手描きは **ウィジェットごとの SVG** として DOM に置く (D18)。他のウィジェットと同じ重なり順に従い、拡大しても線がぼやけない。
5. ズーム 0.45〜0.72 では影などの重い装飾を省き、表示範囲に入ったウィジェットのマウントは `startTransition` で中断可能にする (M0 で効果を確認)。

M0 の計測 (5,000 ウィジェット) では、Canvas への切替なしだとズームアウト時に最大 0.9 秒止まった。詳細は [M0-REPORT.md](M0-REPORT.md) §2。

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

> **M1 で実装済み** (`apps/server/src/migrations.ts`): `users`, `sessions` (トークンの SHA-256 のみ保存), `boards`,
> `board_members`, `invites` (下表の `share_links` に相当、トークンはハッシュのみ), `board_docs` (各ボードの最新の Yjs 状態のみ),
> `assets`, `board_assets`。`yjs_updates` / `yjs_snapshots` (履歴・巻き戻し) は M2、それ以外は各機能のマイルストーンで追加する。

```
users            (id, email, display_name, password_hash, avatar_asset_id, created_at)
sessions         (id, user_id, expires_at, ...)
guests           (id, display_name, created_at, last_seen_at, ip_hash)
boards           (id, owner_id, title, slug, visibility, guest_policy JSONB, publish_mode, published_snapshot_id,
                  thumbnail_asset_id, created_at, updated_at, deleted_at)
board_members    (board_id, user_id, role)
share_links      (token, board_id, role, expires_at, created_by)
yjs_updates      (board_id, seq, update BYTEA, created_at)          -- 追記ログ
yjs_snapshots    (board_id, id, state BYTEA, created_at, label)      -- 定期圧縮 + 巻き戻し点
assets           (id = sha256, mime, size, width, height, uploaded_by, created_at)
board_assets     (board_id, asset_id)                                 -- 参照管理 / GC 用
chat_messages    (id, room_id, board_id, user_id, body, created_at, edited_at, deleted_at)
calendar_events  (id, calendar_id, board_id, title, starts_at, ends_at, all_day, tz, rrule, note,
                  source, external_id, external_etag, external_updated_at, created_by, updated_at, deleted_at)
calendar_links   (id, calendar_id, provider, account_user_id, credentials_enc BYTEA, remote_calendar_id,
                  sync_token, privacy_mode, last_synced_at, status)   -- 外部カレンダー接続 (§3.9)
reports          (id, board_id, widget_id, reporter, reason, status, created_at)  -- 通報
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
   - M1 では最新状態のみを `board_docs` に保存する (最後の編集から 2 秒、最長 10 秒ごと。終了時は即保存)。追記ログとスナップショットは M2。
6. **書き込み検証 (D1 により必須)**: 匿名ゲストが書き込める公開ボードがあるため、サーバーはクライアントを信用しない。
   - Hocuspocus の `beforeHandleMessage` で、受け取った update を **影の Y.Doc (サーバー保持の最新状態の複製)** に仮適用し、変化したウィジェット ID とキーを抽出する。
   - 次の規則に照らして検証する:
     - ロール: viewer は全て拒否
     - ロック中ウィジェット、および他人のウィジェット (ゲスト制限設定時) の変更は拒否
     - ゲスト編集エリア外の座標への作成・移動は拒否
     - サイズ上限 (update バイト数、テキスト長、ウィジェット数) とレート制限
     - スキーマ検証 (zod で種類別 props を検査)
   - 違反時は update を破棄し、そのクライアントに **サーバー状態からの再同期** を送る (クライアントのローカル変更は巻き戻る)。違反が続く接続は切断し監査ログへ。
   - 本体と影をずらさないため、合格した update はフック内で同期的に本体へ適用する (Hocuspocus による再適用は Yjs 上で何も起きない)。
   - 巻き戻し (影の再構築) はボードの大きさに比例し、5,000 ウィジェットで約 190ms かかる。このため **同じユーザーの 2 回目以降の違反は 2 秒、4 秒…最大 5 分の接続拒否** とする (M3 で IP 単位にも拡張)。
   - 1 update のサイズ上限はロール別: メンバー 16MB (取り込み・オフライン後の同期のため)、ゲスト 64KB。
   - 合格した update のみ本番 Doc に適用・配信・永続化する。
   - 性能: 影 Doc への適用は差分のみのため軽い。大量の違反でも CPU を消費しないよう、レート制限を検証より先に行う。
   - M0 でこの方式の実現性 (変更抽出の正確さ、Y.Doc のメモリ量) を検証する。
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
| POST/DELETE | `/api/calendars/:id/links` | 外部カレンダー接続 / 解除 (OAuth 開始) |
| POST | `/api/calendars/webhook/google` | Google の変更通知受信 |
| GET | `/s/:slug` | 公開ビュー (SSR の HTML) |
| GET | `/api/public/:slug/snapshot` | 公開用スナップショット (キャッシュ可) |
| POST | `/api/boards/:id/publish` | 下書きを公開 |
| POST | `/api/boards/:id/revert-user` | 特定ユーザー/ゲストの変更を一括巻き戻し |
| GET/POST | `/api/reports` | 通報一覧 / 通報 |
| GET | `/api/og?url=` | OGP 取得 (SSRF 対策必須) |
| WS | `/sync` | Yjs 同期 |

---

## 10. セキュリティ

| 脅威 | 対策 |
|---|---|
| XSS (テキスト・リンク・SVG) | リッチテキストはスキーマで許可ノードのみ。`javascript:` URL 禁止。SVG はサニタイズしラスタライズ。CSP 設定。`ASSETS_URL` で画像・iframe を別ドメインから配信すると更に安全 (任意, D12) |
| iframe 埋め込みの悪用 | `sandbox` 属性、許可ドメインのホワイトリスト (管理者設定) |
| SSRF (URL 画像/OGP 取得) | プライベート IP 帯拒否、リダイレクト回数・サイズ・タイムアウト制限 |
| アップロード悪用 | MIME 実体検査、サイズ・枚数上限、ユーザー毎容量クォータ |
| 荒らし (公開ボード) | レート制限 (操作数/秒、作成数/分)、BAN、巻き戻し、ゲストの書き込み領域制限 |
| 巨大文書 DoS | update サイズ上限、ボード毎ウィジェット数上限 |
| 認証 | Argon2id、セッション Cookie (HttpOnly, SameSite=Lax)、CSRF トークン、ログイン試行制限 |
| 権限昇格 | WS 接続時と REST 毎にロールを確認。全 update をサーバーで検証 (§7) |
| 外部カレンダー認証情報の漏洩 | OAuth トークン・CalDAV パスワードは `APP_SECRET` 由来の鍵で AES-GCM 暗号化して保存。最小スコープで認可 |
| 公開ボードでの個人情報露出 | 外部カレンダーの表示モード制限 (§3.9)、画像の EXIF 除去、ゲストの IP は保存時にハッシュ化 |

---

## 11. 運用 (セルフホスト)

### 11.1 構成

```yaml
# docker-compose.yml (概略)
services:
  app:      # Web + API + Realtime (単一プロセス)
    image: hiroba/app
    env_file: .env
    volumes: [ ./data/assets:/data/assets ]
  db:
    image: postgres:17
    volumes: [ ./data/pg:/var/lib/postgresql/data ]
  caddy:
    image: caddy:2
    ports: ["80:80", "443:443"]
```

標準構成は上記 (PostgreSQL + ローカルファイル + Caddy) とする (D4)。
**SQLite 単一コンテナモード** は需要があれば M4 以降で提供する。

### 11.2 設定 (環境変数の例)

`PUBLIC_URL`, `ASSETS_URL`(任意: 画像用の別ドメイン, D12), `DATABASE_URL`, `DATA_DIR`, `ALLOW_SIGNUP`, `MAX_UPLOAD_MB`, `IMPORT_MAX_MB`,
`APP_SECRET`(任意: 未設定なら生成して DB に保存), `NG_WORDS`, `EMBED_ALLOWED_HOSTS`, `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` / `OIDC_NAME` / `OIDC_ALLOW_SIGNUP`,
`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`(カレンダー同期, 任意)。説明はリポジトリの `.env.example`。S3 などの外部ストレージは未実装 (画像は `DATA_DIR`)

### 11.3 バックアップ・更新

- `pg_dump` + assets ディレクトリのバックアップスクリプトを同梱。
- DB マイグレーションは起動時に自動適用。ウィジェットスキーマは `v` によりクライアントで遅延マイグレーション。
- 管理画面: ユーザー管理、ボード一覧、ストレージ使用量、BAN 管理。

### 11.4 スケール拡張 (将来)

複数ノード化する場合は、Hocuspocus の Redis 拡張でノード間に更新を中継し、ボード単位のスティッキーセッションを使う。

### 11.5 小さな VPS での運用 (D4)

2GB RAM 程度を前提に、次でメモリと CPU を抑える。

- 接続者がいなくなったボードの Y.Doc (本番 + 影) は 60 秒後にメモリから解放する。
- 公開ビューの閲覧者は Y.Doc を読み込まず、キャッシュ済みスナップショットを配信する (閲覧者が多くても負荷が増えにくい)。
- 画像変換は同時実行数 1〜2 のキューで処理し、sharp のスレッド数を制限する。
- 外部カレンダー同期はジョブキュー (PostgreSQL ベースの `pg-boss` 等。Redis 不要) で間隔を分散して実行する。
- Node.js のヒープ上限 (`--max-old-space-size`) とコンテナのメモリ上限を compose で設定する。
- 目安: 同時編集 50 人 / 公開ビュー閲覧 数百人 / ボード数 数百 を 2 vCPU・2GB で処理できることを M1 の負荷試験で確認する。

---

## 12. 開発マイルストーン

M0 (技術検証)、M1 (MVP)、M2、M3 は完了。

| フェーズ | 内容 | 完了条件 |
|---|---|---|
| **M0** 技術検証 ✅ | DOM 描画で 5,000 ウィジェットのパン/ズーム性能 (PC・スマホ両方)、Yjs 同期、影 Doc によるサーバー検証、ink の重なり順 | 性能目標を満たすプロトタイプ |
| **M1** MVP ✅ | キャンバス操作 (マウス・キーボード・タッチ)、text/sticky/shape/ink/image/button、ジャンプ & ディープリンク、リアルタイム同期 + サーバー検証、ローカルアカウント、`private`/`link` 公開範囲、Docker Compose | 2 人で PC とスマホから同時にボードを作り共有できる |
| **M2** 整理と部品・サイト化 ✅ | frame、connector、chat (ウィジェット毎ルーム)、calendar (ボード内)、ミニマップ、目次、**公開ビュー** (`public-view`, slug, SSR/OGP, スマホ向けリフロー表示)、スナップショット | 作ったボードを公開サイトとして見せられる |
| **M3** 公開編集と連携 ✅ | `team`/`public-edit`、匿名ゲスト、モデレーション一式、**外部カレンダー双方向同期**、embed、エクスポート、管理画面、OIDC | 誰でも書ける公開ボードを安全に運用できる |
| M4+ | プレゼンモード、テンプレート、コメント、外部プラグイン、静的書き出し、SQLite モード、公開ページの下書きモード (D11)、Google の変更通知 (webhook)、繰り返し予定の例外編集 | — |

---

## 13. 将来構想

- **静的サイト書き出し**: 閲覧モードのボードを、そのままホスティング可能な静的 HTML として書き出す。
- **テンプレート**: よく使うレイアウト (かんばん、週次ふりかえり等) を配布。
- **プレゼンモード**: フレーム順にジャンプしてスライドとして使う。
- **ボード間リンクの網**: 複数ボードを相互リンクして大きなサイトを構成。

---

## 14. 未決事項

なし。M0 で確定した技術方式は §0 の D18・D19 を参照。M1 への申し送り事項は [M0-REPORT.md](M0-REPORT.md) §6。
