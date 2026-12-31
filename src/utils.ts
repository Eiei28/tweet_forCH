import type { TweetStatus } from './types';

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
 * つぶやき本文の改行・URLを安全にHTML化する
 */
export function formatTweetContentHtml(raw: string): string {
  const escaped = escapeHtml(raw.trim());
  if (!escaped) {
    return '';
  }
  const linked = escaped.replace(
    /(https?:\/\/[^\s<>"']+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  return linked.replace(/\r?\n/g, '<br />');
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
