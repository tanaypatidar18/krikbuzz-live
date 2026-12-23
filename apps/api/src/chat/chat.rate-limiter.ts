import { Redis } from 'ioredis';

export const CHAT_RATE_LIMIT_MAX_MESSAGES = 5;
export const CHAT_RATE_LIMIT_WINDOW_MS = 10_000;

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterMs: number;
}

export interface ChatRateLimiter {
  consume(userId: string, matchId: string): Promise<RateLimitResult>;
  close?(): Promise<void>;
}

/**
 * In-memory sliding/fixed-window rate limiter used for local development without
 * Redis and for deterministic unit/integration tests.
 * Limit: 5 messages per user per 10 seconds across match chat.
 */
export class InMemoryChatRateLimiter implements ChatRateLimiter {
  private readonly timestampsByKey = new Map<string, number[]>();

  constructor(
    private readonly maxMessages: number = CHAT_RATE_LIMIT_MAX_MESSAGES,
    private readonly windowMs: number = CHAT_RATE_LIMIT_WINDOW_MS,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async consume(userId: string, matchId: string): Promise<RateLimitResult> {
    // Key strictly by userId (not matchId) so switching rooms cannot bypass the 5/10s cap.
    const key = `user:${userId}`;
    void matchId;
    const now = this.nowFn();
    const cutoff = now - this.windowMs;
    const recent = (this.timestampsByKey.get(key) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= this.maxMessages) {
      const oldest = recent[0] ?? now;
      this.timestampsByKey.set(key, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(100, oldest + this.windowMs - now),
      };
    }

    recent.push(now);
    this.timestampsByKey.set(key, recent);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxMessages - recent.length),
      retryAfterMs: 0,
    };
  }
}

/**
 * Distributed Redis sliding-window rate limiter using an atomic Lua script.
 * Guarantees the 5-messages-per-10s limit is shared across ALL API instances
 * and cannot be bypassed via concurrent requests, reconnects, or refreshes.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local max_msgs = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window_ms)
local count = redis.call('ZCARD', key)
if count >= max_msgs then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry_ms = window_ms
  if #oldest >= 2 then
    retry_ms = math.max(100, math.floor(tonumber(oldest[2]) + window_ms - now))
  end
  return {0, 0, retry_ms}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window_ms + 1000)
return {1, max_msgs - count - 1, 0}
`;

export class RedisChatRateLimiter implements ChatRateLimiter {
  private readonly ownsClient: boolean;
  private readonly client: Redis;
  private seq = 0;

  constructor(
    redisOrUrl: Redis | string,
    private readonly maxMessages: number = CHAT_RATE_LIMIT_MAX_MESSAGES,
    private readonly windowMs: number = CHAT_RATE_LIMIT_WINDOW_MS,
  ) {
    if (typeof redisOrUrl === 'string') {
      this.client = new Redis(redisOrUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableReadyCheck: true,
      });
      this.client.on('error', () => undefined);
      void this.client.connect().catch(() => undefined);
      this.ownsClient = true;
    } else {
      this.client = redisOrUrl;
      this.ownsClient = false;
    }
  }

  async consume(userId: string, matchId: string): Promise<RateLimitResult> {
    void matchId;
    if (this.client.status !== 'ready') {
      throw new Error('Redis rate limiter is unavailable.');
    }
    const key = `krikbuzz:ratelimit:chat:${userId}`;
    const now = Date.now();
    this.seq += 1;
    const member = `${now}-${this.seq}-${Math.random().toString(36).slice(2, 8)}`;

    const raw = (await this.client.eval(
      SLIDING_WINDOW_LUA,
      1,
      key,
      String(now),
      String(this.windowMs),
      String(this.maxMessages),
      member,
    )) as [number, number, number];

    return {
      allowed: Number(raw[0]) === 1,
      remaining: Math.max(0, Number(raw[1])),
      retryAfterMs: Math.max(0, Number(raw[2])),
    };
  }

  async close(): Promise<void> {
    if (this.ownsClient) {
      await this.client.quit().catch(() => undefined);
    }
  }
}
