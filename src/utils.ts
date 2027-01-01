import hljs from 'highlight.js/lib/common';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import nginx from 'highlight.js/lib/languages/nginx';
import powershell from 'highlight.js/lib/languages/powershell';
import type { TweetAuthor, TweetStatus } from './types';

hljs.registerLanguage('dart', dart);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('nginx', nginx);
hljs.registerLanguage('powershell', powershell);

const LANG_ALIAS_MAP: Record<string, string> = {
  'c++': 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  js: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  rb: 'ruby',
  sh: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  ps1: 'powershell',
  docker: 'dockerfile',
  'objective-c': 'objectivec',
  objc: 'objectivec',
};

function normalizeCodeLanguage(raw: string): string {
  const lower = raw.trim().toLowerCase();
  return LANG_ALIAS_MAP[lower] ?? lower;
}

/**
 * HTML特殊文字を安全にエスケープする
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * インライン Markdown（コード・リンク・自動URL・@メンション・太字斜体・太字・下線・斜体・取り消し線）を安全にHTML化する
 */
function formatMarkdownInline(raw: string, authorMap?: Map<string, TweetAuthor>): string {
  let text = escapeHtml(raw);
  const tokens: Array<{ key: string; html: string }> = [];

  const stash = (html: string): string => {
    const key = `%%EH_TOK_${tokens.length}%%`;
    tokens.push({ key, html });
    return key;
  };

  // 1. インラインコード `...`
  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    stash(`<code class="md-code">${code}</code>`)
  );

  // 2. Markdown リンク [label](https://...) ※http/https のみ許可して javascript: XSS を遮断
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) =>
    stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  );

  // 3. 生URLの自動リンク化
  text = text.replace(/(https?:\/\/[^\s<>"'）)」、。]+)/g, (_m, url: string) =>
    stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
  );

  // 3.5. サイト内ユーザーへの @メンション（メールアドレス・コード内は除外）
  if (authorMap && authorMap.size > 0) {
    text = text.replace(/(?<![a-zA-Z0-9._%+-])@([a-zA-Z0-9_-]{2,60})/g, (full, handle: string) => {
      const target = authorMap.get(handle.toLowerCase());
      if (!target) {
        return full;
      }
      return stash(
        `<a class="md-mention" href="${escapeHtml(target.profile_url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(target.display_name)} (@${escapeHtml(target.user_login)})">@${escapeHtml(target.user_login)}</a>`
      );
    });
  }

  // 4. 装飾（太字斜体 *** / 太字 ** / 下線 __ / 斜体 * / 取り消し線 ~~ ※内側の余白あり記法にも対応）
  text = text.replace(/\*\*\*([^\n]+?)\*\*\*/g, (_m, inner: string) => `<strong><em>${inner.trim()}</em></strong>`);
  text = text.replace(/\*\*([^\n]+?)\*\*/g, (_m, inner: string) => `<strong>${inner.trim()}</strong>`);
  text = text.replace(/__([^\n]+?)__/g, (_m, inner: string) => `<u class="md-u">${inner.trim()}</u>`);
  text = text.replace(/(?<!\*)\*(?!\*)([^\*\n]+?)(?<!\*)\*(?!\*)/g, (_m, inner: string) => `<em>${inner.trim()}</em>`);
  text = text.replace(/~~([^\n]+?)~~/g, (_m, inner: string) => `<del>${inner.trim()}</del>`);

  for (const tok of tokens) {
    text = text.split(tok.key).join(tok.html);
  }
  return text;
}

/**
 * つぶやき本文を安全な Markdown 対応 HTML（シンタックスハイライト・@メンション付き）へ変換する
 */
export function formatTweetContentHtml(raw: string, authors?: TweetAuthor[]): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }

  const authorMap = new Map<string, TweetAuthor>();
  if (authors) {
    for (const a of authors) {
      authorMap.set(a.user_login.toLowerCase(), a);
    }
  }
  const inline = (line: string) => formatMarkdownInline(line, authorMap);

  let normalized = trimmed.replace(/\r\n?/g, '\n');

  // 1. フェンスコードブロック ```lang ... ``` をシンタックスハイライト付きで退避
  const codeBlocks: string[] = [];
  normalized = normalized.replace(
    /```([a-zA-Z0-9_+#-]*)[ \t]*\n([\s\S]*?)```/g,
    (_m, rawLang: string, body: string) => {
      const idx = codeBlocks.length;
      const displayLang = rawLang.trim();
      const hljsLang = normalizeCodeLanguage(displayLang);
      const cleaned = body.replace(/\n+$/, '');
      let renderedCode = escapeHtml(cleaned);
      if (hljsLang && hljs.getLanguage(hljsLang)) {
        try {
          renderedCode = hljs.highlight(cleaned, { language: hljsLang, ignoreIllegals: true }).value;
        } catch {
          renderedCode = escapeHtml(cleaned);
        }
      }
      const langBadge = displayLang ? `<div class="md-code-lang">${escapeHtml(displayLang)}</div>` : '';
      const codeClass = hljsLang ? ` class="hljs language-${escapeHtml(hljsLang)}"` : '';
      codeBlocks.push(
        `<div class="md-code-block">${langBadge}<pre class="md-pre"><code${codeClass}>${renderedCode}</code></pre></div>`
      );
      return `\n%%EH_CODE_BLOCK_${idx}%%\n`;
    }
  );

  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let paraBuf: string[] = [];
  let quoteBuf: string[] = [];
  let listType: '' | 'ul' | 'ol' = '';
  let listBuf: string[] = [];

  const flushPara = () => {
    if (paraBuf.length === 0) return;
    blocks.push(`<p>${paraBuf.map(inline).join('<br />')}</p>`);
    paraBuf = [];
  };
  const flushQuote = () => {
    if (quoteBuf.length === 0) return;
    blocks.push(`<blockquote class="md-quote"><p>${quoteBuf.map(inline).join('<br />')}</p></blockquote>`);
    quoteBuf = [];
  };
  const flushList = () => {
    if (!listType || listBuf.length === 0) return;
    const tag = listType;
    blocks.push(`<${tag} class="md-list">${listBuf.map((i) => `<li>${inline(i)}</li>`).join('')}</${tag}>`);
    listType = '';
    listBuf = [];
  };

  for (const line of lines) {
    const t = line.trim();

    const codeMatch = t.match(/^%%EH_CODE_BLOCK_(\d+)%%$/);
    if (codeMatch) {
      flushPara();
      flushQuote();
      flushList();
      blocks.push(codeBlocks[Number(codeMatch[1])] ?? '');
      continue;
    }

    if (t === '') {
      flushPara();
      flushQuote();
      flushList();
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(t)) {
      flushPara();
      flushQuote();
      flushList();
      blocks.push('<hr class="md-hr" />');
      continue;
    }

    // 見出し（# 〜 ###### の6段階まで。7個以上は通常テキスト）
    const headMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headMatch) {
      flushPara();
      flushQuote();
      flushList();
      const level = headMatch[1].length;
      blocks.push(`<div class="md-h md-h${level}">${inline(headMatch[2].trim())}</div>`);
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      flushPara();
      flushList();
      quoteBuf.push(quoteMatch[1]);
      continue;
    }

    // 箇条書き（- / + / * ※「* テキスト *」のように末尾が * で閉じる行は斜体として扱う）
    const ulDash = line.match(/^\s*[-+]\s+(.+)$/);
    const ulStar = !ulDash && !/\*\s*$/.test(line) ? line.match(/^\s*\*\s+(.+)$/) : null;
    const ulMatch = ulDash || ulStar;
    if (ulMatch) {
      flushPara();
      flushQuote();
      if (listType !== 'ul') {
        flushList();
        listType = 'ul';
      }
      listBuf.push(ulMatch[1]);
      continue;
    }

    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      flushPara();
      flushQuote();
      if (listType !== 'ol') {
        flushList();
        listType = 'ol';
      }
      listBuf.push(olMatch[1]);
      continue;
    }

    flushQuote();
    flushList();
    paraBuf.push(line);
  }

  flushPara();
  flushQuote();
  flushList();

  return blocks.join('\n');
}

/**
 * 絵文字（サロゲートペア）を含めて正確に文字数を数える
 */
export function countCharacters(text: string): number {
  return Array.from(text).length;
}

/**
 * ステータス表示用ラベルを返す
 */
export function getStatusLabel(status: TweetStatus): string {
  switch (status) {
    case 'private':
      return '🔒 非公開';
    case 'draft':
      return '📝 下書き';
    default:
      return '公開';
  }
}
