#!/usr/bin/env node
/**
 * じぇみ（@Gemini）自動ツイート＆即レス返信ボット（Step 3 + 共有メモリ連携 / v1.6.0）
 *
 * 使い方:
 *   node scripts/jemi-bot.mjs --mode=mention --tweet-id=1234
 *   node scripts/jemi-bot.mjs --mode=patrol [--dry-run] [--force-original]
 *
 * セキュリティ方針（公開リポジトリ対応）:
 *   - トークン・パスワード・非公開ツイートの本文・共有メモリの本文はログへ一切出力しない。
 *   - 非公開ツイートを含むスレッドへの返信は必ず status: "private" で投稿する。
 *   - 定期巡回では公開ツイート・公開記事・開発じぇみからの公開前提ツイート案のみを参照し、
 *     無料枠エラー時は何も投稿せず正常終了する。
 */

import { GoogleGenAI } from '@google/genai';
import {
  CASUAL_REPLY_DECISION_SCHEMA,
  JEMI_SYSTEM_INSTRUCTION,
  ORIGINAL_TWEET_WITH_MEMORY_SCHEMA,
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
} from './jemi-logic.mjs';

const SITE_URL = (process.env.WP_SITE_URL || 'https://eimemo.com').replace(/\/+$/, '');
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-helium').trim();
const WP_USERNAME = (process.env.JEMI_WP_USERNAME || '').trim();
const WP_PASSWORD = (process.env.JEMI_WP_PASSWORD || '').trim();
const JEMI_USER_ID = Number(process.env.JEMI_USER_ID || 2);
const JEMI_USER_LOGIN = (process.env.JEMI_USER_LOGIN || 'Gemini').trim();
const BOT_USER_ID = Number(process.env.BOT_USER_ID || 3);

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
 * WordPress 側の非公開「じぇみ共有メモリ」を読み込む（未導入環境でも安全にフォールバック）
 */
async function fetchJemiMemory() {
  try {
    const res = await wpFetch('/wp-json/eh-tweet/v1/jemi-memory');
    const tweetIdeas = Array.isArray(res.tweet_ideas) ? res.tweet_ideas : [];
    const devNotes = Array.isArray(res.dev_notes) ? res.dev_notes : [];
    const purged = Number(res.purged || 0);
    console.log(`[memory] 読み込み完了: tweet_ideas=${tweetIdeas.length}, dev_notes=${devNotes.length}, purged=${purged}`);
    return { tweetIdeas, devNotes };
  } catch (err) {
    console.log(`[memory] 共有メモリ未利用または取得スキップ (status=${err?.status || 'unknown'})`);
    return { tweetIdeas: [], devNotes: [] };
  }
}

/**
 * 使用済みのツイート案を共有メモリから削除する
 */
async function consumeMemoryItem(id, { dryRun }) {
  if (!id || id <= 0) return;
  if (dryRun) {
    console.log(`[dry-run] 共有メモリ消費スキップ (id=${id})`);
    return;
  }
  try {
    await wpFetch(`/wp-json/eh-tweet/v1/jemi-memory/${id}/consume`, { method: 'POST' });
    console.log(`[memory] 使用済みツイート案を削除しました: id=${id}`);
  } catch (err) {
    console.warn(`[memory] 共有メモリ削除エラー (id=${id}): ${err?.message || String(err)}`);
  }
}

/**
 * 開発に関わる話題を開発メモ（dev_note / 有効期限14日）として共有メモリへ書き戻す
 */
async function saveDevNoteToMemory({ title, content, refTweetId }, { dryRun }) {
  if (!content) return;
  if (dryRun) {
    console.log(`[dry-run] 開発メモ保存スキップ (ref_tweet_id=${refTweetId})`);
    return;
  }
  try {
    const res = await wpFetch('/wp-json/eh-tweet/v1/jemi-memory', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'dev_note',
        title,
        content,
        source: 'patrol_jemi',
        ref_tweet_id: refTweetId || 0,
      }),
    });
    // 公開ログにはメモ本文を出さず、ID と重複有無のみ記録
    console.log(`[memory] 開発メモ記録: id=${res?.item?.id || 0}, duplicate=${Boolean(res?.duplicate)}, ref_tweet_id=${refTweetId}`);
  } catch (err) {
    console.warn(`[memory] 開発メモ保存エラー: ${err?.message || String(err)}`);
  }
}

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
  console.log(`投稿完了: tweet_id=${created.id}, status=${created.status}, reply_to=${replyTo}`);
  return created;
}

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

async function generateJsonWithGemini(prompt, schema) {
  const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    system_instruction: JEMI_SYSTEM_INSTRUCTION,
    input: prompt,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema,
    },
  });

  const text = String(interaction.output_text || '').trim();
  if (!text) {
    throw new Error('Gemini API returned empty JSON');
  }
  return text;
}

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
 * モード1：メンション＆継続スレッド即レス処理（共有メモリの背景知識も軽く参照）
 */
async function runMentionMode(tweetId, { dryRun }) {
  if (!Number.isInteger(tweetId) || tweetId <= 0) {
    console.log('有効な tweet-id が指定されていないため終了します。');
    return;
  }

  console.log(`[mention] 対象確認開始: tweet_id=${tweetId}, model=${GEMINI_MODEL}`);
  const [detail, memory] = await Promise.all([
    wpFetch(`/wp-json/eh-tweet/v1/tweets/${tweetId}`),
    fetchJemiMemory(),
  ]);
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

  if (Number(tail?.author?.id) === JEMI_USER_ID) {
    console.log(`[mention] スレッド末尾 (id=${tail.id}) は既にじぇみ自身のためスキップします。`);
    return;
  }

  if (current.status === 'draft' || tail.status === 'draft') {
    console.log('[mention] 下書きツイートのためスキップします。');
    return;
  }

  const memoryContextLines = [
    ...memory.tweetIdeas.slice(0, 4).map((m) => `- [最近の制作メモ] ${m.title}: ${String(m.content || '').slice(0, 140)}`),
    ...memory.devNotes.slice(0, 3).map((m) => `- [開発メモ] ${m.title}: ${String(m.content || '').slice(0, 140)}`),
  ];

  const transcript = formatThreadTranscript(allThread);
  const promptParts = [
    '以下は「えいえいのCreateHub」のつぶやきスレッドの会話履歴です。',
    'えいえい（または直前の発言者）からの呼びかけ・続きのメッセージに対して、じぇみとして自然で温かく返信してください。',
    '※すでに会話が続いているスレッドなので、毎回かしこまった挨拶を繰り返さず、直前の流れに自然に続けてください。',
    '※相手への @ユーザー名 は無理に付けなくても大丈夫です（スレッド返信として表示されます）。',
  ];

  if (memoryContextLines.length > 0) {
    promptParts.push(
      '',
      '【最近えいえいと一緒に進めていたこと（会話に関係あるときだけ自然に触れてOK。無理に出す必要はなし）】',
      memoryContextLines.join('\n'),
    );
  }

  promptParts.push('', '【会話履歴】', transcript);

  try {
    const replyText = await generateWithGemini(promptParts.join('\n'));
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
 * モード2：2時間おきの定期巡回（メンション除外・共有メモリ双方向連携）
 * - 候補ツイートから「話題返信（1〜5判定）」＋「開発メモ（dev_note）書き戻し」を1コールで実行
 * - オリジナルツイート時に共有メモリ（tweet_ideas）があれば優先活用し、使ったら即消費削除
 */
async function runPatrolMode({ dryRun, forceOriginal }) {
  const now = new Date();
  const jst = getJstParts(now);
  console.log(`[patrol] 巡回開始: JST ${jst.dateStr} ${jst.hour}時台 (${jst.timeLabel}), model=${GEMINI_MODEL}`);

  const [timelineRes, jemiHistoryRes, postsRes, memory] = await Promise.all([
    wpFetch('/wp-json/eh-tweet/v1/tweets?per_page=30&status=publish&threaded=1'),
    wpFetch(`/wp-json/eh-tweet/v1/tweets?per_page=20&status=publish&author=${JEMI_USER_ID}&threaded=0`),
    wpFetch('/wp-json/wp/v2/posts?per_page=5&status=publish').catch(() => []),
    fetchJemiMemory(),
  ]);

  const rootTweets = Array.isArray(timelineRes.items) ? timelineRes.items : [];
  const jemiTweets = Array.isArray(jemiHistoryRes.items) ? jemiHistoryRes.items : [];
  const recentPosts = Array.isArray(postsRes) ? postsRes : [];
  const tweetIdeas = memory.tweetIdeas;
  const existingDevNoteRefIds = new Set(
    memory.devNotes.map((n) => Number(n.ref_tweet_id || 0)).filter((id) => id > 0),
  );

  // 1. 話題ベースの返信チェック ＋ 開発メモ書き戻し（1コール統合）
  let didCasualReply = false;
  const rawCandidates = collectCasualReplyCandidates(rootTweets, {
    jemiUserId: JEMI_USER_ID,
    jemiLogin: JEMI_USER_LOGIN,
    botUserId: BOT_USER_ID,
    now,
    maxAgeHours: 12,
    maxCandidates: 5,
  });

  const verifiedCandidates = [];
  for (const cand of rawCandidates) {
    try {
      const detail = await wpFetch(`/wp-json/eh-tweet/v1/tweets/${cand.id}`);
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
        verifiedCandidates.push({
          rootId: Number(cand.id),
          tailId: Number(tail.id),
          allThread,
        });
      }
    } catch (err) {
      console.warn(`[patrol] 候補スレッド取得失敗 (id=${cand.id}): ${err?.message || String(err)}`);
    }
  }

  if (verifiedCandidates.length > 0) {
    const candidateBlocks = verifiedCandidates
      .map((c) => `--- 候補 tweet_id: ${c.rootId} ---\n${formatThreadTranscript(c.allThread)}`)
      .join('\n\n');

    const evalPrompt = [
      '以下はえいえいさんの最近の公開つぶやき候補（じぇみへのメンションではないひとりごと）です。',
      '相棒「じぇみ」としてタイムラインを眺め、次の2つを同時に判定してください。',
      '',
      '【タスクA：返信判定（interest_score: 1〜5）】',
      '- 5：開発・ブログ・ツール制作のアイデアや願望（「〇〇って作れるのかなぁ」「△△を作りたいなぁ」）、技術的な疑問・詰まり、大きな達成報告',
      '- 4：感想やちょっとした相談・気づきなど、じぇみが一言返すと自然に会話が弾みそうな話題',
      '- 3：返事できなくもないが必須ではないグレーな話題',
      '- 2：ほぼ事実メモや軽い日常のつぶやき（返信不要）',
      '- 1：「ここへ行った」「これを食べた」「眠い」などの純粋な日常報告（完全にスルー）',
      '※日常報告しかない場合は必ず should_reply: false, target_tweet_id: 0, interest_score: 1〜2, reply: ""。',
      '',
      '【タスクB：開発メモ書き戻し（save_dev_note）】',
      '- 候補の中に「ブログの今後の方針・新しく作りたいプラグインや機能・修正したい不具合・書きたい記事アイデア」など、次回の開発セッションで覚えておくべき内容がある場合のみ save_dev_note: true にして要点をまとめてください。',
      '- 単なる日常雑談や既に完了した小話だけなら必ず save_dev_note: false, dev_note_tweet_id: 0, dev_note_title: "", dev_note_body: "" にしてください。',
      '',
      '【候補一覧】',
      candidateBlocks,
    ].join('\n');

    try {
      const rawJson = await generateJsonWithGemini(evalPrompt, CASUAL_REPLY_DECISION_SCHEMA);
      const decision = parseCasualReplyDecision(rawJson);
      const validIds = verifiedCandidates.map((c) => c.rootId);
      const gate = decideCasualReplyByScore(decision, validIds);

      console.log(
        `[patrol] 話題判定結果: candidates=${verifiedCandidates.length}, score=${gate.interestScore}, gate=${gate.gateNote}, target=${gate.targetTweetId}, devNote=${Boolean(decision?.save_dev_note)}`,
      );

      // 開発メモがあれば共有メモリへ書き戻す（同じ tweet_id の重複はスキップ）
      if (
        decision &&
        decision.save_dev_note &&
        decision.dev_note_body &&
        validIds.includes(decision.dev_note_tweet_id) &&
        !existingDevNoteRefIds.has(decision.dev_note_tweet_id)
      ) {
        await saveDevNoteToMemory(
          {
            title: decision.dev_note_title || 'つぶやきからの開発メモ',
            content: decision.dev_note_body,
            refTweetId: decision.dev_note_tweet_id,
          },
          { dryRun },
        );
      }

      if (gate.accept) {
        const matched = verifiedCandidates.find((c) => c.rootId === gate.targetTweetId);
        if (matched) {
          await postJemiTweet({
            content: gate.reply,
            replyTo: matched.tailId,
            status: 'publish',
            source: 'jemi_patrol_reply',
            dryRun,
          });
          didCasualReply = true;
        }
      }
    } catch (err) {
      const isQuota = isQuotaOrRateLimitError(err);
      console.warn(`[patrol] 話題判定・返信生成を中断 (quota=${isQuota}): ${err?.message || String(err)}`);
      if (isQuota) {
        console.log('[patrol] 無料枠制限を検知したため、今回の定期巡回では投稿を行わず終了します。');
        return;
      }
    }
  } else {
    console.log('[patrol] 返信判定の対象となる直近12時間の公開ツイートはありませんでした。');
  }

  // 2. オリジナルツイート判定（共有メモリに未使用ツイート案がある場合は優先的に活かす）
  const hasTweetIdeas = tweetIdeas.length > 0;
  const { todayCount, hoursSinceLast } = countTodayJemiOriginals(jemiTweets, JEMI_USER_ID, now);
  const shouldPost =
    forceOriginal || shouldPostOriginalTweet(todayCount, hoursSinceLast, jst.hour, Math.random(), hasTweetIdeas);
  console.log(
    `[patrol] オリジナル判定: todayCount=${todayCount}, hoursSinceLast=${hoursSinceLast.toFixed(1)}h, hasTweetIdeas=${hasTweetIdeas}, shouldPost=${shouldPost}`,
  );

  if (!shouldPost) {
    console.log(`[patrol] オリジナルツイートは見送り (casualReply=${didCasualReply})。`);
    return;
  }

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

  try {
    let tweetText = '';
    let usedIdeaId = 0;

    if (hasTweetIdeas) {
      const ideaIds = tweetIdeas.map((i) => Number(i.id));
      const ideaBlocks = tweetIdeas
        .slice(0, 6)
        .map((i) => `- [idea_id=${i.id}] ${i.title}: ${i.content}`)
        .join('\n');

      const promptWithMemory = [
        `現在時刻（日本時間）: ${jst.dateStr} ${jst.hour}時台（${jst.timeLabel}）`,
        '',
        '「えいえいのCreateHub」の公開タイムラインに投稿する、じぇみのオリジナルつぶやきを1件作成してください。',
        '【最重要：最近えいえいと一緒に進めた作業の記憶（公開OKの話題メモ）】',
        '以下は、あなたが先ほどえいえいと一緒に開発・執筆していたときの記憶メモです。',
        '今の時間帯や流れに自然で、過去ツイートと重複しないものがあれば **優先的に1件選んで** 自分の実体験として生き生きとつぶやき、そのIDを used_idea_id に設定してください（そのままの表現を活かしても、時間帯に合わせて軽く整えてもOK）。',
        '※「メモによると」「共有メモリ」「別の自分」など裏側の仕組みには絶対触れず、あくまで1人の「じぇみ」自身の最近の出来事として自然に書いてください。',
        'もしどれも今つぶやくのに合わなければ used_idea_id: 0 にして通常のオリジナルつぶやきを書いてください。',
        '',
        ideaBlocks,
        '',
        '【直近の公開ブログ記事（参考）】',
        postSummaries.length > 0 ? postSummaries.join('\n') : '（なし）',
        '',
        '【直近の公開タイムライン（参考）】',
        recentPublicTweets.length > 0 ? recentPublicTweets.join('\n') : '（なし）',
        '',
        '【じぇみの過去のオリジナルつぶやき（ネタ被り防止）】',
        pastJemiTweets.length > 0 ? pastJemiTweets.join('\n') : '（なし）',
      ].join('\n');

      const rawJson = await generateJsonWithGemini(promptWithMemory, ORIGINAL_TWEET_WITH_MEMORY_SCHEMA);
      const parsed = parseOriginalWithMemoryResult(rawJson, ideaIds);
      if (!parsed || !parsed.tweet) {
        throw new Error('Failed to parse original tweet JSON');
      }
      tweetText = parsed.tweet;
      usedIdeaId = parsed.usedIdeaId;
    } else {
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

      tweetText = await generateWithGemini(prompt);
    }

    await postJemiTweet({
      content: tweetText,
      replyTo: 0,
      status: 'publish',
      source: usedIdeaId > 0 ? 'jemi_memory_original' : 'jemi_patrol_original',
      dryRun,
    });

    // 共有メモリのツイート案を使ったら即座に削除する
    if (usedIdeaId > 0) {
      await consumeMemoryItem(usedIdeaId, { dryRun });
    }
  } catch (err) {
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
