import { describe, expect, it } from 'vitest';
import {
  buildGenericErrorReply,
  buildQuotaErrorReply,
  countTodayJemiOriginals,
  getJstParts,
  isQuotaOrRateLimitError,
  pickCasualReplyCandidate,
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
    // メールアドレスは誤検知しない
    expect(tweetMentionsUser({ content: 'test@gemini.example.com' }, 'Gemini')).toBe(false);
    expect(
      threadMentionsUser(
        [{ content: '@Gemini 最初の相談' }, { content: 'ありがとう！続きなんだけど…' }],
        'Gemini',
      ),
    ).toBe(true);
  });
});

describe('jemi-logic: 1日1〜3件目安のオリジナル投稿制御', () => {
  it('JSTの日付と時間帯を正しく計算する', () => {
    // 2027-01-01T15:30:00Z は JST 2027-01-02 00:30
    const jst = getJstParts(new Date('2027-01-01T15:30:00Z'));
    expect(jst.dateStr).toBe('2027-01-02');
    expect(jst.hour).toBe(0);
    expect(jst.timeLabel).toBe('深夜');
  });

  it('当日のオリジナルツイート数と経過時間を集計する（返信はカウントしない）', () => {
    const now = new Date('2027-01-01T12:00:00+09:00');
    const tweets = [
      { author: { id: 2 }, reply_to: 0, date_iso: '2027-01-01T08:00:00+09:00' },
      { author: { id: 2 }, reply_to: 100, date_iso: '2027-01-01T11:30:00+09:00' }, // 返信なので除外
      { author: { id: 1 }, reply_to: 0, date_iso: '2027-01-01T11:00:00+09:00' }, // 別ユーザー
      { author: { id: 2 }, reply_to: 0, date_iso: '2026-12-31T22:00:00+09:00' }, // 前日
    ];
    const stats = countTodayJemiOriginals(tweets, 2, now);
    expect(stats.todayCount).toBe(1);
    expect(stats.hoursSinceLast).toBeCloseTo(4.0, 2);
  });

  it('ハード上限（3件/日）と最低間隔（3.5時間）を守る', () => {
    expect(shouldPostOriginalTweet(3, 10, 14, 0.01)).toBe(false);
    expect(shouldPostOriginalTweet(0, 2.0, 14, 0.01)).toBe(false);
    expect(shouldPostOriginalTweet(0, 10, 18, 0.4)).toBe(true);
    expect(shouldPostOriginalTweet(1, 5, 3, 0.02)).toBe(false); // 深夜で既に1件済み
  });
});

describe('jemi-logic: 定期巡回の気まぐれ返信選定（メンション除外）', () => {
  const now = new Date('2027-01-01T14:00:00+09:00');

  it('@Gemini メンション付き・Bot・じぇみ既返信・非公開・古い投稿を除外する', () => {
    const tweets = [
      // メンション付き → 定期巡回では絶対スキップ
      {
        id: 1,
        status: 'publish',
        content: '@Gemini おーい',
        mentions: ['gemini'],
        date_iso: '2027-01-01T13:30:00+09:00',
        author: { id: 1 },
      },
      // Bot → スキップ
      {
        id: 2,
        status: 'publish',
        content: 'デプロイしました！',
        date_iso: '2027-01-01T13:20:00+09:00',
        author: { id: 3 },
      },
      // 非公開 → スキップ
      {
        id: 3,
        status: 'private',
        content: 'ひみつのメモ',
        date_iso: '2027-01-01T13:15:00+09:00',
        author: { id: 1 },
      },
      // じぇみがすでに返信済み → スキップ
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
      // これが対象候補！
      {
        id: 6,
        status: 'publish',
        content: 'CSS のグリッド調整ようやく終わった〜',
        date_iso: '2027-01-01T12:30:00+09:00',
        author: { id: 1 },
      },
    ];

    // 乱数ゲート通過（0.1 < 0.3）
    const picked = pickCasualReplyCandidate(tweets, {
      jemiUserId: 2,
      jemiLogin: 'Gemini',
      botUserId: 3,
      now,
      rand: 0.1,
    });
    expect(picked?.id).toBe(6);

    // 乱数ゲート不通過（0.5 >= 0.3）
    const skipped = pickCasualReplyCandidate(tweets, {
      jemiUserId: 2,
      jemiLogin: 'Gemini',
      botUserId: 3,
      now,
      rand: 0.5,
    });
    expect(skipped).toBeNull();
  });
});

describe('jemi-logic: 出力サニタイズ', () => {
  it('不要な外枠コードフェンスや引用符を綺麗に剥がす', () => {
    expect(sanitizeGeneratedTweet('```\n今日もいい天気ですね！\n```')).toBe('今日もいい天気ですね！');
    expect(sanitizeGeneratedTweet('「200 OK は安心しますね！」')).toBe('200 OK は安心しますね！');
    expect(sanitizeGeneratedTweet('「おはよう」と「おやすみ」')).toBe('「おはよう」と「おやすみ」');
  });
});
