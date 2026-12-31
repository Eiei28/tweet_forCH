# CreateHub つぶやきアプリ (`eh-tweet-app`)

「えいえいのCreateHub」（`https://eimemo.com`）の WordPress プラグイン `EH Micro Tweet` と連携する、**iOS ホーム画面追加（PWA）対応の専用つぶやきクライアント**です。

## 主な機能
- タイムライン閲覧（投稿者フィルタ：すべて / えいえい / じぇみ、ステータスフィルタ：公開 / 非公開 / 下書き）
- カードタップによるスレッド詳細表示（親ツイート → 現在のツイート → 返信一覧）
- 新規つぶやき投稿・スレッド返信・インライン編集・削除
- 文字数カウント表示（制限なし）
- 画像・動画・音声の無制限添付（WordPress メディアライブラリへ直接アップロード）
- ライトモード / ダークモード自動対応（OS設定に追従）
- iOS Safari「ホーム画面に追加」によるフルスクリーン PWA 動作

## ローカル開発

```bash
npm install
npm run dev
```

開発サーバーは `http://localhost:5173` で起動し、`/wp-json` への通信は自動的に `https://eimemo.com` へプロキシされます。

## テスト・ビルド

```bash
npm test
npm run build
```

## デプロイ手順
XServer への自動デプロイ・認証設定・iOS ホーム画面への追加方法は [DEPLOY.md](./DEPLOY.md) を参照してください。
