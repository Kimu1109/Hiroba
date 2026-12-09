# Hiroba

マウス・キーボード・タッチで部品 (テキスト、ボタン、カレンダー、チャット、画像など) を自由に置ける、
セルフホスト型の共同編集キャンバス兼サイトビルダー。

- 設計書: [docs/DESIGN.md](docs/DESIGN.md)
- M0 技術検証レポート: [docs/M0-REPORT.md](docs/M0-REPORT.md)
- ライセンス: [MIT](LICENSE)

> 開発中。現在は M0 (技術検証) のプロトタイプです。認証は開発用の仮のもので、本番運用には使えません。

## 動かす

Node.js 22 以上。

```bash
npm install
npm run dev:server   # 同期サーバー ws://localhost:1234
npm run dev:web      # ブラウザで http://localhost:5173
```

2 つのブラウザタブで `http://localhost:5173/?board=demo&role=owner&user=alice` と
`http://localhost:5173/?board=demo&role=editor&user=bob` を開くと、同時編集を試せます。

| 操作 | マウス / キーボード | タッチ |
|---|---|---|
| パン | 空白で Space+ドラッグ / ホイール / 手のひらツール (H) | 1 本指ドラッグ |
| ズーム | Ctrl+ホイール / `+` `-` / `0`=100% / `1`=全体 / `2`=選択範囲 | ピンチ |
| 付箋・テキスト・図形・ボタン・フレーム・ペン | `N` `T` `R` `B` `F` `P` を押してクリック | ツールバー |
| テキスト編集 | ダブルクリック / Enter | ダブルタップ |
| ボタンのジャンプ | 閲覧モードでクリック / 編集中は Ctrl+クリック | 閲覧モードでタップ |
| その他 | Delete, 矢印, Ctrl+Z/Shift+Z/D/A, Ctrl+] / [, Ctrl+Shift+L (ロック) | 選択時のパネル |

## テストとベンチマーク

```bash
npm test                                            # 単体・結合テスト
npx tsx --expose-gc bench/sync-bench.ts --n 5000    # 同期・サーバー検証のコスト
node bench/render-bench.mjs --n 5000                # 描画 (要 Playwright、vite preview を 4173 で起動しておく)
```
