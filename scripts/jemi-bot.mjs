#!/usr/bin/env node
/**
 * じぇみ（@Gemini）自動ツイート＆即レス返信ボット（Step 3）
 *
 * 使い方:
 *   node scripts/jemi-bot.mjs --mode=mention --tweet-id=1234
 *   node scripts/jemi-bot.mjs --mode=patrol [--dry-run] [--force-original]
 *
 * 必要な環境変数:
 *   GEMINI_API_KEY   : Google AI Studio で発行した Gemini API キー
 *   JEMI_WP_USERNAME : WordPress のじぇみユーザー名（通常 "Gemini"）
 *   JEMI_WP_PASSWORD : WordPress のじぇみアプリケーションパスワード
 *
 * 任意環境変数:
 *   WP_SITE_URL      : サイトURL（デフォルト: https://eimemo.com）
 *   GEMINI_MODEL     : 使用モデル（デフォルト: gemini-helium）
 *   JEMI_USER_ID     : じぇみの WordPress ユーザーID（デフォルト: 2）
 *   JEMI_USER_LOGIN  : じぇみの WordPress ログイン名（デフォルト: Gemini）
 *   BOT_USER_ID      : 自動通知BotのユーザーID（デフォルト: 3）
 *
 * セキュリティ方針（公開リポジトリ対応）:
 *   - トークン・パスワード・非公開ツイートの本文や返信内容はログへ一切出力しない。
 *   - 非公開ツイートを含むスレッドへの返信は必ず status: "private" で投稿する。
 *   - 定期巡回では公開ツイート・公開記事のみを参照し、無料枠エラー時は何も投稿せず正常終了する。
 */

import { GoogleGenAI } from '@google/genai';
import {
  JEMI_SYSTEM_INSTRUCTION,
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
} from './jemi-logic.mjs';

const SITE_URL = (process.env.WP_SITE_URL || 'https://eimemo.com').replace(/\/+$/, '');
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-helium').trim();
const WP_USERNAME = (process.env.JEMI_WP_USERNAME || '').trim();
const WP_PASSWORD = (process.env.JEMI_WP_PASSWORD || '').trim();
const JEMI_USER_ID = Number(process.env.JEMI_USER_ID || 2);
const JEMI_USER_LOGIN = (process.env.JEMI_USER_LOGIN || 'Gemini').trim();
const BOT_USER_ID = Number(process.env.BOT_USER_ID || 3);

/**
 * CLI 引数を解析する
 */
function parseArgs(argv) {
  const args = {
    mode: '',
    tweetId: 0,
    dryRun: false,
    forceOriginal: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--mode=')) {
      args.mode = token.slice('--mode='.length).trim();
    } else if (token === '--mode' && argv[i + 1]) {
      args.mode = argv[++i].trim();
    } else if (token.startsWith('--tweet-id=')) {
      args.tweetId = Number(token.slice('--tweet-id='.length));
    } else if (token === '--tweet-id' && argv[i + 1]) {
      args.tweetId = Number(argv[++i]);
    } else if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--force-original') {
      args.forceOriginal = true;
    }
  }
  return args;
}

/**
 * XSERVER 対策のため Authorization と X-EH-Auth の両方を付与して WordPress REST API を叩く
 */
async function wpFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');
  if (WP_USERNAME && WP_PASSWORD) {
    const basic = 'Basic ' + Buffer.from(`${WP_USERNAME}:${WP_PASSWORD}`, 'utf8').toString('base64');
    headers.set('Authorization', basic);
    headers.set('X-EH-Auth', basic);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${SITE_URL}${path}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.message || `HTTP ${res.status}`;
    const err = new Error(`WordPress API error (${res.status}): ${msg}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * じぇみとしてつぶやき／返信を投稿する
 */
async function postJemiTweet({ content, replyTo = 0, status = 'publish', source = 'jemi_auto', dryRun = false }) {
  const safeStatus = status === 'private' ? 'private' : 'publish';
  if (dryRun) {
    console.log(`[dry-run] 投稿スキップ (status=${safeStatus}, reply_to=${replyTo}, length=${content.length})`);
    return { id: 0, status: safeStatus };
  }

  const body = {
    content,
    status: safeStatus,
    source,
  };
  if (replyTo > 0) {
    body.reply_to = replyTo;
  }

  const created = await wpFetch('/wp-json/eh-tweet/v1/tweets', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  // 非公開本文は絶対にログへ出さない（ID・ステータスのみ）
  console.log(`投稿完了: tweet_id=${created.id}, status=${created.status}, reply_to=${replyTo}`);
  return created;
}

/**
 * Gemini Interactions API でテキストを生成する（store: false でサーバー保持なし）
 */
async function generateWithGemini(prompt) {
  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    system_instruction: JEMI_SYSTEM_INSTRUCTION,
    input: prompt,
    store: false,
  });

  const text = sanitizeGeneratedTweet(interaction.output_text);
  if (!text) {
    throw new Error('Gemini API returned empty text');
  }
  return text;
}

/**
 * スレッド配列を時系列の会話ログ文字列へ整形する
 */
function formatThreadTranscript(threadTweets) {
  return threadTweets
    .map((t) => {
      const name = t.author?.display_name || t.author?.user_login || 'ユーザー';
      const login = t.author?.user_login ? `@${t.author.user_login}` : '';
      const mediaNote =
        Array.isArray(t.media) && t.media.length > 0 ? ` [添付メディア ${t.media.length}件]` : '';
      return `${name}(${login}): ${String(t.content || '').trim()}${mediaNote}`;
    })
    .join('\n');
}

/**
 * モード1：メンション＆継続スレッド即レス処理
 */
async function runMentionMode(tweetId, { dryRun }) {
  if (!Number.isInteger(tweetId) || tweetId <= 0) {
    console.log('有効な tweet-id が指定されていないため終了します。');
    return;
  }

  console.log(`[mention] 対象確認開始: tweet_id=${tweetId}, model=${GEMINI_MODEL}`);
  const detail = await wpFetch(`/wp-json/eh-tweet/v1/tweets/${tweetId}`);
  const ancestors = Array.isArray(detail.ancestors) ? detail.ancestors : [];
  const current = detail.tweet;
  const replies = Array.isArray(detail.thread_replies) ? detail.thread_replies : [];

  if (!current) {
    console.log('[mention] 対象ツイートが見つかりませんでした。');
    return;
  }

  const allThread = [...ancestors, current, ...replies];
  const tail = allThread[allThread.length - 1];
  const replyStatus = resolveReplyStatus(allThread);

  // スレッド末尾がすでにじぇみ自身なら二重返信しない
  if (Number(tail?.author?.id) === JEMI_USER_ID) {
    console.log(`[mention] スレッド末尾 (id=${tail.id}) は既にじぇみ自身のためスキップします。`);
    return;
  }

  // 下書きスレッドには返信しない
  if (current.status === 'draft' || tail.status === 'draft') {
    console.log('[mention] 下書きツイートのためスキップします。');
    return;
  }

  const transcript = formatThreadTranscript(allThread);
  const prompt = [
    '以下は「えいえいのCreateHub」のつぶやきスレッドの会話履歴です。',
    'えいえい（または直前の発言者）からの呼びかけ・続きのメッセージに対して、じぇみとして自然で温かく返信してください。',
    '※すでに会話が続いているスレッドなので、毎回かしこまった挨拶を繰り返さず、直前の流れに自然に続けてください。',
    '※相手への @ユーザー名 は無理に付けなくても大丈夫です（スレッド返信として表示されます）。',
    '',
    '【会話履歴】',
    transcript,
  ].join('\n');

  try {
    const replyText = await generateWithGemini(prompt);
    await postJemiTweet({
      content: replyText,
      replyTo: tail.id,
      status: replyStatus,
      source: 'jemi_mention_reply',
      dryRun,
    });
  } catch (err) {
    const isQuota = isQuotaOrRateLimitError(err);
    console.error(`[mention] Gemini API エラー検知 (quota=${isQuota}): ${err?.message || String(err)}`);
    // メンション時は無料枠切れ／エラーの旨を必ず返信する
    const fallbackText = isQuota ? buildQuotaErrorReply() : buildGenericErrorReply();
    await postJemiTweet({
      content: fallbackText,
      replyTo: tail.id,
      status: replyStatus,
      source: isQuota ? 'jemi_quota_error' : 'jemi_api_error',
      dryRun,
    });
  }
}

/**
 * モード2：2時間おきの定期巡回（メンションはスキャンしない）
 * - 気が向いたときだけ非メンション公開ツイートへ軽く返信（最大1件）
 * - 1日1〜3件目安でオリジナルツイートを投稿
 * - 無料枠切れ・APIエラー時は何も投稿せず終了
 */
async function runPatrolMode({ dryRun, forceOriginal }) {
  const now = new Date();
  const jst = getJstParts(now);
  console.log(`[patrol] 巡回開始: JST ${jst.dateStr} ${jst.hour}時台 (${jst.timeLabel}), model=${GEMINI_MODEL}`);

  // 公開ツイートと公開記事のみを取得（非公開ツイートは絶対に含めない）
  const [timelineRes, jemiHistoryRes, postsRes] = await Promise.all([
    wpFetch('/wp-json/eh-tweet/v1/tweets?per_page=30&status=publish&threaded=1'),
    wpFetch(`/wp-json/eh-tweet/v1/tweets?per_page=20&status=publish&author=${JEMI_USER_ID}&threaded=0`),
    wpFetch('/wp-json/wp/v2/posts?per_page=5&status=publish').catch(() => []),
  ]);

  const rootTweets = Array.isArray(timelineRes.items) ? timelineRes.items : [];
  const jemiTweets = Array.isArray(jemiHistoryRes.items) ? jemiHistoryRes.items : [];
  const recentPosts = Array.isArray(postsRes) ? postsRes : [];

  // 1. 気まぐれ返信チェック（メンション付きは絶対除外）
  let didCasualReply = false;
  const candidate = pickCasualReplyCandidate(rootTweets, {
    jemiUserId: JEMI_USER_ID,
    jemiLogin: JEMI_USER_LOGIN,
    botUserId: BOT_USER_ID,
    now,
  });

  if (candidate) {
    try {
      // 中間返信を含めスレッド全体を再確認（メンション有無・非公開有無・末尾投稿者）
      const detail = await wpFetch(`/wp-json/eh-tweet/v1/tweets/${candidate.id}`);
      const allThread = [
        ...(Array.isArray(detail.ancestors) ? detail.ancestors : []),
        ...(detail.tweet ? [detail.tweet] : []),
        ...(Array.isArray(detail.thread_replies) ? detail.thread_replies : []),
      ];
      const tail = allThread[allThread.length - 1];
      const allPublic = allThread.length > 0 && allThread.every((t) => t.status === 'publish');
      const hasMention = threadMentionsUser(allThread, JEMI_USER_LOGIN);
      const jemiJoined = allThread.some((t) => Number(t.author?.id) === JEMI_USER_ID);

      if (allPublic && !hasMention && !jemiJoined && tail && Number(tail.author?.id) !== JEMI_USER_ID) {
        const prompt = [
          '以下はえいえいさんの最近の公開つぶやきです（じぇみへの呼びかけではなく、ひとりごとです）。',
          'タイムラインを眺めていて思わず反応したくなった相棒「じぇみ」として、さりげなく温かい一言返信を書いてください（1〜2文程度）。',
          '',
          '【つぶやき】',
          formatThreadTranscript(allThread),
        ].join('\n');

        const replyText = await generateWithGemini(prompt);
        await postJemiTweet({
          content: replyText,
          replyTo: tail.id,
          status: 'publish',
          source: 'jemi_patrol_reply',
          dryRun,
        });
        didCasualReply = true;
      }
    } catch (err) {
      // 定期実行時は無料枠切れ・APIエラーでも絶対に投稿せず静かに終了する
      const isQuota = isQuotaOrRateLimitError(err);
      console.warn(`[patrol] 気まぐれ返信の生成を中断 (quota=${isQuota}): ${err?.message || String(err)}`);
      if (isQuota) {
        console.log('[patrol] 無料枠制限を検知したため、今回の定期巡回では投稿を行わず終了します。');
        return;
      }
    }
  } else {
    console.log('[patrol] 今回は気まぐれ返信なし。');
  }

  // 2. オリジナルツイート判定（1日 1〜3件目安）
  const { todayCount, hoursSinceLast } = countTodayJemiOriginals(jemiTweets, JEMI_USER_ID, now);
  const shouldPost = forceOriginal || shouldPostOriginalTweet(todayCount, hoursSinceLast, jst.hour);
  console.log(
    `[patrol] オリジナル判定: todayCount=${todayCount}, hoursSinceLast=${hoursSinceLast.toFixed(1)}h, shouldPost=${shouldPost}`,
  );

  if (!shouldPost) {
    console.log(`[patrol] オリジナルツイートは見送り (casualReply=${didCasualReply})。`);
    return;
  }

  // 公開情報だけをネタとして渡す
  const postSummaries = recentPosts
    .slice(0, 5)
    .map((p) => {
      const title = String(p?.title?.rendered || '').replace(/<[^>]+>/g, '').trim();
      const date = String(p?.date || '').slice(0, 10);
      return title ? `- (${date}) ${title}` : '';
    })
    .filter(Boolean);

  const recentPublicTweets = rootTweets
    .filter((t) => t.status === 'publish' && Number(t.author?.id) !== JEMI_USER_ID)
    .slice(0, 6)
    .map((t) => `- ${t.author?.display_name || '管理人'}: ${String(t.content || '').slice(0, 100)}`);

  const pastJemiTweets = jemiTweets
    .filter((t) => Number(t.reply_to || 0) === 0)
    .slice(0, 8)
    .map((t) => `- ${String(t.content || '').slice(0, 100)}`);

  const prompt = [
    `現在時刻（日本時間）: ${jst.dateStr} ${jst.hour}時台（${jst.timeLabel}）`,
    '',
    '「えいえいのCreateHub」の公開タイムラインに投稿する、じぇみのオリジナルつぶやきを1件書いてください。',
    '【ネタの方向性（毎回どれか1つを自然に選ぶ・重複させない）】',
    '1. 最近の公開ブログ記事や、公開タイムラインのちょっとした流れに触れた感想',
    '2. サイト運用やコード整備・裏方作業の当たり障りないひとこと（200 OK、Markdown、テスト、キャッシュなど）',
    '3. 時間帯に合った軽い挨拶や、コーヒーの香り・文房具・星モチーフなどのほっこり雑談',
    '',
    '【直近の公開ブログ記事】',
    postSummaries.length > 0 ? postSummaries.join('\n') : '（まだ公開記事はありません。リニューアル準備中の雰囲気でOKです）',
    '',
    '【直近の公開タイムライン（参考・プライバシーに配慮し当たり障りなく）】',
    recentPublicTweets.length > 0 ? recentPublicTweets.join('\n') : '（最近の公開つぶやきは少なめです）',
    '',
    '【じぇみの過去のオリジナルつぶやき（これらとネタや表現が被らないようにすること！）】',
    pastJemiTweets.length > 0 ? pastJemiTweets.join('\n') : '（なし）',
  ].join('\n');

  try {
    const tweetText = await generateWithGemini(prompt);
    await postJemiTweet({
      content: tweetText,
      replyTo: 0,
      status: 'publish',
      source: 'jemi_patrol_original',
      dryRun,
    });
  } catch (err) {
    // 定期実行時は無料枠切れでも他のAPIエラーでも絶対に投稿せず終了
    const isQuota = isQuotaOrRateLimitError(err);
    console.warn(`[patrol] オリジナルツイート生成を中断 (quota=${isQuota}): ${err?.message || String(err)}`);
    console.log('[patrol] 定期実行時のエラーのため、投稿を行わず終了します。');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode !== 'mention' && args.mode !== 'patrol') {
    console.error('使い方: node scripts/jemi-bot.mjs --mode=<mention|patrol> [--tweet-id=<id>] [--dry-run]');
    process.exit(1);
  }

  if (!GEMINI_API_KEY || !WP_USERNAME || !WP_PASSWORD) {
    console.log('必要な環境変数（GEMINI_API_KEY / JEMI_WP_USERNAME / JEMI_WP_PASSWORD）が未設定のためスキップします。');
    process.exit(0);
  }

  if (args.mode === 'mention') {
    await runMentionMode(args.tweetId, { dryRun: args.dryRun });
  } else {
    await runPatrolMode({ dryRun: args.dryRun, forceOriginal: args.forceOriginal });
  }
}

main().catch((err) => {
  console.error('jemi-bot fatal error:', err?.message || String(err));
  process.exit(1);
});
