import { describe, expect, it } from 'vitest';
import {
  buildBasicAuthHeader,
  buildWpAuthorizeUrl,
  extractWpAuthCallback,
  normalizeSiteUrl,
} from '../src/storage';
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

  it('Markdownの見出し・装飾・リスト・引用・コード・リンクを変換する', () => {
    const md = [
      '# 見出しテスト',
      '**太字** と *斜体* と ~~取消~~ と `code`',
      '> 引用メモ',
      '- 項目1',
      '- [CreateHub](https://eimemo.com)',
      '```ts',
      'const x = 1 < 2;',
      '```',
    ].join('\n');
    const html = formatTweetContentHtml(md);
    expect(html).toContain('<h3 class="md-h md-h1">見出しテスト</h3>');
    expect(html).toContain('<strong>太字</strong>');
    expect(html).toContain('<em>斜体</em>');
    expect(html).toContain('<del>取消</del>');
    expect(html).toContain('<code class="md-code">code</code>');
    expect(html).toContain('<blockquote class="md-quote">');
    expect(html).toContain('<ul class="md-list">');
    expect(html).toContain('<a href="https://eimemo.com" target="_blank" rel="noopener noreferrer">CreateHub</a>');
    expect(html).toContain('<pre class="md-pre"><code class="language-ts">const x = 1 &lt; 2;</code></pre>');
  });

  it('Markdown内のXSS・javascriptリンクを無害化する', () => {
    const html = formatTweetContentHtml('<img src=x onerror=alert(1)> [click](javascript:alert(1))');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href="javascript:');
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

  it('WordPressワンタップ認証URLを正しく生成する', () => {
    const url = buildWpAuthorizeUrl('https://eimemo.com/', 'https://eimemo.com/tweet-app/');
    expect(url).toContain('https://eimemo.com/wp-admin/authorize-application.php?');
    expect(url).toContain('app_name=CreateHub+Tweet+App');
    expect(url).toContain('success_url=https%3A%2F%2Feimemo.com%2Ftweet-app%2F');
  });

  it('WordPress認証コールバックのクエリを正しく抽出する', () => {
    const parsed = extractWpAuthCallback(
      '?site_url=https%3A%2F%2Feimemo.com%2F&user_login=EIEI&password=abcd+efgh+1234'
    );
    expect(parsed).toEqual({
      siteUrl: 'https://eimemo.com',
      username: 'EIEI',
      appPassword: 'abcd efgh 1234',
    });
    expect(extractWpAuthCallback('?user_login=EIEI')).toBeNull();
  });
});
