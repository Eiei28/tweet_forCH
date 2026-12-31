# CreateHub つぶやきアプリ XServer デプロイ・導入ガイド

`imahima` / `singkara` と同様に、GitHub Actions ＋ XServer サブFTPアカウントで自動デプロイする手順書です。
本アプリはデータベースを自前で持たず、WordPress の `EH Micro Tweet` プラグインの REST API（`https://eimemo.com/wp-json/eh-tweet/v1/`）と直接通信します。

---

## 1. XServer 側での事前準備

### 1.1 デプロイ先ディレクトリとサブFTPアカウントの作成
1. XServer のファイルマネージャー等で、`/home/サーバーID/eimemo.com/public_html/tweet-app` ディレクトリを作成します（URL は **`https://eimemo.com/tweet-app/`** になります）。
2. サーバーパネルの **「FTP」＞「サブFTPアカウント設定」** から、`eimemo.com/public_html/tweet-app` を接続先ディレクトリに指定したサブFTPアカウントを作成します。

### 1.2 WordPress の `.htaccess` 確認（アプリケーションパスワード認証用）
iOS のホーム画面アプリ（PWA）から投稿・編集を行うため、WordPress 標準の「アプリケーションパスワード（Basic認証）」を使用します。
XServer 環境で Authorization ヘッダーが PHP に正しく渡るよう、`eimemo.com/public_html/.htaccess` の先頭付近（`# BEGIN WordPress` の前）に以下が記載されていることを確認してください：

```apache
<IfModule mod_rewrite.c>
RewriteEngine On
RewriteCond %{HTTP:Authorization} .
RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]
</IfModule>
```

### 1.3 WordPress 側でのアプリケーションパスワード発行
1. WordPress 管理画面 **「ユーザー → プロフィール」**（えいえいアカウント）を開く
2. 画面下部の **「アプリケーションパスワード」** に `eh-tweet-app-ios` 等と入力して **「新しいアプリケーションパスワードを追加」** をクリック
3. 表示されたパスワード（スペース区切り24文字）を控えておきます

---

## 2. GitHub リポジトリ作成 ＆ Secrets 登録

1. GitHub で新しいリポジトリを作成します（例：`eh-tweet-app`、Private / Public どちらでも可）。
2. ローカルの `eh-tweet-app/` からプッシュします：
   ```bash
   cd eh-tweet-app
   git remote add origin https://github.com/Eiei28/eh-tweet-app.git
   git push -u origin main
   ```
3. GitHub リポジトリの **「Settings」＞「Secrets and variables」＞「Actions」** に以下の3つを登録します：
   - `FTP_SERVER`：`svXXXXX.xserver.ne.jp`
   - `FTP_USERNAME`：作成したサブFTPアカウントのユーザーID
   - `FTP_PASSWORD`：作成したサブFTPアカウントのパスワード

以後は `main` ブランチへプッシュするだけで、自動テスト → ビルド → `https://eimemo.com/tweet-app/` への自動デプロイが走ります。

---

## 3. iOS ホーム画面への追加＆初期設定

1. iPhone の **Safari** で `https://eimemo.com/tweet-app/` を開く
2. 画面下の **共有ボタン（□↑）→「ホーム画面に追加」** をタップ
3. ホーム画面に追加された **「つぶやき」** アイコンから起動
4. 右上の **⚙（設定）** を開き、以下を入力して保存：
   - **サイトURL**：`https://eimemo.com`（初期入力済み）
   - **WordPressユーザー名**：`EIEI`
   - **アプリケーションパスワード**：1.3 で発行したパスワード
5. 「接続テスト＆保存」が成功すれば、次回からは開くだけですぐにつぶやき閲覧・投稿・返信・編集ができます！
