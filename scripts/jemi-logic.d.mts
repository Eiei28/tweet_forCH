export const JEMI_SYSTEM_INSTRUCTION: string;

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
): boolean;
export function pickCasualReplyCandidate(
  rootTweets: TweetLike[],
  opts: {
    jemiUserId: number;
    jemiLogin: string;
    botUserId?: number;
    now?: Date;
    rand?: number;
    maxAgeHours?: number;
  },
): TweetLike | null;
export function sanitizeGeneratedTweet(raw: string | null | undefined): string;
