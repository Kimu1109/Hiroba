# nginx・Apache の後ろで動かす / パスの下で公開する

同梱の Caddy を使わず、すでに動いている nginx や Apache などのリバースプロキシの後ろで Hiroba を動かせます。
`https://example.com/hiroba/` のように、ドメインの一部のパス (ベースパス) の下で公開することもできます。

## 1. 公開する URL を決める

`.env` の `PUBLIC_URL` に、利用者が開く URL を書きます。**パスもここで決まります。**

| 公開のしかた | `PUBLIC_URL` |
|---|---|
| ドメイン全体 | `https://hiroba.example.com` |
| パスの下 | `https://example.com/hiroba` |
| もっと深いパス | `https://example.com/apps/hiroba` |

画面のリンク・API・リアルタイム同期 (WebSocket)・画像・招待リンク・パスワード再設定のリンク・公開ページの URL・ログイン用の Cookie は、すべてこのパスの下になります。
パスに使えるのは英数字と `. _ ~ -` だけです。

## 2. アプリをプロキシ向けに起動する (Docker Compose)

`.env` に次の行を書きます (PostgreSQL 構成の例)。

```ini
COMPOSE_FILE=docker-compose.yml:docker-compose.proxy.yml
PUBLIC_URL=https://example.com/hiroba
POSTGRES_PASSWORD=<長いランダムな文字列>
```

1 コンテナ構成なら `COMPOSE_FILE=docker-compose.lite.yml:docker-compose.proxy.yml` にします (`POSTGRES_PASSWORD` は不要)。

```bash
docker compose up -d
```

`docker-compose.proxy.yml` を足すと、Caddy は起動せず、アプリが `127.0.0.1:3000` で待ち受けます。
ポートは `APP_PORT`、待ち受けるアドレスは `APP_BIND` で変えられます。
プロキシが別のマシンにあるときだけ `APP_BIND` を変えてください。そのときは、ファイアウォールでプロキシ以外からの接続を止めてください (アプリはプロキシが付ける `X-Forwarded-For` を利用者の IP アドレスとして信じるため)。

Docker を使わない場合は、`PUBLIC_URL` を設定して `npm run start` などでアプリを起動し、そのポートにプロキシします。

## 3. プロキシを設定する

設定例はリポジトリの [`deploy/nginx.conf`](../deploy/nginx.conf) と [`deploy/apache.conf`](../deploy/apache.conf) にあります。どちらも `https://example.com/hiroba/` の例です。

プロキシに必要なことは 3 つです。

1. **WebSocket を通す**: 共同編集は `<パス>/sync` への WebSocket 接続を使います。通らないと「接続中…」のままになります。
2. **長くつながったままにする**: ボードは開いている間ずっと接続を保ちます (アプリが 25 秒ごとに ping を送ります)。読み取りのタイムアウトは 60 秒以上にしてください (例では 1 時間)。
3. **大きなアップロードを許す**: ボードの読み込み (.zip) は既定で 200MB (`IMPORT_MAX_MB`)、画像は 20MB (`MAX_UPLOAD_MB`) まで送られます。

### nginx

`http { }` の中に `map` を、`example.com` の `server { }` の中に `location` を書きます。

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

location = /hiroba {
    return 301 /hiroba/;
}

location /hiroba/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
    client_max_body_size 200m;
}
```

`proxy_pass` の最後にスラッシュを付けない形 (パスをそのまま渡す) を勧めますが、`proxy_pass http://127.0.0.1:3000/;` (パスを取り除いて渡す) でも動きます。アプリはどちらの形のリクエストも受け付けます。

### Apache httpd 2.4

モジュール `proxy` `proxy_http` `proxy_wstunnel` `headers` を有効にし (`a2enmod proxy proxy_http proxy_wstunnel headers`)、`example.com` の `<VirtualHost *:443>` の中に書きます。

```apache
RedirectMatch 301 ^/hiroba$ /hiroba/

ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto "https"
ProxyTimeout 3600

ProxyPass        /hiroba/sync ws://127.0.0.1:3000/hiroba/sync
ProxyPass        /hiroba/     http://127.0.0.1:3000/hiroba/
ProxyPassReverse /hiroba/     http://127.0.0.1:3000/hiroba/

<Location /hiroba/>
    LimitRequestBody 209715200
</Location>
```

WebSocket の行 (`/hiroba/sync`) は、ほかの `ProxyPass` より前に書いてください。

### ドメイン全体で公開するとき

`PUBLIC_URL=https://hiroba.example.com` にし、上の例の `/hiroba/` を `/` に読み替えます (`location = /hiroba` と `RedirectMatch` の行は不要です)。

### 自分で動かしている Caddy

```caddy
example.com {
	handle /hiroba/* {
		reverse_proxy 127.0.0.1:3000
	}
	redir /hiroba /hiroba/
}
```

## 4. 外部サービスに登録する URL

パスの下で公開するときは、外部サービスに登録するリダイレクト URI にもパスが入ります。

| 機能 | 登録する URI |
|---|---|
| シングルサインオン (OIDC) | `https://example.com/hiroba/api/auth/oidc/callback` |
| Google カレンダー連携 | `https://example.com/hiroba/api/calendar/google/callback` |

## 5. うまく動かないとき

| 症状 | 確かめること |
|---|---|
| 画面が真っ白、またはファイルが 404 | `PUBLIC_URL` のパスとプロキシの `location` / `ProxyPass` のパスが同じか |
| 「接続中…」のまま編集できない | WebSocket (`<パス>/sync`) がプロキシを通っているか。nginx は `Upgrade` と `Connection` ヘッダー、Apache は `proxy_wstunnel` と `/hiroba/sync` の行 |
| 1 分ほどで接続が切れる | プロキシの読み取りタイムアウト (nginx `proxy_read_timeout`、Apache `ProxyTimeout`) |
| ボードの読み込みが 413 エラー | nginx `client_max_body_size`、Apache `LimitRequestBody` |
| ログインしてもすぐログアウトされる | `PUBLIC_URL` が `https://` なら Cookie は HTTPS でしか送られません。利用者が `http://` で開いていないか |
| 締め出し (BAN) がすべての人にかかる | プロキシが `X-Forwarded-For` を付けているか (付けないとすべての人がプロキシの IP アドレスに見えます) |

アプリの死活確認は、パスあり・なしのどちらでも `/healthz` に応答します (例: `curl http://127.0.0.1:3000/healthz`)。
