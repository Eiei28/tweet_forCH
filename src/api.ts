import { buildBasicAuthHeader } from './storage';
import type {
  AppConfig,
  DraftsListResponse,
  SiteMetaResponse,
  TweetItem,
  TweetMediaItem,
  TweetStatus,
  TweetThreadResponse,
  TweetsListResponse,
} from './types';

/**
 * WordPress EH Micro Tweet REST API クライアント（v1.2.0）
 */
export class TweetApiClient {
  private config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
  }

  public updateConfig(config: AppConfig): void {
    this.config = config;
  }

  /**
   * ベースURL（同一ドメイン運用時は空文字＝相対パス /wp-json/... を使用）
   */
  private endpoint(path: string): string {
    const base = this.config.siteUrl ? this.config.siteUrl.replace(/\/+$/, '') : '';
    return `${base}${path}`;
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    const auth = buildBasicAuthHeader(this.config.username, this.config.appPassword);
    if (auth) {
      headers['Authorization'] = auth;
      // XSERVER 等の FastCGI/Nginx 環境で Authorization が欠落しても認証できるフォールバックヘッダー
      headers['X-EH-Auth'] = auth;
    }
    return headers;
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(this.endpoint(path), {
      credentials: 'omit',
      cache: 'no-store',
      ...init,
      headers: this.authHeaders((init.headers as Record<string, string>) ?? {}),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg =
        data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
          ? data.message
          : `APIエラー (HTTP ${res.status})`;
      throw new Error(msg);
    }
    return data as T;
  }

  /** サイト・認証メタ情報の取得（キャッシュ回避クエリ付き） */
  public async getMeta(): Promise<SiteMetaResponse> {
    return this.requestJson<SiteMetaResponse>(`/wp-json/eh-tweet/v1/meta?_=${Date.now()}`);
  }

  /** つぶやきタイムライン一覧・検索の取得 */
  public async getTweets(params: {
    page?: number;
    perPage?: number;
    author?: number;
    status?: string;
    search?: string;
    mediaType?: string;
    mention?: string;
    after?: string;
    before?: string;
  }): Promise<TweetsListResponse> {
    const qs = new URLSearchParams();
    qs.set('page', String(params.page ?? 1));
    qs.set('per_page', String(params.perPage ?? 20));
    qs.set('threaded', '1');
    if (params.author && params.author > 0) {
      qs.set('author', String(params.author));
    }
    if (params.status && params.status !== 'all') {
      qs.set('status', params.status);
    }
    if (params.search && params.search.trim()) {
      qs.set('search', params.search.trim());
    }
    if (params.mediaType && params.mediaType !== 'all') {
      qs.set('media_type', params.mediaType);
    }
    if (params.mention && params.mention !== 'all') {
      qs.set('mention', params.mention);
    }
    if (params.after) {
      qs.set('after', params.after);
    }
    if (params.before) {
      qs.set('before', params.before);
    }
    return this.requestJson<TweetsListResponse>(`/wp-json/eh-tweet/v1/tweets?${qs.toString()}`);
  }

  /** 下書き一覧の取得（ログイン済み編集者専用） */
  public async getDrafts(): Promise<DraftsListResponse> {
    return this.requestJson<DraftsListResponse>('/wp-json/eh-tweet/v1/drafts');
  }

  /** 単体つぶやき＋スレッド（祖先＋再帰ツリー返信）の取得 */
  public async getThread(id: number): Promise<TweetThreadResponse> {
    return this.requestJson<TweetThreadResponse>(`/wp-json/eh-tweet/v1/tweets/${id}`);
  }

  /** 新規つぶやき／返信の投稿（ログイン中ユーザーで投稿） */
  public async createTweet(payload: {
    content: string;
    media_ids: number[];
    reply_to?: number;
    status: TweetStatus;
  }): Promise<TweetItem> {
    return this.requestJson<TweetItem>('/wp-json/eh-tweet/v1/tweets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, source: 'ios_pwa' }),
    });
  }

  /** 既存つぶやき・下書きの更新 */
  public async updateTweet(
    id: number,
    payload: {
      content: string;
      media_ids: number[];
      status: TweetStatus;
    }
  ): Promise<TweetItem> {
    return this.requestJson<TweetItem>(`/wp-json/eh-tweet/v1/tweets/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  /** つぶやきの削除（ゴミ箱移動） */
  public async deleteTweet(id: number): Promise<{ deleted: boolean; id: number }> {
    return this.requestJson<{ deleted: boolean; id: number }>(`/wp-json/eh-tweet/v1/tweets/${id}/delete`, {
      method: 'POST',
    });
  }

  /** 画像・動画・音声ファイルを WordPress メディアライブラリへアップロード */
  public async uploadMedia(file: File): Promise<TweetMediaItem> {
    const formData = new FormData();
    formData.append('file', file, file.name);

    const res = await fetch(this.endpoint('/wp-json/wp/v2/media'), {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: this.authHeaders(),
      body: formData,
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      const msg =
        data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
          ? data.message
          : `アップロード失敗 (HTTP ${res.status})`;
      throw new Error(msg);
    }

    const thumb =
      data.media_details?.sizes?.thumbnail?.source_url ||
      (String(data.mime_type || '').startsWith('image/') ? data.source_url : '');

    return {
      id: Number(data.id),
      url: String(data.source_url || ''),
      thumbnail: String(thumb || ''),
      medium: String(data.media_details?.sizes?.medium_large?.source_url || data.source_url || ''),
      mime_type: String(data.mime_type || file.type || ''),
      title: String(data.title?.raw || file.name),
    };
  }
}
