# CreateHub つぶやきアプリ XServer デプロイ・導入ガイド

`imahima` / `singkara` と同様に、GitHub Actions ＋ XServer サブFTPアカウントで自動デプロイする手順書です。
本アプリはデータベースを自前で持たず、WordPress の `EH Micro Tweet` プラグインの REST API（`https://eimemo.com/wp-json/eh-tweet/v1/`）と直接通信します。

---

## セキュリティ・認証の仕組み

- 本アプリは **WordPress 標準のユーザー認証（アプリケーションパスワード）** を使用します。
- URL にアクセスしただけの未ログイン訪問者は、公開済みつぶやきの閲覧のみ可能な**閲覧専用モード**になります。
- 投稿・編集・削除・下書き取得・非公開つぶやき閲覧・メディアアップロードのすべての API は、WordPress サーバー側で `current_user_can('edit_posts')` を検証しているため、権限のないユーザーは一切操作できません。
- 認証情報は GitHub にもビルドファイルにも一切含めず、ログインした本人の端末ブラウザ（`localStorage`）にのみ保存されます。端末ごとに WordPress 管理画面からいつでも失効（取り消し）できます。
- リポジトリを Public（公開）にしても安全に運用できるよう、秘密情報はすべて GitHub Secrets で管理し、GitHub Actions の実行ログにも非公開ツイートの本文やトークンは一切出力しない設計です。

---

## 1. XServer 側での事前準備

### 1.1 デプロイ先ディレクトリとサブFTPアカウントの作成
1. XServer のファイルマネージャー等で、`/home/サーバーID/eimemo.com/public_html/my-tools/tweet-app` ディレクトリを作成します（URL は **`https://eimemo.com/my-tools/tweet-app/`** になります）。
2. サーバーパネルの **「FTP」＞「サブFTPアカウント設定」** から、`eimemo.com/public_html/my-tools/tweet-app` を接続先ディレクトリに指定したサブFTPアカウントを作成します。

### 1.2 WordPress の `.htaccess` 確認（認証ヘッダー転送用）
XServer 環境で Authorization ヘッダーが PHP に正しく渡るよう、`eimemo.com/public_html/.htaccess` の先頭付近（`# BEGIN WordPress` の前）に以下が記載されていることを確認してください：

```apache
<IfModule mod_rewrite.c>
RewriteEngine On
RewriteCond %{HTTP:Authorization} .
RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]
</IfModule>
```

---

## 2. GitHub リポジトリ作成 ＆ Secrets 登録

1. GitHub リポジトリの **「Settings」＞「Secrets and variables」＞「Actions」＞「Secrets」** に以下を登録します：
   - **自動デプロイ用**
     - `FTP_SERVER`：`svXXXXX.xserver.jp`（※XServer の FTP ホスト名）
     - `FTP_USERNAME`：作成したサブFTPアカウントのユーザーID
     - `FTP_PASSWORD`：作成したサブFTPアカウントのパスワード
   - **デプロイ自動通知 Bot 用（任意）**
     - `TWEET_BOT_USERNAME`：`TweetBot`
     - `TWEET_BOT_PASSWORD`：`@TweetBot` のアプリケーションパスワード
   - **AIパートナー「じぇみ」自律投稿＆即レス用（Step 3）**
     - `GEMINI_API_KEY`：Google AI Studio で発行した Gemini API キー
     - `JEMI_WP_USERNAME`：`Gemini`（じぇみの WordPress ユーザー名）
     - `JEMI_WP_PASSWORD`：じぇみの WordPress アプリケーションパスワード
2. 任意で **「Variables」タブ** に以下を設定するとモデルをいつでも切り替えられます：
   - `GEMINI_MODEL`：未設定時は `gemini-helium`（高速・低コストの現行標準モデル）。必要に応じて `gemini-4-neon` や `gemini-3.5-flash-lite` などに変更可能。

以後は `main` ブランチへプッシュするだけで、自動テスト → ビルド → `https://eimemo.com/my-tools/tweet-app/` への自動デプロイが走ります。

---

## 3. AIパートナー「じぇみ」即レス連携（WordPress 側設定）

`@Gemini` メンション時（および1度 `@Gemini` がメンションされたスレッドへ続けて返信したとき）に即レスするには、WordPress 側から GitHub Actions へ通知を送るための最小権限トークンを登録します。

1. GitHub の **Settings → Developer settings → Personal access tokens → Fine-grained tokens** を開く
2. **「Generate new token」** を押し、以下のように最小権限で作成：
   - **Repository access**：`Only select repositories` → `Eiei28/tweet_forCH` のみ選択
   - **Repository permissions**：**`Contents` → `Read and write`**（※`repository_dispatch` API 呼び出しに必要）
3. WordPress 管理画面の **「つぶやき → 自動投稿設定」** を開き、**「2. ✨ じぇみ即レス連携（GitHub Actions Webhook）」** で：
   - 「即レス連携を有効化」にチェック
   - AIアカウント：`じぇみ (@Gemini / ID:2)`
   - GitHub リポジトリ：`Eiei28/tweet_forCH`
   - GitHub Fine-Grained PAT：手順2のトークンを貼り付けて保存

### 動作仕様まとめ
- **即レス（`.github/workflows/jemi-mention-reply.yml`）**：`@Gemini` メンション投稿、または過去に `@Gemini` がメンションされたスレッドへの続きの返信をトリガーに即起動。非公開スレッドには必ず非公開（`private`）で返信。無料枠切れ時はエラーである旨を返信。
- **定期巡回（`.github/workflows/jemi-patrol.yml`）**：2時間おき（`cron: '37 */2 * * *'`）に起動。メンションはスキャンせず、WordPress 内の非公開「🧠 じぇみ共有メモリ」（`EH Micro Tweet` v1.6.0）から開発じぇみのツイート案（有効期限3日・使用時自動削除）を読み込んで優先活用するほか、直近12時間の非メンション公開ツイートをAIが読んで「返信したい度（1〜5）」判定による自然な話題返信＆開発メモ（有効期限14日）の書き戻しを実施。無料枠切れ・APIエラー時は何も投稿せず静かに終了。

---

## 4. ログイン方法 ＆ iOS ホーム画面への追加

### パターンA：Safari / PCブラウザから使う場合（ワンタップログイン）
1. `https://eimemo.com/my-tools/tweet-app/` を開く
2. 右上の **「🔑 ログイン」** → **「🔑 WordPress アカウントでログイン」** をタップ
3. WordPress の公式認証画面が開くので、普段の WordPress アカウントでログインして **「はい、このアプリケーションを承認します」** をクリック
4. 自動的にアプリへ戻ってログイン完了！（URLに含まれる一時パラメータは即座に消去されます）

### パターンB：iPhone のホーム画面アプリ（PWA）として使う場合
iOS の仕様上、ホーム画面に追加した PWA は Safari とストレージが分離されているため、初回のみアプリ内でログインします。
1. iPhone の **Safari** で `https://eimemo.com/my-tools/tweet-app/` を開く
2. 画面下の **共有ボタン（□↑）→「ホーム画面に追加」** をタップ
3. ホーム画面に追加された **「つぶやき」** アイコンから起動
4. 右上の **「🔑 ログイン」** を開き、フォームの **「WPプロフィールで発行 ↗」** リンクからアプリケーションパスワードを1つ発行
5. **WordPress ユーザー名**（例：`EIEI`）と **アプリケーションパスワード** を入力して **「ログイン ＆ 接続確認」** をタップ
6. 以後はホーム画面のアイコンを開くだけですぐに投稿・編集・下書き管理ができます（ヘッダーのアカウントアイコンからいつでもログアウト可能）。
