/**
 * CreateHub つぶやきアプリの共通データ型定義（v1.2.0）
 */

export type TweetStatus = 'publish' | 'private' | 'draft';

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
  /** このつぶやきに返信を追加できるか（1ツイート1返信制限） */
  can_reply?: boolean;
  author: TweetAuthor;
  media: TweetMediaItem[];
  /** タイムライン表示時にぶら下がる子返信（最大2件） */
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
