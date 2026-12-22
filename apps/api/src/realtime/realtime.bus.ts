import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import {
  ballBroadcastEventSchema,
  REDIS_CHANNELS,
  type BallBroadcastEvent,
} from '@krikbuzz/shared';
import type { StoredBallRecord } from '../simulator/simulator.types.js';
import type { RealtimeMetrics, RedisConnectionStatus } from './realtime.metrics.js';

export type BallEventHandler = (event: BallBroadcastEvent) => void;

export interface RealtimeEventBus {
  readonly kind: 'redis' | 'in-memory';
  readonly status: RedisConnectionStatus;
  publishBall(matchId: string, event: BallBroadcastEvent): Promise<void>;
  subscribeMatch(matchId: string, handler: BallEventHandler): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

/**
 * Serializes a persisted `Ball` row into the exact Phase 5 broadcast contract.
 */
export function toBallBroadcastEvent(
  ball: StoredBallRecord,
  options: { readonly inningsNumber: number; readonly matchSlug?: string | null },
): BallBroadcastEvent {
  return ballBroadcastEventSchema.parse({
    type: 'ball',
    seq: ball.seq,
    matchId: ball.matchId,
    matchSlug: options.matchSlug ?? null,
    innings: options.inningsNumber,
    over: ball.overNumber,
    ball: ball.ballNumber,
    runs: ball.totalRuns,
    extras:
      ball.extraType === 'none' && ball.extras === 0
        ? {}
        : {
            type: ball.extraType,
            runs: ball.extras,
          },
    wicket: ball.isWicket,
    wicketType: ball.wicketType,
    runsBat: ball.runsBat,
    isLegal: ball.isLegal,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    dismissedBatter: ball.dismissedBatter,
    bowler: ball.bowler,
    timestamp: ball.createdAt.toISOString(),
  });
}

export function calculateBackoffDelayMs(
  attempt: number,
  options: {
    readonly baseMs?: number;
    readonly maxMs?: number;
    readonly random?: () => number;
  } = {},
): number {
  const baseMs = options.baseMs ?? 250;
  const maxMs = options.maxMs ?? 15_000;
  const rng = options.random ?? Math.random;
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  const jitter = exp * 0.3 * rng();
  return Math.round(exp + jitter);
}

/**
 * In-process event bus used for local development without Redis and for
 * deterministic unit / multi-instance integration tests.
 */
export class InMemoryEventBus implements RealtimeEventBus {
  public readonly kind = 'in-memory' as const;
  public readonly status: RedisConnectionStatus = 'disabled';
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  async publishBall(matchId: string, event: BallBroadcastEvent): Promise<void> {
    const validated = ballBroadcastEventSchema.parse(event);
    const channel = REDIS_CHANNELS.matchEvents(matchId);
    this.emitter.emit(channel, JSON.stringify(validated));
  }

  async subscribeMatch(matchId: string, handler: BallEventHandler): Promise<() => Promise<void>> {
    const channel = REDIS_CHANNELS.matchEvents(matchId);
    const listener = (raw: string) => {
      try {
        const parsed = ballBroadcastEventSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          handler(parsed.data);
        }
      } catch {
        // Ignore malformed payloads.
      }
    };
    this.emitter.on(channel, listener);
    return async () => {
      this.emitter.off(channel, listener);
    };
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

/**
 * Production Redis Pub/Sub bus with SEPARATE publisher and subscriber TCP clients.
 * Reconnects with exponential backoff + jitter and validates every inbound message.
 *
 * NOTE: Redis Pub/Sub is NOT durable storage. PostgreSQL + OutboxEvent remain the
 * source of truth; missed events are always recovered via outbox retries & replay.
 */
export class RedisEventBus implements RealtimeEventBus {
  public readonly kind = 'redis' as const;
  private readonly publisher: Redis;
  private readonly subscriber: Redis;
  private readonly handlersByChannel = new Map<string, Set<BallEventHandler>>();
  private readonly subscribedChannels = new Set<string>();
  private closing = false;
  private _status: RedisConnectionStatus = 'connecting';

  constructor(
    redisUrl: string,
    private readonly metrics?: RealtimeMetrics,
  ) {
    const commonOptions = {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      retryStrategy: (times: number) => {
        if (this.closing) return null;
        this.setStatus('reconnecting');
        if (this.metrics) this.metrics.reconnectCount += 1;
        return calculateBackoffDelayMs(times - 1);
      },
    };

    this.publisher = new Redis(redisUrl, commonOptions);
    this.subscriber = new Redis(redisUrl, commonOptions);

    this.publisher.on('ready', () => this.setStatus('ready'));
    this.publisher.on('error', () => {
      if (!this.closing) this.setStatus('error');
    });

    this.subscriber.on('ready', () => {
      this.setStatus('ready');
      // Re-subscribe channels after Redis reconnects.
      for (const channel of this.handlersByChannel.keys()) {
        void this.subscriber.subscribe(channel).catch(() => {
          // Will retry on next reconnect.
        });
      }
    });
    this.subscriber.on('error', () => {
      if (!this.closing) this.setStatus('error');
    });

    this.subscriber.on('message', (channel: string, rawMessage: string) => {
      const handlers = this.handlersByChannel.get(channel);
      if (!handlers || handlers.size === 0) return;

      let json: unknown;
      try {
        json = JSON.parse(rawMessage);
      } catch {
        if (this.metrics) this.metrics.droppedMessages += 1;
        return;
      }

      const validated = ballBroadcastEventSchema.safeParse(json);
      if (!validated.success) {
        if (this.metrics) this.metrics.droppedMessages += 1;
        return;
      }

      for (const handler of handlers) {
        handler(validated.data);
      }
    });

    // Connect asynchronously so API startup is never blocked if Redis is temporarily down.
    void this.publisher.connect().catch(() => {
      if (!this.closing) this.setStatus('reconnecting');
    });
    void this.subscriber.connect().catch(() => {
      if (!this.closing) this.setStatus('reconnecting');
    });
  }

  get status(): RedisConnectionStatus {
    return this._status;
  }

  private setStatus(status: RedisConnectionStatus): void {
    this._status = status;
    if (this.metrics) {
      this.metrics.redisStatus = status;
    }
  }

  async publishBall(matchId: string, event: BallBroadcastEvent): Promise<void> {
    const validated = ballBroadcastEventSchema.parse(event);
    const channel = REDIS_CHANNELS.matchEvents(matchId);
    if (this.publisher.status !== 'ready') {
      throw new Error(`Redis publisher is not ready (status: ${this.publisher.status}).`);
    }
    await this.publisher.publish(channel, JSON.stringify(validated));
  }

  async subscribeMatch(matchId: string, handler: BallEventHandler): Promise<() => Promise<void>> {
    const channel = REDIS_CHANNELS.matchEvents(matchId);
    let set = this.handlersByChannel.get(channel);
    if (!set) {
      set = new Set();
      this.handlersByChannel.set(channel, set);
    }
    set.add(handler);

    if (!this.subscribedChannels.has(channel)) {
      this.subscribedChannels.add(channel);
      if (this.subscriber.status === 'ready') {
        await this.subscriber.subscribe(channel);
      }
    }

    return async () => {
      const current = this.handlersByChannel.get(channel);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlersByChannel.delete(channel);
        this.subscribedChannels.delete(channel);
        if (this.subscriber.status === 'ready') {
          await this.subscriber.unsubscribe(channel).catch(() => undefined);
        }
      }
    };
  }

  async close(): Promise<void> {
    this.closing = true;
    this.handlersByChannel.clear();
    this.subscribedChannels.clear();
    await Promise.allSettled([this.publisher.quit(), this.subscriber.quit()]);
  }
}

export function isConfiguredRedisUrl(redisUrl: string | undefined): redisUrl is string {
  if (!redisUrl) return false;
  if (/change_me|placeholder/i.test(redisUrl)) return false;
  try {
    const parsed = new URL(redisUrl);
    return parsed.protocol === 'redis:' || parsed.protocol === 'rediss:';
  } catch {
    return false;
  }
}
