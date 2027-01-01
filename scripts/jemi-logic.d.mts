export const JEMI_SYSTEM_INSTRUCTION: string;
export const CASUAL_REPLY_DECISION_SCHEMA: Record<string, unknown>;
export const ORIGINAL_TWEET_WITH_MEMORY_SCHEMA: Record<string, unknown>;

export interface TweetLike {
  id?: number;
  status?: string;
  content?: string;
  date_iso?: string;
  reply_to?: number;
  mentions?: string[];
  author?: {
    id?: number;
    display_name?: string;
    user_login?: string;
  };
  thread_first?: TweetLike | null;
  thread_last?: TweetLike | null;
}

export interface CasualReplyDecision {
  should_reply: boolean;
  target_tweet_id: number;
  interest_score: number;
  reason: string;
  reply: string;
  save_dev_note: boolean;
  dev_note_tweet_id: number;
  dev_note_title: string;
  dev_note_body: string;
}

export interface CasualReplyGateResult {
  accept: boolean;
  targetTweetId: number;
  reply: string;
  interestScore: number;
  gateNote: string;
}

export function isQuotaOrRateLimitError(err: unknown): boolean;
export function buildQuotaErrorReply(): string;
export function buildGenericErrorReply(): string;
export function resolveReplyStatus(threadTweets: Array<{ status?: string }>): 'publish' | 'private';
export function tweetMentionsUser(tweet: { mentions?: string[]; content?: string }, targetLogin: string): boolean;
export function threadMentionsUser(
  threadTweets: Array<{ mentions?: string[]; content?: string }>,
  targetLogin: string,
): boolean;
export function getJstParts(date?: Date): { dateStr: string; hour: number; timeLabel: string };
export function countTodayJemiOriginals(
  tweets: TweetLike[],
  jemiUserId: number,
  now?: Date,
): { todayCount: number; hoursSinceLast: number };
export function shouldPostOriginalTweet(
  todayCount: number,
  hoursSinceLast: number,
  jstHour: number,
  rand?: number,
  hasTweetIdeas?: boolean,
): boolean;
export function collectCasualReplyCandidates(
  rootTweets: TweetLike[],
  opts: {
    jemiUserId: number;
    jemiLogin: string;
    botUserId?: number;
    now?: Date;
    maxAgeHours?: number;
    maxCandidates?: number;
  },
): TweetLike[];
export function parseCasualReplyDecision(raw: string | null | undefined): CasualReplyDecision | null;
export function parseOriginalWithMemoryResult(
  raw: string | null | undefined,
  validIdeaIds?: number[],
): { usedIdeaId: number; tweet: string } | null;
export function decideCasualReplyByScore(
  decision: CasualReplyDecision | null,
  validCandidateIds: number[],
  rand?: number,
): CasualReplyGateResult;
export function sanitizeGeneratedTweet(raw: string | null | undefined): string;
