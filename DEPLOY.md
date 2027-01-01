# CreateHub つぶやきアプリ XServer デプロイ・導入ガイド

`imahima` / `singkara` と同様に、GitHub Actions ＋ XServer サブFTPアカウントで自動デプロイする手順書です。
本アプリはデータベースを自前で持たず、WordPress の `EH Micro Tweet` プラグインの REST API（`https://eimemo.com/wp-json/eh-tweet/v1/`）と直接通信します。

---

## セキュリティ・認証の仕組み

- 本アプリは **WordPress 標準のユーザー認証（アプリケーションパスワード）** を使用します。
- URL にアクセスしただけの未ログイン訪問者は、公開済みつぶやきの閲覧のみ可能な**閲覧専用モード**になります。
- 投稿・編集・削除・下書き取得・非公開つぶやき閲覧・メディアアップロードのすべての API は、WordPress サーバー側で `current_user_can('edit_posts')` を検証しているため、権限のないユーザーは一切操作できません。
- 認証情報は GitHub にもビルドファイルにも一切含めず、ログインした本人の端末ブラウザ（`localStorage`）にのみ保存されます。端末ごとに WordPress 管理画面からいつでも失効（取り消し）できます。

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

1. GitHub で新しいリポジトリを作成します（例：`eh-tweet-app`、Private / Public どちらでも可）。
2. ローカルの `eh-tweet-app/` からプッシュします：
   ```bash
   cd eh-tweet-app
   git remote add origin https://github.com/Eiei28/tweet_forCH.git
   git push -u origin main
   ```
3. GitHub リポジトリの **「Settings」＞「Secrets and variables」＞「Actions」** に以下の3つを登録します：
   - `FTP_SERVER`：`sv14212.xserver.jp`（※XServer の FTP ホスト名は `svXXXXX.xserver.jp` です）
   - `FTP_USERNAME`：作成したサブFTPアカウントのユーザーID
   - `FTP_PASSWORD`：作成したサブFTPアカウントのパスワード

以後は `main` ブランチへプッシュするだけで、自動テスト → ビルド → `https://eimemo.com/my-tools/tweet-app/` への自動デプロイが走ります。

---

## 3. ログイン方法 ＆ iOS ホーム画面への追加

### パターンA：Safari / PCブラウザから使う場合（ワンタップログイン）
1. `https://eimemo.com/tweet-app/` を開く
2. 右上の **「🔑 ログイン」** → **「🔑 WordPress アカウントでログイン」** をタップ
3. WordPress の公式認証画面が開くので、普段の WordPress アカウントでログインして **「はい、このアプリケーションを承認します」** をクリック
4. 自動的にアプリへ戻ってログイン完了！（URLに含まれる一時パラメータは即座に消去されます）

### パターンB：iPhone のホーム画面アプリ（PWA）として使う場合
iOS の仕様上、ホーム画面に追加した PWA は Safari とストレージが分離されているため、初回のみアプリ内でログインします。
1. iPhone の **Safari** で `https://eimemo.com/tweet-app/` を開く
2. 画面下の **共有ボタン（□↑）→「ホーム画面に追加」** をタップ
3. ホーム画面に追加された **「つぶやき」** アイコンから起動
4. 右上の **「🔑 ログイン」** を開き、フォームの **「WPプロフィールで発行 ↗」** リンクからアプリケーションパスワードを1つ発行
5. **WordPress ユーザー名**（例：`EIEI`）と **アプリケーションパスワード** を入力して **「ログイン ＆ 接続確認」** をタップ
6. 以後はホーム画面のアイコンを開くだけですぐに投稿・編集・下書き管理ができます（ヘッダーのアカウントアイコンからいつでもログアウト可能）。
