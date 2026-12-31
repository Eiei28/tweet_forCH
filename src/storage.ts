import type { AppConfig } from './types';

const STORAGE_KEY = 'eh_tweet_app_config_v1';

/**
 * デフォルト設定（同一オリジン配置時は相対パス、開発時もViteプロキシで動作）
 */
export function getDefaultConfig(): AppConfig {
  return {
    siteUrl: '',
    username: '',
    appPassword: '',
  };
}

/**
 * 保存済み設定を localStorage から読み込む
 */
export function loadConfig(): AppConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return getDefaultConfig();
    }
    const parsed = JSON.parse(raw) as Partial<AppConfig>;
    return {
      siteUrl: normalizeSiteUrl(parsed.siteUrl ?? ''),
      username: (parsed.username ?? '').trim(),
      appPassword: (parsed.appPassword ?? '').trim(),
    };
  } catch {
    return getDefaultConfig();
  }
}

/**
 * 設定を localStorage へ保存する
 */
export function saveConfig(config: AppConfig): AppConfig {
  const normalized: AppConfig = {
    siteUrl: normalizeSiteUrl(config.siteUrl),
    username: config.username.trim(),
    appPassword: config.appPassword.trim(),
  };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

/**
 * サイトURLは保持したまま認証情報のみクリアする（ログアウト用）
 */
export function clearAuth(currentConfig: AppConfig): AppConfig {
  return saveConfig({
    siteUrl: currentConfig.siteUrl,
    username: '',
    appPassword: '',
  });
}

/**
 * サイトURL末尾のスラッシュを正規化する
 */
export function normalizeSiteUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  return trimmed;
}

/**
 * WordPress アプリケーションパスワード用の Basic 認証ヘッダー値を生成する
 */
export function buildBasicAuthHeader(username: string, appPassword: string): string | null {
  const u = username.trim();
  const p = appPassword.trim();
  if (!u || !p) {
    return null;
  }
  // UTF-8 安全な Base64 エンコード
  const bytes = new TextEncoder().encode(`${u}:${p}`);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return `Basic ${btoa(binary)}`;
}

/**
 * WordPress 標準のワンタップ認証画面（/wp-admin/authorize-application.php）URL を生成する
 */
export function buildWpAuthorizeUrl(siteUrl: string, returnUrl: string): string {
  const base = normalizeSiteUrl(siteUrl) || 'https://eimemo.com';
  const qs = new URLSearchParams({
    app_name: 'CreateHub Tweet App',
    success_url: returnUrl,
  });
  return `${base}/wp-admin/authorize-application.php?${qs.toString()}`;
}

export interface WpAuthCallbackResult {
  siteUrl: string;
  username: string;
  appPassword: string;
}

/**
 * WordPress ワンタップ認証からのリダイレクトクエリ（?user_login=...&password=...）を抽出する
 */
export function extractWpAuthCallback(search: string): WpAuthCallbackResult | null {
  const params = new URLSearchParams(search);
  const username = (params.get('user_login') ?? '').trim();
  const appPassword = (params.get('password') ?? '').trim();
  if (!username || !appPassword) {
    return null;
  }
  const rawSiteUrl = normalizeSiteUrl(params.get('site_url') ?? '');
  return {
    siteUrl: rawSiteUrl,
    username,
    appPassword,
  };
}
