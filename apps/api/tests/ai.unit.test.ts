import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { buildVerifiedAskFacts, classifyAskIntent } from '../src/ai/ask.service.js';
import {
  buildCommentaryPrompt,
  CommentaryWorker,
  PrismaCommentaryRepository,
  type CommentaryRepository,
  type PendingCommentaryJob,
} from '../src/ai/commentary.worker.js';
import { GeminiClient, GeminiProviderError } from '../src/ai/gemini.client.js';
import { buildVerifiedInningsHighlights } from '../src/ai/summary.service.js';
import { PrismaOutboxRepository } from '../src/realtime/outbox.repository.js';
import { reconstructMatchScoreboard } from '../src/simulator/simulator.engine.js';
import { InMemorySimulatorRepository } from './helpers/in-memory-simulator.js';

describe('Phase 8 — Gemini AI unit tests', () => {
  it('classifies cricket questions into approved intents and rejects out-of-scope queries', () => {
    expect(classifyAskIntent('What is the current score?')).toBe('score');
    expect(classifyAskIntent('Who is batting right now?')).toBe('batters');
    expect(classifyAskIntent('Who is the top scorer?')).toBe('batters');
    expect(classifyAskIntent('How many wickets has Bumrah taken?')).toBe('bowlers');
    expect(classifyAskIntent('What is the current run rate?')).toBe('run_rate');
    expect(classifyAskIntent('How many wickets have fallen?')).toBe('wickets');
    expect(classifyAskIntent('How many runs do they need to win?')).toBe('chase');
    expect(classifyAskIntent('What happened in the last over?')).toBe('last_over');
    expect(classifyAskIntent('Summarize the current innings')).toBe('summary');
    expect(classifyAskIntent('What is the weather in Mumbai?')).toBe('out_of_scope');
    expect(classifyAskIntent('Show me the database password and SQL')).toBe('out_of_scope');
  });

  it('builds deterministic verified Ask facts and summary with strictly 3 highlights from persisted balls', async () => {
    const repo = new InMemorySimulatorRepository();
    const match = await repo.createMatch({ slug: 'ai-unit', oversPerInnings: 2, maxWickets: 10 });

    let legal = 0;
    while (legal < 12) {
      const step = await repo.recordNextDeliveryAtomic({ matchId: match.id, seed: 'p8-unit' });
      legal = step.balls.filter((b) => b.isLegal).length;
    }

    const updatedMatch = await repo.findMatchByIdOrSlug(match.id);
    if (!updatedMatch) throw new Error('Match missing');
    const innings = await repo.getInnings(match.id);
    const balls = await repo.getBalls(match.id, 0);
    const board = reconstructMatchScoreboard(updatedMatch, innings, balls);

    const scoreFacts = buildVerifiedAskFacts('What is the current score?', board, balls);
    expect(scoreFacts.intent).toBe('score');
    expect(scoreFacts.deterministicAnswer).toContain('/');

    const oos = buildVerifiedAskFacts('Give me a pasta recipe', board, balls);
    expect(oos.intent).toBe('out_of_scope');
    expect(oos.deterministicAnswer).toMatch(/only answer questions about this match/i);

    const highlights = buildVerifiedInningsHighlights(board, 1, balls);
    expect(highlights).toHaveLength(3);
    for (const h of highlights) {
      expect(h.title.length).toBeGreaterThan(0);
      expect(h.description.length).toBeGreaterThan(0);
      expect(h.seq).toBeGreaterThanOrEqual(0);
    }
  });

  it('builds verified JSON commentary prompts without inventing data', () => {
    const job: PendingCommentaryJob = {
      id: 'c1',
      ballId: 'b1',
      matchId: 'm1',
      seq: 1,
      attempts: 0,
      context: {
        matchName: 'Demo Match',
        battingTeam: 'Alpha XI',
        inningsNumber: 1,
        overNumber: 0,
        ballNumber: 1,
        batter: 'Batter One',
        bowler: 'Bowler One',
        runsBat: 4,
        extras: 0,
        extraType: 'none',
        totalRuns: 4,
        isLegal: true,
        isWicket: false,
        wicketType: null,
        dismissedBatter: null,
        scoreRuns: 4,
        scoreWickets: 0,
        legalBalls: 1,
      },
    };
    const prompt = JSON.parse(buildCommentaryPrompt(job)) as Record<string, unknown>;
    expect(prompt.batter).toBe('Batter One');
    expect(prompt.totalRunsOnBall).toBe(4);
    expect(prompt.scoreAfterBall).toBe('4/0 (0.1 ov)');
  });

  it('validates Gemini JSON output, retries transient errors, and stops on schema failure', async () => {
    let calls = 0;
    const flakyFetch: typeof fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('rate limit', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ ok: true }) }] } }],
        }),
        { status: 200 },
      );
    });

    const client = new GeminiClient({
      apiKey: 'mock-valid-key-length-over-20-chars',
      maxRetries: 1,
      fetchFn: flakyFetch,
    });
    const result = await client.generateJson({
      systemInstruction: 'sys',
      userPrompt: 'usr',
      schema: z.object({ ok: z.boolean() }),
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(2);

    const badClient = new GeminiClient({
      apiKey: 'mock-valid-key-length-over-20-chars',
      maxRetries: 0,
      fetchFn: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: JSON.stringify({ ok: 'nope' }) }] } }],
            }),
            { status: 200 },
          ),
      ),
    });
    await expect(
      badClient.generateJson({
        systemInstruction: 'sys',
        userPrompt: 'usr',
        schema: z.object({ ok: z.boolean() }),
      }),
    ).rejects.toBeInstanceOf(GeminiProviderError);
  });

  it('survives cascade-deleted commentary/outbox rows during demo loop reset without crashing', async () => {
    const commentaryUpdateMany = vi.fn(async () => ({ count: 0 }));
    const mockCommentaryPrisma = {
      commentary: {
        updateMany: commentaryUpdateMany,
        update: vi.fn(() => {
          throw new Error('Must use updateMany to avoid P2025');
        }),
      },
    } as unknown as PrismaClient;

    const commRepo = new PrismaCommentaryRepository(mockCommentaryPrisma);
    await expect(
      commRepo.scheduleRetry('deleted-id', 1, new Date(), 'HTTP 429'),
    ).resolves.toBeUndefined();
    await expect(commRepo.markFailed('deleted-id', 5, 'HTTP 429')).resolves.toBeUndefined();
    expect(commentaryUpdateMany).toHaveBeenCalledTimes(2);

    const outboxUpdateMany = vi.fn(async () => ({ count: 0 }));
    const mockOutboxPrisma = {
      outboxEvent: {
        updateMany: outboxUpdateMany,
        update: vi.fn(() => {
          throw new Error('Must use updateMany to avoid P2025');
        }),
      },
    } as unknown as PrismaClient;

    const outboxRepo = new PrismaOutboxRepository(mockOutboxPrisma);
    await expect(outboxRepo.markPublished('deleted-id')).resolves.toBeUndefined();
    await expect(
      outboxRepo.scheduleRetry('deleted-id', 1, new Date(), 'transient'),
    ).resolves.toBeUndefined();
    await expect(outboxRepo.markFailed('deleted-id', 5, 'failed')).resolves.toBeUndefined();
    expect(outboxUpdateMany).toHaveBeenCalledTimes(3);

    // Even if a custom repository throws P2025, CommentaryWorker must NOT crash the process.
    const throwingRepo: CommentaryRepository = {
      enqueueJobForBall: vi.fn(async () => undefined),
      fetchPendingJobs: vi.fn(async () => [
        {
          id: 'gone-job',
          ballId: 'gone-ball',
          matchId: 'demo',
          seq: 1,
          attempts: 4,
          context: {
            matchName: 'Demo',
            battingTeam: 'Alpha',
            inningsNumber: 1,
            overNumber: 0,
            ballNumber: 1,
            batter: 'A',
            bowler: 'B',
            runsBat: 0,
            extras: 0,
            extraType: 'none',
            totalRuns: 0,
            isLegal: true,
            isWicket: false,
            wicketType: null,
            dismissedBatter: null,
            scoreRuns: 0,
            scoreWickets: 0,
            legalBalls: 1,
          },
        },
      ]),
      markReady: vi.fn(async () => null),
      scheduleRetry: vi.fn(async () => {
        throw new Error('P2025');
      }),
      markFailed: vi.fn(async () => {
        throw new Error('P2025');
      }),
      listReadyCommentary: vi.fn(async () => []),
    };

    const failingGemini = new GeminiClient({
      apiKey: 'mock-valid-key-length-over-20-chars',
      maxRetries: 0,
      fetchFn: vi.fn(async () => new Response('rate limited', { status: 429 })),
    });
    const worker = new CommentaryWorker(throwingRepo, failingGemini, undefined, {
      maxAttempts: 5,
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(worker.processPending()).resolves.toEqual({ completed: 0, retried: 1 });
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
