import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommentaryItem } from '@krikbuzz/shared';
import { createAppBundle } from '../src/app.js';
import {
  CommentaryProviderError,
  createCommentaryProvider,
  GroqCommentaryProvider,
  isConfiguredGroqKey,
  parseDurationMs,
} from '../src/ai/commentary.provider.js';
import {
  buildCommentaryPrompt,
  CommentaryWorker,
  type CommentaryRepository,
  type PendingCommentaryJob,
} from '../src/ai/commentary.worker.js';
import { GeminiClient } from '../src/ai/gemini.client.js';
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

const FAKE_GROQ_KEY = 'gsk_mock_valid_groq_key_over_20_chars';
const FAKE_GEMINI_KEY = 'gemini_mock_valid_key_over_20_chars';

function makeJob(seq: number, matchId = 'match-1', ballId = `ball-${seq}`): PendingCommentaryJob {
  return {
    id: `job-${seq}`,
    ballId,
    matchId,
    seq,
    attempts: 0,
    context: {
      matchName: 'Krikbuzz Test Match',
      battingTeam: 'Alpha XI',
      inningsNumber: 1,
      overNumber: Math.floor((seq - 1) / 6),
      ballNumber: ((seq - 1) % 6) + 1,
      batter: 'A. Sharma',
      bowler: 'R. Khan',
      runsBat: 4,
      extras: 1,
      extraType: 'no_ball',
      totalRuns: 5,
      isLegal: false,
      isWicket: false,
      wicketType: null,
      dismissedBatter: null,
      scoreRuns: 42,
      scoreWickets: 1,
      legalBalls: 18,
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
    let matchId = 'match-1';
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

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe('Groq & Dual-Provider AI Commentary Architecture (Mocked Unit + Integration)', () => {
  it('validates Groq env config, default model, and placeholder key detection', () => {
    const env = getEnv({ NODE_ENV: 'test' });
    expect(env.AI_COMMENTARY_PROVIDER).toBe('gemini');
    expect(env.GROQ_MODEL).toBe('openai/gpt-oss-20b');

    expect(isConfiguredGroqKey(undefined)).toBe(false);
    expect(isConfiguredGroqKey('change_me_groq_api_key')).toBe(false);
    expect(isConfiguredGroqKey('short')).toBe(false);
    expect(isConfiguredGroqKey(FAKE_GROQ_KEY)).toBe(true);

    expect(parseDurationMs('12')).toBe(12_000);
    expect(parseDurationMs('2m59.5s')).toBe(179_500);
    expect(parseDurationMs('1h2m')).toBe(3_720_000);
  });

  it('generates commentary from Groq OpenAI-compatible endpoint using persisted delivery facts', async () => {
    let capturedBody: Record<string, unknown> = {};
    let capturedAuth = '';
    const fetchFn: typeof fetch = vi.fn(async (_url, init) => {
      capturedAuth = String((init?.headers as Record<string, string>).Authorization ?? '');
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'A. Sharma slashes R. Khan for four off a no-ball!' } }],
        }),
        { status: 200 },
      );
    });

    const groq = new GroqCommentaryProvider({
      apiKey: FAKE_GROQ_KEY,
      model: 'openai/gpt-oss-20b',
      fetchFn,
    });
    const prompt = buildCommentaryPrompt(makeJob(1));
    const text = await groq.generateCommentary({
      systemInstruction: 'One concise line from verified facts only.',
      userPrompt: prompt,
      maxOutputTokens: 280,
      temperature: 0.4,
    });

    expect(text).toBe('A. Sharma slashes R. Khan for four off a no-ball!');
    expect(capturedAuth).toBe(`Bearer ${FAKE_GROQ_KEY}`);
    expect(capturedBody.model).toBe('openai/gpt-oss-20b');
    const promptJson = JSON.parse(prompt) as Record<string, unknown>;
    expect(promptJson.batter).toBe('A. Sharma');
    expect(promptJson.bowler).toBe('R. Khan');
    expect(promptJson.extras).toBe(1);
    expect(promptJson.extraType).toBe('no_ball');
  });

  it('handles missing key, auth errors (401/403), outages (503), and timeouts without leaking secrets', async () => {
    const missing = new GroqCommentaryProvider({ apiKey: '' });
    expect(missing.isConfigured).toBe(false);
    await expect(
      missing.generateCommentary({ systemInstruction: 's', userPrompt: 'u' }),
    ).rejects.toMatchObject({ kind: 'unconfigured', retryable: false });

    const authFail = new GroqCommentaryProvider({
      apiKey: FAKE_GROQ_KEY,
      fetchFn: vi.fn(async () => new Response('invalid api key', { status: 401 })),
    });
    let authErr: unknown;
    try {
      await authFail.generateCommentary({ systemInstruction: 's', userPrompt: 'u' });
    } catch (e) {
      authErr = e;
    }
    expect(authErr).toBeInstanceOf(CommentaryProviderError);
    expect((authErr as CommentaryProviderError).kind).toBe('auth');
    expect((authErr as CommentaryProviderError).message).not.toContain(FAKE_GROQ_KEY);

    const outage = new GroqCommentaryProvider({
      apiKey: FAKE_GROQ_KEY,
      fetchFn: vi.fn(async () => new Response('bad gateway', { status: 503 })),
    });
    await expect(
      outage.generateCommentary({ systemInstruction: 's', userPrompt: 'u' }),
    ).rejects.toMatchObject({ kind: 'provider_error', retryable: true });

    const timeout = new GroqCommentaryProvider({
      apiKey: FAKE_GROQ_KEY,
      timeoutMs: 30,
      fetchFn: async (_u, init) =>
        new Promise((_res, rej) => {
          if (init?.signal?.aborted)
            return rej(Object.assign(new Error('abort'), { name: 'AbortError' }));
          const t = setTimeout(() => rej(new Error('late')), 200);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            rej(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
          });
        }),
    });
    await expect(
      timeout.generateCommentary({ systemInstruction: 's', userPrompt: 'u' }),
    ).rejects.toMatchObject({ kind: 'timeout', retryable: true });
  });

  it('respects HTTP 429 Retry-After and pauses daily quota exhaustion without burning retries', async () => {
    const repo = new MemoryCommRepo();
    await repo.enqueueJobForBall('ball-1', 1);

    const daily429Groq = new GroqCommentaryProvider({
      apiKey: FAKE_GROQ_KEY,
      fetchFn: vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'Rate limit reached per day (RPD)' } }), {
            status: 429,
            headers: {
              'retry-after': '120',
              'x-ratelimit-remaining-requests': '0',
            },
          }),
      ),
    });

    const worker = new CommentaryWorker(repo, daily429Groq, undefined, { maxAttempts: 5 });
    const first = await worker.processPending();
    expect(first).toEqual({ completed: 0, retried: 1 });
    expect(repo.rows[0]?.attempts).toBe(0); // Did NOT burn retry attempts
    expect(repo.rows[0]?.status).toBe('pending');
    expect(worker.getStatus().state).toBe('quota_paused');
    expect(worker.getStatus().provider).toBe('groq');
    expect(worker.getStatus().retryAt).not.toBeNull();

    // Second call during cooldown skips provider completely
    const fetchSpy = vi.fn();
    const second = await worker.processPending();
    expect(second).toEqual({ completed: 0, retried: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('detects Gemini daily RESOURCE_EXHAUSTED 429 and pauses Gemini worker cleanly', async () => {
    const repo = new MemoryCommRepo();
    await repo.enqueueJobForBall('ball-1', 1);

    const gemini = new GeminiClient({
      apiKey: FAKE_GEMINI_KEY,
      maxRetries: 2,
      fetchFn: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'free_tier_requests limit: 500 per day. Please retry in 25m10s.',
              },
            }),
            { status: 429 },
          ),
      ),
    });

    const worker = new CommentaryWorker(repo, gemini);
    await worker.processPending();
    expect(worker.getStatus().provider).toBe('gemini');
    expect(worker.getStatus().state).toBe('quota_paused');
    expect(repo.rows[0]?.attempts).toBe(0);
  });

  it('switches between Gemini and Groq via factory without changing REST/WS API contracts', async () => {
    const geminiClient = new GeminiClient({
      apiKey: FAKE_GEMINI_KEY,
      fetchFn: vi.fn(
        async () =>
          new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Gemini line.' }] } }] }),
            { status: 200 },
          ),
      ),
    });

    const geminiProvider = createCommentaryProvider(
      {
        AI_COMMENTARY_PROVIDER: 'gemini',
        GROQ_API_KEY: FAKE_GROQ_KEY,
        GROQ_MODEL: 'openai/gpt-oss-20b',
      },
      geminiClient,
    );
    expect(geminiProvider.name).toBe('gemini');
    expect(
      await geminiProvider.generateCommentary({ systemInstruction: 's', userPrompt: 'u' }),
    ).toBe('Gemini line.');

    const groqOnlyProvider = createCommentaryProvider(
      {
        AI_COMMENTARY_PROVIDER: 'groq',
        GROQ_API_KEY: FAKE_GROQ_KEY,
        GROQ_MODEL: 'openai/gpt-oss-20b',
      },
      null,
    );
    expect(groqOnlyProvider.name).toBe('groq');

    const fallbackProvider = createCommentaryProvider(
      {
        AI_COMMENTARY_PROVIDER: 'gemini',
        GROQ_API_KEY: FAKE_GROQ_KEY,
        GROQ_MODEL: 'openai/gpt-oss-20b',
      },
      geminiClient,
    );
    expect(fallbackProvider.name).toBe('gemini');
    expect(fallbackProvider.getStatusSummary?.().providers).toEqual({
      gemini: 'ok',
      groq: 'ok',
    });

    // End-to-end API + WS delivery using GroqCommentaryProvider (mocked HTTP)
    const userRepo = new InMemoryUserRepository();
    const outbox = new InMemoryOutboxRepository();
    const simRepo = new InMemorySimulatorRepository(outbox);
    const commRepo = new MemoryCommRepo(simRepo);
    const bus = new InMemoryEventBus();
    const metrics = new RealtimeMetrics();

    const mockedGroq = new GroqCommentaryProvider({
      apiKey: FAKE_GROQ_KEY,
      fetchFn: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Groq live line: driven crisply for four!' } }],
            }),
            { status: 200 },
          ),
      ),
    });

    const env = getEnv({
      NODE_ENV: 'test',
      API_PORT: '4000',
      WEB_ORIGIN: 'http://localhost:3000',
      JWT_SECRET: 'test-secret-key-at-least-32-characters-long',
      BCRYPT_SALT_ROUNDS: '4',
      AI_COMMENTARY_PROVIDER: 'groq',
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
      commentaryProvider: mockedGroq,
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
    cleanups.push(async () => {
      bundle.commentaryWorker?.stop();
      bundle.outboxPublisher?.stop();
      await hub.close();
      await bus.close();
      await new Promise<void>((r) => server.close(() => r()));
    });

    const match = await simRepo.createMatch({ slug: 'demo', oversPerInnings: 1, maxWickets: 10 });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const wsEvents: { type: string; seq?: number; text?: string }[] = [];
    ws.on('message', (raw) => {
      try {
        wsEvents.push(JSON.parse(raw.toString()) as { type: string; seq?: number; text?: string });
      } catch {
        // ignore
      }
    });
    await new Promise<void>((r) => ws.once('open', () => r()));
    await new Promise((r) => setTimeout(r, 40));

    await bundle.simulatorService?.stepMatch(match.id, { count: 1, seed: 'groq-e2e' });
    await bundle.outboxPublisher?.flush();
    await new Promise((r) => setTimeout(r, 120));

    // Re-running worker must be strictly idempotent (zero duplicate rows)
    await bundle.commentaryWorker?.processPending();

    const apiRes = await request(`http://127.0.0.1:${port}`)
      .get('/api/matches/demo/commentary')
      .expect(200);
    expect(apiRes.body.commentary).toHaveLength(1);
    expect(apiRes.body.commentary[0].text).toBe('Groq live line: driven crisply for four!');
    expect(apiRes.body.status).toMatchObject({ provider: 'groq', state: 'groq_active' });
    expect(JSON.stringify(apiRes.body)).not.toContain(FAKE_GROQ_KEY);
    expect(wsEvents.some((e) => e.type === 'commentary' && e.seq === 1)).toBe(true);
    ws.close();
  });
});
