import { TweetApiClient } from './api';
import {
  buildWpAuthorizeUrl,
  clearAuth,
  extractWpAuthCallback,
  loadConfig,
  saveConfig,
} from './storage';
import type {
  AppConfig,
  MediaFilterType,
  ReplyTreeNode,
  SiteMetaResponse,
  TweetAuthor,
  TweetItem,
  TweetMediaItem,
  TweetStatus,
  TweetThreadResponse,
} from './types';
import { countCharacters, escapeHtml, formatTweetContentHtml, getStatusLabel } from './utils';

interface AppState {
  config: AppConfig;
  meta: SiteMetaResponse | null;
  tweets: TweetItem[];
  drafts: TweetItem[];
  draftsLoaded: boolean;
  page: number;
  totalPages: number;
  searchOpen: boolean;
  filterQuery: string;
  filterAuthor: number;
  filterStatus: string;
  filterMedia: MediaFilterType;
  filterMention: string;
  filterAfter: string;
  filterBefore: string;
  loading: boolean;
  error: string;
  notice: string;
  view: 'timeline' | 'thread';
  activeThread: TweetThreadResponse | null;
  composerModal: {
    open: boolean;
    mode: 'create' | 'edit' | 'reply';
    targetTweet: TweetItem | null;
    replyToId: number;
    content: string;
    status: TweetStatus;
    media: TweetMediaItem[];
    submitting: boolean;
    uploadingText: string;
    feedback: string;
    infoHint: string;
  };
  draftsOpen: boolean;
  settingsOpen: boolean;
  settingsMessage: string;
  lightboxUrl: string;
}

const initialConfig = loadConfig();
const api = new TweetApiClient(initialConfig);

const state: AppState = {
  config: initialConfig,
  meta: null,
  tweets: [],
  drafts: [],
  draftsLoaded: false,
  page: 1,
  totalPages: 1,
  searchOpen: false,
  filterQuery: '',
  filterAuthor: 0,
  filterStatus: 'all',
  filterMedia: 'all',
  filterMention: 'all',
  filterAfter: '',
  filterBefore: '',
  loading: true,
  error: '',
  notice: '',
  view: 'timeline',
  activeThread: null,
  composerModal: {
    open: false,
    mode: 'create',
    targetTweet: null,
    replyToId: 0,
    content: '',
    status: 'publish',
    media: [],
    submitting: false,
    uploadingText: '',
    feedback: '',
    infoHint: '',
  },
  draftsOpen: false,
  settingsOpen: false,
  settingsMessage: '',
  lightboxUrl: '',
};

const rootEl = document.getElementById('app') as HTMLElement;

/**
 * アプリ起動時の初期化（WordPress ワンタップ認証コールバックもここで処理）
 */
async function bootstrap(): Promise<void> {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // WordPress /wp-admin/authorize-application.php からの戻りパラメータを取り込む
  const callback = extractWpAuthCallback(window.location.search);
  if (callback) {
    const isSameOrigin = callback.siteUrl && callback.siteUrl === window.location.origin;
    const saved = saveConfig({
      siteUrl: isSameOrigin ? '' : callback.siteUrl || state.config.siteUrl,
      username: callback.username,
      appPassword: callback.appPassword,
    });
    state.config = saved;
    api.updateConfig(saved);
    state.notice = `WordPress アカウント（${callback.username}）でログインしました！`;

    // URLやブラウザ履歴にパスワードを残さないよう即座にクエリを除去する
    const cleanUrl = `${window.location.origin}${window.location.pathname}${window.location.hash}`;
    window.history.replaceState({}, document.title, cleanUrl);
  }

  render();
  await refreshAll();
}

async function refreshAll(): Promise<void> {
  state.loading = true;
  state.error = '';
  render();

  try {
    state.meta = await api.getMeta();
    await loadTimeline(1, false);
    if (state.meta.can_edit) {
      await loadDrafts();
    } else {
      state.drafts = [];
      state.draftsLoaded = false;
    }
  } catch (err) {
    state.error = err instanceof Error ? err.message : 'データの読み込みに失敗しました。';
  } finally {
    state.loading = false;
    render();
  }
}

async function loadTimeline(page: number, append: boolean): Promise<void> {
  const res = await api.getTweets({
    page,
    perPage: 20,
    author: state.filterAuthor,
    status: state.filterStatus,
    search: state.filterQuery,
    mediaType: state.filterMedia,
    mention: state.filterMention,
    after: state.filterAfter,
    before: state.filterBefore,
  });
  state.page = res.page;
  state.totalPages = res.total_pages;
  state.tweets = append ? [...state.tweets, ...res.items] : res.items;
}

async function loadDrafts(): Promise<void> {
  try {
    const res = await api.getDrafts();
    state.drafts = res.items;
    state.draftsLoaded = true;
    if (state.meta) {
      state.meta.draft_count = res.total;
    }
  } catch {
    state.drafts = [];
  }
}

async function openThread(tweetId: number): Promise<void> {
  state.loading = true;
  state.error = '';
  state.view = 'thread';
  render();
  try {
    state.activeThread = await api.getThread(tweetId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    state.error = err instanceof Error ? err.message : 'スレッドの読み込みに失敗しました。';
  } finally {
    state.loading = false;
    render();
  }
}

function openComposer(mode: 'create' | 'edit' | 'reply', target: TweetItem | null = null): void {
  const resolvedReplyTo =
    mode === 'reply' && target ? target.reply_tail_id || target.id : 0;
  const isAppendingTail =
    mode === 'reply' && target && resolvedReplyTo !== target.id;

  state.composerModal = {
    open: true,
    mode,
    targetTweet: target,
    replyToId: resolvedReplyTo,
    content: mode === 'edit' && target ? target.content : '',
    status: mode === 'edit' && target ? target.status : 'publish',
    media: mode === 'edit' && target ? [...target.media] : [],
    submitting: false,
    uploadingText: '',
    feedback: '',
    infoHint: isAppendingTail ? '↩ このスレッドの末尾に続けて返信します。' : '',
  };
  render();
  const ta = rootEl.querySelector<HTMLTextAreaElement>('[data-composer-textarea]');
  if (ta) {
    ta.focus();
  }
}

/**
 * 下書きを新規ツイート入力欄へ読み込み、元の下書きを削除する
 */
async function loadDraftIntoNewComposer(draft: TweetItem): Promise<void> {
  state.draftsOpen = false;
  state.composerModal = {
    open: true,
    mode: draft.reply_to > 0 ? 'reply' : 'create',
    targetTweet: null,
    replyToId: draft.reply_to > 0 ? draft.reply_to : 0,
    content: draft.content,
    status: 'publish',
    media: [...draft.media],
    submitting: false,
    uploadingText: '',
    feedback: '',
    infoHint: '下書きを読み込みました（元の下書きは削除されます）。',
  };
  render();
  const ta = rootEl.querySelector<HTMLTextAreaElement>('[data-composer-textarea]');
  if (ta) {
    ta.focus();
  }

  try {
    await api.deleteTweet(draft.id);
    await loadDrafts();
    state.composerModal.infoHint = '下書きを読み込みました（元の下書きは削除されました）。';
    const hintEl = rootEl.querySelector<HTMLElement>('[data-composer-hint]');
    if (hintEl) {
      hintEl.textContent = state.composerModal.infoHint;
    }
    const badgeEl = rootEl.querySelector<HTMLElement>('.pill-drafts .badge-num');
    if (badgeEl) {
      if (state.drafts.length > 0) {
        badgeEl.textContent = String(state.drafts.length);
      } else {
        badgeEl.remove();
      }
    }
  } catch {
    state.composerModal.feedback = '下書きは読み込みましたが、元の下書きの削除に失敗しました。';
    render();
  }
}

function getCurrentUser(): TweetAuthor | null {
  if (!state.meta?.authenticated || !state.meta.current_user_id) {
    return null;
  }
  return state.meta.authors.find((a) => a.id === state.meta?.current_user_id) ?? null;
}

function getActiveFilterTags(): string[] {
  const tags: string[] = [];
  if (state.filterQuery.trim()) {
    tags.push(`キーワード: 「${state.filterQuery.trim()}」`);
  }
  if (state.filterAuthor > 0) {
    const u = state.meta?.authors.find((a) => a.id === state.filterAuthor);
    if (u) tags.push(`投稿者: ${u.display_name}`);
  }
  if (state.meta?.can_edit && (state.filterStatus === 'publish' || state.filterStatus === 'private')) {
    tags.push(`状態: ${state.filterStatus === 'publish' ? '公開のみ' : '🔒 非公開のみ'}`);
  }
  const mediaLabels: Record<string, string> = {
    any: '📎 メディアあり',
    image: '🖼 画像',
    video: '🎬 動画',
    audio: '🎵 音声',
  };
  if (mediaLabels[state.filterMedia]) {
    tags.push(`メディア: ${mediaLabels[state.filterMedia]}`);
  }
  if (state.filterMention && state.filterMention !== 'all') {
    tags.push(
      state.filterMention === 'me' ? '📩 自分宛てのメンション' : `メンション: @${state.filterMention}`
    );
  }
  if (state.filterAfter || state.filterBefore) {
    tags.push(`時期: ${state.filterAfter || '指定なし'} 〜 ${state.filterBefore || '指定なし'}`);
  }
  return tags;
}

/**
 * 画面全体のレンダリング
 */
function render(): void {
  const canEdit = Boolean(state.meta?.can_edit);
  const currentUser = getCurrentUser();
  const draftCount = state.draftsLoaded ? state.drafts.length : state.meta?.draft_count ?? 0;
  const activeFilterCount = getActiveFilterTags().length;

  const searchToggleHtml =
    state.view === 'timeline'
      ? `<button type="button" class="pill-btn ${state.searchOpen || activeFilterCount > 0 ? 'pill-active' : ''}" data-action="toggle-search" title="検索・絞り込み">
          🔍 <span class="pill-label">検索</span>${activeFilterCount > 0 ? `<span class="badge-num">${activeFilterCount}</span>` : ''}
        </button>`
      : '';

  const authButtonHtml = canEdit
    ? `
      <button type="button" class="pill-btn pill-drafts" data-action="open-drafts" title="下書き一覧">
        📝 <span class="pill-label">下書き</span>${draftCount > 0 ? `<span class="badge-num">${draftCount}</span>` : ''}
      </button>
      <button type="button" class="pill-btn pill-user" data-action="open-settings" title="アカウント・設定">
        ${currentUser ? `<img class="mini-avatar" src="${escapeHtml(currentUser.avatar_url)}" alt="" />` : '✓'}
        <span class="pill-label">${escapeHtml(currentUser?.display_name ?? state.config.username ?? 'ログイン中')}</span>
      </button>
    `
    : `
      <button type="button" class="pill-btn pill-login" data-action="open-settings">
        🔑 ログイン
      </button>
    `;

  rootEl.innerHTML = `
    <div class="app-shell">
      <header class="app-header">
        <div class="app-header-left">
          ${
            state.view === 'thread'
              ? '<button type="button" class="icon-btn" data-action="back" aria-label="戻る">←</button>'
              : ''
          }
          <div class="app-title-group">
            <h1>${state.view === 'thread' ? 'スレッド' : 'つぶやき'}</h1>
            <p class="app-subtitle">ひたすら流れるひとりごと</p>
          </div>
        </div>
        <div class="app-header-right">
          ${searchToggleHtml}
          <button type="button" class="icon-btn" data-action="refresh" title="更新" aria-label="更新">↻</button>
          ${authButtonHtml}
        </div>
      </header>

      <main class="app-main">
        ${state.notice ? `<div class="banner banner-success">${escapeHtml(state.notice)}</div>` : ''}
        ${state.error ? `<div class="banner banner-error">${escapeHtml(state.error)}</div>` : ''}
        ${
          !canEdit && !state.loading
            ? `<div class="banner banner-info">
                <span>閲覧専用モード中（投稿・編集・非公開閲覧にはログインが必要です）</span>
                <button type="button" class="banner-btn" data-action="open-settings">WordPress でログイン</button>
              </div>`
            : ''
        }
        ${state.view === 'timeline' ? renderTimelineView() : renderThreadView()}
      </main>

      ${
        canEdit
          ? '<button type="button" class="fab" data-action="open-create" aria-label="新しいつぶやき">＋</button>'
          : ''
      }

      ${state.composerModal.open ? renderComposerModal() : ''}
      ${state.draftsOpen ? renderDraftsModal() : ''}
      ${state.settingsOpen ? renderAuthModal() : ''}
      ${state.lightboxUrl ? renderLightbox() : ''}
    </div>
  `;

  bindEvents();
}

function renderTimelineView(): string {
  const authors = state.meta?.authors ?? [];
  const canEdit = Boolean(state.meta?.can_edit);
  const activeTags = getActiveFilterTags();

  const activeBarHtml =
    activeTags.length > 0
      ? `
      <div class="active-filter-bar">
        <div class="active-filter-tags">${activeTags.map((t) => `<span class="active-tag">${escapeHtml(t)}</span>`).join('')}</div>
        <button type="button" class="clear-filters-btn" data-action="reset-search">✕ クリア</button>
      </div>`
      : '';

  const searchPanelHtml = state.searchOpen
    ? `
    <form class="search-panel" data-search-form>
      <div class="search-grid">
        <label class="search-field search-field-full">
          <span>キーワード</span>
          <input type="search" name="q" placeholder="つぶやきの文字で検索…" value="${escapeHtml(state.filterQuery)}" />
        </label>

        ${
          authors.length > 1
            ? `
        <label class="search-field">
          <span>投稿者</span>
          <select name="author">
            <option value="0" ${state.filterAuthor === 0 ? 'selected' : ''}>すべて</option>
            ${authors
              .map(
                (a) =>
                  `<option value="${a.id}" ${state.filterAuthor === a.id ? 'selected' : ''}>${escapeHtml(a.display_name)}</option>`
              )
              .join('')}
          </select>
        </label>`
            : ''
        }

        ${
          canEdit
            ? `
        <label class="search-field">
          <span>公開状態</span>
          <select name="status">
            <option value="all" ${state.filterStatus === 'all' ? 'selected' : ''}>すべて（公開＋非公開）</option>
            <option value="publish" ${state.filterStatus === 'publish' ? 'selected' : ''}>公開のみ</option>
            <option value="private" ${state.filterStatus === 'private' ? 'selected' : ''}>🔒 非公開のみ</option>
          </select>
        </label>`
            : ''
        }

        <label class="search-field">
          <span>メディア種別</span>
          <select name="media">
            <option value="all" ${state.filterMedia === 'all' ? 'selected' : ''}>すべて</option>
            <option value="any" ${state.filterMedia === 'any' ? 'selected' : ''}>📎 メディアあり</option>
            <option value="image" ${state.filterMedia === 'image' ? 'selected' : ''}>🖼 画像</option>
            <option value="video" ${state.filterMedia === 'video' ? 'selected' : ''}>🎬 動画</option>
            <option value="audio" ${state.filterMedia === 'audio' ? 'selected' : ''}>🎵 音声</option>
          </select>
        </label>

        <label class="search-field">
          <span>メンション</span>
          <select name="mention">
            <option value="all" ${state.filterMention === 'all' ? 'selected' : ''}>すべて</option>
            ${canEdit ? `<option value="me" ${state.filterMention === 'me' ? 'selected' : ''}>📩 自分宛てのメンション</option>` : ''}
            ${authors
              .map(
                (a) =>
                  `<option value="${escapeHtml(a.user_login)}" ${
                    state.filterMention.toLowerCase() === a.user_login.toLowerCase() ? 'selected' : ''
                  }>@${escapeHtml(a.user_login)}（${escapeHtml(a.display_name)}）宛て</option>`
              )
              .join('')}
          </select>
        </label>

        <div class="search-field search-field-full">
          <span>時期（期間指定）</span>
          <div class="date-range-row">
            <input type="date" name="after" value="${escapeHtml(state.filterAfter)}" data-date-after aria-label="開始日" />
            <span>〜</span>
            <input type="date" name="before" value="${escapeHtml(state.filterBefore)}" data-date-before aria-label="終了日" />
          </div>
          <div class="date-presets-row">
            <button type="button" class="preset-chip" data-date-preset="today">今日</button>
            <button type="button" class="preset-chip" data-date-preset="7d">7日以内</button>
            <button type="button" class="preset-chip" data-date-preset="month">今月</button>
            <button type="button" class="preset-chip" data-date-preset="clear">指定なし</button>
          </div>
        </div>
      </div>

      <div class="search-panel-actions">
        <button type="button" class="btn-secondary" data-action="reset-search">リセット</button>
        <button type="submit" class="btn-primary">🔍 この条件で検索</button>
      </div>
    </form>`
    : '';

  if (state.loading && state.tweets.length === 0) {
    return `${searchPanelHtml}${activeBarHtml}<div class="empty-state">読み込み中…</div>`;
  }

  const listHtml =
    state.tweets.length > 0
      ? state.tweets.map((t) => renderTimelineThread(t)).join('')
      : `<div class="empty-state">${activeTags.length > 0 ? '条件に一致するつぶやきは見つかりませんでした。' : 'つぶやきはまだありません。'}</div>`;

  const loadMoreHtml =
    state.page < state.totalPages
      ? `<div class="load-more-wrap"><button type="button" class="btn-secondary" data-action="load-more">過去のつぶやきを読み込む</button></div>`
      : '';

  return `
    ${searchPanelHtml}
    ${activeBarHtml}
    <div class="tweet-list">${listHtml}</div>
    ${loadMoreHtml}
  `;
}

/**
 * タイムラインの親ツイート＋先頭返信＋間の件数＋最下部返信を描画する
 */
function renderTimelineThread(tweet: TweetItem): string {
  const first = tweet.thread_first ?? tweet.thread_children?.[0] ?? null;
  const last =
    tweet.thread_last !== undefined
      ? tweet.thread_last
      : tweet.thread_children && tweet.thread_children.length >= 2
        ? tweet.thread_children[tweet.thread_children.length - 1]
        : null;
  const middleCount = tweet.thread_middle_count ?? tweet.thread_remaining ?? 0;

  if (!first) {
    return renderTweetCard(tweet, { clickable: true, showReplyBanner: true });
  }

  const middleHtml =
    middleCount > 0
      ? `<div class="tl-thread-middle-gap"><button type="button" class="tl-thread-more" data-open-thread="${tweet.id}">⋯ 他 ${middleCount} 件の返信を表示 →</button></div>`
      : '';

  const lastHtml = last
    ? `<div class="tl-thread-child is-last">${renderTweetCard(last, { clickable: true, showReplyBanner: false, isThreadChild: true })}</div>`
    : '';

  return `
    <div class="tl-thread-group">
      <div class="tl-thread-root">
        ${renderTweetCard(tweet, { clickable: true, showReplyBanner: false, hasChildren: true })}
      </div>
      <div class="tl-thread-children">
        <div class="tl-thread-child ${!last ? 'is-last' : ''}">
          ${renderTweetCard(first, { clickable: true, showReplyBanner: false, isThreadChild: true })}
        </div>
        ${middleHtml}
        ${lastHtml}
      </div>
    </div>
  `;
}

function flattenReplyTree(nodes: ReplyTreeNode[]): TweetItem[] {
  const out: TweetItem[] = [];
  for (const n of nodes) {
    out.push(n.tweet);
    if (n.children.length > 0) {
      out.push(...flattenReplyTree(n.children));
    }
  }
  return out;
}

function renderThreadView(): string {
  if (state.loading || !state.activeThread) {
    return '<div class="empty-state">スレッドを読み込み中…</div>';
  }
  const { ancestors, tweet, reply_tree, thread_replies, reply_target_id } = state.activeThread;
  const canEdit = Boolean(state.meta?.can_edit);
  const linearReplies = thread_replies ?? flattenReplyTree(reply_tree ?? []);
  const hasAfter = linearReplies.length > 0;
  const tailTargetId = reply_target_id || (hasAfter ? linearReplies[linearReplies.length - 1].id : tweet.id);

  const backButtonHtml = `
    <div class="thread-back-bar">
      <button type="button" class="back-btn" data-action="back">← タイムラインへ戻る</button>
    </div>
  `;

  const ancestorsHtml = ancestors
    .map((a) => `<div class="thread-node">${renderTweetCard(a, { clickable: true, showReplyBanner: false })}</div>`)
    .join('');

  const mainCardHtml = `<div class="${hasAfter ? 'thread-node' : ''}">${renderTweetCard(tweet, {
    clickable: false,
    showReplyBanner: ancestors.length === 0,
  })}</div>`;

  const repliesHtml = linearReplies
    .map(
      (r, idx) =>
        `<div class="${idx < linearReplies.length - 1 ? 'thread-node' : ''}">${renderTweetCard(r, {
          clickable: true,
          showReplyBanner: false,
        })}</div>`
    )
    .join('');

  const replyBtnHtml = canEdit
    ? `<div class="thread-reply-cta"><button type="button" class="btn-primary" data-action="open-reply" data-tweet-id="${tailTargetId}">💬 ${hasAfter ? 'このスレッドに続けて返信する' : 'このつぶやきに返信する'}</button></div>`
    : '';

  return `
    ${backButtonHtml}
    <div class="linear-thread-chain">
      ${ancestorsHtml}
      ${mainCardHtml}
      ${repliesHtml}
    </div>
    ${replyBtnHtml}
  `;
}

interface CardRenderOptions {
  clickable: boolean;
  showReplyBanner: boolean;
  isThreadChild?: boolean;
  hasChildren?: boolean;
}

function renderTweetCard(tweet: TweetItem, opts: CardRenderOptions): string {
  const canEditAny = Boolean(state.meta?.can_edit);
  const canEditOwn =
    canEditAny && (tweet.can_edit !== undefined ? tweet.can_edit : tweet.author.id === state.meta?.current_user_id);
  const canReply = canEditAny;
  const statusBadge =
    tweet.status !== 'publish'
      ? `<span class="status-badge status-${tweet.status}">${getStatusLabel(tweet.status)}</span>`
      : '';

  const replyBanner =
    opts.showReplyBanner && tweet.reply_parent
      ? `<div class="reply-banner" data-open-thread="${tweet.reply_parent.id}">↩ ${escapeHtml(tweet.reply_parent.author_name)} への返信：${escapeHtml(tweet.reply_parent.excerpt)}</div>`
      : '';

  const bodyHtml = formatTweetContentHtml(tweet.content, state.meta?.authors);
  const mediaHtml = renderMediaHtml(tweet.media);

  const classes = [
    'tweet-card',
    opts.clickable ? 'is-clickable' : 'is-single',
    `status-card-${tweet.status}`,
    opts.isThreadChild ? 'is-thread-child' : '',
    opts.hasChildren ? 'has-thread-children' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return `
    <article class="${classes}" ${opts.clickable ? `data-card-thread="${tweet.id}"` : ''}>
      ${replyBanner}
      <div class="tweet-header">
        <a class="author-link" href="${escapeHtml(tweet.author.profile_url)}" target="_blank" rel="noopener noreferrer">
          <img class="avatar" src="${escapeHtml(tweet.author.avatar_url)}" alt="${escapeHtml(tweet.author.display_name)}" loading="lazy" />
        </a>
        <div class="author-meta">
          <div class="author-line">
            <a class="author-link author-name" href="${escapeHtml(tweet.author.profile_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(tweet.author.display_name)}</a>
            <span class="author-handle">@${escapeHtml(tweet.author.user_login)}</span>
            ${statusBadge}
          </div>
          <div class="tweet-time">${escapeHtml(opts.clickable ? tweet.relative_time : tweet.date)}</div>
        </div>
      </div>

      ${bodyHtml ? `<div class="tweet-body">${bodyHtml}</div>` : ''}
      ${mediaHtml}

      <div class="tweet-footer">
        <div class="footer-left">
          <span class="date-full">${escapeHtml(tweet.date)}</span>
          ${
            tweet.reply_count > 0 && opts.clickable
              ? `<span class="reply-count-pill">💬 ${tweet.reply_count}</span>`
              : ''
          }
        </div>
        <div class="footer-actions">
          ${
            canEditAny
              ? `
            ${canReply ? `<button type="button" class="mini-btn" data-action="open-reply" data-tweet-id="${tweet.id}">💬 返信</button>` : ''}
            <button type="button" class="mini-btn" data-action="copy-code" data-code="${escapeHtml(tweet.shortcode)}">引用</button>
            ${canEditOwn ? `<button type="button" class="mini-btn" data-action="open-edit" data-tweet-id="${tweet.id}">編集</button>` : ''}
          `
              : ''
          }
        </div>
      </div>
    </article>
  `;
}

function renderMediaHtml(media: TweetMediaItem[]): string {
  if (!media || media.length === 0) {
    return '';
  }
  const images = media.filter((m) => m.mime_type.startsWith('image/'));
  const videos = media.filter((m) => m.mime_type.startsWith('video/'));
  const audios = media.filter((m) => m.mime_type.startsWith('audio/'));

  let html = '<div class="media-wrap">';

  if (images.length > 0) {
    const gridClass = images.length === 1 ? 'grid-1' : 'grid-multi';
    html += `<div class="image-grid ${gridClass}">${images
      .map(
        (img) =>
          `<button type="button" class="image-tile" data-lightbox="${escapeHtml(img.url)}"><img src="${escapeHtml(img.medium || img.url)}" alt="${escapeHtml(img.title)}" loading="lazy" /></button>`
      )
      .join('')}</div>`;
  }

  if (videos.length > 0) {
    html += videos
      .map(
        (v) =>
          `<div class="video-tile"><video controls preload="metadata" playsinline><source src="${escapeHtml(v.url)}" type="${escapeHtml(v.mime_type)}"></video></div>`
      )
      .join('');
  }

  if (audios.length > 0) {
    html += audios
      .map(
        (a) =>
          `<div class="audio-tile"><div class="audio-title">🎵 ${escapeHtml(a.title)}</div><audio controls preload="metadata"><source src="${escapeHtml(a.url)}" type="${escapeHtml(a.mime_type)}"></audio></div>`
      )
      .join('');
  }

  html += '</div>';
  return html;
}

/**
 * 3ステータス排他トグル（公開[デフォルト] / 非公開 / 下書き）＋「ツイート」ボタン式コンポーザー
 */
function renderComposerModal(): string {
  const m = state.composerModal;
  const title =
    m.mode === 'edit'
      ? 'つぶやきを編集'
      : m.mode === 'reply'
        ? 'スレッドに返信'
        : '新しいつぶやき';

  const previewHtml =
    m.media.length > 0
      ? `<div class="composer-media-list">${m.media
          .map(
            (item, idx) => `
          <div class="composer-chip">
            ${
              item.mime_type.startsWith('image/')
                ? `<img src="${escapeHtml(item.thumbnail || item.url)}" alt="" />`
                : `<div class="chip-icon">${item.mime_type.startsWith('video/') ? '🎬' : '🎵'}</div>`
            }
            <button type="button" class="chip-del" data-remove-media="${idx}" aria-label="削除">×</button>
          </div>`
          )
          .join('')}</div>`
      : '';

  const submitLabel = m.mode === 'edit' ? '保存する' : m.mode === 'reply' ? '返信する' : 'ツイート';

  return `
    <div class="modal-backdrop" data-close-modal="composer">
      <div class="modal-sheet" role="dialog" aria-modal="true">
        <div class="modal-header">
          <strong>${title}</strong>
          <button type="button" class="icon-btn" data-action="close-composer">✕</button>
        </div>

        ${
          m.mode === 'reply' && m.targetTweet
            ? `<div class="reply-target-preview">↩ ${escapeHtml(m.targetTweet.author.display_name)}: ${escapeHtml(m.targetTweet.excerpt)}</div>`
            : ''
        }

        <div class="composer-body">
          <textarea class="composer-textarea" rows="5" placeholder="いま考えてること…（Markdown対応・文字数制限なし）" data-composer-textarea>${escapeHtml(m.content)}</textarea>
          ${previewHtml}
          ${m.infoHint ? `<div class="feedback-line is-info" data-composer-hint>${escapeHtml(m.infoHint)}</div>` : ''}
          ${m.uploadingText ? `<div class="feedback-line">${escapeHtml(m.uploadingText)}</div>` : ''}
          ${m.feedback ? `<div class="feedback-line is-error">${escapeHtml(m.feedback)}</div>` : ''}
        </div>

        <div class="composer-toolbar">
          <label class="upload-pill">
            📎 メディア追加
            <input type="file" accept="image/*,video/*,audio/*" multiple hidden data-composer-file />
          </label>
          <span class="char-count" data-composer-count>${countCharacters(m.content)}文字</span>
          ${
            m.mode === 'edit'
              ? '<button type="button" class="btn-danger-sm" data-action="delete-tweet">🗑 削除</button>'
              : ''
          }
        </div>

        <div class="composer-submit-row">
          <div class="status-toggle-group" role="group" aria-label="公開ステータス">
            <button type="button" class="status-toggle-btn ${m.status === 'publish' ? 'is-active' : ''}" data-status-option="publish" aria-pressed="${m.status === 'publish'}">公開</button>
            <button type="button" class="status-toggle-btn ${m.status === 'private' ? 'is-active' : ''}" data-status-option="private" aria-pressed="${m.status === 'private'}">🔒 非公開</button>
            <button type="button" class="status-toggle-btn ${m.status === 'draft' ? 'is-active' : ''}" data-status-option="draft" aria-pressed="${m.status === 'draft'}">📝 下書き</button>
          </div>
          <button type="button" class="btn-primary btn-tweet-submit" data-action="submit-composer" ${m.submitting ? 'disabled' : ''}>
            ${m.submitting ? '送信中…' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  `;
}

/**
 * 下書き専用モーダル（読み込むと新規入力欄へ反映し、元の下書きを削除）
 */
function renderDraftsModal(): string {
  const listHtml =
    state.drafts.length > 0
      ? state.drafts
          .map(
            (d) => `
          <div class="draft-row">
            <div class="draft-row-main" data-edit-draft="${d.id}">
              <div class="draft-row-text">${escapeHtml(d.excerpt || '(メディアのみ)')}</div>
              <div class="draft-row-meta">
                <span>${escapeHtml(d.date)}</span>
                ${d.media.length > 0 ? `<span>📎 ${d.media.length}件</span>` : ''}
                ${d.reply_parent ? `<span>↩ 返信の下書き</span>` : ''}
              </div>
            </div>
            <div class="draft-row-actions">
              <button type="button" class="mini-btn" data-edit-draft="${d.id}">読み込む</button>
              <button type="button" class="mini-btn mini-btn-danger" data-delete-draft="${d.id}">削除</button>
            </div>
          </div>`
          )
          .join('')
      : '<div class="empty-state">保存された下書きはありません。</div>';

  return `
    <div class="modal-backdrop" data-close-modal="drafts">
      <div class="modal-sheet" role="dialog" aria-modal="true">
        <div class="modal-header">
          <strong>📝 下書き一覧（${state.drafts.length}件）</strong>
          <button type="button" class="icon-btn" data-action="close-drafts">✕</button>
        </div>
        <p class="settings-hint">下書きはタイムラインには表示されません。タップすると新規入力欄へ読み込み、元の下書きは削除されます。</p>
        <div class="draft-list">${listHtml}</div>
      </div>
    </div>
  `;
}

/**
 * WordPress ログイン / アカウント設定モーダル
 */
function renderAuthModal(): string {
  const canEdit = Boolean(state.meta?.can_edit);
  const currentUser = getCurrentUser();
  const baseSite = state.config.siteUrl || (window.location.hostname === 'localhost' ? 'https://eimemo.com' : window.location.origin);
  const returnUrl = `${window.location.origin}${window.location.pathname}`;
  const wpAuthorizeUrl = buildWpAuthorizeUrl(baseSite, returnUrl);
  const wpProfileUrl = `${baseSite.replace(/\/+$/, '')}/wp-admin/profile.php#application-passwords-section`;

  const loggedInCard = canEdit
    ? `
      <div class="auth-status-card">
        <div class="auth-status-user">
          ${currentUser ? `<img class="avatar" src="${escapeHtml(currentUser.avatar_url)}" alt="" />` : ''}
          <div>
            <strong>${escapeHtml(currentUser?.display_name ?? state.config.username)}</strong>
            <div class="tweet-time">@${escapeHtml(currentUser?.user_login ?? state.config.username)} としてログイン中</div>
          </div>
        </div>
        <button type="button" class="btn-danger" data-action="logout">ログアウト</button>
      </div>
    `
    : `
      <div class="auth-onetap-box">
        <div class="auth-section-title">方法1：WordPress でワンタップログイン（Safari / PC向け）</div>
        <p class="settings-hint">
          WordPress の公式認証画面を開き、ログインして「承認」を押すだけで自動的に連携されます。
        </p>
        <a class="btn-wp-login" href="${escapeHtml(wpAuthorizeUrl)}">🔑 WordPress アカウントでログイン</a>
      </div>
      <div class="auth-divider"><span>または（iOS ホーム画面アプリ向け）</span></div>
    `;

  return `
    <div class="modal-backdrop" data-close-modal="settings">
      <div class="modal-sheet" role="dialog" aria-modal="true">
        <div class="modal-header">
          <strong>${canEdit ? '👤 アカウント・接続設定' : '🔑 WordPress ログイン'}</strong>
          <button type="button" class="icon-btn" data-action="close-settings">✕</button>
        </div>

        ${loggedInCard}

        <form class="settings-form" data-settings-form>
          ${!canEdit ? '<div class="auth-section-title">方法2：ユーザー名 ＋ アプリケーションパスワードでログイン</div>' : '<div class="auth-section-title">接続先・認証情報の変更</div>'}
          <label class="settings-field">
            <span>WordPress ユーザー名</span>
            <input type="text" name="username" autocomplete="username" placeholder="EIEI" value="${escapeHtml(state.config.username)}" />
          </label>
          <label class="settings-field">
            <span>アプリケーションパスワード（<a href="${escapeHtml(wpProfileUrl)}" target="_blank" rel="noopener noreferrer">WPプロフィールで発行 ↗</a>）</span>
            <input type="password" name="appPassword" autocomplete="current-password" placeholder="xxxx xxxx xxxx xxxx xxxx xxxx" value="${escapeHtml(state.config.appPassword)}" />
          </label>
          <label class="settings-field">
            <span>サイトURL（通常は空欄のままでOK）</span>
            <input type="url" name="siteUrl" placeholder="https://eimemo.com" value="${escapeHtml(state.config.siteUrl)}" />
          </label>
          <p class="settings-hint">
            ※認証情報はこの端末内（localStorage）にのみ保存され、GitHubやサーバーには一切保存されません。未ログイン状態では閲覧専用となり、他人が投稿することはできません。
          </p>
          ${state.settingsMessage ? `<div class="feedback-line">${escapeHtml(state.settingsMessage)}</div>` : ''}
          <div class="settings-actions">
            <button type="button" class="btn-secondary" data-action="close-settings">閉じる</button>
            <button type="submit" class="btn-primary">ログイン ＆ 接続確認</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderLightbox(): string {
  return `
    <div class="lightbox" data-action="close-lightbox">
      <img src="${escapeHtml(state.lightboxUrl)}" alt="" />
      <button type="button" class="lightbox-close" data-action="close-lightbox">×</button>
    </div>
  `;
}

function findInTree(nodes: ReplyTreeNode[], id: number): TweetItem | null {
  for (const node of nodes) {
    if (node.tweet.id === id) {
      return node.tweet;
    }
    const found = findInTree(node.children, id);
    if (found) {
      return found;
    }
  }
  return null;
}

function findTweetById(id: number): TweetItem | null {
  for (const t of state.tweets) {
    if (t.id === id) {
      return t;
    }
    if (t.thread_first?.id === id) {
      return t.thread_first;
    }
    if (t.thread_last?.id === id) {
      return t.thread_last;
    }
    const child = t.thread_children?.find((c) => c.id === id);
    if (child) {
      return child;
    }
  }
  const draft = state.drafts.find((d) => d.id === id);
  if (draft) {
    return draft;
  }
  if (state.activeThread) {
    if (state.activeThread.tweet.id === id) {
      return state.activeThread.tweet;
    }
    const anc = state.activeThread.ancestors.find((t) => t.id === id);
    if (anc) {
      return anc;
    }
    const lin = state.activeThread.thread_replies?.find((t) => t.id === id);
    if (lin) {
      return lin;
    }
    const inTree = findInTree(state.activeThread.reply_tree, id);
    if (inTree) {
      return inTree;
    }
  }
  return null;
}

/**
 * DOM イベントのバインド
 */
function bindEvents(): void {
  rootEl.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
    el.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const action = el.dataset.action;

      if (action === 'refresh') {
        state.notice = '';
        if (state.view === 'thread' && state.activeThread) {
          await openThread(state.activeThread.tweet.id);
        } else {
          await refreshAll();
        }
      } else if (action === 'toggle-search') {
        state.searchOpen = !state.searchOpen;
        render();
      } else if (action === 'reset-search') {
        state.filterQuery = '';
        state.filterAuthor = 0;
        state.filterStatus = 'all';
        state.filterMedia = 'all';
        state.filterMention = 'all';
        state.filterAfter = '';
        state.filterBefore = '';
        state.searchOpen = false;
        state.loading = true;
        render();
        await loadTimeline(1, false).catch((e) => {
          state.error = e instanceof Error ? e.message : '取得エラー';
        });
        state.loading = false;
        render();
      } else if (action === 'back') {
        state.view = 'timeline';
        state.activeThread = null;
        render();
      } else if (action === 'open-settings') {
        state.settingsOpen = true;
        state.settingsMessage = '';
        render();
      } else if (action === 'close-settings') {
        state.settingsOpen = false;
        render();
      } else if (action === 'logout') {
        state.config = clearAuth(state.config);
        api.updateConfig(state.config);
        state.settingsOpen = false;
        state.draftsOpen = false;
        state.drafts = [];
        state.draftsLoaded = false;
        state.filterStatus = 'all';
        state.notice = 'ログアウトしました（閲覧専用モードに戻りました）。';
        await refreshAll();
      } else if (action === 'open-drafts') {
        state.draftsOpen = true;
        render();
        await loadDrafts();
        render();
      } else if (action === 'close-drafts') {
        state.draftsOpen = false;
        render();
      } else if (action === 'open-create') {
        openComposer('create', null);
      } else if (action === 'close-composer') {
        state.composerModal.open = false;
        render();
      } else if (action === 'open-edit') {
        const id = Number(el.dataset.tweetId || 0);
        const t = findTweetById(id);
        if (t) {
          openComposer('edit', t);
        }
      } else if (action === 'open-reply') {
        const id = Number(el.dataset.tweetId || 0);
        const t = findTweetById(id);
        if (t) {
          openComposer('reply', t);
        }
      } else if (action === 'copy-code') {
        const code = el.dataset.code || '';
        if (code && navigator.clipboard) {
          await navigator.clipboard.writeText(code).catch(() => {});
          el.textContent = 'コピー済';
          window.setTimeout(() => {
            el.textContent = '引用';
          }, 1400);
        }
      } else if (action === 'load-more') {
        state.loading = true;
        render();
        await loadTimeline(state.page + 1, true).catch(() => {});
        state.loading = false;
        render();
      } else if (action === 'submit-composer') {
        await submitComposer(state.composerModal.status);
      } else if (action === 'delete-tweet') {
        await handleDeleteTweet();
      } else if (action === 'close-lightbox') {
        state.lightboxUrl = '';
        render();
      }
    });
  });

  // 3ステータス排他トグル切替（公開 / 非公開 / 下書き）
  const statusToggleBtns = Array.from(rootEl.querySelectorAll<HTMLElement>('[data-status-option]'));
  statusToggleBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextStatus = (btn.dataset.statusOption || 'publish') as TweetStatus;
      state.composerModal.status = nextStatus;
      statusToggleBtns.forEach((b) => {
        const active = b.dataset.statusOption === nextStatus;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });

  // 下書きを新規入力欄へ読み込む（元の下書きを削除）
  rootEl.querySelectorAll<HTMLElement>('[data-edit-draft]').forEach((el) => {
    el.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = Number(el.dataset.editDraft || 0);
      const draft = state.drafts.find((d) => d.id === id);
      if (draft) {
        await loadDraftIntoNewComposer(draft);
      }
    });
  });

  rootEl.querySelectorAll<HTMLElement>('[data-delete-draft]').forEach((el) => {
    el.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = Number(el.dataset.deleteDraft || 0);
      if (!id || !window.confirm('この下書きを削除しますか？')) {
        return;
      }
      try {
        await api.deleteTweet(id);
        await loadDrafts();
        render();
      } catch (err) {
        state.error = err instanceof Error ? err.message : '下書きの削除に失敗しました。';
        render();
      }
    });
  });

  // 検索フォーム送信 ＆ 期間プリセット
  const searchForm = rootEl.querySelector<HTMLFormElement>('[data-search-form]');
  if (searchForm) {
    const afterInput = searchForm.querySelector<HTMLInputElement>('[data-date-after]');
    const beforeInput = searchForm.querySelector<HTMLInputElement>('[data-date-before]');
    const fmtDate = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    searchForm.querySelectorAll<HTMLElement>('[data-date-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!afterInput || !beforeInput) return;
        const kind = btn.dataset.datePreset;
        const now = new Date();
        if (kind === 'today') {
          const t = fmtDate(now);
          afterInput.value = t;
          beforeInput.value = t;
        } else if (kind === '7d') {
          afterInput.value = fmtDate(new Date(now.getTime() - 6 * 86400000));
          beforeInput.value = fmtDate(now);
        } else if (kind === 'month') {
          afterInput.value = fmtDate(new Date(now.getFullYear(), now.getMonth(), 1));
          beforeInput.value = fmtDate(now);
        } else {
          afterInput.value = '';
          beforeInput.value = '';
        }
      });
    });

    searchForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(searchForm);
      state.filterQuery = String(fd.get('q') || '').trim();
      state.filterAuthor = Number(fd.get('author') || 0);
      state.filterStatus = String(fd.get('status') || 'all');
      state.filterMedia = (String(fd.get('media') || 'all') as MediaFilterType) || 'all';
      state.filterMention = String(fd.get('mention') || 'all');
      state.filterAfter = String(fd.get('after') || '');
      state.filterBefore = String(fd.get('before') || '');
      state.searchOpen = false;
      state.loading = true;
      render();
      await loadTimeline(1, false).catch((e) => {
        state.error = e instanceof Error ? e.message : '検索エラー';
      });
      state.loading = false;
      render();
    });
  }

  // カード全体タップでスレッド遷移
  rootEl.querySelectorAll<HTMLElement>('[data-card-thread]').forEach((card) => {
    card.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement;
      if (target.closest('a, button, video, audio, input, textarea, select')) {
        return;
      }
      const id = Number(card.dataset.cardThread || 0);
      if (id > 0) {
        void openThread(id);
      }
    });
  });

  // 返信元バナー／さらに返信ボタンからスレッド遷移
  rootEl.querySelectorAll<HTMLElement>('[data-open-thread]').forEach((el) => {
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const id = Number(el.dataset.openThread || 0);
      if (id > 0) {
        void openThread(id);
      }
    });
  });

  // 画像ライトボックス
  rootEl.querySelectorAll<HTMLElement>('[data-lightbox]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.lightboxUrl = btn.dataset.lightbox || '';
      render();
    });
  });

  // モーダル背景クリック閉じ
  rootEl.querySelectorAll<HTMLElement>('[data-close-modal]').forEach((backdrop) => {
    backdrop.addEventListener('click', (ev) => {
      if (ev.target !== backdrop) {
        return;
      }
      const kind = backdrop.dataset.closeModal;
      if (kind === 'composer') {
        state.composerModal.open = false;
      } else if (kind === 'drafts') {
        state.draftsOpen = false;
      } else {
        state.settingsOpen = false;
      }
      render();
    });
  });

  // コンポーザー入力イベント
  const ta = rootEl.querySelector<HTMLTextAreaElement>('[data-composer-textarea]');
  const countEl = rootEl.querySelector<HTMLElement>('[data-composer-count]');
  if (ta) {
    ta.addEventListener('input', () => {
      state.composerModal.content = ta.value;
      if (countEl) {
        countEl.textContent = `${countCharacters(ta.value)}文字`;
      }
    });
  }

  const fileInput = rootEl.querySelector<HTMLInputElement>('[data-composer-file]');
  if (fileInput) {
    fileInput.addEventListener('change', async () => {
      const files = Array.from(fileInput.files || []);
      if (files.length === 0) {
        return;
      }
      state.composerModal.submitting = true;
      state.composerModal.feedback = '';
      let done = 0;
      for (const file of files) {
        state.composerModal.uploadingText = `アップロード中… (${done}/${files.length})`;
        render();
        try {
          const uploaded = await api.uploadMedia(file);
          state.composerModal.media.push(uploaded);
          done += 1;
        } catch (err) {
          state.composerModal.feedback = err instanceof Error ? err.message : 'アップロード失敗';
          break;
        }
      }
      state.composerModal.uploadingText = '';
      state.composerModal.submitting = false;
      render();
    });
  }

  rootEl.querySelectorAll<HTMLElement>('[data-remove-media]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.removeMedia ?? -1);
      if (idx >= 0) {
        state.composerModal.media.splice(idx, 1);
        render();
      }
    });
  });

  // ログイン／設定フォーム送信
  const settingsForm = rootEl.querySelector<HTMLFormElement>('[data-settings-form]');
  if (settingsForm) {
    settingsForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(settingsForm);
      const nextConfig = saveConfig({
        siteUrl: String(fd.get('siteUrl') || ''),
        username: String(fd.get('username') || ''),
        appPassword: String(fd.get('appPassword') || ''),
      });
      state.config = nextConfig;
      api.updateConfig(nextConfig);

      state.settingsMessage = 'WordPress へログイン確認中…';
      render();

      try {
        const meta = await api.getMeta();
        state.meta = meta;
        if (nextConfig.username && !meta.authenticated) {
          state.settingsMessage = meta.auth_error
            ? `❌ ${meta.auth_error}`
            : '❌ 認証できませんでした（WordPress プラグインが v1.3.2 以降か、ユーザー名・アプリケーションパスワードを確認してください）';
        } else if (meta.can_edit) {
          state.settingsMessage = '✅ ログイン成功！投稿・編集・下書き管理が使えます。';
          state.notice = '';
          await loadTimeline(1, false);
          await loadDrafts();
        } else {
          state.settingsMessage = '✅ 接続成功（閲覧専用モード）';
          await loadTimeline(1, false);
        }
      } catch (err) {
        state.settingsMessage = err instanceof Error ? `❌ ${err.message}` : '❌ 接続に失敗しました';
      }
      render();
    });
  }
}

async function submitComposer(status: TweetStatus): Promise<void> {
  const m = state.composerModal;
  const mediaIds = m.media.map((x) => x.id);
  if (!m.content.trim() && mediaIds.length === 0) {
    m.feedback = '本文またはメディアを入力してください。';
    render();
    return;
  }

  m.submitting = true;
  m.feedback = '';
  render();

  try {
    if (m.mode === 'edit' && m.targetTweet) {
      await api.updateTweet(m.targetTweet.id, {
        content: m.content,
        media_ids: mediaIds,
        status,
      });
    } else {
      await api.createTweet({
        content: m.content,
        media_ids: mediaIds,
        reply_to: m.replyToId || undefined,
        status,
      });
    }

    m.open = false;
    state.notice = status === 'draft' ? '下書きに保存しました（ヘッダーの「📝 下書き」から確認できます）。' : '';
    await loadDrafts();

    if (state.view === 'thread' && state.activeThread) {
      await openThread(state.activeThread.tweet.id);
    } else {
      await loadTimeline(1, false);
      render();
    }
  } catch (err) {
    m.feedback = err instanceof Error ? err.message : '送信に失敗しました。';
    m.submitting = false;
    render();
  }
}

async function handleDeleteTweet(): Promise<void> {
  const target = state.composerModal.targetTweet;
  if (!target) {
    return;
  }
  if (!window.confirm('このつぶやきを削除（ゴミ箱へ移動）しますか？')) {
    return;
  }
  try {
    await api.deleteTweet(target.id);
    state.composerModal.open = false;
    if (state.view === 'thread' && state.activeThread?.tweet.id === target.id) {
      state.view = 'timeline';
      state.activeThread = null;
    }
    await loadDrafts();
    await loadTimeline(1, false);
    render();
  } catch (err) {
    state.composerModal.feedback = err instanceof Error ? err.message : '削除に失敗しました。';
    render();
  }
}

void bootstrap();
