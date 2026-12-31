import { TweetApiClient } from './api';
import { loadConfig, saveConfig } from './storage';
import type {
  AppConfig,
  SiteMetaResponse,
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
  page: number;
  totalPages: number;
  filterAuthor: number;
  filterStatus: string;
  loading: boolean;
  error: string;
  view: 'timeline' | 'thread';
  activeThread: TweetThreadResponse | null;
  composerModal: {
    open: boolean;
    mode: 'create' | 'edit' | 'reply';
    targetTweet: TweetItem | null;
    replyToId: number;
    content: string;
    authorId: number;
    status: TweetStatus;
    media: TweetMediaItem[];
    submitting: boolean;
    uploadingText: string;
    feedback: string;
  };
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
  page: 1,
  totalPages: 1,
  filterAuthor: 0,
  filterStatus: 'all',
  loading: true,
  error: '',
  view: 'timeline',
  activeThread: null,
  composerModal: {
    open: false,
    mode: 'create',
    targetTweet: null,
    replyToId: 0,
    content: '',
    authorId: 0,
    status: 'publish',
    media: [],
    submitting: false,
    uploadingText: '',
    feedback: '',
  },
  settingsOpen: false,
  settingsMessage: '',
  lightboxUrl: '',
};

const rootEl = document.getElementById('app') as HTMLElement;

/**
 * アプリ起動時の初期化
 */
async function bootstrap(): Promise<void> {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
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
  });
  state.page = res.page;
  state.totalPages = res.total_pages;
  state.tweets = append ? [...state.tweets, ...res.items] : res.items;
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
  const defaultAuthor =
    target && mode === 'edit'
      ? target.author.id
      : state.meta?.current_user_id || state.meta?.authors?.[0]?.id || 0;

  state.composerModal = {
    open: true,
    mode,
    targetTweet: target,
    replyToId: mode === 'reply' && target ? target.id : 0,
    content: mode === 'edit' && target ? target.content : '',
    authorId: defaultAuthor,
    status: mode === 'edit' && target ? target.status : 'publish',
    media: mode === 'edit' && target ? [...target.media] : [],
    submitting: false,
    uploadingText: '',
    feedback: '',
  };
  render();
  const ta = rootEl.querySelector<HTMLTextAreaElement>('[data-composer-textarea]');
  if (ta) {
    ta.focus();
  }
}

/**
 * 画面全体のレンダリング
 */
function render(): void {
  const canEdit = Boolean(state.meta?.can_edit);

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
          <button type="button" class="icon-btn" data-action="refresh" title="更新" aria-label="更新">↻</button>
          <button type="button" class="icon-btn ${canEdit ? 'is-connected' : ''}" data-action="open-settings" title="接続設定" aria-label="設定">⚙</button>
        </div>
      </header>

      <main class="app-main">
        ${state.error ? `<div class="banner banner-error">${escapeHtml(state.error)}</div>` : ''}
        ${!canEdit && !state.loading ? `<div class="banner banner-info">閲覧モード中（投稿・編集・非公開閲覧には右上の ⚙ からログイン設定を行ってください）</div>` : ''}
        ${state.view === 'timeline' ? renderTimelineView() : renderThreadView()}
      </main>

      ${
        canEdit
          ? '<button type="button" class="fab" data-action="open-create" aria-label="新しいつぶやき">＋</button>'
          : ''
      }

      ${state.composerModal.open ? renderComposerModal() : ''}
      ${state.settingsOpen ? renderSettingsModal() : ''}
      ${state.lightboxUrl ? renderLightbox() : ''}
    </div>
  `;

  bindEvents();
}

function renderTimelineView(): string {
  const authors = state.meta?.authors ?? [];
  const canEdit = Boolean(state.meta?.can_edit);

  const authorTabs =
    authors.length > 1
      ? `
    <div class="filter-row">
      <button type="button" class="chip ${state.filterAuthor === 0 ? 'is-active' : ''}" data-filter-author="0">すべて</button>
      ${authors
        .map(
          (a) =>
            `<button type="button" class="chip ${state.filterAuthor === a.id ? 'is-active' : ''}" data-filter-author="${a.id}">${escapeHtml(a.display_name)}</button>`
        )
        .join('')}
    </div>`
      : '';

  const statusTabs = canEdit
    ? `
    <div class="filter-row">
      ${[
        ['all', '全ステータス'],
        ['publish', '公開'],
        ['private', '🔒 非公開'],
        ['draft', '📝 下書き'],
      ]
        .map(
          ([key, label]) =>
            `<button type="button" class="chip chip-sub ${state.filterStatus === key ? 'is-active' : ''}" data-filter-status="${key}">${label}</button>`
        )
        .join('')}
    </div>`
    : '';

  if (state.loading && state.tweets.length === 0) {
    return `${authorTabs}${statusTabs}<div class="empty-state">読み込み中…</div>`;
  }

  const listHtml =
    state.tweets.length > 0
      ? state.tweets.map((t) => renderTweetCard(t, true)).join('')
      : '<div class="empty-state">つぶやきはまだありません。</div>';

  const loadMoreHtml =
    state.page < state.totalPages
      ? `<div class="load-more-wrap"><button type="button" class="btn-secondary" data-action="load-more">過去のつぶやきを読み込む</button></div>`
      : '';

  return `
    <div class="filters-wrap">${authorTabs}${statusTabs}</div>
    <div class="tweet-list">${listHtml}</div>
    ${loadMoreHtml}
  `;
}

function renderThreadView(): string {
  if (state.loading || !state.activeThread) {
    return '<div class="empty-state">スレッドを読み込み中…</div>';
  }
  const { ancestors, tweet, replies } = state.activeThread;
  const canEdit = Boolean(state.meta?.can_edit);

  const ancestorsHtml =
    ancestors.length > 0
      ? `<div class="thread-ancestors">${ancestors
          .map((a) => `<div class="thread-node">${renderTweetCard(a, true, false)}</div>`)
          .join('')}</div>`
      : '';

  const replyBtnHtml = canEdit
    ? `<div class="thread-reply-cta"><button type="button" class="btn-primary" data-action="open-reply" data-tweet-id="${tweet.id}">💬 このつぶやきに返信する</button></div>`
    : '';

  const repliesHtml =
    replies.length > 0
      ? `<h2 class="section-title">返信（${replies.length}件）</h2><div class="tweet-list">${replies
          .map((r) => renderTweetCard(r, true, false))
          .join('')}</div>`
      : '';

  return `
    ${ancestorsHtml}
    ${renderTweetCard(tweet, false, ancestors.length === 0)}
    ${replyBtnHtml}
    ${repliesHtml}
  `;
}

function renderTweetCard(tweet: TweetItem, clickable: boolean, showReplyBanner = true): string {
  const canEdit = Boolean(state.meta?.can_edit);
  const statusBadge =
    tweet.status !== 'publish'
      ? `<span class="status-badge status-${tweet.status}">${getStatusLabel(tweet.status)}</span>`
      : '';

  const replyBanner =
    showReplyBanner && tweet.reply_parent
      ? `<div class="reply-banner" data-open-thread="${tweet.reply_parent.id}">↩ ${escapeHtml(tweet.reply_parent.author_name)} への返信：${escapeHtml(tweet.reply_parent.excerpt)}</div>`
      : '';

  const bodyHtml = formatTweetContentHtml(tweet.content);
  const mediaHtml = renderMediaHtml(tweet.media);

  return `
    <article class="tweet-card ${clickable ? 'is-clickable' : 'is-single'} status-card-${tweet.status}" ${
      clickable ? `data-card-thread="${tweet.id}"` : ''
    }>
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
          <div class="tweet-time">${escapeHtml(clickable ? tweet.relative_time : tweet.date)}</div>
        </div>
      </div>

      ${bodyHtml ? `<div class="tweet-body">${bodyHtml}</div>` : ''}
      ${mediaHtml}

      <div class="tweet-footer">
        <div class="footer-left">
          <span class="date-full">${escapeHtml(tweet.date)}</span>
          ${
            tweet.reply_count > 0 && clickable
              ? `<span class="reply-count-pill">💬 ${tweet.reply_count}</span>`
              : ''
          }
        </div>
        <div class="footer-actions">
          ${
            canEdit
              ? `
            <button type="button" class="mini-btn" data-action="open-reply" data-tweet-id="${tweet.id}">💬 返信</button>
            <button type="button" class="mini-btn" data-action="copy-code" data-code="${escapeHtml(tweet.shortcode)}">引用</button>
            <button type="button" class="mini-btn" data-action="open-edit" data-tweet-id="${tweet.id}">編集</button>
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

function renderComposerModal(): string {
  const m = state.composerModal;
  const authors = state.meta?.authors ?? [];
  const title = m.mode === 'edit' ? 'つぶやきを編集' : m.mode === 'reply' ? 'スレッドに返信' : '新しいつぶやき';

  const authorSelect =
    state.meta?.can_switch_author && authors.length > 1
      ? `
    <label class="field-inline">
      <span>投稿者</span>
      <select data-composer-author>
        ${authors
          .map(
            (a) =>
              `<option value="${a.id}" ${a.id === m.authorId ? 'selected' : ''}>${escapeHtml(a.display_name)} (@${escapeHtml(a.user_login)})</option>`
          )
          .join('')}
      </select>
    </label>`
      : '';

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
          ${authorSelect}
          <textarea class="composer-textarea" rows="5" placeholder="いま考えてること…（文字数制限なし）" data-composer-textarea>${escapeHtml(m.content)}</textarea>
          ${previewHtml}
          ${m.uploadingText ? `<div class="feedback-line">${escapeHtml(m.uploadingText)}</div>` : ''}
          ${m.feedback ? `<div class="feedback-line is-error">${escapeHtml(m.feedback)}</div>` : ''}
        </div>

        <div class="composer-footer">
          <div class="composer-footer-left">
            <label class="upload-pill">
              📎 メディア
              <input type="file" accept="image/*,video/*,audio/*" multiple hidden data-composer-file />
            </label>
            <span class="char-count" data-composer-count>${countCharacters(m.content)}文字</span>
          </div>
          <div class="composer-footer-right">
            <select data-composer-status aria-label="公開状態">
              <option value="publish" ${m.status === 'publish' ? 'selected' : ''}>公開</option>
              <option value="private" ${m.status === 'private' ? 'selected' : ''}>非公開</option>
              <option value="draft" ${m.status === 'draft' ? 'selected' : ''}>下書き</option>
            </select>
            ${
              m.mode === 'edit'
                ? '<button type="button" class="btn-danger" data-action="delete-tweet">削除</button>'
                : ''
            }
            <button type="button" class="btn-primary" data-action="submit-composer" ${m.submitting ? 'disabled' : ''}>
              ${m.submitting ? '送信中…' : m.mode === 'edit' ? '保存' : '投稿'}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderSettingsModal(): string {
  return `
    <div class="modal-backdrop" data-close-modal="settings">
      <div class="modal-sheet" role="dialog" aria-modal="true">
        <div class="modal-header">
          <strong>⚙ WordPress 接続設定</strong>
          <button type="button" class="icon-btn" data-action="close-settings">✕</button>
        </div>
        <form class="settings-form" data-settings-form>
          <label class="settings-field">
            <span>サイトURL（同一ドメイン配置時は空欄でもOK）</span>
            <input type="url" name="siteUrl" placeholder="https://eimemo.com" value="${escapeHtml(state.config.siteUrl)}" />
          </label>
          <label class="settings-field">
            <span>WordPress ユーザー名</span>
            <input type="text" name="username" autocomplete="username" placeholder="EIEI" value="${escapeHtml(state.config.username)}" />
          </label>
          <label class="settings-field">
            <span>アプリケーションパスワード</span>
            <input type="password" name="appPassword" autocomplete="current-password" placeholder="xxxx xxxx xxxx xxxx xxxx xxxx" value="${escapeHtml(state.config.appPassword)}" />
          </label>
          <p class="settings-hint">
            認証情報はこの端末（ブラウザの localStorage）にのみ保存されます。未入力のまま保存すると閲覧専用モードになります。
          </p>
          ${state.settingsMessage ? `<div class="feedback-line">${escapeHtml(state.settingsMessage)}</div>` : ''}
          <div class="settings-actions">
            <button type="button" class="btn-secondary" data-action="close-settings">閉じる</button>
            <button type="submit" class="btn-primary">接続テスト ＆ 保存</button>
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

function findTweetById(id: number): TweetItem | null {
  const fromList = state.tweets.find((t) => t.id === id);
  if (fromList) {
    return fromList;
  }
  if (state.activeThread) {
    if (state.activeThread.tweet.id === id) {
      return state.activeThread.tweet;
    }
    const anc = state.activeThread.ancestors.find((t) => t.id === id);
    if (anc) {
      return anc;
    }
    const rep = state.activeThread.replies.find((t) => t.id === id);
    if (rep) {
      return rep;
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
        if (state.view === 'thread' && state.activeThread) {
          await openThread(state.activeThread.tweet.id);
        } else {
          await refreshAll();
        }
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
        await submitComposer();
      } else if (action === 'delete-tweet') {
        await handleDeleteTweet();
      } else if (action === 'close-lightbox') {
        state.lightboxUrl = '';
        render();
      }
    });
  });

  // フィルタ切替
  rootEl.querySelectorAll<HTMLElement>('[data-filter-author]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.filterAuthor = Number(el.dataset.filterAuthor || 0);
      state.loading = true;
      render();
      await loadTimeline(1, false).catch((e) => {
        state.error = e instanceof Error ? e.message : '取得エラー';
      });
      state.loading = false;
      render();
    });
  });

  rootEl.querySelectorAll<HTMLElement>('[data-filter-status]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.filterStatus = el.dataset.filterStatus || 'all';
      state.loading = true;
      render();
      await loadTimeline(1, false).catch((e) => {
        state.error = e instanceof Error ? e.message : '取得エラー';
      });
      state.loading = false;
      render();
    });
  });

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

  // 返信元バナーからスレッド遷移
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
      if (backdrop.dataset.closeModal === 'composer') {
        state.composerModal.open = false;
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

  const authorSel = rootEl.querySelector<HTMLSelectElement>('[data-composer-author]');
  if (authorSel) {
    authorSel.addEventListener('change', () => {
      state.composerModal.authorId = Number(authorSel.value || 0);
    });
  }

  const statusSel = rootEl.querySelector<HTMLSelectElement>('[data-composer-status]');
  if (statusSel) {
    statusSel.addEventListener('change', () => {
      state.composerModal.status = statusSel.value as TweetStatus;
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

  // 設定フォーム送信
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

      state.settingsMessage = '接続を確認中…';
      render();

      try {
        const meta = await api.getMeta();
        state.meta = meta;
        if (nextConfig.username && !meta.authenticated) {
          state.settingsMessage = '接続できましたが認証されませんでした（ユーザー名・アプリケーションパスワード・.htaccess設定を確認してください）';
        } else {
          state.settingsMessage = meta.can_edit
            ? '✅ 認証成功！投稿・編集が使えます。'
            : '✅ 接続成功（閲覧モード）';
          await loadTimeline(1, false);
        }
      } catch (err) {
        state.settingsMessage = err instanceof Error ? `❌ ${err.message}` : '❌ 接続に失敗しました';
      }
      render();
    });
  }
}

async function submitComposer(): Promise<void> {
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
        author_id: m.authorId || undefined,
        status: m.status,
      });
    } else {
      await api.createTweet({
        content: m.content,
        media_ids: mediaIds,
        author_id: m.authorId || undefined,
        reply_to: m.replyToId || undefined,
        status: m.status,
      });
    }

    m.open = false;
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
    await loadTimeline(1, false);
    render();
  } catch (err) {
    state.composerModal.feedback = err instanceof Error ? err.message : '削除に失敗しました。';
    render();
  }
}

void bootstrap();
