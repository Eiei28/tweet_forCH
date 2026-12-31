/**
 * CreateHub つぶやきアプリの共通データ型定義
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
  author: TweetAuthor;
  media: TweetMediaItem[];
}

export interface TweetsListResponse {
  items: TweetItem[];
  total: number;
  total_pages: number;
  page: number;
}

export interface TweetThreadResponse {
  tweet: TweetItem;
  ancestors: TweetItem[];
  replies: TweetItem[];
}

export interface SiteMetaResponse {
  site_name: string;
  site_url: string;
  archive_url: string;
  authenticated: boolean;
  can_edit: boolean;
  can_switch_author: boolean;
  current_user_id: number;
  max_upload_bytes: number;
  authors: TweetAuthor[];
}

export interface AppConfig {
  siteUrl: string;
  username: string;
  appPassword: string;
}
