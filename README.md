# Hiroba

マウス・キーボード・タッチで部品 (付箋、テキスト、画像、ボタンなど) を自由に置ける、
セルフホスト型の共同編集キャンバス兼サイトビルダー。

- 設計書: [docs/DESIGN.md](docs/DESIGN.md)
- 実装メモ: [M0 (技術検証)](docs/M0-REPORT.md) / [M1 (MVP)](docs/M1-NOTES.md) / [M2 (整理と部品・サイト化)](docs/M2-NOTES.md) / [M3 (公開編集と連携)](docs/M3-NOTES.md) / [M4 (発表・型・やりとり)](docs/M4-NOTES.md) / [M5 (通知・繰り返し・プラグイン・1 コンテナ)](docs/M5-NOTES.md) / [M9 (チェックリスト・投票・タイマー)](docs/M9-NOTES.md) / [M10 (メール通知・ボード間リンク・ダークモード)](docs/M10-NOTES.md) / [M11 (付箋の返信)](docs/M11-NOTES.md)
- ライセンス: [MIT](LICENSE)

## できること

- 無限キャンバスに付箋・テキスト (見出し・太字・リスト・リンク)・図形・手描き・画像・ジャンプボタン・フレームを配置
- PC (マウス・キーボード) とスマホ・タブレット (タッチ) の両方で編集
- リアルタイム共同編集と、他の人のカーソル表示
- アカウント、ボードの作成と共有 (非公開 / リンクを知っている人が閲覧)、招待リンク、メンバーと権限
- 画像のアップロード (選択・ドラッグ&ドロップ・貼り付け)。位置情報などのメタデータは自動で削除
- ジャンプボタンと URL (`#x=..&y=..&z=..` / `#w=<id>`) で、キャンバス内の特定の場所へ移動
- チャット (部品ごとに別の部屋)、カレンダー (月・週表示、.ics 書き出し)、部品同士をつなぐ矢印
- ミニマップ、フレームから作る目次、履歴 (自動保存と、過去の状態への復元)
- **公開ページ**: ボードを `https://<ドメイン>/s/<名前>` で誰でも見られるサイトとして公開。検索エンジンやリンクのプレビューにも内容が出る。スマホでは記事のように縦に並べて表示。管理者はサイトのトップページ (`/`) に設定できる
- **誰でも書けるボード**: ログインしていない人もゲストとして書き込める公開ボード。書ける場所 (フレーム) やできること (チャット・画像) をボードごとに設定。書き込みの一括取り消し、締め出し、通報で荒らしに対応
- 埋め込み (YouTube・Vimeo・Google マップ、ほかのページはリンクカード)。URL を貼り付けるだけで置ける
- 外部カレンダー (Google カレンダー・iCloud・CalDAV) との双方向同期
- ボードの書き出し・読み込み (.zip)、管理画面 (ユーザー・ボード・通報・設定)、OpenID Connect によるシングルサインオン
- **プレゼン**: フレームを 1 枚ずつ全画面のスライドとして発表 (順番は目次で並べ替え)
- **テンプレート**: かんばん・ふりかえり・議事録・イベント告知サイトから始める。自分のボードをサーバー内のテンプレートとして公開したり、複製したりもできる
- **付箋の返信**: 付箋や画像などに付箋の形で返信・意見を付ける (右に並び、入れ子・たたむ・解決)。画像とリンクカード、「ボードに見せる / メンバーだけ」、場所に置くメモ
- **下書きモード**: 公開ページなどを「公開する」を押したときの状態だけ見せる。静的サイト (index.html と画像の zip) としての書き出しも
- **プラグイン**: 管理者が追加した部品 (他の人が作ったもの) を置ける。プラグインはボードから切り離された環境で動く ([作り方](plugins/README.md))
- 外部カレンダーは Google 側の変更も数秒で反映 (https で公開しているとき)。繰り返し予定は「この回だけ」「この回以降すべて」を選んで変更・削除できる
- **通知とメンション**: 返信で `@名前` と書くとその人に通知。自分の返信や部品への返信、見守っている部品への返信も右上のベルとメールに届く
- **発表者画面**: プレゼン中に別ウィンドウでメモ・次のスライド・経過時間を表示。ほかのメンバーは「一緒に見る」で発表者のスライドに追従
- **プラグインの配布**: カタログ (一覧の URL) や zip の URL からプラグインを追加・更新。ハッシュ (sha256) で中身を確かめられる
- **ボード間リンク**: ボタンから別のボード (のフレーム) へ移動。公開ページどうしをつないで 1 つのサイトにできる。目次に「このボードへのリンク」とリンク切れを表示
- **パン・ズームできる静的サイト**: ボードと同じ配置のまま、ドラッグ・ピンチで動かして見る 1 ページとして書き出し
- **テンプレートの配布**: テンプレートをファイルとして書き出し、ほかのサーバーで追加できる。カタログ (一覧の URL) から追加・更新も
- **見た目のカスタマイズ**: 8 色 + 白・灰・黒の塗りと文字色、文字の大きさ (自動も)・太字・斜体・揃え、5 つのフォント (ゴシック・明朝・丸ゴシック・手書き風・等幅、サーバーに同梱)、18 種類の図形と枠線、矢印の形 (直線・折れ線・曲線)・線種・両端の形・ラベル。書式のコピー・貼り付け (Ctrl+Alt+C / V)
- **カレンダーの追加機能**: 祝日などの iCal (.ics) の URL を読み取り専用で表示、.ics ファイルの読み込み、予定の色分け
- **サイトのブランド**: サイト名・ロゴ・アクセント色・favicon、公開ページのヘッダー・フッター、ページごとのリンクプレビュー画像
- **チェックリスト**: 項目の完了・並べ替え、担当者 (担当になった人に通知) と期限。付箋をまとめてチェックリストにできる
- **投票**: 選択肢から 1 つ (または複数) 選ぶ。記名・無記名、結果を見せる時期、締め切り、CSV 書き出し。公開ボードではゲストも 1 人 1 票
- **タイマー**: カウントダウンとストップウォッチ。全員の画面で同じ残り時間
- **リアクションとドット投票**: 付箋などに 👍 🎉 などを付ける。ドット投票で持ち点を配り、多い順に話し合う
- **メール通知**: メンション・返信・担当をメールでも (SMTP を設定したとき)。すぐ / 1 日 1 回まとめて / 送らない を人ごとに選べ、メールのリンクから止められる。パスワード再設定もメールで
- **本文中のボード間リンク**: テキストのリンクにボードの URL を貼るか行き先を選ぶと、別のボード (のフレーム) へ移れる。付箋などの文字の中の URL も押せる
- **つながったボードを 1 つの静的サイトに**: リンクでたどれる公開ボードを選んで、入口のページ付きの zip にまとめて書き出す
- **背景とグリッド**: ボードの背景色・模様 (点・線)・間隔を決め、部品をグリッドに合わせて置ける
- **ダークモード**: 画面の色を 端末に合わせる / ライト / ダーク から選べる (部品の色はそのまま)

## 自分のサーバーで動かす (Docker Compose)

必要なもの: Docker (Compose 付き) が動く Linux サーバー (2 vCPU / 2GB RAM 程度から)、そのサーバーを指すドメイン名。

```bash
git clone https://github.com/Kimu1109/Hiroba.git hiroba
```

```bash
cd hiroba && cp .env.example .env
```

`.env` の `HIROBA_DOMAIN` (例: `hiroba.example.com`) と `POSTGRES_PASSWORD` (長いランダムな文字列) を設定してから起動します。
小さなサイトなら、`.env` で `COMPOSE_FILE=docker-compose.lite.yml` の行を有効にすると、PostgreSQL のコンテナなし (アプリと Caddy だけ) で動きます (`POSTGRES_PASSWORD` は不要)。データベースはアプリに組み込まれ (PGlite)、画像と同じボリュームに保存されます。

```bash
docker compose up -d
```

`https://<HIROBA_DOMAIN>/` を開き、最初のアカウントを作成します (このアカウントが管理者になります)。
HTTPS の証明書は Caddy が自動で取得・更新します (サーバーのポート 80 と 443 を開けておいてください)。

### nginx・Apache の後ろで動かす / パスの下で公開する

すでに nginx や Apache が動いているサーバーでは、Caddy の代わりにそれらからアプリへつなげます。`https://example.com/hiroba/` のように、パスの下で公開することもできます。`.env` に次のように書きます。

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.proxy.yml
PUBLIC_URL=https://example.com/hiroba
```

アプリは `127.0.0.1:3000` で待ち受けるので、プロキシからそこへ転送します。WebSocket を通す設定が必要です。nginx と Apache の設定例は [`deploy/`](deploy/)、手順と注意点は [docs/REVERSE-PROXY.md](docs/REVERSE-PROXY.md) にあります。

- 新規登録は既定で閉じています。招待リンクを受け取った人は、そのリンクから登録できます。誰でも登録できるようにするには `.env` で `ALLOW_SIGNUP=true` にするか、管理画面 (`/admin` → 設定) で切り替えます。管理画面からユーザーを追加し、パスワード設定リンクを渡すこともできます。
- 手元で試すだけなら `HIROBA_DOMAIN=localhost` で動きます (ブラウザに証明書の警告が出ます)。

### コマンドでユーザーを作る

ログインせずに、サーバー上のコマンドでアカウントを作れます (最初の管理者を作るときや、管理者のパスワードを忘れたときなど)。

```bash
docker compose exec app node --import tsx apps/server/src/cli.ts user create --email you@example.com --name 名前 --admin
```

- パスワード設定リンク (24 時間有効、1 回だけ) が表示されるので、本人に渡します。`PUBLIC_URL` (`HIROBA_DOMAIN`) のアドレスで出ます
- その場でパスワードを決めるときは `--password-stdin` を付け、標準入力から渡します (`docker compose exec -T app ...` とし、`-T` を付けます)
- `--admin` を付けると管理者になります。付けなくても、最初のアカウントは管理者になります。`--name` を省くと、メールアドレスの @ より前が表示名になります
- **1 コンテナ構成 (`docker-compose.lite.yml`)** では、サーバーが動いている間は内蔵データベースに書き込めません。止めてから実行します:

```bash
docker compose stop app
```

```bash
docker compose run --rm app node --import tsx apps/server/src/cli.ts user create --email you@example.com --admin
```

```bash
docker compose start app
```

- 開発中は `npm run cli -w @hiroba/server -- user create --email ...` でも実行できます

### 任意の設定

`.env` に書いて `docker compose up -d` で反映します。詳しくは `.env.example` のコメントを見てください。

| 設定 | 使うとき |
|---|---|
| `OIDC_ISSUER` `OIDC_CLIENT_ID` `OIDC_CLIENT_SECRET` `OIDC_NAME` | 社内のアカウント (Google Workspace、Microsoft Entra ID、Keycloak など) でログインさせる。プロバイダにはリダイレクト URI `https://<ドメイン>/api/auth/oidc/callback` を登録 |
| `GOOGLE_CLIENT_ID` `GOOGLE_CLIENT_SECRET` | カレンダー部品を Google カレンダーとつなぐ。Google Cloud Console で Calendar API を有効にし、OAuth クライアント (ウェブアプリケーション) にリダイレクト URI `https://<ドメイン>/api/calendar/google/callback` を登録。iCloud・CalDAV は設定不要 (各自が App 用パスワードでつなぐ) |
| `SMTP_URL` `MAIL_FROM` | 通知をメールでも送る (例: `smtps://ユーザー:パスワード@smtp.example.com:465`)。`MAIL_FROM` は送信元 (既定 `Hiroba <hiroba@<ドメイン>>`)。未設定ならベルだけ。届いているかは管理画面の「メール」タブでテストメールを送って確かめる |
| `EMBED_ALLOWED_HOSTS` | YouTube などのほかに、iframe で表示してよいサイト |
| `NG_WORDS` | ゲストの名前に使わせない言葉 |
| `APP_SECRET` | IP アドレスのハッシュと、外部カレンダーの認証情報の暗号化に使う鍵。未設定なら自動で作ってデータベースに保存 |
| `IMPORT_MAX_MB` | 読み込めるボードの .zip の大きさ (既定 200MB) |
| `PUBLIC_URL` | 利用者が開く URL。`HIROBA_DOMAIN` から決まる `https://<ドメイン>` 以外にするとき (パスの下で公開するときなど) |
| `FONTS` | `system` にすると同梱のフォント (約 30MB) を配信せず、端末のフォントだけを使う |
| `TEMPLATE_CATALOGS` | 管理画面に最初から出しておくテンプレートのカタログ (https の URL、カンマ区切り)。書き方は [docs/M7-NOTES.md](docs/M7-NOTES.md) |
| `PLUGIN_CATALOGS` | 管理画面に最初から出しておくプラグインのカタログ (https の URL、カンマ区切り)。管理画面で変えるとそちらが優先 |

### バックアップと復元

```bash
./scripts/backup.sh
```

`./backups/hiroba-<日時>.tar` にデータベースと画像を保存し、直近 14 個を残します (1 コンテナ構成では、コピーの間の数秒アプリを止めます)。毎日自動で取るには cron に登録します (例は `scripts/backup.sh` の先頭にあります)。

```bash
./scripts/restore.sh backups/hiroba-20261210-031700.tar
```

### 更新

```bash
git pull && docker compose up -d --build
```

データベースの変更 (マイグレーション) は起動時に自動で適用されます。

## 開発

Node.js 22 以上が必要です。PostgreSQL は任意で、`DATABASE_URL` を設定しなければ組み込みのデータベース (`DATA_DIR/db`) を使います。

```bash
npm install
```

```bash
cp .env.example .env
```

`.env` の下のほう (local development only) を手元の PostgreSQL に合わせてから、2 つのターミナルで起動します。

```bash
npm run dev:server
```

```bash
npm run dev:web
```

http://localhost:5173 を開きます (API と同期は http://localhost:3000 のサーバーへ自動で中継されます)。

| コマンド | 内容 |
|---|---|
| `npm test` | 単体・結合テスト。PostgreSQL を使い、テストごとに一時データベースを作って消します (接続先は `TEST_DATABASE_URL`、既定は `postgres://hiroba:hiroba@127.0.0.1:5432/hiroba`。データベース作成権限が必要)。`TEST_DB=pglite npm test` なら PostgreSQL なしで、組み込みデータベースで同じテストを実行 |
| `npm run typecheck` | 型チェック |
| `npm start` | ビルドしてから、本番と同じ 1 プロセス構成で起動 |
| `npm run e2e -- --url http://localhost:3000` | ブラウザでの通し確認。空のデータベースで起動したサーバーに対して実行 (要 Playwright)。M2〜M11 の確認は `node e2e/m2.mjs` 〜 `node e2e/m11.mjs` |
| `node bench/render-bench.mjs` / `npx tsx bench/sync-bench.ts` | 描画・同期のベンチマーク |

構成:

```
packages/shared   ボードのデータモデル、スキーマ、書き込みルール、BoardGuard (サーバー側検証)
apps/server       Fastify (REST API) + Hocuspocus (/sync の WebSocket) + Web アプリの配信、PostgreSQL
apps/server/src/calsync   外部カレンダー同期 (Google / CalDAV、iCalendar)
apps/web          React クライアント (キャンバス、ログイン、ボード一覧、共有、管理画面)
plugins/          プラグインの作り方と見本
e2e/  bench/      通し確認とベンチマーク
```

## 操作

| 操作 | マウス / キーボード | タッチ |
|---|---|---|
| パン | 空白で Space+ドラッグ / ホイール / 手のひらツール (H) | 1 本指ドラッグ |
| ズーム | Ctrl+ホイール / `+` `-` / `0`=100% / `1`=全体 / `2`=選択範囲 | ピンチ |
| 付箋・テキスト・図形・ボタン・フレーム・ペン・画像 | `N` `T` `R` `B` `F` `P` `I` | ツールバー (図形などは「その他」) |
| 矢印・チャット・カレンダー・埋め込み | `L` (部品から部品へドラッグ) `M` `C` `E` (URL の貼り付けでも可) | 「その他」 |
| テキスト編集 | ダブルクリック / Enter。`# ` で見出し、`- ` で箇条書き、Ctrl+B で太字 | ダブルタップ |
| ボタンのジャンプ | 閲覧モードでクリック / 編集中は Ctrl+クリック | 閲覧モードでタップ |
| 画像 | ドラッグ&ドロップ / 貼り付け / `I` | ツールバーの「画像」 |
| その他 | Delete, 矢印, Ctrl+Z / Shift+Z / D / A, Ctrl+] / [, Ctrl+Shift+L (ロック) | 選択時のパネル |
