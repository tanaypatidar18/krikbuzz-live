import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Redis } from 'ioredis';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommentaryItem, CommentarySource } from '@krikbuzz/shared';
import { createAppBundle } from '../src/app.js';
import {
  CommentaryProviderError,
  createCommentaryProvider,
  type CommentaryProvider,
  type CommentaryProviderName,
} from '../src/ai/commentary.provider.js';
import {
  CommentaryWorker,
  type ClaimCommentaryOptions,
  type CommentaryAttribution,
  type CommentaryRepository,
  type PendingCommentaryJob,
} from '../src/ai/commentary.worker.js';
import { GeminiClient } from '../src/ai/gemini.client.js';
import { getEnv } from '../src/config/env.js';
import { InMemoryEventBus } from '../src/realtime/realtime.bus.js';
import { RealtimeMetrics } from '../src/realtime/realtime.metrics.js';
import {
  InMemoryMatchViewerPresence,
  RedisMatchViewerPresence,
} from '../src/realtime/viewer-presence.js';
import { WebSocketHub } from '../src/websocket/ws.hub.js';
import {
  InMemoryOutboxRepository,
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';
import { InMemoryUserRepository } from './helpers/in-memory-user-repo.js';

interface LeaseRow {
  id: string;
  ballId: string;
  matchId: string;
  seq: number;
  text: string;
  status: 'pending' | 'ready' | 'failed';
  source: CommentarySource;
  provider: CommentaryProviderName | null;
  model: string | null;
  attempts: number;
  nextAttemptAt: Date;
  lockedUntil: Date | null;
  workerId: string | null;
  lastError: string | null;
  createdAt: Date;
}

class LeasableMemoryCommentaryRepo implements CommentaryRepository {
  public readonly rows: LeaseRow[] = [];

  constructor(private readonly defaultMatchId = 'demo') {}

  async enqueueJobForBall(ballId: string, seq: number): Promise<void> {
    if (this.rows.some((r) => r.ballId === ballId)) return;
    this.rows.push({
      id: randomUUID(),
      ballId,
      matchId: this.defaultMatchId,
      seq,
      text: '',
      status: 'pending',
      source: 'pending',
      provider: null,
      model: null,
      attempts: 0,
      nextAttemptAt: new Date(0),
      lockedUntil: null,
      workerId: null,
      lastError: null,
      createdAt: new Date(),
    });
  }

  private toPendingJob(r: LeaseRow): PendingCommentaryJob {
    return {
      id: r.id,
      ballId: r.ballId,
      matchId: r.matchId,
      seq: r.seq,
      attempts: r.attempts,
      context: {
        matchName: 'Demo Match',
        battingTeam: 'Bengaluru Strikers',
        inningsNumber: 1,
        overNumber: Math.floor((r.seq - 1) / 6),
        ballNumber: ((r.seq - 1) % 6) + 1,
        batter: 'A. Batter',
        bowler: 'R. Bowler',
        runsBat: 1,
        extras: 0,
        extraType: 'none',
        totalRuns: 1,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedBatter: null,
        scoreRuns: r.seq,
        scoreWickets: 0,
        legalBalls: r.seq,
      },
    };
  }

  async fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]> {
    const now = Date.now();
    return this.rows
      .filter(
        (r) =>
          r.status === 'pending' &&
          r.nextAttemptAt.getTime() <= now &&
          (!r.lockedUntil || r.lockedUntil.getTime() < now),
      )
      .sort((a, b) => b.seq - a.seq)
      .slice(0, limit)
      .map((r) => this.toPendingJob(r));
  }

  // Synchronous check+lease mirrors PostgreSQL FOR UPDATE SKIP LOCKED atomicity.
  async claimPendingJobs(options: ClaimCommentaryOptions): Promise<PendingCommentaryJob[]> {
    if (options.matchIds && options.matchIds.length === 0) return [];
    const now = Date.now();
    const cutoff = options.maxAgeMs !== undefined ? now - options.maxAgeMs : null;
    const candidates = this.rows
      .filter(
        (r) =>
          r.status === 'pending' &&
          r.nextAttemptAt.getTime() <= now &&
          (!r.lockedUntil || r.lockedUntil.getTime() < now) &&
          (cutoff === null || r.createdAt.getTime() >= cutoff) &&
          (!options.matchIds || options.matchIds.includes(r.matchId)),
      )
      .sort((a, b) => (options.prioritizeLatest === false ? a.seq - b.seq : b.seq - a.seq))
      .slice(0, options.limit);

    const leaseUntil = new Date(now + options.leaseMs);
    for (const row of candidates) {
      row.lockedUntil = leaseUntil;
      row.workerId = options.workerId;
    }
    return candidates.map((r) => this.toPendingJob(r));
  }

  async expireStalePending(maxAgeMs: number): Promise<number> {
    const cutoff = Date.now() - maxAgeMs;
    let count = 0;
    for (const row of this.rows) {
      if (row.status === 'pending' && row.createdAt.getTime() < cutoff) {
        row.status = 'failed';
        row.source = 'failed';
        row.lockedUntil = null;
        row.workerId = null;
        row.lastError = 'Expired: delivery occurred while no viewers were connected.';
        count += 1;
      }
    }
    return count;
  }

  private toItem(row: LeaseRow): CommentaryItem {
    return {
      id: row.id,
      ballId: row.ballId,
      seq: row.seq,
      text: row.text,
      status: row.status,
      source: row.source,
      provider: row.provider,
      model: row.model,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async markReady(
    id: string,
    text: string,
    meta?: CommentaryAttribution,
  ): Promise<CommentaryItem | null> {
    if ((meta?.source ?? 'ai_generated') === 'fallback') {
      return this.markFallback(id, text, null);
    }
    return this.markAiGenerated(id, text, {
      provider: meta?.provider ?? 'gemini',
      model: meta?.model ?? null,
    });
  }

  async markAiGenerated(
    id: string,
    text: string,
    meta: { readonly provider: CommentaryProviderName; readonly model: string | null },
  ): Promise<CommentaryItem | null> {
    const row = this.rows.find(
      (r) => r.id === id && (r.status === 'pending' || r.source === 'fallback'),
    );
    if (!row) return null;
    row.text = text;
    row.status = 'ready';
    row.source = 'ai_generated';
    row.provider = meta.provider;
    row.model = meta.model;
    row.lockedUntil = null;
    row.workerId = null;
    row.lastError = null;
    return this.toItem(row);
  }

  async markFallback(
    id: string,
    text: string,
    errorMessage: string | null = null,
  ): Promise<CommentaryItem | null> {
    const row = this.rows.find((r) => r.id === id && r.status === 'pending');
    if (!row) return null;
    row.text = text;
    row.status = 'ready';
    row.source = 'fallback';
    row.provider = null;
    row.model = null;
    row.lockedUntil = null;
    row.workerId = null;
    row.lastError = errorMessage;
    return this.toItem(row);
  }

  async scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void> {
    const row = this.rows.find((r) => r.id === id && r.status === 'pending');
    if (!row) return;
    row.attempts = attempts;
    row.nextAttemptAt = nextAttemptAt;
    row.lockedUntil = null;
    row.workerId = null;
    row.lastError = errorMessage;
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id && r.status === 'pending');
    if (!row) return;
    row.status = 'failed';
    row.source = 'failed';
    row.attempts = attempts;
    row.lockedUntil = null;
    row.workerId = null;
    row.lastError = errorMessage;
  }

  async listReadyCommentary(matchId: string, limit = 50): Promise<CommentaryItem[]> {
    return this.rows
      .filter((r) => r.status === 'ready' && r.matchId === matchId)
      .sort((a, b) => b.seq - a.seq)
      .slice(0, limit)
      .reverse()
      .map((r) => this.toItem(r));
  }
}

describe('M6 AI Commentary Optimizations', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it('skips AI provider calls when zero viewers are connected and runs bounded newest-first backfill when a viewer joins', async () => {
    const repo = new LeasableMemoryCommentaryRepo('demo');
    const presence = new InMemoryMatchViewerPresence(60_000);
    for (let seq = 1; seq <= 6; seq += 1) {
      await repo.enqueueJobForBall(`ball-${seq}`, seq);
    }
    // Age seq=1 to simulate an old stale ball from while no viewers were connected.
    const oldest = repo.rows.find((r) => r.seq === 1);
    if (!oldest) throw new Error('Expected seq 1 row');
    oldest.createdAt = new Date(Date.now() - 5 * 60_000);

    const calls: number[] = [];
    const provider: CommentaryProvider = {
      name: 'groq',
      model: 'openai/gpt-oss-20b',
      isConfigured: true,
      generateCommentary: vi.fn(async (params) => {
        const parsed = JSON.parse(params.userPrompt) as { delivery: string };
        const seqNum = Number(parsed.delivery.split('.')[1]);
        calls.push(seqNum);
        return `Verified commentary for ${parsed.delivery}.`;
      }),
    };

    const worker = new CommentaryWorker(repo, provider, undefined, {
      viewerPresence: presence,
      backfillLimit: 3,
      maxPendingAgeMs: 120_000,
    });

    // 1. Zero viewers -> ZERO AI calls (stale ball expired cleanly).
    const idleResult = await worker.processPending();
    expect(idleResult.completed).toBe(0);
    expect(provider.generateCommentary).not.toHaveBeenCalled();
    expect(oldest.status).toBe('failed');
    expect(oldest.source).toBe('failed');

    // 2. Viewer connects -> bounded newest-first backfill of exactly 3 most recent balls (6, 5, 4).
    await presence.addViewer('demo', 'viewer-1');
    const activeResult = await worker.processPending({ limit: 3 });
    expect(activeResult.completed).toBe(3);
    expect(calls).toEqual([6, 5, 4]);

    // Balls 2 and 3 remain pending (not burst-processed).
    expect(repo.rows.find((r) => r.seq === 2)?.status).toBe('pending');
    expect(repo.rows.find((r) => r.seq === 3)?.status).toBe('pending');
    expect(repo.rows.find((r) => r.seq === 6)?.source).toBe('ai_generated');
    expect(repo.rows.find((r) => r.seq === 6)?.provider).toBe('groq');
  });

  it('tracks commentary provenance and upgrades fallback to ai_generated in place without duplicates', async () => {
    const repo = new LeasableMemoryCommentaryRepo('demo');
    await repo.enqueueJobForBall('ball-10', 10);
    const originalId = repo.rows[0]?.id;
    if (!originalId) throw new Error('Expected enqueued row');

    // Step 1: Fallback commentary is explicitly marked `fallback` (never `ai_generated`).
    const fb = await repo.markFallback(originalId, 'Template fallback line.', 'Quota paused');
    expect(fb?.source).toBe('fallback');
    expect(fb?.provider).toBeNull();
    expect(fb?.status).toBe('ready');

    // Step 2: AI recovers and replaces the fallback record in place on the exact same row ID.
    const upgraded = await repo.markAiGenerated(originalId, 'Genuine AI commentary line.', {
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
    });
    expect(upgraded?.id).toBe(originalId);
    expect(upgraded?.source).toBe('ai_generated');
    expect(upgraded?.provider).toBe('gemini');
    expect(upgraded?.model).toBe('gemini-3.5-flash-lite');
    expect(repo.rows).toHaveLength(1);

    // Step 3: Calling markFallback later MUST NOT overwrite genuine `ai_generated` commentary.
    const blockedOverwrite = await repo.markFallback(originalId, 'Should never overwrite.');
    expect(blockedOverwrite).toBeNull();
    expect(repo.rows[0]?.source).toBe('ai_generated');
    expect(repo.rows[0]?.text).toBe('Genuine AI commentary line.');
  });

  it('strictly respects AI_COMMENTARY_PROVIDER priority (Groq->Gemini and Gemini->Groq) with cooldowns', async () => {
    const geminiMockClient = new GeminiClient({
      apiKey: 'mock-gemini-key-over-20-characters',
      maxRetries: 0,
      fetchFn: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'Gemini line.' }] } }],
            }),
            { status: 200 },
          ),
      ),
    });

    // Groq configured as primary with Gemini key ALSO present: must call Groq first!
    const groqPrimaryFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'Groq primary line.' } }] }),
          { status: 200 },
        ),
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = groqPrimaryFetch as typeof fetch;
    try {
      const groqFirst = createCommentaryProvider(
        {
          AI_COMMENTARY_PROVIDER: 'groq',
          GROQ_API_KEY: 'gsk_mock_groq_key_length_over_20_chars',
          GROQ_MODEL: 'openai/gpt-oss-20b',
        },
        geminiMockClient,
      );
      const out1 = await groqFirst.generateCommentary({
        systemInstruction: 'sys',
        userPrompt: '{}',
      });
      expect(out1).toBe('Groq primary line.');
      expect(groqFirst.name).toBe('groq');
      expect(groqFirst.getStatusSummary?.().state).toBe('groq_active');

      // Now simulate Groq 429 daily quota exhaustion -> automatic failover to Gemini backup!
      groqPrimaryFetch.mockImplementationOnce(
        async () =>
          new Response(JSON.stringify({ error: { message: 'requests per day limit exceeded' } }), {
            status: 429,
            headers: { 'retry-after': '60' },
          }),
      );
      const out2 = await groqFirst.generateCommentary({
        systemInstruction: 'sys',
        userPrompt: '{}',
      });
      expect(out2).toBe('Gemini line.');
      expect(groqFirst.name).toBe('gemini');
      expect(groqFirst.getStatusSummary?.().state).toBe('gemini_backup_active');
      expect(groqFirst.getStatusSummary?.().providers?.groq).toBe('quota_exhausted');

      // Subsequent call during Groq cooldown skips Groq directly (no repeated exhausted calls).
      const callsBefore = groqPrimaryFetch.mock.calls.length;
      const out3 = await groqFirst.generateCommentary({
        systemInstruction: 'sys',
        userPrompt: '{}',
      });
      expect(out3).toBe('Gemini line.');
      expect(groqPrimaryFetch.mock.calls.length).toBe(callsBefore);

      // Gemini configured as primary with Groq key ALSO present: must call Gemini first!
      const geminiFirst = createCommentaryProvider(
        {
          AI_COMMENTARY_PROVIDER: 'gemini',
          GROQ_API_KEY: 'gsk_mock_groq_key_length_over_20_chars',
          GROQ_MODEL: 'openai/gpt-oss-20b',
        },
        geminiMockClient,
      );
      const out4 = await geminiFirst.generateCommentary({
        systemInstruction: 'sys',
        userPrompt: '{}',
      });
      expect(out4).toBe('Gemini line.');
      expect(geminiFirst.name).toBe('gemini');
      expect(geminiFirst.getStatusSummary?.().state).toBe('gemini_active');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('prevents duplicate AI provider calls when two workers process pending balls concurrently', async () => {
    const repo = new LeasableMemoryCommentaryRepo('demo');
    const presence = new InMemoryMatchViewerPresence(60_000);
    await presence.addViewer('demo', 'viewer-1');

    for (let seq = 1; seq <= 8; seq += 1) {
      await repo.enqueueJobForBall(`ball-${seq}`, seq);
    }

    const calledDeliveries: string[] = [];
    const makeSlowProvider = (): CommentaryProvider => ({
      name: 'gemini',
      model: 'gemini-3.5-flash-lite',
      isConfigured: true,
      generateCommentary: vi.fn(async (params) => {
        const parsed = JSON.parse(params.userPrompt) as { delivery: string };
        calledDeliveries.push(parsed.delivery);
        await new Promise((r) => setTimeout(r, 15));
        return `AI line for ${parsed.delivery}`;
      }),
    });

    const workerA = new CommentaryWorker(repo, makeSlowProvider(), undefined, {
      workerId: 'api-instance-a',
      batchSize: 4,
      leaseMs: 30_000,
      viewerPresence: presence,
    });
    const workerB = new CommentaryWorker(repo, makeSlowProvider(), undefined, {
      workerId: 'api-instance-b',
      batchSize: 4,
      leaseMs: 30_000,
      viewerPresence: presence,
    });

    const [resA, resB] = await Promise.all([workerA.processPending(), workerB.processPending()]);
    expect(resA.completed + resB.completed).toBe(8);
    expect(calledDeliveries).toHaveLength(8);
    expect(new Set(calledDeliveries).size).toBe(8);
  });

  it('keeps simulator persistence and WebSocket ball delivery unaffected when both AI providers fail', async () => {
    const outboxRepo = new InMemoryOutboxRepository();
    const simRepo = new InMemorySimulatorRepository(outboxRepo);
    const commRepo = new LeasableMemoryCommentaryRepo();
    const bus = new InMemoryEventBus();
    const metrics = new RealtimeMetrics();
    const env = getEnv({
      NODE_ENV: 'test',
      JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long!!',
    });

    const failingProvider: CommentaryProvider = {
      name: 'gemini',
      model: 'gemini-3.5-flash-lite',
      isConfigured: true,
      generateCommentary: vi.fn(async () => {
        throw new CommentaryProviderError({
          message: 'Both AI providers exhausted.',
          kind: 'quota_exhausted',
          retryable: true,
          retryAfterMs: 60_000,
        });
      }),
    };

    const bundle = createAppBundle(env, {
      userRepository: new InMemoryUserRepository(),
      simulatorRepository: simRepo,
      simulatorLock: new InMemorySimulatorLock(),
      outboxRepository: outboxRepo,
      commentaryRepository: commRepo,
      commentaryProvider: failingProvider,
      eventBus: bus,
      realtimeMetrics: metrics,
      outboxPollIntervalMs: 50,
    });

    const demo = await bundle.simulatorService?.ensureDemoMatch();
    if (!demo || !bundle.simulatorService) throw new Error('Simulator service missing');
    const server = createServer(bundle.app);
    servers.push(server);
    const hub = new WebSocketHub({
      server,
      simulatorRepository: simRepo,
      bus,
      metrics,
      viewerPresence: bundle.viewerPresence,
      allowedOrigins: ['http://localhost:3000'],
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as AddressInfo).port;
    bundle.outboxPublisher?.start();
    bundle.commentaryWorker?.start();

    const receivedSeqs: number[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => resolve());
        ws.on('error', reject);
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type?: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          receivedSeqs.push(msg.seq);
        }
      });

      for (let i = 0; i < 4; i += 1) {
        await bundle.simulatorService.stepMatch(demo.id, { count: 1, seed: 'ai-fail-test' });
      }
      await bundle.outboxPublisher?.flush();
      await new Promise((r) => setTimeout(r, 250));

      expect(receivedSeqs).toEqual([1, 2, 3, 4]);
      expect(bundle.commentaryWorker?.getStatus().state).toBe('quota_paused');
    } finally {
      ws.close();
      bundle.commentaryWorker?.stop();
      bundle.outboxPublisher?.stop();
      await hub.close();
    }
  });

  it('shares viewer presence across instances via Redis ZSET semantics and expires dead instances', async () => {
    // Minimal in-memory Redis sorted-set + set mock validating multi-instance key sharing.
    const zsets = new Map<string, Map<string, number>>();
    const sets = new Map<string, Set<string>>();
    let clock = 1_000_000;
    const fakeRedis = {
      status: 'ready',
      multi() {
        const ops: (() => void)[] = [];
        return {
          zadd(key: string, score: number, member: string) {
            ops.push(() => {
              const z = zsets.get(key) ?? new Map<string, number>();
              z.set(member, score);
              zsets.set(key, z);
            });
            return this;
          },
          pexpire() {
            return this;
          },
          sadd(key: string, member: string) {
            ops.push(() => {
              const s = sets.get(key) ?? new Set<string>();
              s.add(member);
              sets.set(key, s);
            });
            return this;
          },
          async exec() {
            for (const op of ops) op();
            return [];
          },
        };
      },
      async zrem(key: string, member: string) {
        zsets.get(key)?.delete(member);
        return 1;
      },
      async zremrangebyscore(key: string, _min: string, max: number) {
        const z = zsets.get(key);
        if (!z) return 0;
        for (const [m, score] of [...z.entries()]) {
          if (score <= max) z.delete(m);
        }
        return 0;
      },
      async zcard(key: string) {
        return zsets.get(key)?.size ?? 0;
      },
      async smembers(key: string) {
        return [...(sets.get(key) ?? new Set<string>())];
      },
      async srem(key: string, member: string) {
        sets.get(key)?.delete(member);
        return 1;
      },
    };

    const instA = new RedisMatchViewerPresence(
      () => fakeRedis as unknown as Redis,
      'inst-a',
      10_000,
      () => clock,
    );
    const instB = new RedisMatchViewerPresence(
      () => fakeRedis as unknown as Redis,
      'inst-b',
      10_000,
      () => clock,
    );

    await instA.addViewer('demo', 'v1');
    await instB.addViewer('demo', 'v2');
    expect(await instA.getViewerCount('demo')).toBe(2);
    expect(await instB.getViewerCount('demo')).toBe(2);
    expect(await instA.getActiveMatchIds()).toEqual(['demo']);

    // Expire instance A's viewer (simulating crash) while instance B refreshes.
    clock += 8_000;
    await instB.refreshViewer('demo', 'v2');
    clock += 5_000;
    expect(await instA.getViewerCount('demo')).toBe(1);
    expect(await instB.getActiveMatchIds()).toEqual(['demo']);
  });

  it('keeps primaryProvider distinct from active provider across failover, exhaustion, recovery, and unconfigured states', async () => {
    const { FallbackCommentaryProvider } = await import('../src/ai/commentary.provider.js');
    let nowMs = 1_000_000;

    const makeMock = (name: CommentaryProviderName, model: string, configured = true) => {
      let mode: 'ok' | 'quota' = 'ok';
      return {
        setMode(next: 'ok' | 'quota') {
          mode = next;
        },
        provider: {
          name,
          model,
          isConfigured: configured,
          generateCommentary: vi.fn(async () => {
            if (!configured) {
              throw new CommentaryProviderError({
                message: `${name} unconfigured`,
                kind: 'unconfigured',
                retryable: false,
              });
            }
            if (mode === 'quota') {
              throw new CommentaryProviderError({
                message: `${name} quota exhausted`,
                kind: 'quota_exhausted',
                retryable: true,
                retryAfterMs: 60_000,
              });
            }
            return `${name} ok`;
          }),
        } satisfies CommentaryProvider,
      };
    };

    // Case 1: Groq primary -> Gemini backup active -> both exhausted -> Groq recovers
    const groqA = makeMock('groq', 'openai/gpt-oss-20b');
    const geminiA = makeMock('gemini', 'gemini-3.5-flash-lite');
    const groqPrimary = new FallbackCommentaryProvider(groqA.provider, geminiA.provider, {
      nowFn: () => nowMs,
    });
    expect(groqPrimary.getStatusSummary()).toMatchObject({
      primaryProvider: 'groq',
      provider: 'groq',
      state: 'idle',
    });

    groqA.setMode('quota');
    await groqPrimary.generateCommentary({ systemInstruction: 's', userPrompt: '{}' });
    expect(groqPrimary.getStatusSummary()).toMatchObject({
      primaryProvider: 'groq',
      provider: 'gemini',
      state: 'gemini_backup_active',
      providers: { groq: 'quota_exhausted', gemini: 'ok' },
    });

    // Both exhausted: `provider` reflects last active (`gemini`), while `primaryProvider` stays `groq`!
    geminiA.setMode('quota');
    await expect(
      groqPrimary.generateCommentary({ systemInstruction: 's', userPrompt: '{}' }),
    ).rejects.toThrow();
    expect(groqPrimary.getStatusSummary()).toMatchObject({
      primaryProvider: 'groq',
      provider: 'gemini',
      state: 'limit_reached',
      providers: { groq: 'quota_exhausted', gemini: 'quota_exhausted' },
    });

    // Cooldown expires -> providers report recovering, primaryProvider still `groq`
    nowMs += 65_000;
    expect(groqPrimary.getStatusSummary()).toMatchObject({
      primaryProvider: 'groq',
      providers: { groq: 'recovering', gemini: 'recovering' },
    });
    groqA.setMode('ok');
    geminiA.setMode('ok');
    await groqPrimary.generateCommentary({ systemInstruction: 's', userPrompt: '{}' });
    expect(groqPrimary.getStatusSummary()).toMatchObject({
      primaryProvider: 'groq',
      provider: 'groq',
      state: 'groq_active',
      providers: { groq: 'ok', gemini: 'recovering' },
    });

    // Case 2: Gemini primary -> Groq backup active -> both exhausted
    const geminiB = makeMock('gemini', 'gemini-3.5-flash-lite');
    const groqB = makeMock('groq', 'openai/gpt-oss-20b');
    const geminiPrimary = new FallbackCommentaryProvider(geminiB.provider, groqB.provider, {
      nowFn: () => nowMs,
    });
    geminiB.setMode('quota');
    await geminiPrimary.generateCommentary({ systemInstruction: 's', userPrompt: '{}' });
    expect(geminiPrimary.getStatusSummary()).toMatchObject({
      primaryProvider: 'gemini',
      provider: 'groq',
      state: 'groq_backup_active',
      providers: { gemini: 'quota_exhausted', groq: 'ok' },
    });

    groqB.setMode('quota');
    await expect(
      geminiPrimary.generateCommentary({ systemInstruction: 's', userPrompt: '{}' }),
    ).rejects.toThrow();
    expect(geminiPrimary.getStatusSummary()).toMatchObject({
      primaryProvider: 'gemini',
      provider: 'groq',
      state: 'limit_reached',
      providers: { gemini: 'quota_exhausted', groq: 'quota_exhausted' },
    });

    // Case 3: Unconfigured worker preserves configured primaryProvider
    const workerUnconf = new CommentaryWorker(
      new LeasableMemoryCommentaryRepo('demo'),
      null,
      undefined,
      {
        primaryProvider: 'groq',
      },
    );
    expect(workerUnconf.getStatus()).toMatchObject({
      primaryProvider: 'groq',
      state: 'unconfigured',
    });
  });
});
