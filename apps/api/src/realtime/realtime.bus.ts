import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import {
  ballBroadcastEventSchema,
  realtimeEventSchema,
  REDIS_CHANNELS,
  type BallBroadcastEvent,
  type RealtimeEvent,
} from '@krikbuzz/shared';
import type { StoredBallRecord } from '../simulator/simulator.types.js';
import type { RealtimeMetrics, RedisConnectionStatus } from './realtime.metrics.js';

export type BallEventHandler = (event: BallBroadcastEvent) => void;
export type RealtimeEventHandler = (event: RealtimeEvent) => void;

export interface RealtimeEventBus {
  readonly kind: 'redis' | 'in-memory';
  readonly status: RedisConnectionStatus;
  publishBall(matchId: string, event: BallBroadcastEvent): Promise<void>;
  publishEvent?(matchId: string, event: RealtimeEvent): Promise<void>;
  subscribeMatch(matchId: string, handler: BallEventHandler): Promise<() => Promise<void>>;
  subscribeEvents?(matchId: string, handler: RealtimeEventHandler): Promise<() => Promise<void>>;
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

  async publishEvent(matchId: string, event: RealtimeEvent): Promise<void> {
    const validated = realtimeEventSchema.parse(event);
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

  async subscribeEvents(
    matchId: string,
    handler: RealtimeEventHandler,
  ): Promise<() => Promise<void>> {
    const channel = REDIS_CHANNELS.matchEvents(matchId);
    const listener = (raw: string) => {
      try {
        const parsed = realtimeEventSchema.safeParse(JSON.parse(raw));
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
 * Aggregate Redis Pub/Sub health status derived from BOTH publisher and subscriber clients.
 * Aggregate status is `'ready'` ONLY when both clients are `'ready'`.
 */
export function deriveAggregateRedisStatus(
  publisherStatus: RedisConnectionStatus,
  subscriberStatus: RedisConnectionStatus,
): RedisConnectionStatus {
  if (publisherStatus === 'error' || subscriberStatus === 'error') {
    return 'error';
  }
  if (publisherStatus === 'reconnecting' || subscriberStatus === 'reconnecting') {
    return 'reconnecting';
  }
  if (publisherStatus === 'ready' && subscriberStatus === 'ready') {
    return 'ready';
  }
  if (publisherStatus === 'disabled' && subscriberStatus === 'disabled') {
    return 'disabled';
  }
  return 'connecting';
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
  private readonly eventHandlersByChannel = new Map<string, Set<RealtimeEventHandler>>();
  private readonly subscribedChannels = new Set<string>();
  private closing = false;
  private _publisherStatus: RedisConnectionStatus = 'connecting';
  private _subscriberStatus: RedisConnectionStatus = 'connecting';
  private _status: RedisConnectionStatus = 'connecting';

  constructor(
    redisUrl: string,
    private readonly metrics?: RealtimeMetrics,
  ) {
    const createClientOptions = (role: 'publisher' | 'subscriber') => ({
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      retryStrategy: (times: number) => {
        if (this.closing) return null;
        this.setClientStatus(role, 'reconnecting');
        if (this.metrics) this.metrics.reconnectCount += 1;
        return calculateBackoffDelayMs(times - 1);
      },
    });

    this.publisher = new Redis(redisUrl, createClientOptions('publisher'));
    this.subscriber = new Redis(redisUrl, createClientOptions('subscriber'));
    this.syncStatus();

    this.publisher.on('ready', () => this.setClientStatus('publisher', 'ready'));
    this.publisher.on('reconnecting', () => {
      if (!this.closing) this.setClientStatus('publisher', 'reconnecting');
    });
    this.publisher.on('close', () => {
      if (!this.closing) this.setClientStatus('publisher', 'reconnecting');
    });
    this.publisher.on('error', () => {
      if (!this.closing) this.setClientStatus('publisher', 'error');
    });

    this.subscriber.on('ready', () => {
      this.setClientStatus('subscriber', 'ready');
      // Re-subscribe channels after Redis reconnects.
      const channels = new Set([
        ...this.handlersByChannel.keys(),
        ...this.eventHandlersByChannel.keys(),
      ]);
      for (const channel of channels) {
        void this.subscriber.subscribe(channel).catch(() => {
          // Will retry on next reconnect.
        });
      }
    });
    this.subscriber.on('reconnecting', () => {
      if (!this.closing) this.setClientStatus('subscriber', 'reconnecting');
    });
    this.subscriber.on('close', () => {
      if (!this.closing) this.setClientStatus('subscriber', 'reconnecting');
    });
    this.subscriber.on('error', () => {
      if (!this.closing) this.setClientStatus('subscriber', 'error');
    });

    this.subscriber.on('message', (channel: string, rawMessage: string) => {
      const ballHandlers = this.handlersByChannel.get(channel);
      const anyHandlers = this.eventHandlersByChannel.get(channel);
      if ((!ballHandlers || ballHandlers.size === 0) && (!anyHandlers || anyHandlers.size === 0)) {
        return;
      }

      let json: unknown;
      try {
        json = JSON.parse(rawMessage);
      } catch {
        if (this.metrics) this.metrics.droppedMessages += 1;
        return;
      }

      const validated = realtimeEventSchema.safeParse(json);
      if (!validated.success) {
        if (this.metrics) this.metrics.droppedMessages += 1;
        return;
      }

      if (validated.data.type === 'ball' && ballHandlers) {
        for (const handler of ballHandlers) {
          handler(validated.data);
        }
      }
      if (anyHandlers) {
        for (const handler of anyHandlers) {
          handler(validated.data);
        }
      }
    });

    // Connect asynchronously so API startup is never blocked if Redis is temporarily down.
    void this.publisher.connect().catch(() => {
      if (!this.closing) this.setClientStatus('publisher', 'reconnecting');
    });
    void this.subscriber.connect().catch(() => {
      if (!this.closing) this.setClientStatus('subscriber', 'reconnecting');
    });
  }

  get status(): RedisConnectionStatus {
    return this._status;
  }

  getCommandClient(): Redis | null {
    return this.publisher.status === 'ready' ? this.publisher : null;
  }

  get publisherStatus(): RedisConnectionStatus {
    return this._publisherStatus;
  }

  get subscriberStatus(): RedisConnectionStatus {
    return this._subscriberStatus;
  }

  private setClientStatus(role: 'publisher' | 'subscriber', status: RedisConnectionStatus): void {
    if (role === 'publisher') {
      this._publisherStatus = status;
    } else {
      this._subscriberStatus = status;
    }
    this.syncStatus();
  }

  private syncStatus(): void {
    this._status = deriveAggregateRedisStatus(this._publisherStatus, this._subscriberStatus);
    if (this.metrics) {
      this.metrics.redisStatus = this._status;
      this.metrics.redisPublisherStatus = this._publisherStatus;
      this.metrics.redisSubscriberStatus = this._subscriberStatus;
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

  async publishEvent(matchId: string, event: RealtimeEvent): Promise<void> {
    const validated = realtimeEventSchema.parse(event);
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
        if (!this.eventHandlersByChannel.has(channel)) {
          this.subscribedChannels.delete(channel);
          if (this.subscriber.status === 'ready') {
            await this.subscriber.unsubscribe(channel).catch(() => undefined);
          }
        }
      }
    };
  }

  async subscribeEvents(
    matchId: string,
    handler: RealtimeEventHandler,
  ): Promise<() => Promise<void>> {
    const channel = REDIS_CHANNELS.matchEvents(matchId);
    let set = this.eventHandlersByChannel.get(channel);
    if (!set) {
      set = new Set();
      this.eventHandlersByChannel.set(channel, set);
    }
    set.add(handler);

    if (!this.subscribedChannels.has(channel)) {
      this.subscribedChannels.add(channel);
      if (this.subscriber.status === 'ready') {
        await this.subscriber.subscribe(channel);
      }
    }

    return async () => {
      const current = this.eventHandlersByChannel.get(channel);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.eventHandlersByChannel.delete(channel);
        if (!this.handlersByChannel.has(channel)) {
          this.subscribedChannels.delete(channel);
          if (this.subscriber.status === 'ready') {
            await this.subscriber.unsubscribe(channel).catch(() => undefined);
          }
        }
      }
    };
  }

  async close(): Promise<void> {
    this.closing = true;
    this.handlersByChannel.clear();
    this.eventHandlersByChannel.clear();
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
