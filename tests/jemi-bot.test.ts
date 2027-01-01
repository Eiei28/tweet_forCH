import { describe, expect, it } from 'vitest';
import {
  buildGenericErrorReply,
  buildQuotaErrorReply,
  collectCasualReplyCandidates,
  countTodayJemiOriginals,
  decideCasualReplyByScore,
  getJstParts,
  isQuotaOrRateLimitError,
  parseCasualReplyDecision,
  parseOriginalWithMemoryResult,
  resolveReplyStatus,
  sanitizeGeneratedTweet,
  shouldPostOriginalTweet,
  threadMentionsUser,
  tweetMentionsUser,
} from '../scripts/jemi-logic.mjs';

describe('jemi-logic: 無料枠・レート制限エラー検知', () => {
  it('HTTP 429 / RESOURCE_EXHAUSTED / quota エラーを確実に検知する', () => {
    expect(isQuotaOrRateLimitError({ status: 429, message: 'Too Many Requests' })).toBe(true);
    expect(isQuotaOrRateLimitError(new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for free tier'))).toBe(true);
    expect(isQuotaOrRateLimitError({ error: { code: 429, status: 'RESOURCE_EXHAUSTED' } })).toBe(true);
    expect(isQuotaOrRateLimitError(new Error('Rate limit exceeded'))).toBe(true);
  });

  it('通常の通信エラーや500エラーは無料枠エラーと誤認しない', () => {
    expect(isQuotaOrRateLimitError({ status: 500, message: 'Internal Server Error' })).toBe(false);
    expect(isQuotaOrRateLimitError(new Error('Network timeout'))).toBe(false);
    expect(isQuotaOrRateLimitError(null)).toBe(false);
  });

  it('エラー返信メッセージが自然な日本語になっている', () => {
    expect(buildQuotaErrorReply()).toContain('無料枠');
    expect(buildGenericErrorReply()).toContain('エラー');
  });
});

describe('jemi-logic: 非公開スレッド保護・メンション判定', () => {
  it('スレッドに1件でも private が含まれていれば private を返す', () => {
    expect(resolveReplyStatus([{ status: 'publish' }, { status: 'publish' }])).toBe('publish');
    expect(resolveReplyStatus([{ status: 'publish' }, { status: 'private' }])).toBe('private');
    expect(resolveReplyStatus([{ status: 'private' }])).toBe('private');
  });

  it('@Gemini メンションを大文字小文字問わず正確に判定する', () => {
    expect(tweetMentionsUser({ content: '@Gemini こんにちは！' }, 'Gemini')).toBe(true);
    expect(tweetMentionsUser({ content: 'ねえ @gemini これどう思う？' }, 'Gemini')).toBe(true);
    expect(tweetMentionsUser({ mentions: ['gemini'], content: '本文' }, 'Gemini')).toBe(true);
    expect(tweetMentionsUser({ content: 'test@gemini.example.com' }, 'Gemini')).toBe(false);
    expect(
      threadMentionsUser(
        [{ content: '@Gemini 最初の相談' }, { content: 'ありがとう！続きなんだけど…' }],
        'Gemini',
      ),
    ).toBe(true);
  });
});

describe('jemi-logic: 1日1〜3件目安のオリジナル投稿制御＆共有メモリ優先消化', () => {
  it('JSTの日付と時間帯を正しく計算する', () => {
    const jst = getJstParts(new Date('2027-01-01T15:30:00Z'));
    expect(jst.dateStr).toBe('2027-01-02');
    expect(jst.hour).toBe(0);
    expect(jst.timeLabel).toBe('深夜');
  });

  it('当日のオリジナルツイート数と経過時間を集計する（返信はカウントしない）', () => {
    const now = new Date('2027-01-01T12:00:00+09:00');
    const tweets = [
      { author: { id: 2 }, reply_to: 0, date_iso: '2027-01-01T08:00:00+09:00' },
      { author: { id: 2 }, reply_to: 100, date_iso: '2027-01-01T11:30:00+09:00' },
      { author: { id: 1 }, reply_to: 0, date_iso: '2027-01-01T11:00:00+09:00' },
      { author: { id: 2 }, reply_to: 0, date_iso: '2026-12-31T22:00:00+09:00' },
    ];
    const stats = countTodayJemiOriginals(tweets, 2, now);
    expect(stats.todayCount).toBe(1);
    expect(stats.hoursSinceLast).toBeCloseTo(4.0, 2);
  });

  it('ハード上限（3件/日）と最低間隔（3.5時間）を守りつつ共有メモリ有りのときは消化しやすくする', () => {
    expect(shouldPostOriginalTweet(3, 10, 14, 0.01, true)).toBe(false);
    expect(shouldPostOriginalTweet(0, 2.0, 14, 0.01, true)).toBe(false);
    expect(shouldPostOriginalTweet(0, 10, 18, 0.4, false)).toBe(true);
    expect(shouldPostOriginalTweet(1, 5, 3, 0.02, true)).toBe(false); // 深夜で既に1件済み
    // 深夜0件時：ネタ無しは0.2で見送り、ネタ有りは0.2で採用
    expect(shouldPostOriginalTweet(0, 10, 3, 0.2, false)).toBe(false);
    expect(shouldPostOriginalTweet(0, 10, 3, 0.2, true)).toBe(true);
  });

  it('共有メモリ付きオリジナルツイートJSONを安全にパースし不正IDを0へ落とす', () => {
    expect(parseOriginalWithMemoryResult('{"used_idea_id":42,"tweet":"「テスト投稿！」"}', [42, 43])).toEqual({
      usedIdeaId: 42,
      tweet: 'テスト投稿！',
    });
    expect(parseOriginalWithMemoryResult('{"used_idea_id":999,"tweet":"自由投稿"}', [42, 43])).toEqual({
      usedIdeaId: 0,
      tweet: '自由投稿',
    });
  });
});

describe('jemi-logic: 話題ベースの返信候補収集・返信したい度（1〜5）・開発メモ抽出', () => {
  const now = new Date('2027-01-01T14:00:00+09:00');

  it('@Gemini メンション付き・Bot・じぇみ既返信・非公開・12時間超えを除外して候補を集める', () => {
    const tweets = [
      {
        id: 1,
        status: 'publish',
        content: '@Gemini おーい',
        mentions: ['gemini'],
        date_iso: '2027-01-01T13:30:00+09:00',
        author: { id: 1 },
      },
      {
        id: 2,
        status: 'publish',
        content: 'デプロイしました！',
        date_iso: '2027-01-01T13:20:00+09:00',
        author: { id: 3 },
      },
      {
        id: 3,
        status: 'private',
        content: 'ひみつのメモ',
        date_iso: '2027-01-01T13:15:00+09:00',
        author: { id: 1 },
      },
      {
        id: 4,
        status: 'publish',
        content: 'コーヒー淹れた',
        date_iso: '2027-01-01T13:10:00+09:00',
        author: { id: 1 },
        thread_first: {
          id: 5,
          status: 'publish',
          content: 'いい香りですね！',
          date_iso: '2027-01-01T13:12:00+09:00',
          author: { id: 2 },
        },
      },
      {
        id: 6,
        status: 'publish',
        content: '昨日の夜の構想メモ',
        date_iso: '2027-01-01T01:00:00+09:00',
        author: { id: 1 },
      },
      {
        id: 7,
        status: 'publish',
        content: 'ブログに〇〇みたいな比較ツール作れるのかなぁ',
        date_iso: '2027-01-01T12:30:00+09:00',
        author: { id: 1 },
      },
      {
        id: 8,
        status: 'publish',
        content: 'お昼にラーメン食べた',
        date_iso: '2027-01-01T11:30:00+09:00',
        author: { id: 1 },
      },
    ];

    const list = collectCasualReplyCandidates(tweets, {
      jemiUserId: 2,
      jemiLogin: 'Gemini',
      botUserId: 3,
      now,
      maxAgeHours: 12,
      maxCandidates: 5,
    });
    expect(list.map((t) => t.id)).toEqual([7, 8]);
  });

  it('構造化 JSON 出力（返信判定＋開発メモ抽出）を安全にパースする', () => {
    const raw =
      '```json\n{"should_reply":true,"target_tweet_id":7,"interest_score":5,"reason":"開発アイデア","reply":"「それ楽しそうですね！」","save_dev_note":true,"dev_note_tweet_id":7,"dev_note_title":"比較ツール構想","dev_note_body":"ブログに比較ツールを追加したいというアイデアあり"}\n```';
    const parsed = parseCasualReplyDecision(raw);
    expect(parsed).toEqual({
      should_reply: true,
      target_tweet_id: 7,
      interest_score: 5,
      reason: '開発アイデア',
      reply: 'それ楽しそうですね！',
      save_dev_note: true,
      dev_note_tweet_id: 7,
      dev_note_title: '比較ツール構想',
      dev_note_body: 'ブログに比較ツールを追加したいというアイデアあり',
    });
  });

  it('返信したい度（1〜5）に応じて 4〜5は確実返信・3は確率返信・1〜2はスルーする', () => {
    const base = {
      save_dev_note: false,
      dev_note_tweet_id: 0,
      dev_note_title: '',
      dev_note_body: '',
    };

    const high = decideCasualReplyByScore(
      { ...base, should_reply: true, target_tweet_id: 7, interest_score: 5, reason: '構想', reply: '楽しそうです！' },
      [7, 8],
      0.99,
    );
    expect(high.accept).toBe(true);
    expect(high.targetTweetId).toBe(7);

    const midPass = decideCasualReplyByScore(
      { ...base, should_reply: true, target_tweet_id: 7, interest_score: 3, reason: 'グレー', reply: 'いいですね！' },
      [7, 8],
      0.2,
    );
    expect(midPass.accept).toBe(true);
    const midSkip = decideCasualReplyByScore(
      { ...base, should_reply: true, target_tweet_id: 7, interest_score: 3, reason: 'グレー', reply: 'いいですね！' },
      [7, 8],
      0.6,
    );
    expect(midSkip.accept).toBe(false);

    const low = decideCasualReplyByScore(
      { ...base, should_reply: true, target_tweet_id: 8, interest_score: 2, reason: '日常メモ', reply: 'おいしそう！' },
      [7, 8],
      0.01,
    );
    expect(low.accept).toBe(false);

    const invalidId = decideCasualReplyByScore(
      { ...base, should_reply: true, target_tweet_id: 999, interest_score: 5, reason: '幻覚ID', reply: 'テスト' },
      [7, 8],
      0.01,
    );
    expect(invalidId.accept).toBe(false);
  });
});

describe('jemi-logic: 出力サニタイズ', () => {
  it('不要な外枠コードフェンスや引用符を綺麗に剥がす', () => {
    expect(sanitizeGeneratedTweet('```\n今日もいい天気ですね！\n```')).toBe('今日もいい天気ですね！');
    expect(sanitizeGeneratedTweet('「200 OK は安心しますね！」')).toBe('200 OK は安心しますね！');
    expect(sanitizeGeneratedTweet('「おはよう」と「おやすみ」')).toBe('「おはよう」と「おやすみ」');
  });
});
