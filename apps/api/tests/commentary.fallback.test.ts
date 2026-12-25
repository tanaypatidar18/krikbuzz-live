import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import type { CommentaryItem } from '@krikbuzz/shared';
import { createAppBundle } from '../src/app.js';
import {
  CommentaryProviderError,
  FallbackCommentaryProvider,
  type CommentaryProvider,
} from '../src/ai/commentary.provider.js';
import {
  CommentaryWorker,
  type CommentaryRepository,
  type PendingCommentaryJob,
} from '../src/ai/commentary.worker.js';
import { getEnv } from '../src/config/env.js';
import { InMemoryEventBus } from '../src/realtime/realtime.bus.js';
import { RealtimeMetrics } from '../src/realtime/realtime.metrics.js';
import { WebSocketHub } from '../src/websocket/ws.hub.js';
import {
  InMemoryOutboxRepository,
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';
import { InMemoryUserRepository } from './helpers/in-memory-user-repo.js';

function makeJob(seq: number, matchId = 'demo', ballId = `ball-${seq}`): PendingCommentaryJob {
  return {
    id: `job-${seq}`,
    ballId,
    matchId,
    seq,
    attempts: 0,
    context: {
      matchName: 'Demo Match',
      battingTeam: 'Alpha XI',
      inningsNumber: 1,
      overNumber: 0,
      ballNumber: seq,
      batter: 'A. Sharma',
      bowler: 'R. Khan',
      runsBat: 4,
      extras: 0,
      extraType: 'none',
      totalRuns: 4,
      isLegal: true,
      isWicket: false,
      wicketType: null,
      dismissedBatter: null,
      scoreRuns: seq * 4,
      scoreWickets: 0,
      legalBalls: seq,
    },
  };
}

class MemoryCommRepo implements CommentaryRepository {
  public readonly rows: {
    id: string;
    ballId: string;
    matchId: string;
    seq: number;
    text: string;
    status: 'pending' | 'ready' | 'failed';
    attempts: number;
    nextAttemptAt: Date;
    lastError: string | null;
    createdAt: Date;
  }[] = [];

  constructor(private readonly simRepo?: InMemorySimulatorRepository) {}

  async enqueueJobForBall(ballId: string, seq: number): Promise<void> {
    if (this.rows.some((r) => r.ballId === ballId)) return;
    let matchId = 'demo';
    if (this.simRepo) {
      const matches = await this.simRepo.listMatches();
      for (const m of matches) {
        const balls = await this.simRepo.getBalls(m.id, 0);
        if (balls.some((b) => b.id === ballId)) {
          matchId = m.id;
          break;
        }
      }
    }
    this.rows.push({
      id: randomUUID(),
      ballId,
      matchId,
      seq,
      text: '',
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date(0),
      lastError: null,
      createdAt: new Date(),
    });
  }

  async fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]> {
    const now = Date.now();
    return this.rows
      .filter((r) => r.status === 'pending' && r.nextAttemptAt.getTime() <= now)
      .sort((a, b) => a.seq - b.seq)
      .slice(0, limit)
      .map((r) => ({ ...makeJob(r.seq, r.matchId, r.ballId), id: r.id, attempts: r.attempts }));
  }

  async markReady(id: string, text: string): Promise<CommentaryItem | null> {
    const row = this.rows.find((r) => r.id === id && r.status === 'pending');
    if (!row) return null;
    row.status = 'ready';
    row.text = text;
    row.lastError = null;
    return {
      id: row.id,
      ballId: row.ballId,
      seq: row.seq,
      text: row.text,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void> {
    const row = this.rows.find((r) => r.id === id && r.status === 'pending');
    if (row) {
      row.attempts = attempts;
      row.nextAttemptAt = nextAttemptAt;
      row.lastError = errorMessage;
    }
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id && r.status === 'pending');
    if (row) {
      row.status = 'failed';
      row.attempts = attempts;
      row.lastError = errorMessage;
    }
  }

  async listReadyCommentary(matchId: string, limit = 50): Promise<CommentaryItem[]> {
    return this.rows
      .filter((r) => r.matchId === matchId && r.status === 'ready')
      .sort((a, b) => a.seq - b.seq)
      .slice(-limit)
      .map((r) => ({
        id: r.id,
        ballId: r.ballId,
        seq: r.seq,
        text: r.text,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      }));
  }
}

function makeMockProvider(
  name: 'gemini' | 'groq',
  impl: () => Promise<string>,
  isConfigured = true,
): CommentaryProvider & { callCount: number } {
  const obj = {
    name,
    model: name === 'gemini' ? 'gemini-3.5-flash-lite' : 'openai/gpt-oss-20b',
    isConfigured,
    callCount: 0,
    async generateCommentary() {
      obj.callCount += 1;
      return impl();
    },
  };
  return obj;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('Automatic AI Commentary Provider Fallback & Recovery System', () => {
  it('1. Gemini success: Groq is NOT called and state is gemini_active', async () => {
    const gemini = makeMockProvider('gemini', async () => 'Gemini commentary line.');
    const groq = makeMockProvider('groq', async () => 'Groq fallback line.');
    const fallback = new FallbackCommentaryProvider(gemini, groq);

    const text = await fallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' });
    expect(text).toBe('Gemini commentary line.');
    expect(gemini.callCount).toBe(1);
    expect(groq.callCount).toBe(0);
    expect(fallback.getStatusSummary()).toMatchObject({
      provider: 'gemini',
      state: 'gemini_active',
      providers: { gemini: 'ok', groq: 'ok' },
    });
  });

  it('2. Gemini 429: Groq is automatically called on the very first failure', async () => {
    let now = 1_000_000;
    const gemini = makeMockProvider('gemini', async () => {
      throw new CommentaryProviderError({
        message: 'HTTP 429',
        kind: 'quota_exhausted',
        retryable: true,
        retryAfterMs: 60_000,
        statusCode: 429,
      });
    });
    const groq = makeMockProvider('groq', async () => 'Groq backup line.');
    const fallback = new FallbackCommentaryProvider(gemini, groq, { nowFn: () => now });

    const first = await fallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' });
    expect(first).toBe('Groq backup line.');
    expect(gemini.callCount).toBe(1);
    expect(groq.callCount).toBe(1);
    expect(fallback.getStatusSummary()).toMatchObject({
      provider: 'groq',
      state: 'groq_backup_active',
      providers: { gemini: 'quota_exhausted', groq: 'ok' },
    });

    // While Gemini is in cooldown, call Groq directly without hitting Gemini again.
    now += 5_000;
    const second = await fallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' });
    expect(second).toBe('Groq backup line.');
    expect(gemini.callCount).toBe(1);
    expect(groq.callCount).toBe(2);
  });

  it('3 & 8 & 9 & 10. Gemini exhausted + Groq success delivers over WS, preserves history, deduplicates, and scoreboard continues when both fail', async () => {
    const geminiQuota = true;
    let groqQuota = false;

    const gemini = makeMockProvider('gemini', async () => {
      if (geminiQuota) {
        throw new CommentaryProviderError({
          message: 'Gemini quota exceeded',
          kind: 'quota_exhausted',
          retryable: true,
          retryAfterMs: 120_000,
        });
      }
      return 'Gemini recovered line!';
    });
    const groq = makeMockProvider('groq', async () => {
      if (groqQuota) {
        throw new CommentaryProviderError({
          message: 'Groq quota exceeded',
          kind: 'quota_exhausted',
          retryable: true,
          retryAfterMs: 120_000,
        });
      }
      return 'Groq backup: Cracking cover drive for four!';
    });

    const fallback = new FallbackCommentaryProvider(gemini, groq);
    const userRepo = new InMemoryUserRepository();
    const outbox = new InMemoryOutboxRepository();
    const simRepo = new InMemorySimulatorRepository(outbox);
    const commRepo = new MemoryCommRepo(simRepo);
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
      simulatorLock: new InMemorySimulatorLock(),
      commentaryRepository: commRepo,
      summaryRepository: {
        findByMatch: async () => [],
        findOne: async () => null,
        saveIfAbsent: async () => {
          throw new Error('unused');
        },
        upsert: async () => {
          throw new Error('unused');
        },
      },
      commentaryProvider: fallback,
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
    cleanups.push(async () => {
      bundle.commentaryWorker?.stop();
      bundle.outboxPublisher?.stop();
      await hub.close();
      await bus.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    const match = await simRepo.createMatch({ slug: 'demo', oversPerInnings: 2, maxWickets: 10 });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const wsEvents: { type: string; state?: string; seq?: number; text?: string }[] = [];
    ws.on('message', (raw) => {
      try {
        wsEvents.push(JSON.parse(raw.toString()) as { type: string; state?: string; seq?: number; text?: string });
      } catch {
        // ignore
      }
    });
    await new Promise<void>((r) => ws.once('open', () => r()));
    await new Promise((r) => setTimeout(r, 40));

    // Delivery 1: Gemini fails 429 -> Groq backup generates and broadcasts over WS
    await bundle.simulatorService?.stepMatch(match.id, { count: 1, seed: 'fb-1' });
    await bundle.outboxPublisher?.flush();
    await new Promise((r) => setTimeout(r, 120));
    // Re-running worker must NOT create duplicate commentary
    await bundle.commentaryWorker?.processPending();

    const afterBackup = await request(baseUrl).get('/api/matches/demo/commentary').expect(200);
    expect(afterBackup.body.commentary).toHaveLength(1);
    expect(afterBackup.body.commentary[0].text).toBe('Groq backup: Cracking cover drive for four!');
    expect(afterBackup.body.status.state).toBe('groq_backup_active');
    expect(wsEvents.some((e) => e.type === 'commentary' && e.seq === 1)).toBe(true);
    expect(
      wsEvents.some((e) => e.type === 'commentary_status' && e.state === 'groq_backup_active'),
    ).toBe(true);

    // Delivery 2: Groq also hits quota -> limit_reached, history preserved, scoreboard STILL advances
    groqQuota = true;
    await bundle.simulatorService?.stepMatch(match.id, { count: 1, seed: 'fb-2' });
    await bundle.outboxPublisher?.flush();
    await new Promise((r) => setTimeout(r, 120));

    const afterExhausted = await request(baseUrl).get('/api/matches/demo/commentary').expect(200);
    expect(afterExhausted.body.commentary).toHaveLength(1); // Existing history preserved!
    expect(afterExhausted.body.status.state).toBe('limit_reached');
    expect(afterExhausted.body.status.providers).toEqual({
      gemini: 'quota_exhausted',
      groq: 'quota_exhausted',
    });

    const board = await request(baseUrl).get('/api/matches/demo').expect(200);
    expect(board.body.match.lastSeq).toBe(2); // Live ball feed & scoreboard continued!
    expect(wsEvents.some((e) => e.type === 'ball' && e.seq === 2)).toBe(true);

    ws.close();
  });

  it('4 & 5. Both return 429 -> stops API calls during cooldown, then Gemini recovers as primary', async () => {
    let now = 5_000_000;
    let geminiUp = false;
    let groqUp = false;

    const gemini = makeMockProvider('gemini', async () => {
      if (!geminiUp) {
        throw new CommentaryProviderError({
          message: 'Gemini 429',
          kind: 'quota_exhausted',
          retryable: true,
          retryAfterMs: 30_000,
        });
      }
      return 'Gemini is back!';
    });
    const groq = makeMockProvider('groq', async () => {
      if (!groqUp) {
        throw new CommentaryProviderError({
          message: 'Groq 429',
          kind: 'quota_exhausted',
          retryable: true,
          retryAfterMs: 30_000,
        });
      }
      return 'Groq is back!';
    });

    const fallback = new FallbackCommentaryProvider(gemini, groq, { nowFn: () => now });
    await expect(
      fallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' }),
    ).rejects.toMatchObject({ kind: 'quota_exhausted' });
    expect(fallback.getStatusSummary().state).toBe('limit_reached');
    expect(fallback.getStatusSummary().providers).toEqual({
      gemini: 'quota_exhausted',
      groq: 'quota_exhausted',
    });

    // Repeated call during cooldown must NOT call either provider
    await expect(
      fallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' }),
    ).rejects.toMatchObject({ kind: 'quota_exhausted' });
    expect(gemini.callCount).toBe(1);
    expect(groq.callCount).toBe(1);

    // Advance past cooldown; both recover -> Gemini becomes PRIMARY again!
    now += 31_000;
    geminiUp = true;
    groqUp = true;
    const recovered = await fallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' });
    expect(recovered).toBe('Gemini is back!');
    expect(fallback.getStatusSummary()).toMatchObject({
      provider: 'gemini',
      state: 'gemini_active',
      providers: { gemini: 'ok', groq: 'recovering' },
    });
  });

  it('6. Temporary network error on Gemini falls back to Groq with cooldown', async () => {
    const gemini = makeMockProvider('gemini', async () => {
      throw new CommentaryProviderError({
        message: 'Network timeout',
        kind: 'timeout',
        retryable: true,
      });
    });
    const groq = makeMockProvider('groq', async () => 'Groq covered the timeout.');
    const fallback = new FallbackCommentaryProvider(gemini, groq);

    const text = await fallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' });
    expect(text).toBe('Groq covered the timeout.');
    expect(fallback.getStatusSummary()).toMatchObject({
      provider: 'groq',
      state: 'groq_backup_active',
      providers: { gemini: 'error', groq: 'ok' },
    });
  });

  it('7. Invalid API key (auth error) is classified cleanly without infinite retries or switching on invalid_response', async () => {
    const geminiAuth = makeMockProvider('gemini', async () => {
      throw new CommentaryProviderError({
        message: 'Gemini authentication failed (HTTP 401).',
        kind: 'auth',
        retryable: false,
        statusCode: 401,
      });
    });
    const groqAuth = makeMockProvider('groq', async () => {
      throw new CommentaryProviderError({
        message: 'Groq authentication failed (HTTP 401).',
        kind: 'auth',
        retryable: false,
        statusCode: 401,
      });
    });
    const authFallback = new FallbackCommentaryProvider(geminiAuth, groqAuth);
    const repo = new MemoryCommRepo();
    await repo.enqueueJobForBall('ball-auth', 1);
    const worker = new CommentaryWorker(repo, authFallback);

    await worker.processPending();
    await worker.processPending(); // Must be paused in cooldown — no retry storm!
    expect(geminiAuth.callCount).toBe(1);
    expect(groqAuth.callCount).toBe(1);
    expect(worker.getStatus().state).toBe('error');

    // Invalid request / programming error must NOT fail over to backup.
    const badGemini = makeMockProvider('gemini', async () => {
      throw new CommentaryProviderError({
        message: 'Bad request',
        kind: 'invalid_response',
        retryable: false,
        statusCode: 400,
      });
    });
    const groqUnused = makeMockProvider('groq', async () => 'Should never be called.');
    const strictFallback = new FallbackCommentaryProvider(badGemini, groqUnused);
    await expect(
      strictFallback.generateCommentary({ systemInstruction: 's', userPrompt: 'u' }),
    ).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(groqUnused.callCount).toBe(0);
  });
});
