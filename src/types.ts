/**
 * CreateHub つぶやきアプリの共通データ型定義（v1.3.0）
 */

export type TweetStatus = 'publish' | 'private' | 'draft';
export type MediaFilterType = 'all' | 'any' | 'image' | 'video' | 'audio';

export interface TweetAuthor {
  id: number;
  display_name: string;
  user_login: string;
  avatar_url: string;
  profile_url: string;
}

export interface TweetMediaItem {
  id: number;
  url: string;
  thumbnail: string;
  medium?: string;
  mime_type: string;
  title: string;
}

export interface TweetParentSummary {
  id: number;
  author_name: string;
  excerpt: string;
  permalink: string;
}

export interface TweetItem {
  id: number;
  status: TweetStatus;
  title: string;
  content: string;
  excerpt: string;
  date: string;
  date_iso: string;
  relative_time: string;
  permalink: string;
  edit_link: string;
  shortcode: string;
  reply_to: number;
  reply_parent: TweetParentSummary | null;
  reply_count: number;
  /** このツイートへ返信した際に自動で繋がるスレッド末尾ID */
  reply_tail_id?: number;
  /** 返信可能か */
  can_reply?: boolean;
  /** ログイン中ユーザー本人のツイートで編集可能か */
  can_edit?: boolean;
  /** 本文に含まれるメンション先（小文字 user_login 配列） */
  mentions?: string[];
  author: TweetAuthor;
  media: TweetMediaItem[];
  /** TL表示用：親の1つ下の返信 */
  thread_first?: TweetItem | null;
  /** TL表示用：先頭返信と最下部返信の間にある件数 */
  thread_middle_count?: number;
  /** TL表示用：最も下の返信（返信が2件以上ある場合） */
  thread_last?: TweetItem | null;
  /** スレッド末尾ID */
  thread_tail_id?: number;
  /** 互換用子配列 */
  thread_children?: TweetItem[];
  /** タイムラインで省略された残りの返信数 */
  thread_remaining?: number;
  /** 配下の全返信数 */
  thread_total?: number;
}

export interface ReplyTreeNode {
  tweet: TweetItem;
  children: ReplyTreeNode[];
}

export interface TweetsListResponse {
  items: TweetItem[];
  total: number;
  total_pages: number;
  page: number;
}

export interface DraftsListResponse {
  items: TweetItem[];
  total: number;
}

export interface TweetThreadResponse {
  tweet: TweetItem;
  ancestors: TweetItem[];
  thread_replies?: TweetItem[];
  reply_target_id?: number;
  reply_tree: ReplyTreeNode[];
}

export interface SiteMetaResponse {
  site_name: string;
  site_url: string;
  archive_url: string;
  authenticated: boolean;
  auth_error?: string;
  can_edit: boolean;
  current_user_id: number;
  draft_count: number;
  max_upload_bytes: number;
  authors: TweetAuthor[];
}

export interface AppConfig {
  siteUrl: string;
  username: string;
  appPassword: string;
}
