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

  it('Markdownの見出し1〜6・装飾（下線/斜体/太字斜体）・リスト・引用・コード・リンクを変換する', () => {
    const md = [
      '# 見出し1',
      '#### 見出し4',
      '###### 見出し6',
      '####### 見出し7は対象外',
      '**太字** と *斜体* と ***太字斜体*** と __ 下線 __ と ~~取消~~ と `code`',
      '* スペース入り斜体 *',
      '> 引用メモ',
      '- 項目1',
      '- [CreateHub](https://eimemo.com)',
      '```html',
      '<h2 class="title">Hello</h2>',
      '```',
    ].join('\n');
    const html = formatTweetContentHtml(md);
    expect(html).toContain('<div class="md-h md-h1">見出し1</div>');
    expect(html).toContain('<div class="md-h md-h4">見出し4</div>');
    expect(html).toContain('<div class="md-h md-h6">見出し6</div>');
    expect(html).toContain('####### 見出し7は対象外');
    expect(html).toContain('<strong>太字</strong>');
    expect(html).toContain('<em>斜体</em>');
    expect(html).toContain('<strong><em>太字斜体</em></strong>');
    expect(html).toContain('<u class="md-u">下線</u>');
    expect(html).toContain('<del>取消</del>');
    expect(html).toContain('<code class="md-code">code</code>');
    expect(html).toContain('<em>スペース入り斜体</em>');
    expect(html).not.toContain('<li>スペース入り斜体');
    expect(html).toContain('<blockquote class="md-quote">');
    expect(html).toContain('<ul class="md-list">');
    expect(html).toContain('<a href="https://eimemo.com" target="_blank" rel="noopener noreferrer">CreateHub</a>');
    expect(html).toContain('<div class="md-code-lang">html</div>');
    expect(html).toContain('hljs-name');
  });

  it('C++・C#・HTML・Python のコードブロックを文字化けせずハイライトする', () => {
    const md = [
      '```c++',
      'std::cout << "Hello World!" << std::endl;',
      '```',
      '```c#',
      'Console.WriteLine("Hi");',
      '```',
      '```Python',
      'print("Hello World!")',
      '```',
    ].join('\n');
    const html = formatTweetContentHtml(md);
    expect(html).toContain('<div class="md-code-lang">c++</div>');
    expect(html).toContain('language-cpp');
    expect(html).toContain('<span class="hljs-string">&quot;Hello World!&quot;</span>');
    expect(html).not.toContain('&amp;lt;');
    expect(html).toContain('<div class="md-code-lang">c#</div>');
    expect(html).toContain('language-csharp');
    expect(html).toContain('<div class="md-code-lang">Python</div>');
    expect(html).toContain('language-python');
  });

  it('登録ユーザーへの @メンションをリンク化し、メールやコード内は除外する', () => {
    const authors = [
      {
        id: 1,
        display_name: 'えいえい',
        user_login: 'EIEI',
        avatar_url: '',
        profile_url: 'https://eimemo.com/posts/author/eiei/',
      },
      {
        id: 2,
        display_name: 'じぇみ',
        user_login: 'Gemini',
        avatar_url: '',
        profile_url: 'https://eimemo.com/posts/author/gemini/',
      },
    ];
    const html = formatTweetContentHtml('@gemini こんにちは！ test@Gemini.com `@Gemini` @unknown', authors);
    expect(html).toContain(
      '<a class="md-mention" href="https://eimemo.com/posts/author/gemini/" target="_blank" rel="noopener noreferrer" title="じぇみ (@Gemini)">@Gemini</a>'
    );
    expect(html).toContain('test@Gemini.com');
    expect(html).toContain('<code class="md-code">@Gemini</code>');
    expect(html).toContain('@unknown');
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
    const url = buildWpAuthorizeUrl('https://eimemo.com/', 'https://eimemo.com/my-tools/tweet-app/');
    expect(url).toContain('https://eimemo.com/wp-admin/authorize-application.php?');
    expect(url).toContain('app_name=CreateHub+Tweet+App');
    expect(url).toContain('success_url=https%3A%2F%2Feimemo.com%2Fmy-tools%2Ftweet-app%2F');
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
