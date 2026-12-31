import { describe, expect, it } from 'vitest';
import { buildBasicAuthHeader, normalizeSiteUrl } from '../src/storage';
import { countCharacters, escapeHtml, formatTweetContentHtml, getStatusLabel } from '../src/utils';

describe('utils & storage', () => {
  it('HTML特殊文字を安全にエスケープする', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
    );
  });

  it('本文の改行とURLを安全に変換する', () => {
    const html = formatTweetContentHtml('こんにちは\nhttps://eimemo.com/tweets/');
    expect(html).toContain('<br />');
    expect(html).toContain('<a href="https://eimemo.com/tweets/" target="_blank" rel="noopener noreferrer">');
  });

  it('絵文字を含む文字数を正確にカウントする', () => {
    expect(countCharacters('あいう🎉🚀')).toBe(5);
  });

  it('公開状態のラベルを返す', () => {
    expect(getStatusLabel('publish')).toBe('公開');
    expect(getStatusLabel('private')).toBe('🔒 非公開');
    expect(getStatusLabel('draft')).toBe('📝 下書き');
  });

  it('サイトURL末尾のスラッシュを取り除く', () => {
    expect(normalizeSiteUrl('https://eimemo.com///')).toBe('https://eimemo.com');
    expect(normalizeSiteUrl('  ')).toBe('');
  });

  it('Basic認証ヘッダーを正しく生成する', () => {
    expect(buildBasicAuthHeader('EIEI', 'abcd efgh')).toBe(
      `Basic ${btoa('EIEI:abcd efgh')}`
    );
    expect(buildBasicAuthHeader('', 'abcd')).toBeNull();
  });
});
