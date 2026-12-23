import { describe, expect, it, vi } from 'vitest';
import { ballBroadcastEventSchema, type BallBroadcastEvent } from '@krikbuzz/shared';
import { OutboxPublisher } from '../src/realtime/outbox.publisher.js';
import { compareOutboxRecords } from '../src/realtime/outbox.repository.js';
import {
  calculateBackoffDelayMs,
  deriveAggregateRedisStatus,
  isConfiguredRedisUrl,
  toBallBroadcastEvent,
  type RealtimeEventBus,
} from '../src/realtime/realtime.bus.js';
import { computePercentile, RealtimeMetrics } from '../src/realtime/realtime.metrics.js';
import type { StoredBallRecord } from '../src/simulator/simulator.types.js';
import { ClientReplayBuffer } from '../src/websocket/ws.client-buffer.js';
import { isOriginAllowed, parseWsUpgradeQuery } from '../src/websocket/ws.validation.js';
import { InMemoryOutboxRepository } from './helpers/in-memory-simulator.js';

function makeBall(seq: number, overrides: Partial<StoredBallRecord> = {}): StoredBallRecord {
  return {
    id: `ball-${seq}`,
    matchId: '00000000-0000-0000-0000-000000000001',
    inningsId: '00000000-0000-0000-0000-000000000002',
    seq,
    overNumber: Math.floor((seq - 1) / 6),
    ballNumber: ((seq - 1) % 6) + 1,
    runsBat: 1,
    extras: 0,
    extraType: 'none',
    totalRuns: 1,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    batter: 'Batter A',
    nonStriker: 'Batter B',
    dismissedBatter: null,
    bowler: 'Bowler X',
    createdAt: new Date('2026-12-23T00:00:00.000Z'),
    ...overrides,
  };
}

function makeEvent(seq: number): BallBroadcastEvent {
  return toBallBroadcastEvent(makeBall(seq), { inningsNumber: 1, matchSlug: 'demo' });
}

describe('Phase 5 — Realtime unit tests', () => {
  it('validates the required ball broadcast event contract', () => {
    const event = makeEvent(1);
    const parsed = ballBroadcastEventSchema.safeParse(event);
    expect(parsed.success).toBe(true);
    expect(event).toMatchObject({
      type: 'ball',
      seq: 1,
      matchId: '00000000-0000-0000-0000-000000000001',
      innings: 1,
      over: 0,
      ball: 1,
      runs: 1,
      extras: {},
      wicket: false,
      timestamp: '2026-12-23T00:00:00.000Z',
    });

    expect(ballBroadcastEventSchema.safeParse({ ...event, seq: 0 }).success).toBe(false);
    expect(ballBroadcastEventSchema.safeParse({ ...event, type: 'other' }).success).toBe(false);
    expect(ballBroadcastEventSchema.safeParse({ ...event, timestamp: 'invalid' }).success).toBe(
      false,
    );
  });

  it('serializes extras and wickets accurately', () => {
    const wideBall = toBallBroadcastEvent(
      makeBall(2, {
        runsBat: 0,
        extras: 1,
        extraType: 'wide',
        totalRuns: 1,
        isLegal: false,
      }),
      { inningsNumber: 1, matchSlug: 'demo' },
    );
    expect(wideBall.extras).toEqual({ type: 'wide', runs: 1 });
    expect(wideBall.isLegal).toBe(false);

    const wicketBall = toBallBroadcastEvent(
      makeBall(3, {
        runsBat: 0,
        totalRuns: 0,
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Batter A',
      }),
      { inningsNumber: 2 },
    );
    expect(wicketBall.wicket).toBe(true);
    expect(wicketBall.wicketType).toBe('bowled');
    expect(wicketBall.innings).toBe(2);
  });

  it('validates /ws upgrade query parameters strictly', () => {
    expect(parseWsUpgradeQuery('/ws?matchId=demo')).toEqual({ matchId: 'demo', since: 0 });
    expect(parseWsUpgradeQuery('/ws?matchId=demo&since=120')).toEqual({
      matchId: 'demo',
      since: 120,
    });
    expect(parseWsUpgradeQuery('/ws?matchId=demo&since=0')).toEqual({ matchId: 'demo', since: 0 });

    expect(parseWsUpgradeQuery('/ws')).toBeNull();
    expect(parseWsUpgradeQuery('/ws?matchId=demo&since=-1')).toBeNull();
    expect(parseWsUpgradeQuery('/ws?matchId=demo&since=1.5')).toBeNull();
    expect(parseWsUpgradeQuery('/ws?matchId=demo&since=abc')).toBeNull();
    expect(parseWsUpgradeQuery('/ws?matchId=demo&since=99999999999999999999')).toBeNull();
    expect(parseWsUpgradeQuery('/ws?matchId=../evil')).toBeNull();
    expect(parseWsUpgradeQuery('/other?matchId=demo')).toBeNull();
  });

  it('checks origin allowlist and redis URL configuration safely', () => {
    expect(isOriginAllowed(undefined, ['http://localhost:3000'])).toBe(true);
    expect(isOriginAllowed('http://localhost:3000', ['http://localhost:3000'])).toBe(true);
    expect(isOriginAllowed('https://evil.example', ['http://localhost:3000'])).toBe(false);

    expect(isConfiguredRedisUrl(undefined)).toBe(false);
    expect(isConfiguredRedisUrl('PLACEHOLDER_LOCAL')).toBe(false);
    expect(isConfiguredRedisUrl('redis://:change_me@localhost:6379')).toBe(false);
    expect(isConfiguredRedisUrl('http://localhost:6379')).toBe(false);
    expect(isConfiguredRedisUrl('redis://127.0.0.1:6379')).toBe(true);
    expect(isConfiguredRedisUrl('rediss://default:secret@redis.example.com:6380')).toBe(true);
  });

  it('computes exponential backoff with bounded jitter', () => {
    const low = calculateBackoffDelayMs(0, { baseMs: 250, maxMs: 1000, random: () => 0 });
    const high = calculateBackoffDelayMs(0, { baseMs: 250, maxMs: 1000, random: () => 1 });
    const capped = calculateBackoffDelayMs(10, { baseMs: 250, maxMs: 1000, random: () => 0 });

    expect(low).toBe(250);
    expect(high).toBe(325);
    expect(capped).toBe(1000);
  });

  it('replays historical events ascending, drains buffered > highWater, and deduplicates', () => {
    const emitted: number[] = [];
    const buffer = new ClientReplayBuffer(2, 10, (event) => emitted.push(event.seq));

    // Events arriving during DB replay (4 overlaps historical, 5 & 6 are new).
    expect(buffer.handleIncomingLiveEvent(makeEvent(5))).toBe(true);
    expect(buffer.handleIncomingLiveEvent(makeEvent(4))).toBe(true);
    expect(buffer.handleIncomingLiveEvent(makeEvent(6))).toBe(true);

    // Historical query returned (2, 4] out of order.
    const ok = buffer.completeReplay(4, [makeEvent(4), makeEvent(3)]);
    expect(ok).toBe(true);
    expect(buffer.currentMode).toBe('live');

    // Duplicate in live mode must be ignored.
    expect(buffer.handleIncomingLiveEvent(makeEvent(6))).toBe(false);
    expect(buffer.handleIncomingLiveEvent(makeEvent(7))).toBe(true);

    expect(emitted).toEqual([3, 4, 5, 6, 7]);
  });

  it('guards against unbounded replay buffers', () => {
    const buffer = new ClientReplayBuffer(0, 2, () => undefined);
    expect(buffer.handleIncomingLiveEvent(makeEvent(1))).toBe(true);
    expect(buffer.handleIncomingLiveEvent(makeEvent(2))).toBe(true);
    expect(buffer.handleIncomingLiveEvent(makeEvent(3))).toBe(false);
    expect(buffer.currentMode).toBe('overflow');
    expect(buffer.completeReplay(0, [])).toBe(false);
  });

  it('computes latency percentiles accurately', () => {
    expect(computePercentile([], 50)).toBe(0);
    const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(computePercentile(values, 50)).toBe(50);
    expect(computePercentile(values, 95)).toBe(100);
    expect(computePercentile(values, 99)).toBe(100);
  });

  it('derives aggregate redisStatus accurately from publisher and subscriber states', () => {
    expect(deriveAggregateRedisStatus('ready', 'ready')).toBe('ready');
    expect(deriveAggregateRedisStatus('ready', 'connecting')).toBe('connecting');
    expect(deriveAggregateRedisStatus('connecting', 'ready')).toBe('connecting');
    expect(deriveAggregateRedisStatus('ready', 'reconnecting')).toBe('reconnecting');
    expect(deriveAggregateRedisStatus('reconnecting', 'ready')).toBe('reconnecting');
    expect(deriveAggregateRedisStatus('ready', 'error')).toBe('error');
    expect(deriveAggregateRedisStatus('error', 'ready')).toBe('error');
    expect(deriveAggregateRedisStatus('reconnecting', 'error')).toBe('error');
    expect(deriveAggregateRedisStatus('disabled', 'disabled')).toBe('disabled');
  });

  it('orders same-sequence prediction_result deterministically before leaderboard_update', async () => {
    const outbox = new InMemoryOutboxRepository();
    const matchId = '00000000-0000-0000-0000-000000000001';
    const ts = '2026-12-23T00:00:00.000Z';

    // Intentionally enqueue leaderboard_update BEFORE prediction_result with identical seq (1001).
    outbox.enqueue(matchId, 1001, 'leaderboard_update', {
      type: 'leaderboard_update',
      matchId,
      innings: 1,
      over: 1,
      entries: [],
      timestamp: ts,
    });
    outbox.enqueue(matchId, 1001, 'prediction_result', {
      type: 'prediction_result',
      matchId,
      innings: 1,
      over: 1,
      actualRuns: 8,
      winningBucket: '6-10',
      scoredCount: 2,
      timestamp: ts,
    });
    outbox.enqueue(matchId, 6, 'ball', makeEvent(6));

    const pending = await outbox.fetchPending(10);
    expect(pending.map((r) => `${r.eventType}:${r.seq}`)).toEqual([
      'ball:6',
      'prediction_result:1001',
      'leaderboard_update:1001',
    ]);

    // Verify comparator directly regardless of input order
    const reversed = [...pending].reverse().sort(compareOutboxRecords);
    expect(reversed.map((r) => r.eventType)).toEqual([
      'ball',
      'prediction_result',
      'leaderboard_update',
    ]);
  });

  it('retries failed outbox rows and marks failed after maxAttempts', async () => {
    const outbox = new InMemoryOutboxRepository();
    const metrics = new RealtimeMetrics();
    outbox.enqueue('m1', 1, 'ball', makeEvent(1));

    const failingBus: RealtimeEventBus = {
      kind: 'in-memory',
      status: 'error',
      publishBall: vi.fn().mockRejectedValue(new Error('Redis down')),
      subscribeMatch: vi.fn().mockResolvedValue(async () => undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const publisher = new OutboxPublisher(outbox, failingBus, { maxAttempts: 2, metrics });
    const first = await publisher.flush();
    expect(first).toEqual({ published: 0, retried: 1 });
    expect(outbox.rows[0]?.status).toBe('pending');
    expect(outbox.rows[0]?.attempts).toBe(1);

    // Advance nextAttemptAt so retry executes immediately.
    if (outbox.rows[0]) outbox.rows[0].nextAttemptAt = new Date(0);
    const second = await publisher.flush();
    expect(second).toEqual({ published: 0, retried: 1 });
    expect(outbox.rows[0]?.status).toBe('failed');
    expect(outbox.rows[0]?.attempts).toBe(2);
    expect(metrics.outboxPendingCount).toBe(0);
  });
});
