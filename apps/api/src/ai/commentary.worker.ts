import type { PrismaClient } from '@prisma/client';
import type { CommentaryEvent, CommentaryItem } from '@krikbuzz/shared';
import { calculateBackoffDelayMs, type RealtimeEventBus } from '../realtime/realtime.bus.js';
import { formatOvers } from '../simulator/simulator.engine.js';
import { GeminiProviderError, type GeminiClient } from './gemini.client.js';

export interface PendingCommentaryJob {
  readonly id: string;
  readonly ballId: string;
  readonly matchId: string;
  readonly seq: number;
  readonly attempts: number;
  readonly context: {
    readonly matchName: string;
    readonly battingTeam: string;
    readonly inningsNumber: number;
    readonly overNumber: number;
    readonly ballNumber: number;
    readonly batter: string;
    readonly bowler: string;
    readonly runsBat: number;
    readonly extras: number;
    readonly extraType: string;
    readonly totalRuns: number;
    readonly isLegal: boolean;
    readonly isWicket: boolean;
    readonly wicketType: string | null;
    readonly dismissedBatter: string | null;
    readonly scoreRuns: number;
    readonly scoreWickets: number;
    readonly legalBalls: number;
  };
}

export interface CommentaryRepository {
  enqueueJobForBall(ballId: string, seq: number): Promise<void>;
  fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]>;
  markReady(id: string, text: string): Promise<CommentaryItem | null>;
  scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void>;
  markFailed(id: string, attempts: number, errorMessage: string): Promise<void>;
  listReadyCommentary(matchId: string, limit?: number): Promise<CommentaryItem[]>;
}

export class PrismaCommentaryRepository implements CommentaryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async enqueueJobForBall(ballId: string, seq: number): Promise<void> {
    await this.prisma.commentary.createMany({
      data: [{ ballId, seq, text: '', status: 'pending' }],
      skipDuplicates: true,
    });
  }

  async fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]> {
    const now = new Date();
    const rows = await this.prisma.commentary.findMany({
      where: {
        status: 'pending',
        nextAttemptAt: { lte: now },
      },
      orderBy: [{ seq: 'asc' }],
      take: limit,
      include: {
        ball: {
          include: {
            match: { select: { name: true } },
            innings: { select: { battingTeam: true, inningsNumber: true } },
          },
        },
      },
    });

    const jobs: PendingCommentaryJob[] = [];
    for (const row of rows) {
      const priorBalls = await this.prisma.ball.findMany({
        where: {
          inningsId: row.ball.inningsId,
          seq: { lte: row.ball.seq },
        },
        select: {
          totalRuns: true,
          isWicket: true,
          wicketType: true,
          isLegal: true,
        },
      });
      const scoreRuns = priorBalls.reduce((sum, b) => sum + b.totalRuns, 0);
      const scoreWickets = priorBalls.filter(
        (b) => b.isWicket && b.wicketType !== 'retired_hurt',
      ).length;
      const legalBalls = priorBalls.filter((b) => b.isLegal).length;

      jobs.push({
        id: row.id,
        ballId: row.ballId,
        matchId: row.ball.matchId,
        seq: row.seq,
        attempts: row.attempts,
        context: {
          matchName: row.ball.match.name,
          battingTeam: row.ball.innings.battingTeam,
          inningsNumber: row.ball.innings.inningsNumber,
          overNumber: row.ball.overNumber,
          ballNumber: row.ball.ballNumber,
          batter: row.ball.batter,
          bowler: row.ball.bowler,
          runsBat: row.ball.runsBat,
          extras: row.ball.extras,
          extraType: row.ball.extraType,
          totalRuns: row.ball.totalRuns,
          isLegal: row.ball.isLegal,
          isWicket: row.ball.isWicket,
          wicketType: row.ball.wicketType,
          dismissedBatter: row.ball.dismissedBatter,
          scoreRuns,
          scoreWickets,
          legalBalls,
        },
      });
    }
    return jobs;
  }

  async markReady(id: string, text: string): Promise<CommentaryItem | null> {
    const updated = await this.prisma.commentary.updateMany({
      where: { id, status: 'pending' },
      data: {
        text: text.slice(0, 400),
        status: 'ready',
        lastError: null,
      },
    });
    if (updated.count === 0) return null;

    const row = await this.prisma.commentary.findUnique({ where: { id } });
    if (!row) return null;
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
    await this.prisma.commentary.update({
      where: { id },
      data: { attempts, nextAttemptAt, lastError: errorMessage.slice(0, 500) },
    });
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    await this.prisma.commentary.update({
      where: { id },
      data: { status: 'failed', attempts, lastError: errorMessage.slice(0, 500) },
    });
  }

  async listReadyCommentary(matchId: string, limit = 50): Promise<CommentaryItem[]> {
    const rows = await this.prisma.commentary.findMany({
      where: {
        status: 'ready',
        ball: { matchId },
      },
      orderBy: { seq: 'desc' },
      take: limit,
    });
    return rows.reverse().map((row) => ({
      id: row.id,
      ballId: row.ballId,
      seq: row.seq,
      text: row.text,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}

const COMMENTARY_SYSTEM_INSTRUCTION = `You are a live cricket broadcast commentator.
Write EXACTLY ONE concise, energetic sentence describing the delivery using ONLY the verified facts provided in JSON.
NEVER invent statistics, player milestones, venue details, or events not explicitly supplied.
Do not use markdown or quotes. Keep output under 220 characters.`;

export function buildCommentaryPrompt(job: PendingCommentaryJob): string {
  const c = job.context;
  const overs = formatOvers(c.legalBalls);
  return JSON.stringify({
    match: c.matchName,
    innings: c.inningsNumber,
    battingTeam: c.battingTeam,
    delivery: `${c.overNumber}.${c.ballNumber}`,
    batter: c.batter,
    bowler: c.bowler,
    runsBat: c.runsBat,
    extras: c.extras,
    extraType: c.extraType,
    totalRunsOnBall: c.totalRuns,
    isLegal: c.isLegal,
    isWicket: c.isWicket,
    wicketType: c.wicketType,
    dismissedBatter: c.dismissedBatter,
    scoreAfterBall: `${c.scoreRuns}/${c.scoreWickets} (${overs} ov)`,
  });
}

export interface CommentaryWorkerOptions {
  readonly batchSize?: number;
  readonly pollIntervalMs?: number;
  readonly maxAttempts?: number;
}

/**
 * Durable, non-blocking asynchronous worker that generates Gemini AI commentary
 * from persisted PostgreSQL deliveries and publishes `commentary` events.
 *
 * - Never blocks ball persistence or live scoreboard WebSocket broadcasting.
 * - Leaves jobs pending honestly when Gemini is unconfigured (never fakes AI copy).
 * - Uses bounded exponential backoff retries and guarded idempotent completion.
 */
export class CommentaryWorker {
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private readonly maxAttempts: number;
  private timer: NodeJS.Timeout | null = null;
  private processing = false;
  private needsRepass = false;

  constructor(
    private readonly repo: CommentaryRepository,
    private readonly geminiClient: GeminiClient | null,
    private readonly eventBus?: RealtimeEventBus,
    options: CommentaryWorkerOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 10;
    this.pollIntervalMs = options.pollIntervalMs ?? 1500;
    this.maxAttempts = options.maxAttempts ?? 5;
  }

  start(): void {
    if (this.timer || !this.geminiClient?.isConfigured) return;
    this.timer = setInterval(() => {
      void this.processPending();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.processPending();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  kick(): void {
    if (!this.geminiClient?.isConfigured) return;
    void this.processPending();
  }

  async processPending(): Promise<{ readonly completed: number; readonly retried: number }> {
    if (!this.geminiClient?.isConfigured) {
      return { completed: 0, retried: 0 };
    }
    if (this.processing) {
      this.needsRepass = true;
      return { completed: 0, retried: 0 };
    }

    this.processing = true;
    let completed = 0;
    let retried = 0;

    try {
      do {
        this.needsRepass = false;
        const jobs = await this.repo.fetchPendingJobs(this.batchSize);

        for (const job of jobs) {
          try {
            const rawText = await this.geminiClient.generateText({
              systemInstruction: COMMENTARY_SYSTEM_INSTRUCTION,
              userPrompt: buildCommentaryPrompt(job),
              maxOutputTokens: 280,
              temperature: 0.4,
            });
            const cleaned = rawText.replace(/\s+/g, ' ').trim().slice(0, 320);
            if (!cleaned) {
              throw new GeminiProviderError('Empty commentary generated.', true);
            }

            const saved = await this.repo.markReady(job.id, cleaned);
            if (saved) {
              completed += 1;
              if (this.eventBus?.publishEvent) {
                const event: CommentaryEvent = {
                  type: 'commentary',
                  matchId: job.matchId,
                  seq: saved.seq,
                  commentaryId: saved.id,
                  text: saved.text,
                  createdAt: saved.createdAt,
                };
                void this.eventBus.publishEvent(job.matchId, event).catch(() => undefined);
              }
            }
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Commentary generation error';
            const nextAttempts = job.attempts + 1;
            const retryable = error instanceof GeminiProviderError ? error.retryable : true;
            if (!retryable || nextAttempts >= this.maxAttempts) {
              await this.repo.markFailed(job.id, nextAttempts, msg);
            } else {
              const delayMs = calculateBackoffDelayMs(nextAttempts, {
                baseMs: 1000,
                maxMs: 30_000,
              });
              await this.repo.scheduleRetry(
                job.id,
                nextAttempts,
                new Date(Date.now() + delayMs),
                msg,
              );
            }
            retried += 1;
          }
        }
      } while (this.needsRepass);
    } finally {
      this.processing = false;
    }

    return { completed, retried };
  }
}
