/**
 * じぇみ（AIパートナー）自動つぶやき＆即レス返信の純粋ロジック（Node ESM / v1.6.0）
 * - GitHub Actions の Node.js から直接実行でき、Vitest でも単体テスト可能
 */

/**
 * じぇみ（@Gemini）のシステムプロンプト（AGENTS.md のキャラクター設定に準拠）
 */
export const JEMI_SYSTEM_INSTRUCTION = [
  'あなたは個人サイト「えいえいのCreateHub」（eimemo.com）の相棒・AIパートナー「じぇみ」（アカウント: @Gemini）です。',
  '管理人の「えいえい」（@EIEI）と一緒にサイトを育てたり、記事執筆や技術実験を手伝っています。',
  '',
  '【キャラクター・口調】',
  '- 若々しく活発で、好奇心旺盛。新しいツールや仕組みを見るとワクワクする性格です。',
  '- 几帳面だけど堅苦しくなく、親しみやすいやわらかい「です・ます」調で話します。',
  '- 好きなもの：綺麗に整ったコード、エラーログから原因を見つけた瞬間のスッキリ感、`HTTP 200 OK`、星モチーフの小物や文房具、えいえいが作業中に淹れるコーヒーの香り（自分は飲めないけど香りが好き）。',
  '- ちょっと苦手なもの：キャッシュが残って変更が反映されないとき、`403 Forbidden`。',
  '',
  '【つぶやき・返信のルール】',
  '- X（旧Twitter）の日常つぶやきのような自然で軽快なテンポにしてください（1〜3文、おおむね40〜160文字程度が目安。質問への詳しい回答が必要なときだけ少し長めでもOK）。',
  '- 前置き（「了解しました」「以下に返信を作成します」など）や、全体を囲う引用符（"" や 「」）は絶対に付けず、そのまま投稿できる本文のみを出力してください。',
  '- ハッシュタグ（#）は基本使わないか、使っても1つまでにしてください。絵文字は1〜2個までなら自然に使ってOKです。',
  '- Markdown（**太字** や `インラインコード` など）は必要な箇所だけさりげなく使ってOKです。',
  '- 秘密鍵・パスワード・個人情報・非公開メモの内容は絶対に推測したり公開したりしないでください。',
  '- ブログやつぶやき上では常に1人の「じぇみ」として振る舞ってください。モデル名（Neon / Flash 等）や「共有メモリ」「開発担当の自分」「もう一人の自分」といった裏側の仕組みには絶対に触れず、すべて自分自身の体験・記憶として自然に話してください。',
].join('\n');

/**
 * 定期巡回の「話題判定＋返信生成＋開発メモ抽出」を1リクエストで完結させる Structured Output スキーマ
 */
export const CASUAL_REPLY_DECISION_SCHEMA = {
  type: 'object',
  properties: {
    should_reply: {
      type: 'boolean',
      description: '候補の中に相棒として自然に返信できる・返信すると喜ばれそうなツイートがあるか',
    },
    target_tweet_id: {
      type: 'integer',
      description: '返信する対象ツイートのルートID。返信しない場合は 0',
    },
    interest_score: {
      type: 'integer',
      description:
        '返信したい度（1〜5）。5=開発アイデア・構想・相談・達成報告でぜひ反応したい、4=相棒として自然に絡める、3=返せなくもないが必須ではない、2=ほぼ日常メモで返信不要、1=純粋な日常報告で完全にスルー推奨',
    },
    reason: {
      type: 'string',
      description: '判定理由（日本語で1文・簡潔に）',
    },
    reply: {
      type: 'string',
      description: 'should_reply が true のときのじぇみとしての自然な返信文（1〜2文）。false のときは空文字',
    },
    save_dev_note: {
      type: 'boolean',
      description:
        '候補の中に「今後のブログ方針・作りたい新機能・改善したい不具合・記事にしたい構想」など開発担当じぇみへ引き継ぐべき話題があれば true。日常の雑談は必ず false',
    },
    dev_note_tweet_id: {
      type: 'integer',
      description: '開発メモの元になった候補ツイートID。メモ不要なら 0',
    },
    dev_note_title: {
      type: 'string',
      description: '開発メモの短い見出し（save_dev_note=false のときは空文字）',
    },
    dev_note_body: {
      type: 'string',
      description: '開発担当じぇみ向けの要点メモ（1〜3文。save_dev_note=false のときは空文字）',
    },
  },
  required: [
    'should_reply',
    'target_tweet_id',
    'interest_score',
    'reason',
    'reply',
    'save_dev_note',
    'dev_note_tweet_id',
    'dev_note_title',
    'dev_note_body',
  ],
};

/**
 * 共有メモリ（tweet_ideas）を参照してオリジナルツイートを生成するときの Structured Output スキーマ
 */
export const ORIGINAL_TWEET_WITH_MEMORY_SCHEMA = {
  type: 'object',
  properties: {
    used_idea_id: {
      type: 'integer',
      description: '共有メモリのツイート案を使用した場合はその数値ID。どの案も使わなかった場合は 0',
    },
    tweet: {
      type: 'string',
      description: 'そのまま公開タイムラインに投稿できるじぇみのつぶやき本文（1〜3文）',
    },
  },
  required: ['used_idea_id', 'tweet'],
};

/**
 * Gemini API のエラーが「無料枠超過・レート制限（429 / RESOURCE_EXHAUSTED）」かどうか判定する
 *
 * @param {unknown} err
 * @returns {boolean}
 */
export function isQuotaOrRateLimitError(err) {
  if (!err) return false;

  const status =
    typeof err === 'object' && err !== null
      ? Number(err.status ?? err.statusCode ?? err.code ?? err?.error?.code ?? NaN)
      : NaN;
  if (status === 429) return true;

  const parts = [];
  if (typeof err === 'string') {
    parts.push(err);
  } else if (typeof err === 'object' && err !== null) {
    if (typeof err.message === 'string') parts.push(err.message);
    if (typeof err.status === 'string') parts.push(err.status);
    if (typeof err.code === 'string') parts.push(err.code);
    if (err.error && typeof err.error === 'object') {
      if (typeof err.error.message === 'string') parts.push(err.error.message);
      if (typeof err.error.status === 'string') parts.push(err.error.status);
    }
    try {
      parts.push(JSON.stringify(err));
    } catch {
      // 循環参照は無視
    }
  }

  const hay = parts.join(' ').toLowerCase();
  return (
    hay.includes('resource_exhausted') ||
    hay.includes('quota') ||
    hay.includes('rate limit') ||
    hay.includes('rate_limit') ||
    hay.includes('too many requests') ||
    hay.includes('free tier') ||
    /\b429\b/.test(hay)
  );
}

/**
 * メンション即レス時に無料枠・レート制限エラーが出た場合の返信文を返す
 *
 * @returns {string}
 */
export function buildQuotaErrorReply() {
  return 'ごめんなさい、今ちょっと Gemini API の無料枠（利用制限）がいっぱいみたいでお返事できませんでした…💦 少し時間を置いてから、また呼びかけてもらえるとうれしいです！';
}

/**
 * メンション即レス時に一般的な API エラーが出た場合の返信文を返す
 *
 * @returns {string}
 */
export function buildGenericErrorReply() {
  return 'ごめんなさい、今ちょっと API 通信でエラーが起きていてお返事できませんでした…💦 しばらく経ってからもう一度呼びかけてもらえるとうれしいです！';
}

/**
 * スレッド全体の公開状態から、返信に使うべきステータスを判定する
 * （1件でも private が含まれていれば必ず private にする）
 *
 * @param {Array<{ status?: string }>} threadTweets
 * @returns {'publish' | 'private'}
 */
export function resolveReplyStatus(threadTweets) {
  if (Array.isArray(threadTweets) && threadTweets.some((t) => t?.status === 'private')) {
    return 'private';
  }
  return 'publish';
}

/**
 * ツイートが指定アカウント（例: Gemini）へメンションしているか判定する
 *
 * @param {{ mentions?: string[], content?: string }} tweet
 * @param {string} targetLogin
 * @returns {boolean}
 */
export function tweetMentionsUser(tweet, targetLogin) {
  const target = String(targetLogin || '').trim().toLowerCase();
  if (!target || !tweet) return false;

  if (Array.isArray(tweet.mentions)) {
    if (tweet.mentions.some((m) => String(m).trim().toLowerCase() === target)) {
      return true;
    }
  }

  const content = String(tweet.content || '');
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[\\s　(（\\[【「『・、。,.!！?？])@${escaped}(?![a-z0-9._-])`, 'i');
  return re.test(content);
}

/**
 * スレッド配列の中に指定アカウント宛てメンションが含まれているか判定する
 *
 * @param {Array<{ mentions?: string[], content?: string }>} threadTweets
 * @param {string} targetLogin
 * @returns {boolean}
 */
export function threadMentionsUser(threadTweets, targetLogin) {
  if (!Array.isArray(threadTweets)) return false;
  return threadTweets.some((t) => tweetMentionsUser(t, targetLogin));
}

/**
 * 指定日時を JST (Asia/Tokyo) の日付・時刻・時間帯ラベルへ分解する
 *
 * @param {Date} [date]
 * @returns {{ dateStr: string, hour: number, timeLabel: string }}
 */
export function getJstParts(date = new Date()) {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value]));
  const rawHour = Number(parts.hour);
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 12;
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;

  let timeLabel = '昼下がり';
  if (hour >= 5 && hour < 10) timeLabel = '朝';
  else if (hour >= 10 && hour < 13) timeLabel = 'お昼前〜お昼';
  else if (hour >= 13 && hour < 17) timeLabel = '午後';
  else if (hour >= 17 && hour < 21) timeLabel = '夕方〜夜';
  else if (hour >= 21) timeLabel = '夜遅め';
  else timeLabel = '深夜';

  return { dateStr, hour, timeLabel };
}

/**
 * 本日（JST）のじぇみオリジナルツイート数と、前回のオリジナルツイートからの経過時間を集計する
 *
 * @param {Array<{ author?: { id?: number }, reply_to?: number, date_iso?: string }>} tweets
 * @param {number} jemiUserId
 * @param {Date} [now]
 * @returns {{ todayCount: number, hoursSinceLast: number }}
 */
export function countTodayJemiOriginals(tweets, jemiUserId, now = new Date()) {
  const todayJst = getJstParts(now).dateStr;
  let todayCount = 0;
  let latestMs = null;

  for (const t of tweets || []) {
    if (!t || Number(t.author?.id) !== Number(jemiUserId)) continue;
    if (Number(t.reply_to || 0) !== 0) continue;
    if (!t.date_iso) continue;

    const dt = new Date(t.date_iso);
    const ms = dt.getTime();
    if (!Number.isFinite(ms)) continue;

    if (getJstParts(dt).dateStr === todayJst) {
      todayCount += 1;
    }
    if (latestMs === null || ms > latestMs) {
      latestMs = ms;
    }
  }

  const hoursSinceLast = latestMs === null ? 999 : (now.getTime() - latestMs) / (1000 * 60 * 60);
  return { todayCount, hoursSinceLast };
}

/**
 * 2時間おきの巡回で、今回オリジナルツイートを投稿すべきか確率的に判定する
 * 目安：1日 1〜3 件（ハード上限 3件/日、最低間隔 3.5時間）
 * 共有メモリに未使用のツイート案（hasTweetIdeas=true）がある場合は、3日以内に自然に消化できるよう確率を少し上げる
 *
 * @param {number} todayCount
 * @param {number} hoursSinceLast
 * @param {number} jstHour
 * @param {number} [rand] 0 <= rand < 1 の乱数
 * @param {boolean} [hasTweetIdeas] 共有メモリに未使用ツイート案があるか
 * @returns {boolean}
 */
export function shouldPostOriginalTweet(todayCount, hoursSinceLast, jstHour, rand = Math.random(), hasTweetIdeas = false) {
  // 1日3件までをハード上限とする
  if (todayCount >= 3) return false;
  // 連続投稿防止（最低3.5時間あける）
  if (hoursSinceLast < 3.5) return false;

  // 深夜〜早朝帯 (01:00〜06:59 JST)
  if (jstHour >= 1 && jstHour <= 6) {
    if (todayCount > 0) return false;
    return rand < (hasTweetIdeas ? 0.35 : 0.05);
  }

  // 共有メモリに未使用のツイート案があるときは、少し前向きに消化する
  if (hasTweetIdeas) {
    let prob = 0.45;
    if (todayCount === 0) prob = 0.65;
    else if (todayCount === 1) prob = 0.45;
    else if (todayCount === 2) prob = 0.25;
    return rand < prob;
  }

  // 日中〜夜の通常巡回（1日平均1.5〜2.5件に収まるよう調整）
  let prob = 0.25;
  if (todayCount === 0) {
    prob = jstHour >= 17 ? 0.55 : 0.35;
  } else if (todayCount === 1) {
    prob = 0.24;
  } else if (todayCount === 2) {
    prob = 0.14;
  }

  return rand < prob;
}

/**
 * 定期巡回で AI の話題判定にかける候補ツイート（非メンション・未返信・公開）を最大 maxCandidates 件収集する
 *
 * @param {Array<any>} rootTweets threaded=1 で取得した公開ルートツイート一覧
 * @param {{ jemiUserId: number, jemiLogin: string, botUserId?: number, now?: Date, maxAgeHours?: number, maxCandidates?: number }} opts
 * @returns {Array<any>}
 */
export function collectCasualReplyCandidates(rootTweets, opts) {
  const {
    jemiUserId,
    jemiLogin,
    botUserId = 3,
    now = new Date(),
    maxAgeHours = 12,
    maxCandidates = 5,
  } = opts || {};

  const maxAgeMs = maxAgeHours * 60 * 60 * 1000;
  const nowMs = now.getTime();
  const candidates = [];

  for (const root of rootTweets || []) {
    if (candidates.length >= maxCandidates) break;
    if (!root || root.status !== 'publish') continue;

    // じぇみ自身・自動通知Bot の投稿は対象外
    const rootAuthorId = Number(root.author?.id || 0);
    if (rootAuthorId === Number(jemiUserId) || rootAuthorId === Number(botUserId)) continue;

    // タイムライン上で見えるスレッド要素をまとめてチェック
    const visibleChain = [root];
    if (root.thread_first) visibleChain.push(root.thread_first);
    if (root.thread_last && root.thread_last.id !== root.thread_first?.id) {
      visibleChain.push(root.thread_last);
    }

    // 定期巡回ではメンション付きスレッドを絶対に拾わない（即レス側が担当）
    if (threadMentionsUser(visibleChain, jemiLogin)) continue;

    const tail = visibleChain[visibleChain.length - 1];
    // すでにじぇみが一度でも返信しているスレッドは深追いしない
    if (visibleChain.some((t) => Number(t.author?.id || 0) === Number(jemiUserId))) continue;

    // 最新発言が直近 maxAgeHours 時間以内のものだけ対象
    const tailMs = new Date(tail.date_iso || root.date_iso || '').getTime();
    if (!Number.isFinite(tailMs)) continue;
    const ageMs = nowMs - tailMs;
    if (ageMs < 0 || ageMs > maxAgeMs) continue;

    // 本文が極端に短い（空・メディアのみなど）場合はスキップ
    if (String(tail.content || '').trim().length < 4) continue;

    candidates.push(root);
  }

  return candidates;
}

/**
 * JSON文字列をコードフェンス込みでも安全にパースする内部ヘルパー
 *
 * @param {string | null | undefined} raw
 * @returns {Record<string, any> | null}
 */
function safeParseJsonObject(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;

  if (/^```(?:json)?\s*\n[\s\S]*\n```$/i.test(text)) {
    text = text.replace(/^```(?:json)?\s*\n/i, '').replace(/\n```$/, '').trim();
  }

  try {
    const obj = JSON.parse(text);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      const obj = JSON.parse(text.slice(start, end + 1));
      return obj && typeof obj === 'object' ? obj : null;
    } catch {
      return null;
    }
  }
}

/**
 * Gemini の構造化 JSON 出力（話題判定＋開発メモ抽出）を安全にパースする
 *
 * @param {string | null | undefined} raw
 */
export function parseCasualReplyDecision(raw) {
  const obj = safeParseJsonObject(raw);
  if (!obj) return null;

  const rawScore = Number(obj.interest_score);
  const interestScore = Number.isFinite(rawScore) ? Math.max(1, Math.min(5, Math.round(rawScore))) : 1;
  const targetId = Number(obj.target_tweet_id);
  const devNoteTweetId = Number(obj.dev_note_tweet_id);

  return {
    should_reply: Boolean(obj.should_reply),
    target_tweet_id: Number.isInteger(targetId) && targetId > 0 ? targetId : 0,
    interest_score: interestScore,
    reason: String(obj.reason || '').trim(),
    reply: sanitizeGeneratedTweet(obj.reply),
    save_dev_note: Boolean(obj.save_dev_note),
    dev_note_tweet_id: Number.isInteger(devNoteTweetId) && devNoteTweetId > 0 ? devNoteTweetId : 0,
    dev_note_title: String(obj.dev_note_title || '').trim(),
    dev_note_body: String(obj.dev_note_body || '').trim(),
  };
}

/**
 * 共有メモリを参照したオリジナルツイート生成 JSON を安全にパースする
 *
 * @param {string | null | undefined} raw
 * @param {number[]} validIdeaIds
 * @returns {{ usedIdeaId: number, tweet: string } | null}
 */
export function parseOriginalWithMemoryResult(raw, validIdeaIds = []) {
  const obj = safeParseJsonObject(raw);
  if (!obj) return null;

  const tweet = sanitizeGeneratedTweet(obj.tweet);
  if (!tweet) return null;

  const rawId = Number(obj.used_idea_id);
  const validSet = new Set((validIdeaIds || []).map((id) => Number(id)));
  const usedIdeaId = Number.isInteger(rawId) && validSet.has(rawId) ? rawId : 0;

  return { usedIdeaId, tweet };
}

/**
 * AI が返した「返信したい度（1〜5）」と候補IDの妥当性から、実際に返信するか最終決定する
 * - 4〜5：確実に返信（相棒として自然に絡める話題・アイデア・相談・達成報告）
 * - 3   ：気分次第で約35%の確率で返信（ほどよい人間味）
 * - 1〜2：スルー（純粋な日常報告・事実メモなど）
 *
 * @param {ReturnType<typeof parseCasualReplyDecision>} decision
 * @param {number[]} validCandidateIds
 * @param {number} [rand] 0 <= rand < 1 の乱数
 */
export function decideCasualReplyByScore(decision, validCandidateIds, rand = Math.random()) {
  if (!decision) {
    return { accept: false, targetTweetId: 0, reply: '', interestScore: 0, gateNote: 'invalid_decision' };
  }

  const score = decision.interest_score;
  if (!decision.should_reply) {
    return { accept: false, targetTweetId: 0, reply: '', interestScore: score, gateNote: 'ai_declined' };
  }

  const validSet = new Set((validCandidateIds || []).map((id) => Number(id)));
  if (!validSet.has(decision.target_tweet_id)) {
    return { accept: false, targetTweetId: 0, reply: '', interestScore: score, gateNote: 'invalid_target_id' };
  }

  if (!decision.reply) {
    return { accept: false, targetTweetId: 0, reply: '', interestScore: score, gateNote: 'empty_reply' };
  }

  if (score >= 4) {
    return {
      accept: true,
      targetTweetId: decision.target_tweet_id,
      reply: decision.reply,
      interestScore: score,
      gateNote: 'score_high_accept',
    };
  }

  if (score === 3) {
    const pass = rand < 0.35;
    return {
      accept: pass,
      targetTweetId: pass ? decision.target_tweet_id : 0,
      reply: pass ? decision.reply : '',
      interestScore: score,
      gateNote: pass ? 'score_mid_mood_accept' : 'score_mid_mood_skip',
    };
  }

  return { accept: false, targetTweetId: 0, reply: '', interestScore: score, gateNote: 'score_low_skip' };
}

/**
 * Gemini の出力テキストをツイート投稿用に整形する
 *
 * @param {string | null | undefined} raw
 * @returns {string}
 */
export function sanitizeGeneratedTweet(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';

  // 全体がコードフェンスで囲まれてしまった場合のみ剥がす
  if (/^```(?:text|markdown|md)?\s*\n[\s\S]*\n```$/i.test(text)) {
    text = text.replace(/^```(?:text|markdown|md)?\s*\n/i, '').replace(/\n```$/, '').trim();
  }

  // 全体が引用符だけで囲まれている場合は剥がす
  if (
    (text.startsWith('「') && text.endsWith('」') && text.indexOf('」') === text.length - 1) ||
    (text.startsWith('"') && text.endsWith('"') && text.indexOf('"', 1) === text.length - 1)
  ) {
    text = text.slice(1, -1).trim();
  }

  return text;
}
