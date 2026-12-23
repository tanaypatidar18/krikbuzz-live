import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  LeaderboardEntry,
  LeaderboardUpdateEvent,
  PredictionBucket,
  PredictionRecordResponse,
  PredictionResultEvent,
  PredictionStatus,
} from '@krikbuzz/shared';
import { createAppBundle } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import { AppError } from '../src/middleware/error-handler.js';
import type {
  OverPredictionResultSummary,
  OverScoringOutcome,
  PredictionsRepository,
  SubmitPredictionInput,
  SubmitPredictionResult,
} from '../src/predictions/predictions.repository.js';
import {
  computeOverSummary,
  rankLeaderboardEntries,
  scorePredictionBucket,
} from '../src/predictions/predictions.scoring.js';
import { InMemoryEventBus } from '../src/realtime/realtime.bus.js';
import { RealtimeMetrics } from '../src/realtime/realtime.metrics.js';
import { WebSocketHub } from '../src/websocket/ws.hub.js';
import {
  InMemoryOutboxRepository,
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';
import { InMemoryUserRepository } from './helpers/in-memory-user-repo.js';

interface StoredPred {
  id: string;
  userId: string;
  matchId: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  actualRuns: number | null;
  pointsAwarded: number | null;
  createdAt: Date;
  scoredAt: Date | null;
}

class InMemoryPredictionsRepository implements PredictionsRepository {
  public readonly rows: StoredPred[] = [];

  constructor(
    private readonly simRepo: InMemorySimulatorRepository,
    private readonly userRepo: InMemoryUserRepository,
    private readonly outbox: InMemoryOutboxRepository,
  ) {}

  private toDto(r: StoredPred): PredictionRecordResponse {
    return {
      id: r.id,
      matchId: r.matchId,
      innings: r.innings,
      over: r.over,
      bucket: r.bucket,
      status: r.status,
      actualRuns: r.actualRuns,
      pointsAwarded: r.pointsAwarded,
      createdAt: r.createdAt.toISOString(),
      scoredAt: r.scoredAt ? r.scoredAt.toISOString() : null,
    };
  }

  async submitPredictionAtomic(input: SubmitPredictionInput): Promise<SubmitPredictionResult> {
    const match = await this.simRepo.findMatchByIdOrSlug(input.matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${input.matchIdOrSlug}' was not found.`);
    }
    if (match.status === 'completed' || match.status === 'abandoned') {
      throw new AppError(409, 'MATCH_COMPLETED', 'Match has ended.');
    }
    if (input.over < 1 || input.over > match.oversPerInnings) {
      throw new AppError(422, 'INVALID_OVER', 'Invalid target over.');
    }

    const inningsList = await this.simRepo.getInnings(match.id);
    const inningsRow = inningsList.find((i) => i.inningsNumber === input.innings);
    if (!inningsRow) {
      throw new AppError(422, 'INVALID_INNINGS', 'Invalid innings.');
    }
    if (inningsRow.status === 'completed') {
      throw new AppError(409, 'INNINGS_COMPLETED', 'Innings already completed.');
    }

    const balls = await this.simRepo.getBalls(match.id, 0);
    const inningsBalls = balls.filter((b) => b.inningsId === inningsRow.id);
    if (computeOverSummary(inningsBalls, input.over).hasStarted) {
      throw new AppError(409, 'OVER_LOCKED', 'Over has already started.');
    }

    const dup = this.rows.find(
      (r) =>
        r.userId === input.userId &&
        r.matchId === match.id &&
        r.innings === input.innings &&
        r.over === input.over,
    );
    if (dup) {
      throw new AppError(409, 'DUPLICATE_PREDICTION', 'Duplicate prediction.');
    }

    const row: StoredPred = {
      id: randomUUID(),
      userId: input.userId,
      matchId: match.id,
      innings: input.innings,
      over: input.over,
      bucket: input.bucket,
      status: 'pending',
      actualRuns: null,
      pointsAwarded: null,
      createdAt: new Date(),
      scoredAt: null,
    };
    this.rows.push(row);

    const totalPredictions = this.rows.filter(
      (r) => r.matchId === match.id && r.innings === input.innings && r.over === input.over,
    ).length;

    return {
      matchId: match.id,
      prediction: this.toDto(row),
      totalPredictions,
    };
  }

  async scoreCompletedOverAtomic(params: {
    readonly matchId: string;
    readonly innings: number;
    readonly over: number;
  }): Promise<OverScoringOutcome | null> {
    const inningsList = await this.simRepo.getInnings(params.matchId);
    const inningsRow = inningsList.find((i) => i.inningsNumber === params.innings);
    if (!inningsRow) return null;

    const balls = await this.simRepo.getBalls(params.matchId, 0);
    const summary = computeOverSummary(
      balls.filter((b) => b.inningsId === inningsRow.id),
      params.over,
    );
    if (!summary.isComplete) return null;

    const pending = this.rows.filter(
      (r) =>
        r.matchId === params.matchId &&
        r.innings === params.innings &&
        r.over === params.over &&
        r.status === 'pending',
    );
    if (pending.length === 0) return null;

    const now = new Date();
    let winningBucket: PredictionBucket = '0-5';
    for (const row of pending) {
      const scored = scorePredictionBucket(row.bucket, summary.totalRuns);
      winningBucket = scored.winningBucket;
      row.status = scored.status;
      row.actualRuns = summary.totalRuns;
      row.pointsAwarded = scored.points;
      row.scoredAt = now;
    }

    const entries = await this.getLeaderboard(params.matchId);
    const resultEvent: PredictionResultEvent = {
      type: 'prediction_result',
      matchId: params.matchId,
      innings: params.innings,
      over: params.over,
      actualRuns: summary.totalRuns,
      winningBucket,
      scoredCount: pending.length,
      timestamp: now.toISOString(),
    };
    const leaderboardEvent: LeaderboardUpdateEvent = {
      type: 'leaderboard_update',
      matchId: params.matchId,
      innings: params.innings,
      over: params.over,
      entries,
      timestamp: now.toISOString(),
    };

    const outboxSeq = params.innings * 1000 + params.over;
    this.outbox.enqueue(params.matchId, outboxSeq, 'prediction_result', resultEvent);
    this.outbox.enqueue(params.matchId, outboxSeq, 'leaderboard_update', leaderboardEvent);

    return {
      matchId: params.matchId,
      innings: params.innings,
      over: params.over,
      actualRuns: summary.totalRuns,
      winningBucket,
      scoredCount: pending.length,
      resultEvent,
      leaderboardEvent,
    };
  }

  async getUserPredictions(matchId: string, userId: string): Promise<PredictionRecordResponse[]> {
    return this.rows
      .filter((r) => r.matchId === matchId && r.userId === userId)
      .map((r) => this.toDto(r));
  }

  async getMatchPredictionResults(matchId: string): Promise<OverPredictionResultSummary[]> {
    const scored = this.rows.filter((r) => r.matchId === matchId && r.status !== 'pending');
    const grouped = new Map<string, OverPredictionResultSummary>();
    for (const r of scored) {
      const key = `${r.innings}:${r.over}`;
      const actualRuns = r.actualRuns ?? 0;
      const winningBucket = scorePredictionBucket('0-5', actualRuns).winningBucket;
      const cur = grouped.get(key) ?? {
        innings: r.innings,
        over: r.over,
        actualRuns,
        winningBucket,
        totalPredictions: 0,
        exactCount: 0,
        adjacentCount: 0,
        missedCount: 0,
      };
      grouped.set(key, {
        ...cur,
        totalPredictions: cur.totalPredictions + 1,
        exactCount: cur.exactCount + (r.status === 'exact' ? 1 : 0),
        adjacentCount: cur.adjacentCount + (r.status === 'adjacent' ? 1 : 0),
        missedCount: cur.missedCount + (r.status === 'missed' ? 1 : 0),
      });
    }
    return Array.from(grouped.values());
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const scored = this.rows.filter((r) => r.matchId === matchId && r.status !== 'pending');
    const map = new Map<
      string,
      {
        userId: string;
        displayName: string;
        totalPoints: number;
        correctPredictions: number;
        totalScored: number;
        lastScoreAt: Date | null;
      }
    >();
    for (const r of scored) {
      const user = await this.userRepo.findById(r.userId);
      const cur = map.get(r.userId) ?? {
        userId: r.userId,
        displayName: user?.name ?? 'Fan',
        totalPoints: 0,
        correctPredictions: 0,
        totalScored: 0,
        lastScoreAt: null,
      };
      cur.totalPoints += r.pointsAwarded ?? 0;
      cur.totalScored += 1;
      if (r.status === 'exact') cur.correctPredictions += 1;
      if (r.scoredAt && (!cur.lastScoreAt || r.scoredAt > cur.lastScoreAt)) {
        cur.lastScoreAt = r.scoredAt;
      }
      map.set(r.userId, cur);
    }
    return rankLeaderboardEntries(Array.from(map.values()));
  }

  async findPendingOversForMatch(
    matchId: string,
  ): Promise<{ readonly innings: number; readonly over: number }[]> {
    const seen = new Set<string>();
    const out: { readonly innings: number; readonly over: number }[] = [];
    for (const r of this.rows) {
      if (r.matchId !== matchId || r.status !== 'pending') continue;
      const key = `${r.innings}:${r.over}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ innings: r.innings, over: r.over });
    }
    return out;
  }
}

const cleanup: (() => Promise<void>)[] = [];

async function setupEnv() {
  const userRepo = new InMemoryUserRepository();
  const outbox = new InMemoryOutboxRepository();
  const simRepo = new InMemorySimulatorRepository(outbox);
  const simLock = new InMemorySimulatorLock();
  const predRepo = new InMemoryPredictionsRepository(simRepo, userRepo, outbox);
  const bus = new InMemoryEventBus();
  const metrics = new RealtimeMetrics();

  const env = getEnv({
    NODE_ENV: 'test',
    API_PORT: '4000',
    WEB_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'test-secret-key-at-least-32-characters-long',
    BCRYPT_SALT_ROUNDS: '4',
  });

  const bundle = createAppBundle(env, {
    userRepository: userRepo,
    simulatorRepository: simRepo,
    simulatorLock: simLock,
    predictionsRepository: predRepo,
    outboxRepository: outbox,
    eventBus: bus,
    realtimeMetrics: metrics,
    outboxPollIntervalMs: 60_000,
  });

  const server: Server = createServer(bundle.app);
  const hub = new WebSocketHub({
    server,
    simulatorRepository: simRepo,
    bus,
    metrics,
    allowedOrigins: ['http://localhost:3000'],
    heartbeatIntervalMs: 60_000,
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  cleanup.push(async () => {
    bundle.simulatorScheduler?.stopAll();
    bundle.outboxPublisher?.stop();
    await hub.close();
    await bus.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const match = await bundle.simulatorService?.ensureDemoMatch();
  if (!match) throw new Error('Demo match missing');

  const signupFan = async (name: string, email: string) => {
    const res = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ name, email, password: 'SecurePassword123!' })
      .expect(201);
    return { token: res.body.token as string, userId: res.body.user.id as string };
  };

  return { baseUrl, wsUrl, bundle, simRepo, predRepo, outbox, match, signupFan };
}

afterEach(async () => {
  while (cleanup.length > 0) {
    const fn = cleanup.pop();
    if (fn) await fn();
  }
});

describe('Phase 6 — Predictions & Leaderboard API, Locking, Scoring & WebSocket', () => {
  it('enforces auth (401), strict validation (422), duplicate prevention (409), and concurrent duplicate safety', async () => {
    const ctx = await setupEnv();

    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(401);

    const fan = await ctx.signupFan('Alice Fan', 'alice@example.com');

    // Invalid bucket / injected field -> 422
    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '99+' })
      .expect(422);

    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10', pointsAwarded: 100 })
      .expect(422);

    // Concurrent duplicate submission -> strictly one 201, one 409
    const [r1, r2] = await Promise.all([
      request(ctx.baseUrl)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' }),
      request(ctx.baseUrl)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 1, bucket: '11+' }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const mine = await request(ctx.baseUrl)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${fan.token}`)
      .expect(200);
    expect(mine.body.predictions).toHaveLength(1);
    expect(mine.body.stats.pendingCount).toBe(1);
  });

  it('locks predictions immediately after the first ball of the target over commits', async () => {
    const ctx = await setupEnv();
    const fan = await ctx.signupFan('Bob Fan', 'bob@example.com');

    // Before ball 1, Over 1 is open
    const before = await request(ctx.baseUrl)
      .get('/api/matches/demo/predictions/results')
      .expect(200);
    expect(before.body.targetOver).toBe(1);
    expect(before.body.targetOverLocked).toBe(false);

    // Commit first delivery of Over 1
    await ctx.bundle.simulatorService?.stepMatch(ctx.match.id, { count: 1, seed: 'lock-test' });

    // Over 1 is now LOCKED -> 409
    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
      .expect(409);

    // Over 2 has not started yet -> open!
    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' })
      .expect(201);
  });

  it('scores completed overs automatically & idempotently, updates leaderboard privately, and broadcasts WS events', async () => {
    const ctx = await setupEnv();
    const fanA = await ctx.signupFan('Priya Sharma', 'priya@example.com');
    const fanB = await ctx.signupFan('Rohan Verma', 'rohan@example.com');
    const fanC = await ctx.signupFan('Meera Patel', 'meera@example.com');

    const ws = new WebSocket(`${ctx.wsUrl}?matchId=demo&since=0`);
    const wsEvents: { type: string }[] = [];
    ws.on('message', (raw) => {
      try {
        wsEvents.push(JSON.parse(raw.toString()) as { type: string });
      } catch {
        // ignore non-json
      }
    });
    await new Promise<void>((r) => ws.once('open', () => r()));

    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' })
      .expect(201);
    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(201);
    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanC.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' })
      .expect(201);

    // Step until Over 1 has 6 legal balls (handles wides/no-balls automatically!)
    let legalBalls = 0;
    let safety = 0;
    while (legalBalls < 6 && safety < 20) {
      safety += 1;
      const step = await ctx.bundle.simulatorService?.stepMatch(ctx.match.id, {
        count: 1,
        seed: 'score-over-1',
      });
      legalBalls = step?.match.currentScore?.legalBalls ?? 0;
    }
    expect(legalBalls).toBe(6);

    // Run concurrent scoring calls to prove idempotency (exactly-once scoring)
    await Promise.all([
      ctx.bundle.predictionsService?.scorePendingCompletedOvers(ctx.match.id),
      ctx.bundle.predictionsService?.scorePendingCompletedOvers(ctx.match.id),
    ]);
    await ctx.bundle.outboxPublisher?.flush();
    await new Promise((r) => setTimeout(r, 100));

    const boardRes = await request(ctx.baseUrl).get('/api/matches/demo/leaderboard').expect(200);
    expect(boardRes.body.entries).toHaveLength(3);

    // Ensure privacy: zero email/passwordHash leaked
    const serialized = JSON.stringify(boardRes.body);
    expect(serialized).not.toContain('priya@example.com');
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain('email');

    // Verify sum of awarded points matches 1 exact (10) + adjacent (3) + missed (0)
    const points = (boardRes.body.entries as LeaderboardEntry[]).map((e) => e.totalPoints);
    expect(points[0]).toBe(10);
    expect(points.every((p) => [10, 3, 0].includes(p))).toBe(true);

    // Verify real-time WS broadcast contained ball, prediction_update, prediction_result, and leaderboard_update
    const types = new Set(wsEvents.map((e) => e.type));
    expect(types.has('ball')).toBe(true);
    expect(types.has('prediction_update')).toBe(true);
    expect(types.has('prediction_result')).toBe(true);
    expect(types.has('leaderboard_update')).toBe(true);

    ws.close();
  });

  it('rejects predictions on completed matches (409)', async () => {
    const ctx = await setupEnv();
    const fan = await ctx.signupFan('Karan Fan', 'karan@example.com');
    await ctx.simRepo.updateMatchStatus(ctx.match.id, 'completed');

    await request(ctx.baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(409);
  });
});
